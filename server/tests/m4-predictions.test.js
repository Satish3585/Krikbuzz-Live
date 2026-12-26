import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import { signToken } from '../src/middleware/auth.js';
import predictionRoutes, {
  resolveDemoCycleWindow,
  scoreOverPredictions,
} from '../src/routes/predictions.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';
import { simulateNextBall } from '../src/services/ballSimulator.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_ID = `m4-test-${runId}`;
const CONCURRENT_MATCH_ID = `m4-conc-${runId}`;

let server;
let baseUrl;
let wsBaseUrl;
let users = {};
let tokens = {};

async function postJson(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function getJson(path) {
  const res = await fetch(`${baseUrl}${path}`);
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
    await new Promise((r) => setTimeout(r, 50));
  }
  return null;
}

describe('M4 Predictions & Leaderboard', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  before(async () => {
    delete process.env.GEMINI_API_KEY;
    const app = express();
    app.use(express.json());
    app.use('/api/matches', predictionRoutes);

    server = http.createServer(app);
    attachWebSocketServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    // Create isolated test matches
    await prisma.match.create({
      data: { id: MATCH_ID, title: `M4 Test Match ${runId}`, status: 'LIVE' },
    });
    await prisma.match.create({
      data: { id: CONCURRENT_MATCH_ID, title: `M4 Concurrency Match ${runId}`, status: 'LIVE' },
    });

    // Create isolated test users
    for (const [key, name, role] of [
      ['alice', 'Alice', 'FAN'],
      ['bob', 'Bob', 'FAN'],
      ['carol', 'Carol', 'FAN'],
      ['dave', 'Dave', 'FAN'],
      ['admin', 'AdminUser', 'ADMIN'],
    ]) {
      const user = await prisma.user.create({
        data: {
          name: `${name}-${runId}`,
          email: `${key}-${runId}@test.local`,
          passwordHash: 'test-hash-not-used',
          role,
        },
      });
      users[key] = user;
      tokens[key] = signToken(user);
    }
  });

  after(async () => {
    if (originalGeminiKey !== undefined) process.env.GEMINI_API_KEY = originalGeminiKey;
    // Clean up ONLY our isolated test records (never touch demo or existing data)
    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_ID, CONCURRENT_MATCH_ID] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: Object.values(users).map((u) => u.id) } },
    });

    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('1. accepts a valid prediction and ignores spoofed userId/role in body', async () => {
    const res = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      {
        innings: 1,
        over: 0,
        bucket: '0-5',
        userId: users.bob.id,
        role: 'ADMIN',
      },
      tokens.alice
    );

    assert.equal(res.status, 201);
    assert.ok(res.data.prediction);
    assert.equal(res.data.prediction.userId, users.alice.id);
    assert.equal(res.data.prediction.matchId, MATCH_ID);
    assert.equal(res.data.prediction.innings, 1);
    assert.equal(res.data.prediction.over, 0);
    assert.equal(res.data.prediction.bucket, '0-5');
    assert.equal(res.data.prediction.points, null);
  });

  it('2. rejects invalid bucket, innings, and over values with 400', async () => {
    const badBucket = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 1, bucket: '100+' },
      tokens.alice
    );
    assert.equal(badBucket.status, 400);

    const badInnings = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 3, over: 1, bucket: '6-10' },
      tokens.alice
    );
    assert.equal(badInnings.status, 400);

    const badOverNeg = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: -1, bucket: '6-10' },
      tokens.alice
    );
    assert.equal(badOverNeg.status, 400);

    const badOverHigh = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 20, bucket: '6-10' },
      tokens.alice
    );
    assert.equal(badOverHigh.status, 400);
  });

  it('3. rejects duplicate prediction for same user, match, innings, and over with 409', async () => {
    const dup = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '6-10' },
      tokens.alice
    );
    assert.equal(dup.status, 409);
  });

  it('4. rejects unauthenticated submission with 401', async () => {
    const noAuth = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '6-10' }
    );
    assert.equal(noAuth.status, 401);

    const badAuth = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '6-10' },
      'invalid.jwt.token'
    );
    assert.equal(badAuth.status, 401);
  });

  it('returns 404 when predicting on a non-existent match', async () => {
    const res = await postJson(
      `/api/matches/does-not-exist-${runId}/predictions`,
      { innings: 1, over: 0, bucket: '0-5' },
      tokens.alice
    );
    assert.equal(res.status, 404);
  });

  it('allows ADMIN predictions before over starts', async () => {
    const res = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '6-10' },
      tokens.admin
    );
    assert.equal(res.status, 201);
    assert.equal(res.data.prediction.userId, users.admin.id);
  });

  it('5, 6, 7, 8, 9, 10: locking, no premature scoring, extras, exact/adjacent/incorrect scoring, and WS leaderboard_update', async () => {
    // Submit remaining predictions for over 0 before it starts:
    // Alice already predicted '0-5' (will be exact if 0..5, incorrect if 11+)
    // Bob predicts '6-10' (adjacent to '0-5' and '11+')
    // Carol predicts '11+' (exact when extras push total >= 11)
    // Dave predicts '0-5' (incorrect when total >= 11)
    const bobRes = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '6-10' },
      tokens.bob
    );
    assert.equal(bobRes.status, 201);

    const carolRes = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '11+' },
      tokens.carol
    );
    assert.equal(carolRes.status, 201);

    const daveRes = await postJson(
      `/api/matches/${MATCH_ID}/predictions`,
      { innings: 1, over: 0, bucket: '0-5' },
      tokens.dave
    );
    assert.equal(daveRes.status, 201);

    // Connect WebSocket client to capture leaderboard_update broadcast
    const { ws, messages } = await connectWs(MATCH_ID);
    try {
      // Simulate 1st legal ball of over 0 (runs: 1)
      await simulateNextBall(MATCH_ID, { runs: 1, extras: 0, wickets: 0, isLegal: true });

      // 5. Prediction after over starts must be rejected with 409
      const afterStart = await postJson(
        `/api/matches/${MATCH_ID}/predictions`,
        { innings: 1, over: 0, bucket: '0-5' },
        tokens.alice
      );
      assert.equal(afterStart.status, 409);

      // Simulate 4 more legal balls (total 5 legal balls, 5 bat runs)
      for (let i = 0; i < 4; i++) {
        await simulateNextBall(MATCH_ID, { runs: 1, extras: 0, wickets: 0, isLegal: true });
      }

      // 9. Add illegal deliveries with extras! (2 wides with 4 extras each = 8 extras; bat runs = 5, total = 13 -> '11+')
      await simulateNextBall(MATCH_ID, { runs: 0, extras: 4, wickets: 0, isLegal: false });
      await simulateNextBall(MATCH_ID, { runs: 0, extras: 4, wickets: 0, isLegal: false });

      // 10. Even though 7 total deliveries exist, only 5 are legal -> MUST NOT score prematurely!
      const premature = await scoreOverPredictions(MATCH_ID, 1, 0);
      assert.equal(premature.skipped, true);

      const stillPending = await prisma.prediction.findMany({
        where: { matchId: MATCH_ID, innings: 1, over: 0 },
      });
      assert.ok(stillPending.every((p) => p.points === null));

      // Now bowl the 6th legal ball (0 runs -> total = 5 bat + 8 extras = 13 -> bucket '11+')
      await simulateNextBall(MATCH_ID, { runs: 0, extras: 0, wickets: 0, isLegal: true });

      // Verify exact/adjacent/incorrect scoring including extras:
      // Actual bucket: '11+' (13 runs)
      // Carol ('11+') => 10 pts (exact)
      // Bob ('6-10') => 3 pts (adjacent)
      // Admin ('6-10') => 3 pts (adjacent)
      // Alice ('0-5') => 0 pts (incorrect)
      // Dave ('0-5') => 0 pts (incorrect)
      const scored = await prisma.prediction.findMany({
        where: { matchId: MATCH_ID, innings: 1, over: 0 },
      });
      const byUser = new Map(scored.map((p) => [p.userId, p.points]));

      assert.equal(byUser.get(users.carol.id), 10);
      assert.equal(byUser.get(users.bob.id), 3);
      assert.equal(byUser.get(users.admin.id), 3);
      assert.equal(byUser.get(users.alice.id), 0);
      assert.equal(byUser.get(users.dave.id), 0);

      // Verify WS broadcast received leaderboard_update
      const wsEvent = await waitForMessage(
        messages,
        (m) => m.type === 'leaderboard_update' && m.over === 0 && m.innings === 1
      );
      assert.ok(wsEvent, 'Expected leaderboard_update WebSocket event');
      assert.equal(wsEvent.actualBucket, '11+');
      assert.equal(wsEvent.overRuns, 13);
      assert.ok(Array.isArray(wsEvent.leaderboard));

      // Idempotency: calling scoreOverPredictions again must score 0 rows
      const secondRun = await scoreOverPredictions(MATCH_ID, 1, 0);
      assert.equal(secondRun.scored, 0);
    } finally {
      ws.close();
    }
  });

  it('11. leaderboard returns name, points, correctPredictions, totalPredictions, descending order, and consistent ties', async () => {
    const res = await getJson(`/api/matches/${MATCH_ID}/leaderboard`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.leaderboard));
    assert.equal(res.data.leaderboard.length, 5);

    const rows = res.data.leaderboard;
    // Rank 1: Carol (10 pts, 1 correct, 1 total)
    assert.equal(rows[0].userId, users.carol.id);
    assert.equal(rows[0].name, users.carol.name);
    assert.equal(rows[0].rank, 1);
    assert.equal(rows[0].points, 10);
    assert.equal(rows[0].correctPredictions, 1);
    assert.equal(rows[0].totalPredictions, 1);

    // Tied Rank 2: Admin & Bob (3 pts each, 0 correct, 1 total)
    assert.equal(rows[1].rank, 2);
    assert.equal(rows[1].points, 3);
    assert.equal(rows[2].rank, 2);
    assert.equal(rows[2].points, 3);

    // Tied Rank 4 (competition ranking skips 3!): Alice & Dave (0 pts each)
    assert.equal(rows[3].rank, 4);
    assert.equal(rows[3].points, 0);
    assert.equal(rows[4].rank, 4);
    assert.equal(rows[4].points, 0);
  });

  it('12. handles concurrent prediction vs first-ball commit safely', async () => {
    // Run 3 rounds on overs 0, 1, 2 of CONCURRENT_MATCH_ID
    for (let targetOver = 0; targetOver < 3; targetOver++) {
      // Advance match to the end of the previous over if needed
      if (targetOver > 0) {
        for (let b = 0; b < 5; b++) {
          await simulateNextBall(CONCURRENT_MATCH_ID, {
            runs: 1,
            extras: 0,
            wickets: 0,
            isLegal: true,
          });
        }
      }

      // Fire prediction submission and first ball of targetOver simultaneously!
      const [predRes, ballRes] = await Promise.allSettled([
        postJson(
          `/api/matches/${CONCURRENT_MATCH_ID}/predictions`,
          { innings: 1, over: targetOver, bucket: '6-10' },
          tokens.alice
        ),
        simulateNextBall(CONCURRENT_MATCH_ID, {
          runs: 1,
          extras: 0,
          wickets: 0,
          isLegal: true,
        }),
      ]);

      assert.equal(ballRes.status, 'fulfilled');
      assert.equal(predRes.status, 'fulfilled');
      assert.ok(
        [201, 409].includes(predRes.value.status),
        `Expected 201 or 409, got ${predRes.value.status}`
      );

      // Verify invariant: if the request returned 201, there is exactly one persisted row
      const persisted = await prisma.prediction.findUnique({
        where: {
          userId_matchId_innings_over: {
            userId: users.alice.id,
            matchId: CONCURRENT_MATCH_ID,
            innings: 1,
            over: targetOver,
          },
        },
      });
      if (predRes.value.status === 201) {
        assert.ok(persisted, 'Expected prediction to be persisted when status is 201');
      } else {
        assert.equal(persisted, null, 'Expected no prediction when rejected with 409');
      }
    }

    // Now that over 2 has already started, a late prediction MUST always be 409
    const lateRes = await postJson(
      `/api/matches/${CONCURRENT_MATCH_ID}/predictions`,
      { innings: 1, over: 2, bucket: '0-5' },
      tokens.bob
    );
    assert.equal(lateRes.status, 409);
  });

  it('GET /api/matches/demo/leaderboard returns HTTP 200 (never 500)', async () => {
    const res = await getJson('/api/matches/demo/leaderboard');
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(res.data.leaderboard));
  });

  it('resolveDemoCycleWindow projects continuous demo innings into isolated T20 cycles without touching non-demo matches', () => {
    assert.equal(resolveDemoCycleWindow('demo', 0), null);
    assert.equal(resolveDemoCycleWindow('demo', 1), null);
    assert.equal(resolveDemoCycleWindow('demo', 2), null);
    assert.deepEqual(resolveDemoCycleWindow('demo', 33), {
      cycleStartInn: 33,
      cycleEndInn: 34,
      demoCycle: 17,
    });
    assert.deepEqual(resolveDemoCycleWindow('demo', 34), {
      cycleStartInn: 33,
      cycleEndInn: 34,
      demoCycle: 17,
    });
    assert.deepEqual(resolveDemoCycleWindow('demo', 35), {
      cycleStartInn: 35,
      cycleEndInn: 36,
      demoCycle: 18,
    });
    assert.equal(resolveDemoCycleWindow('demo-live-2', 33), null);
  });
});
