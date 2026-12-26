import 'dotenv/config';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import { signToken } from '../src/middleware/auth.js';
import chatRoutes, { resetChatRateLimit } from '../src/routes/chat.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_A = `m5-chat-a-${runId}`;
const MATCH_B = `m5-chat-b-${runId}`;

const originalFetch = globalThis.fetch;
const originalGeminiKey = process.env.GEMINI_API_KEY;

let geminiHandler = null;
let server;
let baseUrl;
let wsBaseUrl;
let users = {};
let tokens = {};

async function postJson(path, body, token) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await originalFetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, headers: res.headers, data };
}

async function getJson(path) {
  const res = await originalFetch(`${baseUrl}${path}`);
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

async function waitForMessage(messages, predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = messages.find(predicate);
    if (found) return found;
    await new Promise((r) => setTimeout(r, 30));
  }
  return null;
}

function mockGeminiAllow() {
  process.env.GEMINI_API_KEY = 'test-fake-key-for-stub';
  geminiHandler = async (url, init) => {
    // Ensure key is passed via header, not leaked in URL query string
    assert.ok(!String(url).includes('key='), 'API key must not be in URL query string');
    assert.equal(init.headers['x-goog-api-key'], 'test-fake-key-for-stub');
    return new Response(
      JSON.stringify({
        candidates: [
          { content: { parts: [{ text: JSON.stringify({ allowed: true, reason: 'ok' }) }] } },
        ],
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    );
  };
}

describe('M5 Fan Chat & AI Moderation', () => {
  before(async () => {
    // Intercept ONLY Gemini API calls; let local HTTP calls pass through
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('generativelanguage.googleapis.com')) {
        if (!geminiHandler) {
          throw new Error('Unexpected Gemini API call without handler');
        }
        return geminiHandler(url, init);
      }
      return originalFetch(url, init);
    };

    const app = express();
    app.use(express.json());
    app.use('/api/matches', chatRoutes);

    server = http.createServer(app);
    attachWebSocketServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    await prisma.match.create({
      data: { id: MATCH_A, title: `M5 Test Match A ${runId}`, status: 'LIVE' },
    });
    await prisma.match.create({
      data: { id: MATCH_B, title: `M5 Test Match B ${runId}`, status: 'LIVE' },
    });

    for (const [key, name, role] of [
      ['alice', 'Alice', 'FAN'],
      ['bob', 'Bob', 'FAN'],
      ['admin', 'AdminUser', 'ADMIN'],
    ]) {
      const user = await prisma.user.create({
        data: {
          name: `${name}-${runId}`,
          email: `${key}-${runId}@m5test.local`,
          passwordHash: 'test-hash-not-used',
          role,
        },
      });
      users[key] = user;
      tokens[key] = signToken(user);
    }
  });

  beforeEach(() => {
    resetChatRateLimit();
    mockGeminiAllow();
  });

  after(async () => {
    globalThis.fetch = originalFetch;
    if (originalGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGeminiKey;

    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_A, MATCH_B] } },
    });
    await prisma.user.deleteMany({
      where: { id: { in: Object.values(users).map((u) => u.id) } },
    });

    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('1, 2, 3: accepts valid chat message (201), persists in PostgreSQL, and broadcasts to WebSocket clients', async () => {
    const { ws, messages } = await connectWs(MATCH_A);
    try {
      const res = await postJson(
        `/api/matches/${MATCH_A}/chat`,
        { text: 'What a cracking cover drive!' },
        tokens.alice
      );

      assert.equal(res.status, 201);
      assert.ok(res.data.message);
      const msg = res.data.message;
      assert.equal(msg.matchId, MATCH_A);
      assert.equal(msg.userId, users.alice.id);
      assert.equal(msg.user.name, users.alice.name);
      assert.equal(msg.text, 'What a cracking cover drive!');
      assert.ok(msg.createdAt);

      // Verify persisted in PostgreSQL
      const dbRow = await prisma.chatMessage.findUnique({ where: { id: msg.id } });
      assert.ok(dbRow);
      assert.equal(dbRow.matchId, MATCH_A);
      assert.equal(dbRow.userId, users.alice.id);
      assert.equal(dbRow.text, 'What a cracking cover drive!');

      // Verify WebSocket broadcast received
      const wsEvent = await waitForMessage(
        messages,
        (m) => m.type === 'chat' && m.message?.id === msg.id
      );
      assert.ok(wsEvent, 'Expected chat WebSocket broadcast');
      assert.equal(wsEvent.message.matchId, MATCH_A);
      assert.equal(wsEvent.message.userId, users.alice.id);
      assert.equal(wsEvent.message.user.name, users.alice.name);
      assert.ok(wsEvent.message.createdAt);
    } finally {
      ws.close();
    }
  });

  it('4. blocks abusive messages with 422 (local blocklist and AI) without persisting or broadcasting', async () => {
    const { ws, messages } = await connectWs(MATCH_A);
    try {
      const beforeCount = await prisma.chatMessage.count({ where: { matchId: MATCH_A } });

      // A) Local blocklist catch
      const localBlocked = await postJson(
        `/api/matches/${MATCH_A}/chat`,
        { text: 'You are a total idiot' },
        tokens.alice
      );
      assert.equal(localBlocked.status, 422);
      assert.ok(localBlocked.data.error);

      // B) Gemini AI moderation rejection (phrase not in local blocklist)
      geminiHandler = async () =>
        new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    { text: JSON.stringify({ allowed: false, reason: 'Harassment detected' }) },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );

      const aiBlocked = await postJson(
        `/api/matches/${MATCH_A}/chat`,
        { text: 'Hope someone hurts you after the game' },
        tokens.alice
      );
      assert.equal(aiBlocked.status, 422);
      assert.equal(aiBlocked.data.reason, 'Harassment detected');

      const afterCount = await prisma.chatMessage.count({ where: { matchId: MATCH_A } });
      assert.equal(afterCount, beforeCount);

      const leaked = await waitForMessage(
        messages,
        (m) =>
          m.type === 'chat' &&
          (m.message?.text?.includes('total idiot') ||
            m.message?.text?.includes('hurts you'))
      , 400);
      assert.equal(leaked, null, 'Blocked messages must not be broadcast');
    } finally {
      ws.close();
    }
  });

  it('5. fails closed (503) when AI moderation is missing, errors, or returns malformed JSON', async () => {
    const beforeCount = await prisma.chatMessage.count({ where: { matchId: MATCH_A } });

    // A) Missing GEMINI_API_KEY
    delete process.env.GEMINI_API_KEY;
    const missingKey = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Great match today!' },
      tokens.alice
    );
    assert.equal(missingKey.status, 503);
    assert.match(missingKey.data.reason, /GEMINI_API_KEY/);

    // B) Provider returns HTTP 500
    process.env.GEMINI_API_KEY = 'test-fake-key-for-stub';
    geminiHandler = async () => new Response('upstream error', { status: 500 });
    const providerErr = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Nice bowling spell' },
      tokens.alice
    );
    assert.equal(providerErr.status, 503);
    assert.ok(!JSON.stringify(providerErr.data).includes('test-fake-key-for-stub'));

    // C) Provider returns malformed JSON
    geminiHandler = async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"notAllowed": "bad"}' }] } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    const malformed = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Exciting finish coming up' },
      tokens.alice
    );
    assert.equal(malformed.status, 503);

    const afterCount = await prisma.chatMessage.count({ where: { matchId: MATCH_A } });
    assert.equal(afterCount, beforeCount);
  });

  it('6 & 7. enforces 5 messages per user per 10s (6th -> 429) and isolates limits between users', async () => {
    for (let i = 1; i <= 5; i++) {
      const res = await postJson(
        `/api/matches/${MATCH_A}/chat`,
        { text: `Rate limit msg ${i}` },
        tokens.alice
      );
      assert.equal(res.status, 201, `Expected message ${i} to succeed`);
    }

    // 6th message within 10s must return 429 with Retry-After header
    const sixth = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Rate limit msg 6' },
      tokens.alice
    );
    assert.equal(sixth.status, 429);
    assert.ok(Number(sixth.headers.get('retry-after')) >= 1);

    // Different user (Bob) must NOT be blocked by Alice's rate limit
    const bobRes = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Hello from Bob!' },
      tokens.bob
    );
    assert.equal(bobRes.status, 201);
    assert.equal(bobRes.data.message.userId, users.bob.id);
  });

  it('8. rejects unauthenticated chat requests with 401', async () => {
    const noToken = await postJson(`/api/matches/${MATCH_A}/chat`, { text: 'Anon message' });
    assert.equal(noToken.status, 401);

    const badToken = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      { text: 'Bad token message' },
      'invalid.jwt.token'
    );
    assert.equal(badToken.status, 401);
  });

  it('9. ignores spoofed userId and role from request body', async () => {
    const res = await postJson(
      `/api/matches/${MATCH_A}/chat`,
      {
        text: 'Checking identity integrity',
        userId: users.bob.id,
        role: 'ADMIN',
      },
      tokens.alice
    );
    assert.equal(res.status, 201);
    assert.equal(res.data.message.userId, users.alice.id);
    assert.equal(res.data.message.user.name, users.alice.name);
    assert.equal(res.data.message.user.role, 'FAN');
  });

  it('10. keeps chat messages isolated by match (REST and WebSocket)', async () => {
    const wsA = await connectWs(MATCH_A);
    const wsB = await connectWs(MATCH_B);
    try {
      const uniqueText = `Match-B-only-${runId}`;
      const resB = await postJson(
        `/api/matches/${MATCH_B}/chat`,
        { text: uniqueText },
        tokens.admin
      );
      assert.equal(resB.status, 201);
      assert.equal(resB.data.message.matchId, MATCH_B);

      const seenOnB = await waitForMessage(
        wsB.messages,
        (m) => m.type === 'chat' && m.message?.text === uniqueText
      );
      assert.ok(seenOnB, 'Match B WS client should receive Match B message');

      const seenOnA = await waitForMessage(
        wsA.messages,
        (m) => m.type === 'chat' && m.message?.text === uniqueText,
        400
      );
      assert.equal(seenOnA, null, 'Match A WS client must NOT receive Match B message');

      const listA = await getJson(`/api/matches/${MATCH_A}/chat`);
      const listB = await getJson(`/api/matches/${MATCH_B}/chat`);
      assert.equal(listA.status, 200);
      assert.equal(listB.status, 200);
      assert.ok(!listA.data.messages.some((m) => m.text === uniqueText));
      assert.ok(listB.data.messages.some((m) => m.text === uniqueText));
    } finally {
      wsA.ws.close();
      wsB.ws.close();
    }
  });
});
