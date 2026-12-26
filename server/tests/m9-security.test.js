import 'dotenv/config';
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import WebSocket from 'ws';

import authRoutes, { loginRateLimiter, signupRateLimiter } from '../src/routes/auth.js';
import { createCorsOptions, jsonErrorHandler, getAllowedOrigins } from '../src/lib/security.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';
import prisma from '../src/lib/prisma.js';

const originalClientUrl = process.env.CLIENT_URL;
let server;
let baseUrl;
let wsBaseUrl;

describe('M9 Backend Security Hardening', () => {
  before(async () => {
    process.env.CLIENT_URL = 'http://localhost:5173,https://krikbuzz.example.com';

    const app = express();
    app.use(helmet());
    app.use(cors(createCorsOptions()));
    app.use(express.json({ limit: '64kb' }));
    app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));
    app.get('/api/boom', () => {
      throw new Error('secret-database-password-leak-check');
    });
    app.use('/api/auth', authRoutes);
    app.use(jsonErrorHandler);

    server = http.createServer(app);
    attachWebSocketServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;
  });

  beforeEach(() => {
    loginRateLimiter.reset();
    signupRateLimiter.reset();
  });

  after(async () => {
    if (originalClientUrl === undefined) delete process.env.CLIENT_URL;
    else process.env.CLIENT_URL = originalClientUrl;
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('parses configured origins and restricts CORS to trusted origins', async () => {
    assert.deepEqual(getAllowedOrigins(), ['http://localhost:5173', 'https://krikbuzz.example.com']);

    const allowed = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'http://localhost:5173' },
    });
    assert.equal(allowed.status, 200);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), null);

    const blocked = await fetch(`${baseUrl}/api/health`, {
      headers: { Origin: 'https://evil.attacker.example' },
    });
    assert.equal(blocked.status, 403);
    const blockedBody = await blocked.json();
    assert.match(blockedBody.error, /CORS/i);

    const noOrigin = await fetch(`${baseUrl}/api/health`);
    assert.equal(noOrigin.status, 200);
  });

  it('returns clean JSON errors for malformed JSON and unhandled errors without leaking details', async () => {
    const badJson = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"email": bad-json',
    });
    assert.equal(badJson.status, 400);
    const badJsonBody = await badJson.json();
    assert.equal(badJsonBody.error, 'Invalid JSON payload');

    const boom = await fetch(`${baseUrl}/api/boom`);
    assert.equal(boom.status, 500);
    const boomBody = await boom.json();
    assert.equal(boomBody.error, 'Internal server error');
    assert.ok(!JSON.stringify(boomBody).includes('secret-database-password-leak-check'));
    assert.ok(!JSON.stringify(boomBody).includes('stack'));
  });

  it('enforces max length bounds on auth signup and login inputs', async () => {
    const longName = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'a'.repeat(101),
        email: 'valid@example.com',
        password: 'password123',
      }),
    });
    assert.equal(longName.status, 400);

    const longPass = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'valid@example.com',
        password: 'x'.repeat(129),
      }),
    });
    assert.equal(longPass.status, 400);
  });

  it('rate limits repeated login and signup attempts with HTTP 429 and Retry-After', async () => {
    for (let i = 0; i < 20; i++) {
      const r = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'not-an-email', password: '' }),
      });
      assert.equal(r.status, 400);
    }
    const loginLimited = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'not-an-email', password: '' }),
    });
    assert.equal(loginLimited.status, 429);
    assert.ok(Number(loginLimited.headers.get('retry-after')) >= 1);

    for (let i = 0; i < 10; i++) {
      const r = await fetch(`${baseUrl}/api/auth/signup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: '', email: 'bad', password: '123' }),
      });
      assert.equal(r.status, 400);
    }
    const signupLimited = await fetch(`${baseUrl}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '', email: 'bad', password: '123' }),
    });
    assert.equal(signupLimited.status, 429);
    assert.ok(Number(signupLimited.headers.get('retry-after')) >= 1);
  });

  it('enforces origin validation on WebSocket upgrade while permitting allowed and non-browser clients', async () => {
    const connectWithOrigin = (origin) =>
      new Promise((resolve) => {
        const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=security-check&since=0`, {
          headers: origin ? { Origin: origin } : {},
        });
        ws.once('open', () => {
          ws.close();
          resolve({ ok: true });
        });
        ws.once('unexpected-response', (_req, res) => {
          resolve({ ok: false, statusCode: res.statusCode });
        });
        ws.once('error', () => resolve({ ok: false }));
      });

    const allowedWs = await connectWithOrigin('http://localhost:5173');
    assert.equal(allowedWs.ok, true);

    const noOriginWs = await connectWithOrigin(null);
    assert.equal(noOriginWs.ok, true);

    const blockedWs = await connectWithOrigin('https://evil.attacker.example');
    assert.equal(blockedWs.ok, false);
    assert.equal(blockedWs.statusCode, 403);
  });
});
