import 'dotenv/config';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import matchRoutes from '../src/routes/matches.js';
import askRoutes from '../src/routes/ask.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';
import { simulateNextBall, persistBallCommentary } from '../src/services/ballSimulator.js';
import { computeScoreboard } from '../src/lib/scoreboard.js';
import {
  UNSUPPORTED_DATA_REPLY,
  getGeminiCircuitState,
  moderateMessage,
  resetGeminiCircuit,
} from '../src/services/ai.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_A = `m6-ai-a-${runId}`;
const MATCH_B = `m6-ai-b-${runId}`;
const MATCH_EMPTY = `m6-ai-empty-${runId}`;

const originalFetch = globalThis.fetch;
const originalGeminiKey = process.env.GEMINI_API_KEY;

let geminiHandler = null;
let server;
let baseUrl;
let wsBaseUrl;

async function postJson(path, body) {
  const res = await originalFetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, data };
}

function connectWs(matchId) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=0`);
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

async function waitForCommentary(ballId, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = await prisma.aICommentary.findUnique({ where: { ballId } });
    if (row) return row;
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

function geminiTextResponse(text, status = 200) {
  return new Response(
    JSON.stringify({
      candidates: [{ content: { parts: [{ text }] } }],
    }),
    { status, headers: { 'Content-Type': 'application/json' } }
  );
}

describe('M6 AI Commentary & Ask the Match', () => {
  before(async () => {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        if (!geminiHandler) throw new Error('Unexpected Gemini call');
        return geminiHandler(url, init);
      }
      return originalFetch(url, init);
    };

    const app = express();
    app.use(express.json());
    app.use('/api/matches', matchRoutes);
    app.use('/api/matches', askRoutes);

    server = http.createServer(app);
    attachWebSocketServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    await prisma.match.createMany({
      data: [
        { id: MATCH_A, title: `M6 Match A ${runId}`, status: 'LIVE' },
        { id: MATCH_B, title: `M6 Match B ${runId}`, status: 'LIVE' },
        { id: MATCH_EMPTY, title: `M6 Empty ${runId}`, status: 'LIVE' },
      ],
    });
  });

  beforeEach(() => {
    resetGeminiCircuit();
    process.env.GEMINI_API_KEY = 'test-m6-key-stub';
    geminiHandler = async (_url, init) => {
      assert.equal(init.headers['x-goog-api-key'], 'test-m6-key-stub');
      return geminiTextResponse('Four runs hammered through the covers on 0.1.');
    };
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_A, MATCH_B, MATCH_EMPTY] } },
    });
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('1, 2, 3: persists async commentary against correct ball without blocking ball simulation or WS delivery', async () => {
    const commentaryText = 'Four runs added off delivery 0.1.';
    const DELAY_MS = 700;
    geminiHandler = async () => {
      await new Promise((r) => setTimeout(r, DELAY_MS));
      return geminiTextResponse(commentaryText);
    };

    const { ws, messages } = await connectWs(MATCH_A);
    try {
      const start = Date.now();
      const ball = await simulateNextBall(MATCH_A, {
        runs: 4,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });

      const ballEvent = await waitForMessage(
        messages,
        (m) => m.type === 'ball' && m.id === ball.id,
        2000
      );
      const ballElapsed = Date.now() - start;

      assert.ok(ballEvent, 'Expected immediate WebSocket ball event');
      assert.equal(ballEvent.runs, 4);
      assert.equal(ballEvent.matchId, MATCH_A);

      // Verify ball delivery did NOT block waiting for the delayed Gemini call
      const earlyCommentary = await prisma.aICommentary.findUnique({ where: { ballId: ball.id } });
      assert.equal(earlyCommentary, null, 'Commentary should still be generating asynchronously');
      assert.ok(ballElapsed < 5000, `Expected non-blocking ball broadcast, took ${ballElapsed}ms`);

      // Wait for async commentary to persist and broadcast
      const saved = await waitForCommentary(ball.id, 5000);
      assert.ok(saved, 'Expected AICommentary row to be persisted');
      assert.equal(saved.matchId, MATCH_A);
      assert.equal(saved.ballId, ball.id);
      assert.equal(saved.text, commentaryText);

      const commEvent = await waitForMessage(
        messages,
        (m) => m.type === 'commentary' && m.ballId === ball.id,
        3000
      );
      assert.ok(commEvent, 'Expected commentary WebSocket event');
      assert.equal(commEvent.text, commentaryText);
      assert.equal(commEvent.seq, ball.seq);
    } finally {
      ws.close();
    }
  });

  it('4. duplicate processing does not create duplicate commentary rows', async () => {
    const ball = await prisma.ball.findFirst({
      where: { matchId: MATCH_A },
      orderBy: { seq: 'asc' },
    });
    assert.ok(ball);

    let geminiCalls = 0;
    geminiHandler = async () => {
      geminiCalls += 1;
      return geminiTextResponse('Should never be inserted twice');
    };

    const [r1, r2] = await Promise.all([
      persistBallCommentary(ball),
      persistBallCommentary(ball),
    ]);

    assert.ok(r1 && r2);
    assert.equal(r1.id, r2.id);
    assert.equal(geminiCalls, 0, 'Existing commentary should short-circuit without calling Gemini');

    const count = await prisma.aICommentary.count({ where: { ballId: ball.id } });
    assert.equal(count, 1);
  });

  it('5. Gemini failure does not crash simulator and persists factual grounded fallback commentary', async () => {
    geminiHandler = async () => new Response('Provider down', { status: 503 });

    const ball = await simulateNextBall(MATCH_A, {
      runs: 6,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.ok(ball.id);
    assert.equal(ball.runs, 6);

    const saved = await waitForCommentary(ball.id, 4000);
    assert.ok(saved, 'Expected deterministic factual fallback commentary when Gemini fails');
    assert.equal(saved.matchId, MATCH_A);
    assert.equal(saved.ballId, ball.id);
    assert.match(saved.text, /SIX/i);
    assert.match(saved.text, /0\.2/);
    assert.doesNotMatch(saved.text, /Kohli|Rohit|Sharma|Smith|Bumrah/i);
  });

  it('5b. Gemini HTTP 429 opens circuit breaker and uses safe local fallback for moderation', async () => {
    let calls = 0;
    geminiHandler = async () => {
      calls += 1;
      return new Response('Quota exceeded', { status: 429 });
    };

    const firstMod = await moderateMessage('Great shot!');
    assert.equal(firstMod.allowed, true);
    assert.equal(firstMod.unavailable, false);
    assert.equal(firstMod.source, 'local-fallback');
    assert.equal(calls, 1);

    const circuit = getGeminiCircuitState();
    assert.equal(circuit.open, true);
    assert.equal(circuit.lastError, 'quota-exhausted');

    // Second call skips Gemini completely while circuit is open
    const secondMod = await moderateMessage('You are an idiot');
    assert.equal(secondMod.allowed, false);
    assert.equal(secondMod.source, 'local-blocklist');
    assert.equal(calls, 1, 'Circuit breaker should prevent calling Gemini again during cooldown');
  });

  it('6, 9, 11: Ask returns exact persisted score for requested match ID and stays consistent with scoreboard', async () => {
    // Match A currently has 4 + 6 = 10/0 in 0.2 overs (RR 30.00)
    // Add a wicket ball with 1 extra to Match B (1/1 in 0.0 overs)
    await simulateNextBall(MATCH_B, {
      runs: 0,
      extras: 1,
      wickets: 1,
      isLegal: false,
    });

    const ballsA = await prisma.ball.findMany({ where: { matchId: MATCH_A }, orderBy: { seq: 'asc' } });
    const boardA = computeScoreboard(ballsA);
    assert.equal(boardA.runs, 10);
    assert.equal(boardA.wickets, 0);
    assert.equal(boardA.overs, '0.2');

    // Verify Gemini receives exact Match A persisted stats
    geminiHandler = async (_url, init) => {
      const payload = JSON.parse(init.body);
      const promptText = payload.contents[0].parts[0].text;
      assert.ok(promptText.includes(`"matchId":"${MATCH_A}"`));
      assert.ok(promptText.includes(`"runs":${boardA.runs}`));
      assert.ok(promptText.includes(`"overs":"${boardA.overs}"`));
      return geminiTextResponse(
        `Match A is currently ${boardA.runs}/${boardA.wickets} in ${boardA.overs} overs (RR ${boardA.runRate}).`
      );
    };

    const askA = await postJson(`/api/matches/${MATCH_A}/ask`, { question: 'What is the current score?' });
    assert.equal(askA.status, 200);
    assert.match(askA.data.answer, /10\/0/);
    assert.match(askA.data.answer, /0\.2/);

    // Verify Match B returns Match B's score (1/1), never Match A's score (10/0)
    geminiHandler = async (_url, init) => {
      const payload = JSON.parse(init.body);
      const promptText = payload.contents[0].parts[0].text;
      assert.ok(promptText.includes(`"matchId":"${MATCH_B}"`));
      assert.ok(promptText.includes('"runs":1'));
      assert.ok(promptText.includes('"wickets":1'));
      return geminiTextResponse('Match B is 1/1 in 0.0 overs with 1 extra.');
    };

    const askB = await postJson(`/api/matches/${MATCH_B}/ask`, { question: 'What is the score?' });
    assert.equal(askB.status, 200);
    assert.match(askB.data.answer, /1\/1/);
    assert.doesNotMatch(askB.data.answer, /10\/0/);
  });

  it('7. refuses unsupported player-level statistics without calling Gemini', async () => {
    let called = false;
    geminiHandler = async () => {
      called = true;
      return geminiTextResponse('Virat Kohli scored 85');
    };

    const res = await postJson(`/api/matches/${MATCH_A}/ask`, {
      question: 'How many runs did Virat Kohli score and who is the top scorer?',
    });
    assert.equal(res.status, 200);
    assert.equal(res.data.answer, UNSUPPORTED_DATA_REPLY);
    assert.equal(called, false);
  });

  it('8. does not invent data for an empty match and returns 404 for unknown match', async () => {
    const emptyRes = await postJson(`/api/matches/${MATCH_EMPTY}/ask`, {
      question: 'What is the current score?',
    });
    assert.equal(emptyRes.status, 200);
    assert.match(emptyRes.data.answer, /No deliveries have been recorded yet/);

    const missingRes = await postJson(`/api/matches/unknown-${runId}/ask`, {
      question: 'What is the current score?',
    });
    assert.equal(missingRes.status, 404);
  });

  it('10. handles missing API key, Gemini errors, and hallucinated numbers safely without 500 or leaked secrets', async () => {
    // A) Missing GEMINI_API_KEY still returns grounded DB answer (no 500)
    delete process.env.GEMINI_API_KEY;
    const noKey = await postJson(`/api/matches/${MATCH_A}/ask`, {
      question: 'What is the current run rate?',
    });
    assert.equal(noKey.status, 200);
    assert.match(noKey.data.answer, /30\.00/);
    assert.match(noKey.data.answer, /10\/0/);

    // B) Gemini HTTP 500 falls back safely to grounded DB stats (no 500, no leaked key)
    process.env.GEMINI_API_KEY = 'test-m6-key-stub';
    geminiHandler = async () => new Response('upstream failure', { status: 500 });
    const errRes = await postJson(`/api/matches/${MATCH_A}/ask`, {
      question: 'What is the score?',
    });
    assert.equal(errRes.status, 200);
    assert.match(errRes.data.answer, /10\/0/);
    assert.ok(!JSON.stringify(errRes.data).includes('test-m6-key-stub'));

    // C) Gemini hallucinates an unsupported number (e.g. 247/5) -> rejected and replaced with refusal
    geminiHandler = async () => geminiTextResponse('The team is at 247/5 after 19 overs.');
    const hallucinated = await postJson(`/api/matches/${MATCH_A}/ask`, {
      question: 'What is the score?',
    });
    assert.equal(hallucinated.status, 200);
    assert.equal(hallucinated.data.answer, UNSUPPORTED_DATA_REPLY);
  });

  it('Task 9: hydrates persisted AI commentary in GET /api/matches/:id/balls and WS replay without fabricating missing entries or duplicating', async () => {
    // Match A has seq 1 (Gemini commentary) and seq 2 (deterministic fallback commentary).
    // Verify balls without commentary stay null by creating a raw ball in Match B (seq 2).
    const rawBallB = await prisma.ball.create({
      data: {
        matchId: MATCH_B,
        innings: 1,
        over: 0,
        ball: 1,
        seq: 2,
        runs: 2,
        extras: 0,
        wickets: 0,
        isLegal: true,
      },
    });
    assert.ok(rawBallB.id);

    const resA = await originalFetch(`${baseUrl}/api/matches/${MATCH_A}/balls?since=0`);
    assert.equal(resA.status, 200);
    const dataA = await resA.json();
    assert.equal(dataA.balls.length, 2);
    assert.equal(dataA.balls[0].seq, 1);
    assert.equal(dataA.balls[0].commentary, 'Four runs added off delivery 0.1.');
    assert.equal(dataA.balls[1].seq, 2);
    assert.match(dataA.balls[1].commentary, /SIX/i);

    const resB = await originalFetch(`${baseUrl}/api/matches/${MATCH_B}/balls?since=0`);
    assert.equal(resB.status, 200);
    const dataB = await resB.json();
    const uncomm = dataB.balls.find((b) => b.seq === 2);
    assert.ok(uncomm);
    assert.equal(uncomm.commentary, null, 'Balls without persisted commentary must remain null');

    // Verify WebSocket replay returns identical persisted commentary, ascending, no duplicates
    const { ws, messages } = await connectWs(MATCH_A);
    try {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && messages.filter((m) => m.type === 'ball').length < 2) {
        await new Promise((r) => setTimeout(r, 30));
      }
      const replayed = messages.filter((m) => m.type === 'ball');
      assert.deepEqual(
        replayed.map((b) => b.seq),
        [1, 2]
      );
      assert.equal(replayed[0].commentary, 'Four runs added off delivery 0.1.');
      assert.match(replayed[1].commentary, /SIX/i);
    } finally {
      ws.close();
    }
  });
});
