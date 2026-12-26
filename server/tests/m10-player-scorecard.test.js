import 'dotenv/config';
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';
import WebSocket from 'ws';

import prisma from '../src/lib/prisma.js';
import matchRoutes from '../src/routes/matches.js';
import { attachWebSocketServer } from '../src/lib/wsHub.js';
import { ensureMatchWithDemoSquads } from '../src/services/demoSeed.js';
import { simulateNextBall } from '../src/services/ballSimulator.js';
import {
  FICTIONAL_DEMO_TEAMS,
  MAX_LEGAL_BALLS_PER_BOWLER,
  pickNextBowler,
} from '../src/lib/cricketEngine.js';

const runId = crypto.randomBytes(6).toString('hex');
const MATCH_PLAYER = `m10-player-${runId}`;
const MATCH_LEGACY = `m10-legacy-${runId}`;
const originalGeminiKey = process.env.GEMINI_API_KEY;

let server;
let baseUrl;
let wsBaseUrl;

function connectWs(matchId, since = 0) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`);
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

describe('M10 Phase 3: Player-Aware Simulator & Scorecard API', () => {
  before(async () => {
    delete process.env.GEMINI_API_KEY;

    const app = express();
    app.use(express.json());
    app.use('/api/matches', matchRoutes);

    server = http.createServer(app);
    attachWebSocketServer(server);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    await ensureMatchWithDemoSquads(MATCH_PLAYER, { title: `M10 Player Test ${runId}` });
    await prisma.match.create({
      data: { id: MATCH_LEGACY, title: `M10 Legacy ${runId}`, status: 'LIVE' },
    });
  });

  after(async () => {
    if (originalGeminiKey !== undefined) process.env.GEMINI_API_KEY = originalGeminiKey;
    await prisma.match.deleteMany({
      where: { id: { in: [MATCH_PLAYER, MATCH_LEGACY] } },
    });
    await new Promise((resolve) => server.close(resolve));
    await prisma.$disconnect();
  });

  it('seeds two fictional teams with 11 players each, roles, batting order, captain & keeper', async () => {
    const squad = await prisma.matchSquadPlayer.findMany({
      where: { matchId: MATCH_PLAYER },
      include: { player: true, team: true },
    });
    assert.equal(squad.length, 22);
    for (const def of FICTIONAL_DEMO_TEAMS) {
      const teamSquad = squad.filter((s) => s.team.code === def.code);
      assert.equal(teamSquad.length, 11);
      assert.equal(teamSquad.filter((s) => s.isCaptain).length, 1);
      assert.equal(teamSquad.filter((s) => s.isKeeper).length, 1);
      assert.deepEqual(
        teamSquad.map((s) => s.battingOrder).sort((a, b) => a - b),
        [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
      );
    }
  });

  it('enforces max 4 overs per bowler and no consecutive overs', () => {
    const candidates = [
      { playerId: 'b1', battingOrder: 8, player: { id: 'b1', name: 'B1' } },
      { playerId: 'b2', battingOrder: 9, player: { id: 'b2', name: 'B2' } },
      { playerId: 'b3', battingOrder: 10, player: { id: 'b3', name: 'B3' } },
      { playerId: 'b4', battingOrder: 11, player: { id: 'b4', name: 'B4' } },
      { playerId: 'b5', battingOrder: 7, player: { id: 'b5', name: 'B5' } },
    ];
    const counts = new Map([
      ['b1', MAX_LEGAL_BALLS_PER_BOWLER], // maxed out at 4 overs
      ['b2', 18],
      ['b3', 18],
      ['b4', 18],
      ['b5', 18],
    ]);

    const picked = pickNextBowler(candidates, 'b2', counts, 16);
    assert.ok(picked);
    assert.notEqual(picked.id, 'b1', 'Must not pick bowler already at 4 overs');
    assert.notEqual(picked.id, 'b2', 'Must not bowl consecutive overs');
  });

  it('tracks strike rotation, wides, no-balls (with safe dismissal), byes, leg-byes, wickets, non-striker run-out, bowler rotation, and scorecard API', async () => {
    // Ball 1: legal 1 run -> rotates strike (batter 1 -> non-striker, batter 2 -> striker)
    const b1 = await simulateNextBall(MATCH_PLAYER, { runs: 1, extras: 0, wickets: 0, isLegal: true });
    assert.ok(b1.strikerId && b1.nonStrikerId && b1.bowlerId);
    assert.notEqual(b1.strikerId, b1.nonStrikerId);

    // Ball 2: batter 2 faces now! Hit a WIDE (illegal, extraType: WIDE, strike stays)
    const b2 = await simulateNextBall(MATCH_PLAYER, { runs: 0, extras: 1, wickets: 0, isLegal: false, extraType: 'WIDE' });
    assert.equal(b2.strikerId, b1.nonStrikerId);
    assert.equal(b2.extraType, 'WIDE');
    assert.equal(b2.isLegal, false);

    // Ball 3: NO_BALL with BOWLED passed in -> engine must coerce dismissal to RUN_OUT (illegal!)
    // Non-striker run out dismisses batter 1 (current non-striker) -> batter 3 promotes to non-striker
    const b3 = await simulateNextBall(MATCH_PLAYER, {
      runs: 0,
      extras: 1,
      wickets: 1,
      isLegal: false,
      extraType: 'NO_BALL',
      wicketType: 'BOWLED',
      dismissNonStriker: true,
    });
    assert.equal(b3.extraType, 'NO_BALL');
    assert.equal(b3.wicketType, 'RUN_OUT');
    assert.equal(b3.dismissedPlayerId, b2.nonStrikerId);

    // Ball 4: legal 4 runs (still batter 2 on strike)
    const b4 = await simulateNextBall(MATCH_PLAYER, { runs: 4, extras: 0, wickets: 0, isLegal: true });
    assert.equal(b4.strikerId, b2.strikerId);

    // Ball 5: legal BYE (2 extras, not charged to bowler)
    const b5 = await simulateNextBall(MATCH_PLAYER, { runs: 0, extras: 2, wickets: 0, isLegal: true, extraType: 'BYE' });
    assert.equal(b5.isLegal, true);
    assert.equal(b5.extraType, 'BYE');

    // Ball 6: legal LEG_BYE (1 extra, odd rotates strike!)
    const b6 = await simulateNextBall(MATCH_PLAYER, { runs: 0, extras: 1, wickets: 0, isLegal: true, extraType: 'LEG_BYE' });
    assert.equal(b6.extraType, 'LEG_BYE');

    // Ball 7: legal wicket (CAUGHT)
    const b7 = await simulateNextBall(MATCH_PLAYER, { runs: 0, extras: 0, wickets: 1, isLegal: true, wicketType: 'CAUGHT' });
    assert.equal(b7.wicketType, 'CAUGHT');

    // Ball 8: legal dot ball -> completes Over 1 (6th legal ball)
    const b8 = await simulateNextBall(MATCH_PLAYER, { runs: 0, extras: 0, wickets: 0, isLegal: true });
    assert.equal(b8.over, 0);
    assert.equal(b8.ball, 6);

    // Ball 9: Over 2 Ball 1 -> bowler MUST have rotated!
    const b9 = await simulateNextBall(MATCH_PLAYER, { runs: 6, extras: 0, wickets: 0, isLegal: true });
    assert.equal(b9.over, 1);
    assert.equal(b9.ball, 1);
    assert.notEqual(b9.bowlerId, b8.bowlerId, 'Bowler must rotate between overs');

    // Verify GET /api/matches/:id/scorecard
    const res = await fetch(`${baseUrl}/api/matches/${MATCH_PLAYER}/scorecard`);
    assert.equal(res.status, 200);
    const sc = await res.json();

    assert.equal(sc.match.hasPlayerData, true);
    assert.equal(sc.match.isLegacy, false);
    assert.equal(sc.match.teamA.code, 'MMX');
    assert.equal(sc.match.teamB.code, 'SST');
    assert.ok(sc.match.venue);
    assert.ok(sc.currentCrease.striker && sc.currentCrease.nonStriker && sc.currentCrease.bowler);

    const inn1 = sc.innings[0];
    // Total runs: 1 + 1(w) + 1(nb) + 4 + 2(b) + 1(lb) + 0 + 0 + 6 = 16
    assert.equal(inn1.runs, 16);
    assert.equal(inn1.wickets, 2);
    assert.equal(inn1.legalBalls, 7);
    assert.equal(inn1.overs, '1.1');
    assert.deepEqual(inn1.extrasBreakdown, {
      wide: 1,
      noBall: 1,
      bye: 2,
      legBye: 1,
      unspecified: 0,
      total: 5,
    });
    assert.ok(inn1.batting.length >= 3);
    assert.equal(inn1.bowling.length, 2);
    assert.equal(inn1.fallOfWickets.length, 2);
    assert.ok(inn1.partnerships.length >= 2);

    // Run-out is NOT credited to bowler wickets; only CAUGHT is
    const totalBowlerWickets = inn1.bowling.reduce((s, r) => s + r.wickets, 0);
    assert.equal(totalBowlerWickets, 1);

    // Verify WS replay includes player IDs and extra/wicket metadata
    const { ws, messages } = await connectWs(MATCH_PLAYER, 0);
    try {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline && messages.filter((m) => m.type === 'ball').length < 9) {
        await new Promise((r) => setTimeout(r, 30));
      }
      const replayed = messages.filter((m) => m.type === 'ball');
      assert.equal(replayed.length, 9);
      assert.equal(replayed[1].extraType, 'WIDE');
      assert.equal(replayed[2].extraType, 'NO_BALL');
      assert.equal(replayed[2].wicketType, 'RUN_OUT');
      assert.ok(replayed[0].strikerId && replayed[0].bowlerId);
    } finally {
      ws.close();
    }
  });

  it('handles legacy matches without player data gracefully (never fabricates players)', async () => {
    await simulateNextBall(MATCH_LEGACY, { runs: 4, extras: 0, wickets: 0, isLegal: true });
    const res = await fetch(`${baseUrl}/api/matches/${MATCH_LEGACY}/scorecard`);
    assert.equal(res.status, 200);
    const sc = await res.json();

    assert.equal(sc.match.hasPlayerData, false);
    assert.equal(sc.currentCrease, null);
    assert.equal(sc.innings[0].runs, 4);
    assert.deepEqual(sc.innings[0].batting, []);
    assert.deepEqual(sc.innings[0].bowling, []);
  });
});
