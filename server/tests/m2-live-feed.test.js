import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import matchRoutes from '../src/routes/matches.js';
import { computeScoreboard } from '../src/lib/scoreboard.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';
import {
  DEMO_MATCH_ID,
  SIMULATOR_INTERVAL_MS,
  simulateNextBall,
} from '../src/services/ballSimulator.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_SEQ = `m2-seq-${runId}`;
const MATCH_CONC = `m2-conc-${runId}`;
const MATCH_SCORE = `m2-score-${runId}`;
const MATCH_INN = `m2-inn-${runId}`;
const MATCH_WS = `m2-ws-${runId}`;

const originalFetch = globalThis.fetch;
const originalGeminiKey = process.env.GEMINI_API_KEY;

let server;
let baseUrl;
let wsBaseUrl;

async function getJson(path) {
  const res = await originalFetch(`${baseUrl}${path}`);
  const data = await res.json();
  return { status: res.status, data };
}

function connectWs(matchId, since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${wsBaseUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`
    );
    const messages = [];
    ws.on('message', (raw) => {
      try {
        messages.push(JSON.parse(raw.toString()));
      } catch {}
    });
    ws.once('open', () => resolve({ ws, messages }));
    ws.once('error', reject);
  });
}

async function waitForMessage(messages, predicate, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 30));
  }
  return null;
}

describe('M2 Live Feed & Scoreboard Reliability', () => {
  before(async () => {
    // Keep Gemini calls stubbed so slow AI commentary tests are deterministic
    process.env.GEMINI_API_KEY = 'test-m2-key-stub';
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        await new Promise((r) => setTimeout(r, 600));
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Ball persisted cleanly.' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(url, init);
    };

    const app = express();
    app.use(express.json());
    app.use('/api/matches', matchRoutes);

    server = http.createServer(app);
    attachWebSocketServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    await prisma.match.createMany({
      data: [
        { id: MATCH_SEQ, title: `M2 Seq ${runId}`, status: 'LIVE' },
        { id: MATCH_CONC, title: `M2 Conc ${runId}`, status: 'LIVE' },
        { id: MATCH_SCORE, title: `M2 Score ${runId}`, status: 'LIVE' },
        { id: MATCH_INN, title: `M2 Innings ${runId}`, status: 'LIVE' },
        { id: MATCH_WS, title: `M2 WS ${runId}`, status: 'LIVE' },
      ],
    });
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    await prisma.match.deleteMany({
      where: {
        id: { in: [MATCH_SEQ, MATCH_CONC, MATCH_SCORE, MATCH_INN, MATCH_WS] },
      },
    });
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('1. assigns unique strictly increasing sequence numbers per match and replays since N', async () => {
    const seqs = [];
    for (let i = 0; i < 4; i++) {
      const b = await simulateNextBall(MATCH_SEQ, {
        runs: i,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });
      seqs.push(b.seq);
    }
    assert.deepEqual(seqs, [1, 2, 3, 4]);

    const replay = await getJson(`/api/matches/${MATCH_SEQ}/balls?since=2`);
    assert.equal(replay.status, 200);
    assert.deepEqual(
      replay.data.balls.map((b) => b.seq),
      [3, 4]
    );
  });

  it('2. serializes concurrent ball creation without duplicate seq or lost deliveries', async () => {
    const count = 6;
    const results = await Promise.all(
      Array.from({ length: count }, (_, idx) =>
        simulateNextBall(MATCH_CONC, {
          runs: idx % 4,
          extras: 0,
          wickets: 0,
          isLegal: true,
        })
      )
    );

    const returnedSeqs = results.map((b) => b.seq).sort((a, b) => a - b);
    assert.deepEqual(returnedSeqs, [1, 2, 3, 4, 5, 6]);

    const persisted = await prisma.ball.findMany({
      where: { matchId: MATCH_CONC },
      orderBy: { seq: 'asc' },
    });
    assert.equal(persisted.length, count);
    assert.deepEqual(
      persisted.map((b) => b.seq),
      [1, 2, 3, 4, 5, 6]
    );
  });

  it('3, 4, 5, 6, 7, 9: calculates runs, wickets, wides/no-balls, byes/leg-byes, legal-only overs, and run rate matching persisted history', async () => {
    // 1. Legal 4 runs
    await simulateNextBall(MATCH_SCORE, { runs: 4, extras: 0, wickets: 0, isLegal: true });
    // 2. Wide (1 extra, illegal)
    await simulateNextBall(MATCH_SCORE, { runs: 0, extras: 1, wickets: 0, isLegal: false });
    // 3. No-ball + 4 off the bat (4 runs + 1 extra, illegal)
    await simulateNextBall(MATCH_SCORE, { runs: 4, extras: 1, wickets: 0, isLegal: false });
    // 4. Bye (2 extras, legal)
    await simulateNextBall(MATCH_SCORE, { runs: 0, extras: 2, wickets: 0, isLegal: true });
    // 5. Leg-bye (1 extra, legal)
    await simulateNextBall(MATCH_SCORE, { runs: 0, extras: 1, wickets: 0, isLegal: true });
    // 6. Wicket (0 runs, legal)
    await simulateNextBall(MATCH_SCORE, { runs: 0, extras: 0, wickets: 1, isLegal: true });
    // 7. Legal 1 run
    await simulateNextBall(MATCH_SCORE, { runs: 1, extras: 0, wickets: 0, isLegal: true });
    // 8. Legal 6 runs (completes 6th legal ball -> over 1.0)
    await simulateNextBall(MATCH_SCORE, { runs: 6, extras: 0, wickets: 0, isLegal: true });
    // 9. Legal 0 runs (first ball of over 2 -> over 1.1)
    await simulateNextBall(MATCH_SCORE, { runs: 0, extras: 0, wickets: 0, isLegal: true });

    // Totals:
    // battingRuns = 4 + 0 + 4 + 0 + 0 + 0 + 1 + 6 + 0 = 15
    // extras      = 0 + 1 + 1 + 2 + 1 + 0 + 0 + 0 + 0 = 5
    // runs        = 20
    // wickets     = 1
    // legalBalls  = 7 (9 total deliveries - 2 illegal wides/no-balls)
    // overs       = "1.1"
    // runRate     = (20 * 6 / 7).toFixed(2) = "17.14"

    const ballsRes = await getJson(`/api/matches/${MATCH_SCORE}/balls`);
    assert.equal(ballsRes.status, 200);
    assert.equal(ballsRes.data.balls.length, 9);

    const boardFromHistory = computeScoreboard(ballsRes.data.balls);
    assert.equal(boardFromHistory.battingRuns, 15);
    assert.equal(boardFromHistory.extras, 5);
    assert.equal(boardFromHistory.runs, 20);
    assert.equal(boardFromHistory.wickets, 1);
    assert.equal(boardFromHistory.legalBalls, 7);
    assert.equal(boardFromHistory.overs, '1.1');
    assert.equal(boardFromHistory.runRate, '17.14');

    // Verify GET /api/matches returns exact same scoreboard computed from persisted history
    const matchesRes = await getJson('/api/matches');
    assert.equal(matchesRes.status, 200);
    const found = matchesRes.data.matches.find((m) => m.id === MATCH_SCORE);
    assert.ok(found, 'Expected test match in GET /api/matches');
    assert.equal(found.lastSeq, 9);
    assert.deepEqual(found.scoreboard, boardFromHistory);
  });

  it('8. separates innings calculations accurately', async () => {
    await prisma.ball.createMany({
      data: [
        {
          matchId: MATCH_INN,
          seq: 1,
          innings: 1,
          over: 0,
          ball: 1,
          runs: 6,
          extras: 0,
          wickets: 0,
          isLegal: true,
        },
        {
          matchId: MATCH_INN,
          seq: 2,
          innings: 1,
          over: 0,
          ball: 2,
          runs: 0,
          extras: 1,
          wickets: 0,
          isLegal: false,
        },
        {
          matchId: MATCH_INN,
          seq: 3,
          innings: 2,
          over: 0,
          ball: 1,
          runs: 4,
          extras: 0,
          wickets: 1,
          isLegal: true,
        },
      ],
    });

    const matchesRes = await getJson('/api/matches');
    const found = matchesRes.data.matches.find((m) => m.id === MATCH_INN);
    assert.ok(found);
    assert.equal(found.scoreboard.innings.length, 2);

    const inn1 = found.scoreboard.innings[0];
    assert.equal(inn1.innings, 1);
    assert.equal(inn1.runs, 7);
    assert.equal(inn1.battingRuns, 6);
    assert.equal(inn1.extras, 1);
    assert.equal(inn1.wickets, 0);
    assert.equal(inn1.legalBalls, 1);
    assert.equal(inn1.overs, '0.1');
    assert.equal(inn1.runRate, '42.00');

    const inn2 = found.scoreboard.innings[1];
    assert.equal(inn2.innings, 2);
    assert.equal(inn2.runs, 4);
    assert.equal(inn2.extras, 0);
    assert.equal(inn2.wickets, 1);
    assert.equal(inn2.legalBalls, 1);
    assert.equal(inn2.overs, '0.1');
    assert.equal(inn2.runRate, '24.00');
  });

  it('10. simulator interval meets 3s requirement and slow AI commentary does not delay ball WS delivery', async () => {
    assert.equal(DEMO_MATCH_ID, 'demo');
    assert.ok(
      SIMULATOR_INTERVAL_MS <= 3000,
      `Expected simulator interval <= 3000ms, got ${SIMULATOR_INTERVAL_MS}ms`
    );

    // Zero legal balls -> run rate must be 0.00 (no NaN/Infinity)
    const emptyBoard = computeScoreboard([]);
    assert.equal(emptyBoard.runRate, '0.00');
    assert.equal(emptyBoard.overs, '0.0');

    // Failed simulation on missing match throws cleanly
    await assert.rejects(() => simulateNextBall(`missing-${runId}`), /Match not found/);

    // Verify slow AI commentary (600ms delay) does not block WS ball broadcast
    const { ws, messages } = await connectWs(MATCH_WS);
    try {
      const ball = await simulateNextBall(MATCH_WS, {
        runs: 2,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });

      const ballMsg = await waitForMessage(
        messages,
        (m) => m.type === 'ball' && m.id === ball.id,
        1500
      );
      assert.ok(ballMsg, 'Expected WS ball message immediately');
      assert.equal(ballMsg.seq, 1);
      assert.equal(ballMsg.runs, 2);

      // Commentary arrives asynchronously later
      const commRow = await prisma.aICommentary.findUnique({ where: { ballId: ball.id } });
      assert.equal(commRow, null, 'Slow AI commentary must not block ball commit/broadcast');
    } finally {
      ws.close();
    }
  });
});
