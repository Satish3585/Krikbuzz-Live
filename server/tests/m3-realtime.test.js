import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import {
  attachWebSocketServer,
  broadcastBall,
  broadcastEvent,
  getRoomClientCount,
  parseSinceParam,
  parseMatchIdParam,
} from '../src/lib/wsHub.js';
import { simulateNextBall } from '../src/services/ballSimulator.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_A = `m3-ws-a-${runId}`;
const MATCH_B = `m3-ws-b-${runId}`;
const MATCH_MID_REPLAY = `m3-ws-replay-${runId}`;

let server;
let wsBaseUrl;

function connectWs(matchId, since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(
      `${wsBaseUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`
    );
    const messages = [];
    const timestamps = [];
    ws.on('message', (raw) => {
      const receivedAt = Date.now();
      try {
        messages.push(JSON.parse(raw.toString()));
        timestamps.push(receivedAt);
      } catch {}
    });
    ws.once('open', () => resolve({ ws, messages, timestamps }));
    ws.once('error', reject);
  });
}

async function waitForCount(messages, predicate, targetCount, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (messages.filter(predicate).length >= targetCount) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

async function waitForRoomSize(matchId, expected, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (getRoomClientCount(matchId) === expected) return true;
    await new Promise((r) => setTimeout(r, 20));
  }
  return false;
}

function assertStrictlyAscendingUniqueSeq(balls) {
  const seqs = balls.map((b) => b.seq);
  for (let i = 0; i < seqs.length; i++) {
    assert.ok(Number.isInteger(seqs[i]), `seq must be integer, got ${seqs[i]}`);
    if (i > 0) {
      assert.ok(
        seqs[i] > seqs[i - 1],
        `Expected strictly ascending unique seqs, got ${JSON.stringify(seqs)}`
      );
    }
  }
}

describe('M3 Realtime WebSocket Reliability', () => {
  const originalGeminiKey = process.env.GEMINI_API_KEY;

  before(async () => {
    delete process.env.GEMINI_API_KEY;
    const app = express();
    server = http.createServer(app);
    attachWebSocketServer(server);

    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    await prisma.match.createMany({
      data: [
        { id: MATCH_A, title: `M3 Match A ${runId}`, status: 'LIVE' },
        { id: MATCH_B, title: `M3 Match B ${runId}`, status: 'LIVE' },
        { id: MATCH_MID_REPLAY, title: `M3 MidReplay ${runId}`, status: 'LIVE' },
      ],
    });
  });

  after(async () => {
    if (originalGeminiKey !== undefined) process.env.GEMINI_API_KEY = originalGeminiKey;
    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_A, MATCH_B, MATCH_MID_REPLAY] } },
    });
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('normalizes invalid since and matchId params safely', () => {
    assert.equal(parseSinceParam(null), 0);
    assert.equal(parseSinceParam(''), 0);
    assert.equal(parseSinceParam('-5'), 0);
    assert.equal(parseSinceParam('abc'), 0);
    assert.equal(parseSinceParam('1.5'), 0);
    assert.equal(parseSinceParam('42'), 42);

    assert.equal(parseMatchIdParam(null), 'demo');
    assert.equal(parseMatchIdParam('   '), 'demo');
    assert.equal(parseMatchIdParam('  match-1  '), 'match-1');
    assert.equal(parseMatchIdParam('x'.repeat(200)), null);
  });

  it('1, 2, 3, 9: broadcasts new ball to 1 client and 50 simultaneous clients under 1s with match isolation', async () => {
    // Seed 1 client on Match A and 1 on Match B
    const singleA = await connectWs(MATCH_A, 0);
    const isoB = await connectWs(MATCH_B, 0);

    // Connect 49 more clients to Match A (total = 50 clients on Match A)
    const extraClients = await Promise.all(
      Array.from({ length: 49 }, () => connectWs(MATCH_A, 0))
    );
    const allA = [singleA, ...extraClients];

    try {
      // Wait for initial empty replays to settle so all 50 clients are synced
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(getRoomClientCount(MATCH_A), 50);
      assert.equal(getRoomClientCount(MATCH_B), 1);

      // Persist & broadcast a live ball on Match A; measure commit-to-delivery latency
      const beforePersist = Date.now();
      const ball = await simulateNextBall(MATCH_A, {
        runs: 4,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });
      const afterPersist = Date.now();

      // Verify all 50 Match A clients receive the ball
      const deliveryResults = await Promise.all(
        allA.map((c) =>
          waitForCount(c.messages, (m) => m.type === 'ball' && m.seq === ball.seq, 1, 1500)
        )
      );
      assert.ok(deliveryResults.every(Boolean), 'All 50 clients must receive the ball');

      const latencies = allA.map((c) => {
        const idx = c.messages.findIndex((m) => m.type === 'ball' && m.seq === ball.seq);
        return Math.max(0, c.timestamps[idx] - afterPersist);
      });
      const maxLatency = Math.max(...latencies);
      const minLatency = Math.min(...latencies);
      const avgLatency = Number(
        (latencies.reduce((s, v) => s + v, 0) / latencies.length).toFixed(2)
      );

      console.log(
        `  [latency] 50-client fan-out: min=${minLatency}ms avg=${avgLatency}ms max=${maxLatency}ms (persist=${afterPersist - beforePersist}ms)`
      );
      assert.ok(maxLatency < 1000, `Expected fan-out latency < 1000ms, got ${maxLatency}ms`);

      // Verify Match A single client payload format
      const sample = singleA.messages.find((m) => m.type === 'ball' && m.seq === ball.seq);
      assert.equal(sample.type, 'ball');
      assert.equal(sample.seq, 1);
      assert.equal(sample.matchId, MATCH_A);
      assert.equal(sample.runs, 4);

      // Verify Match B client NEVER received Match A ball
      await new Promise((r) => setTimeout(r, 200));
      const leaked = isoB.messages.filter((m) => m.type === 'ball' && m.matchId === MATCH_A);
      assert.equal(leaked.length, 0, 'Match B client must not receive Match A balls');
    } finally {
      allA.forEach((c) => c.ws.close());
      isoB.ws.close();
      await waitForRoomSize(MATCH_A, 0, 2000);
      await waitForRoomSize(MATCH_B, 0, 2000);
    }
  });

  it('4, 5, 8: replays missed balls in ascending order from since=<seq> and reconnects without duplicates', async () => {
    // Persist balls 1, 2, 3
    for (let i = 0; i < 2; i++) {
      await simulateNextBall(MATCH_A, { runs: 1, extras: 0, wickets: 0, isLegal: true });
    }
    // Match A now has seq 1, 2, 3

    // Client connects from since=1 -> must receive ONLY seq 2, 3 in ascending order
    const reconnected = await connectWs(MATCH_A, 1);
    try {
      const ok = await waitForCount(reconnected.messages, (m) => m.type === 'ball', 2, 3000);
      assert.ok(ok, 'Expected replay of balls 2 and 3');
      const replayed = reconnected.messages.filter((m) => m.type === 'ball');
      assert.deepEqual(
        replayed.map((b) => b.seq),
        [2, 3]
      );
      assertStrictlyAscendingUniqueSeq(replayed);

      // Now receive live ball 4, disconnect, persist ball 5, reconnect with since=4
      await simulateNextBall(MATCH_A, { runs: 2, extras: 0, wickets: 0, isLegal: true });
      assert.ok(
        await waitForCount(reconnected.messages, (m) => m.type === 'ball' && m.seq === 4, 1, 2000)
      );
      const lastSeq = Math.max(...reconnected.messages.filter((m) => m.type === 'ball').map((b) => b.seq));
      assert.equal(lastSeq, 4);
      reconnected.ws.close();

      await simulateNextBall(MATCH_A, { runs: 6, extras: 0, wickets: 0, isLegal: true });

      const resumed = await connectWs(MATCH_A, lastSeq);
      try {
        assert.ok(
          await waitForCount(resumed.messages, (m) => m.type === 'ball' && m.seq === 5, 1, 3000)
        );
        const resumedBalls = resumed.messages.filter((m) => m.type === 'ball');
        assert.deepEqual(
          resumedBalls.map((b) => b.seq),
          [5]
        );
      } finally {
        resumed.ws.close();
      }
    } finally {
      reconnected.ws.close();
    }
  });

  it('6 & 7: buffers live balls arriving mid-replay, drains in ascending order, and deduplicates overlap', async () => {
    // Seed persisted balls 1, 2 on MATCH_MID_REPLAY
    await prisma.ball.createMany({
      data: [
        { matchId: MATCH_MID_REPLAY, seq: 1, innings: 1, over: 0, ball: 1, runs: 1, extras: 0, wickets: 0, isLegal: true },
        { matchId: MATCH_MID_REPLAY, seq: 2, innings: 1, over: 0, ball: 2, runs: 2, extras: 0, wickets: 0, isLegal: true },
      ],
    });

    // Temporarily delay prisma.ball.findMany for MATCH_MID_REPLAY so live balls arrive MID-replay
    const originalFindMany = prisma.ball.findMany.bind(prisma.ball);
    let replayStartedResolve;
    const replayStarted = new Promise((r) => (replayStartedResolve = r));
    let releaseReplay;
    const replayGate = new Promise((r) => (releaseReplay = r));

    prisma.ball.findMany = async (args) => {
      if (args?.where?.matchId === MATCH_MID_REPLAY) {
        const rows = await originalFindMany(args);
        replayStartedResolve();
        await replayGate;
        return rows;
      }
      return originalFindMany(args);
    };

    let client;
    try {
      client = await connectWs(MATCH_MID_REPLAY, 0);
      await replayStarted;

      // While historical replay [1, 2] is paused mid-flight, broadcast:
      // - overlapping seq 2 (must be deduplicated!)
      // - newer live seq 4 before seq 3 (buffer sort must restore [3, 4]!)
      broadcastBall(MATCH_MID_REPLAY, {
        id: 'dup-2',
        matchId: MATCH_MID_REPLAY,
        seq: 2,
        innings: 1,
        over: 0,
        ball: 2,
        runs: 2,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });
      broadcastBall(MATCH_MID_REPLAY, {
        id: 'live-4',
        matchId: MATCH_MID_REPLAY,
        seq: 4,
        innings: 1,
        over: 0,
        ball: 4,
        runs: 4,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });
      broadcastBall(MATCH_MID_REPLAY, {
        id: 'live-3',
        matchId: MATCH_MID_REPLAY,
        seq: 3,
        innings: 1,
        over: 0,
        ball: 3,
        runs: 0,
        extras: 0,
        wickets: 0,
        isLegal: true,
      });

      // Release historical replay now
      releaseReplay();

      assert.ok(await waitForCount(client.messages, (m) => m.type === 'ball', 4, 3000));
      await new Promise((r) => setTimeout(r, 150));

      const receivedBalls = client.messages.filter((m) => m.type === 'ball');
      assert.deepEqual(
        receivedBalls.map((b) => b.seq),
        [1, 2, 3, 4]
      );
      assertStrictlyAscendingUniqueSeq(receivedBalls);
    } finally {
      prisma.ball.findMany = originalFindMany;
      if (releaseReplay) releaseReplay();
      if (client) client.ws.close();
    }
  });

  it('10 & 11: commentary & leaderboard_update events broadcast and slow/closed client does not block healthy clients', async () => {
    const healthy = await connectWs(MATCH_A, 100);
    const dying = await connectWs(MATCH_A, 100);
    try {
      await new Promise((r) => setTimeout(r, 250));
      // Abruptly terminate one client without waiting for close handshake
      dying.ws.terminate();

      broadcastEvent(MATCH_A, {
        type: 'commentary',
        matchId: MATCH_A,
        ballId: 'fake-ball-id',
        seq: 101,
        text: 'Cracking shot through extra cover.',
      });
      broadcastEvent(MATCH_A, {
        type: 'leaderboard_update',
        matchId: MATCH_A,
        innings: 1,
        over: 0,
        leaderboard: [],
      });

      assert.ok(
        await waitForCount(healthy.messages, (m) => m.type === 'commentary', 1, 2000),
        'Expected commentary event on healthy client'
      );
      assert.ok(
        await waitForCount(healthy.messages, (m) => m.type === 'leaderboard_update', 1, 2000),
        'Expected leaderboard_update event on healthy client'
      );
    } finally {
      healthy.ws.close();
    }
  });
});
