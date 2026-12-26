import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

import prisma from '../src/lib/prisma.js';
import authRoutes from '../src/routes/auth.js';
import matchRoutes from '../src/routes/matches.js';
import predictionRoutes from '../src/routes/predictions.js';
import chatRoutes, { resetChatRateLimit } from '../src/routes/chat.js';
import askRoutes from '../src/routes/ask.js';
import { signToken } from '../src/middleware/auth.js';
import { MAX_LEGAL_BALLS_PER_INNINGS, simulateNextBall } from '../src/services/ballSimulator.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_CONTRACT = `m7-contract-${runId}`;
const MATCH_LIFECYCLE = `m7-life-${runId}`;
const FAN_EMAIL = `m7-fan-${runId}@test.local`;
const ADMIN_EMAIL = `m7-admin-${runId}@test.local`;

const originalFetch = globalThis.fetch;
const originalGeminiKey = process.env.GEMINI_API_KEY;

let server;
let baseUrl;
let adminToken;
let createdUserIds = [];

async function request(method, path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await originalFetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  return { status: res.status, data };
}

describe('M7 API Contract & Innings Lifecycle', () => {
  before(async () => {
    process.env.GEMINI_API_KEY = 'test-m7-stub';
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        const body = JSON.parse(init.body || '{}');
        const prompt = body?.contents?.[0]?.parts?.[0]?.text || '';
        const text = prompt.includes('Moderate this')
          ? JSON.stringify({ allowed: true, reason: 'ok' })
          : 'Based on stored data, 1 delivery recorded.';
        return new Response(
          JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return originalFetch(url, init);
    };

    const app = express();
    app.use(express.json());
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.use('/api/auth', authRoutes);
    app.use('/api/matches', matchRoutes);
    app.use('/api/matches', predictionRoutes);
    app.use('/api/matches', chatRoutes);
    app.use('/api/matches', askRoutes);

    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    await prisma.match.createMany({
      data: [
        { id: MATCH_CONTRACT, title: `M7 Contract ${runId}`, status: 'LIVE' },
        { id: MATCH_LIFECYCLE, title: `M7 Lifecycle ${runId}`, status: 'LIVE' },
      ],
    });

    const admin = await prisma.user.create({
      data: {
        name: `M7-Admin-${runId}`,
        email: ADMIN_EMAIL,
        passwordHash: 'not-used',
        role: 'ADMIN',
      },
    });
    createdUserIds.push(admin.id);
    adminToken = signToken(admin);
  });

  after(async () => {
    resetChatRateLimit();
    globalThis.fetch = originalFetch;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_CONTRACT, MATCH_LIFECYCLE] } },
    });
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('verifies all official REST endpoint contracts and RBAC', async () => {
    // 1. Health
    const health = await request('GET', '/api/health');
    assert.equal(health.status, 200);
    assert.deepEqual(health.data, { status: 'ok' });

    // 2. Signup
    const signup = await request('POST', '/api/auth/signup', {
      name: `M7-Fan-${runId}`,
      email: FAN_EMAIL,
      password: 'password123',
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'FAN');
    createdUserIds.push(signup.data.user.id);

    // Duplicate signup -> 409
    const dupSignup = await request('POST', '/api/auth/signup', {
      name: 'Dup',
      email: FAN_EMAIL,
      password: 'password123',
    });
    assert.equal(dupSignup.status, 409);

    // 3. Login
    const badLogin = await request('POST', '/api/auth/login', {
      email: FAN_EMAIL,
      password: 'wrong-password',
    });
    assert.equal(badLogin.status, 401);

    const login = await request('POST', '/api/auth/login', {
      email: FAN_EMAIL,
      password: 'password123',
    });
    assert.equal(login.status, 200);
    assert.ok(login.data.token);
    const fanToken = login.data.token;

    // 4. /api/auth/me
    assert.equal((await request('GET', '/api/auth/me')).status, 401);
    const me = await request('GET', '/api/auth/me', null, fanToken);
    assert.equal(me.status, 200);
    assert.equal(me.data.user.id, signup.data.user.id);

    // 5. GET /api/matches
    const matches = await request('GET', '/api/matches');
    assert.equal(matches.status, 200);
    assert.ok(matches.data.matches.some((m) => m.id === MATCH_CONTRACT));

    // 6. Simulate RBAC: unauth -> 401, FAN -> 403, ADMIN -> 201
    assert.equal((await request('POST', `/api/matches/${MATCH_CONTRACT}/simulate`)).status, 401);
    assert.equal(
      (await request('POST', `/api/matches/${MATCH_CONTRACT}/simulate`, null, fanToken)).status,
      403
    );
    const sim = await request('POST', `/api/matches/${MATCH_CONTRACT}/simulate`, null, adminToken);
    assert.equal(sim.status, 201);
    assert.equal(sim.data.ball.seq, 1);

    // 7. GET /api/matches/:id/balls?since=0
    const balls = await request('GET', `/api/matches/${MATCH_CONTRACT}/balls?since=0`);
    assert.equal(balls.status, 200);
    assert.equal(balls.data.balls.length, 1);

    // 8. Predictions & Leaderboard
    const pred = await request(
      'POST',
      `/api/matches/${MATCH_CONTRACT}/predictions`,
      { innings: 1, over: 1, bucket: '6-10' },
      fanToken
    );
    assert.equal(pred.status, 201);

    const lb = await request('GET', `/api/matches/${MATCH_CONTRACT}/leaderboard`);
    assert.equal(lb.status, 200);
    assert.ok(Array.isArray(lb.data.leaderboard));

    // 9. Chat POST & GET
    const chatPost = await request(
      'POST',
      `/api/matches/${MATCH_CONTRACT}/chat`,
      { text: 'Great live stream!' },
      fanToken
    );
    assert.equal(chatPost.status, 201);

    const chatGet = await request('GET', `/api/matches/${MATCH_CONTRACT}/chat`);
    assert.equal(chatGet.status, 200);
    assert.equal(chatGet.data.messages.length, 1);

    // 10. Ask
    const ask = await request('POST', `/api/matches/${MATCH_CONTRACT}/ask`, {
      question: 'What is the score?',
    });
    assert.equal(ask.status, 200);
    assert.equal(typeof ask.data.answer, 'string');
  });

  it('transitions innings 1 -> 2 at 120 legal balls and stops cleanly at innings 2 completion without wrapping back to innings 1', async () => {
    // Seed 120 legal balls in innings 1
    const inn1Balls = Array.from({ length: MAX_LEGAL_BALLS_PER_INNINGS }, (_, idx) => ({
      matchId: MATCH_LIFECYCLE,
      seq: idx + 1,
      innings: 1,
      over: Math.floor(idx / 6),
      ball: (idx % 6) + 1,
      runs: 1,
      extras: 0,
      wickets: 0,
      isLegal: true,
    }));
    await prisma.ball.createMany({ data: inn1Balls });

    // Next ball must transition cleanly to innings 2, over 0, ball 1
    const firstOfInn2 = await simulateNextBall(MATCH_LIFECYCLE, {
      runs: 4,
      extras: 0,
      wickets: 0,
      isLegal: true,
    });
    assert.equal(firstOfInn2.innings, 2);
    assert.equal(firstOfInn2.over, 0);
    assert.equal(firstOfInn2.ball, 1);
    assert.equal(firstOfInn2.seq, 121);

    // Seed remaining 119 legal balls in innings 2 (total 120 legal balls in innings 2)
    const restInn2Balls = Array.from({ length: MAX_LEGAL_BALLS_PER_INNINGS - 1 }, (_, i) => {
      const idx = i + 1;
      return {
        matchId: MATCH_LIFECYCLE,
        seq: 121 + idx,
        innings: 2,
        over: Math.floor(idx / 6),
        ball: (idx % 6) + 1,
        runs: 1,
        extras: 0,
        wickets: 0,
        isLegal: true,
      };
    });
    await prisma.ball.createMany({ data: restInn2Balls });

    // Attempting to simulate after innings 2 finishes must reject with 409 and NOT wrap back to innings 1
    const simAfterComplete = await request(
      'POST',
      `/api/matches/${MATCH_LIFECYCLE}/simulate`,
      null,
      adminToken
    );
    assert.equal(simAfterComplete.status, 409);

    const updatedMatch = await prisma.match.findUnique({ where: { id: MATCH_LIFECYCLE } });
    assert.equal(updatedMatch.status, 'COMPLETED');

    const totalBalls = await prisma.ball.count({ where: { matchId: MATCH_LIFECYCLE } });
    assert.equal(totalBalls, 240);

    const inn1Count = await prisma.ball.count({
      where: { matchId: MATCH_LIFECYCLE, innings: 1 },
    });
    assert.equal(inn1Count, 120, 'Innings 1 must not receive wrapped deliveries');
  });
});
