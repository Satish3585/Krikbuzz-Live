import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

import prisma from '../src/lib/prisma.js';
import { signToken } from '../src/middleware/auth.js';
import matchRoutes from '../src/routes/matches.js';
import predictionRoutes from '../src/routes/predictions.js';
import { MAX_LEGAL_BALLS_PER_INNINGS, simulateNextBall } from '../src/services/ballSimulator.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_ALL_OUT = `m8-allout-${runId}`;
const MATCH_CHASE = `m8-chase-${runId}`;
const MATCH_120 = `m8-120-${runId}`;

let server;
let baseUrl;
let fanUser;
let fanToken;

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

describe('M8 Backend Innings & Match Completion Rules', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  before(async () => {
    delete process.env.GEMINI_API_KEY;
    const app = express();
    app.use(express.json());
    app.use('/api/matches', matchRoutes);
    app.use('/api/matches', predictionRoutes);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    await prisma.match.createMany({
      data: [
        { id: MATCH_ALL_OUT, title: `M8 All Out ${runId}`, status: 'LIVE' },
        { id: MATCH_CHASE, title: `M8 Chase ${runId}`, status: 'LIVE' },
        { id: MATCH_120, title: `M8 120 Balls ${runId}`, status: 'LIVE' },
      ],
    });

    fanUser = await prisma.user.create({
      data: {
        name: `M8-Fan-${runId}`,
        email: `m8-fan-${runId}@test.local`,
        passwordHash: 'not-used',
        role: 'FAN',
      },
    });
    fanToken = signToken(fanUser);
  });

  after(async () => {
    if (originalGeminiKey !== undefined) process.env.GEMINI_API_KEY = originalGeminiKey;
    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_ALL_OUT, MATCH_CHASE, MATCH_120] } },
    });
    if (fanUser) {
      await prisma.user.delete({ where: { id: fanUser.id } });
    }
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('all-out in Innings 1 transitions to Innings 2 (stays LIVE), blocks Innings 1 predictions, then all-out in Innings 2 completes match', async () => {
    // Seed 9 wickets in Innings 1 (runs: 5 total, legalBalls: 9)
    await prisma.ball.createMany({
      data: Array.from({ length: 9 }, (_, i) => ({
        matchId: MATCH_ALL_OUT,
        seq: i + 1,
        innings: 1,
        over: Math.floor(i / 6),
        ball: (i % 6) + 1,
        runs: i === 0 ? 5 : 0,
        extras: 0,
        wickets: 1,
        isLegal: true,
      })),
    });

    // 10th wicket ends Innings 1 (match must remain LIVE)
    const w10Inn1 = await simulateNextBall(MATCH_ALL_OUT, {
      runs: 0,
      extras: 0,
      wickets: 1,
      isLegal: true,
    });
    assert.equal(w10Inn1.innings, 1);
    assert.equal(w10Inn1.wickets, 1);

    const afterInn1AllOut = await prisma.match.findUnique({ where: { id: MATCH_ALL_OUT } });
    assert.equal(afterInn1AllOut.status, 'LIVE');

    // Prediction for completed Innings 1 (even a future over like over 10) must return 409
    const predInn1 = await postJson(
      `/api/matches/${MATCH_ALL_OUT}/predictions`,
      { innings: 1, over: 10, bucket: '0-5' },
      fanToken
    );
    assert.equal(predInn1.status, 409);

    // Next ball must transition cleanly to Innings 2, over 0, ball 1 (preserving Innings 1 balls)
    const firstInn2 = await simulateNextBall(MATCH_ALL_OUT, {
      runs: 0,
      extras: 0,
      wickets: 1,
      isLegal: true,
    });
    assert.equal(firstInn2.innings, 2);
    assert.equal(firstInn2.over, 0);
    assert.equal(firstInn2.ball, 1);
    assert.equal(firstInn2.seq, 11);

    const inn1Count = await prisma.ball.count({
      where: { matchId: MATCH_ALL_OUT, innings: 1 },
    });
    assert.equal(inn1Count, 10);

    // Seed 8 more wickets in Innings 2 (total 9 wickets in Innings 2, 0 runs)
    await prisma.ball.createMany({
      data: Array.from({ length: 8 }, (_, i) => ({
        matchId: MATCH_ALL_OUT,
        seq: 12 + i,
        innings: 2,
        over: Math.floor((i + 1) / 6),
        ball: ((i + 1) % 6) + 1,
        runs: 0,
        extras: 0,
        wickets: 1,
        isLegal: true,
      })),
    });

    // 10th wicket in Innings 2 must IMMEDIATELY persist Match.status = COMPLETED
    const w10Inn2 = await simulateNextBall(MATCH_ALL_OUT, {
      runs: 0,
      extras: 0,
      wickets: 1,
      isLegal: true,
    });
    assert.equal(w10Inn2.innings, 2);

    const completedMatch = await prisma.match.findUnique({ where: { id: MATCH_ALL_OUT } });
    assert.equal(completedMatch.status, 'COMPLETED');

    // No additional balls allowed after completion
    await assert.rejects(() => simulateNextBall(MATCH_ALL_OUT), (err) => err.status === 409);

    // Predictions rejected with 409 after match completion
    const predAfterComplete = await postJson(
      `/api/matches/${MATCH_ALL_OUT}/predictions`,
      { innings: 2, over: 15, bucket: '0-5' },
      fanToken
    );
    assert.equal(predAfterComplete.status, 409);
  });

  it('successful chase in Innings 2 before 120 balls marks match COMPLETED immediately and rejects further balls & predictions', async () => {
    // Innings 1 completed with 10 wickets and 8 runs
    await prisma.ball.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        matchId: MATCH_CHASE,
        seq: i + 1,
        innings: 1,
        over: Math.floor(i / 6),
        ball: (i % 6) + 1,
        runs: i === 0 ? 4 : i === 1 ? 4 : 0,
        extras: 0,
        wickets: 1,
        isLegal: true,
      })),
    });

    // Innings 2: 4 runs -> still chasing (match LIVE)
    const chase1 = await simulateNextBall(MATCH_CHASE, {
      runs: 4,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.equal(chase1.innings, 2);
    assert.equal((await prisma.match.findUnique({ where: { id: MATCH_CHASE } })).status, 'LIVE');

    // Innings 2: 6 runs -> total 10 > 8 -> CHASE WON immediately!
    const chaseWin = await simulateNextBall(MATCH_CHASE, {
      runs: 6,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.equal(chaseWin.innings, 2);
    assert.equal(
      (await prisma.match.findUnique({ where: { id: MATCH_CHASE } })).status,
      'COMPLETED'
    );

    const ballCount = await prisma.ball.count({ where: { matchId: MATCH_CHASE } });
    assert.equal(ballCount, 12);

    await assert.rejects(() => simulateNextBall(MATCH_CHASE), (err) => err.status === 409);

    const predRes = await postJson(
      `/api/matches/${MATCH_CHASE}/predictions`,
      { innings: 2, over: 5, bucket: '6-10' },
      fanToken
    );
    assert.equal(predRes.status, 409);
  });

  it('120 legal balls in Innings 1 transitions to Innings 2, and 120 legal balls in Innings 2 without chasing marks match COMPLETED', async () => {
    // Seed 120 legal balls in Innings 1 (120 runs)
    await prisma.ball.createMany({
      data: Array.from({ length: MAX_LEGAL_BALLS_PER_INNINGS }, (_, i) => ({
        matchId: MATCH_120,
        seq: i + 1,
        innings: 1,
        over: Math.floor(i / 6),
        ball: (i % 6) + 1,
        runs: 1,
        extras: 0,
        wickets: 0,
        isLegal: true,
      })),
    });

    // Prediction for completed Innings 1 (120 balls) must return 409
    const predInn1Done = await postJson(
      `/api/matches/${MATCH_120}/predictions`,
      { innings: 1, over: 19, bucket: '6-10' },
      fanToken
    );
    assert.equal(predInn1Done.status, 409);

    // Next ball transitions cleanly to Innings 2, over 0, ball 1
    const inn2First = await simulateNextBall(MATCH_120, {
      runs: 0,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.equal(inn2First.innings, 2);
    assert.equal(inn2First.over, 0);
    assert.equal(inn2First.ball, 1);

    // Seed 118 more legal balls in Innings 2 (total 119 legal balls, 0 runs)
    await prisma.ball.createMany({
      data: Array.from({ length: MAX_LEGAL_BALLS_PER_INNINGS - 2 }, (_, i) => {
        const idx = i + 1;
        return {
          matchId: MATCH_120,
          seq: 121 + idx,
          innings: 2,
          over: Math.floor(idx / 6),
          ball: (idx % 6) + 1,
          runs: 0,
          extras: 0,
          wickets: 0,
          isLegal: true,
        };
      }),
    });

    // 120th legal ball in Innings 2 (without reaching target 121) -> COMPLETED immediately!
    const lastBall = await simulateNextBall(MATCH_120, {
      runs: 0,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.equal(lastBall.innings, 2);
    assert.equal(lastBall.seq, 240);

    const matchAfter = await prisma.match.findUnique({ where: { id: MATCH_120 } });
    assert.equal(matchAfter.status, 'COMPLETED');

    await assert.rejects(() => simulateNextBall(MATCH_120), (err) => err.status === 409);
    assert.equal(await prisma.ball.count({ where: { matchId: MATCH_120 } }), 240);
  });
});
