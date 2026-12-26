import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { computeScoreboard } from '../lib/scoreboard.js';
import { buildMatchScorecard } from '../lib/cricketEngine.js';
import { askMatchGrounded } from '../services/ai.js';

const router = Router();
const askSchema = z.object({
  question: z.string().trim().min(1).max(300),
});

function computeInningsExtras(balls) {
  let fours = 0;
  let sixes = 0;
  let dots = 0;
  for (const b of balls) {
    if (b.runs === 4) fours += 1;
    if (b.runs === 6) sixes += 1;
    if (b.isLegal && (b.runs ?? 0) === 0 && (b.extras ?? 0) === 0 && (b.wickets ?? 0) === 0) {
      dots += 1;
    }
  }
  return { fours, sixes, dots };
}

// POST /api/matches/:id/ask
router.post('/:id/ask', async (req, res) => {
  const parsed = askSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid question' });
  }

  const matchId = req.params.id;

  try {
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      include: {
        teamA: true,
        teamB: true,
        tossWinner: true,
        squad: {
          include: { player: true },
          orderBy: { battingOrder: 'asc' },
        },
      },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const balls = await prisma.ball.findMany({
      where: { matchId },
      orderBy: { seq: 'asc' },
    });

    const scorecard = buildMatchScorecard(match, balls);

    // For continuous `demo` (which keeps historical DB rows intact with monotonic innings),
    // project the active 2-innings cycle so Ask matches the live scoreboard & scorecard.
    let effectiveBalls = balls;
    if (scorecard.match.demoCycle) {
      const maxInn = balls.reduce((m, b) => (b.innings > m ? b.innings : m), 1);
      const cycleStartInn = maxInn % 2 === 1 ? maxInn : maxInn - 1;
      effectiveBalls = balls
        .filter((b) => b.innings === cycleStartInn || b.innings === cycleStartInn + 1)
        .map((b) => ({ ...b, innings: b.innings === cycleStartInn ? 1 : 2 }));
    }

    const board = computeScoreboard(effectiveBalls);
    const activeInningsEntry = board.innings.at(-1) || null;
    const activeInningsBalls = activeInningsEntry
      ? effectiveBalls.filter((b) => b.innings === activeInningsEntry.innings)
      : [];
    const activeDetails = computeInningsExtras(activeInningsBalls);
    const matchDetails = computeInningsExtras(effectiveBalls);

    // Aggregate top scorer & top wicket-taker strictly from persisted player-aware deliveries
    let topScorer = null;
    let topBowler = null;
    if (scorecard.match.hasPlayerData) {
      const batTotals = new Map();
      const bowlTotals = new Map();
      for (const inn of scorecard.innings) {
        for (const r of inn.batting) {
          const cur = batTotals.get(r.playerId) || { name: r.name, runs: 0, balls: 0 };
          cur.runs += r.runs;
          cur.balls += r.balls;
          batTotals.set(r.playerId, cur);
        }
        for (const bw of inn.bowling) {
          const cur = bowlTotals.get(bw.playerId) || { name: bw.name, wickets: 0, runs: 0, legalBalls: 0 };
          cur.wickets += bw.wickets;
          cur.runs += bw.runs;
          cur.legalBalls += bw.legalBalls;
          bowlTotals.set(bw.playerId, cur);
        }
      }
      const bestBat = [...batTotals.values()].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0];
      if (bestBat) {
        topScorer = {
          ...bestBat,
          strikeRate: bestBat.balls === 0 ? '0.00' : ((bestBat.runs * 100) / bestBat.balls).toFixed(2),
        };
      }
      const bestBowl = [...bowlTotals.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0];
      if (bestBowl && bestBowl.wickets > 0) {
        topBowler = {
          name: bestBowl.name,
          wickets: bestBowl.wickets,
          runs: bestBowl.runs,
          overs: `${Math.floor(bestBowl.legalBalls / 6)}.${bestBowl.legalBalls % 6}`,
          economy:
            bestBowl.legalBalls === 0
              ? '0.00'
              : ((bestBowl.runs * 6) / bestBowl.legalBalls).toFixed(2),
        };
      }
    }

    const stats = {
      matchId,
      title: match.title,
      status: match.status,
      totalBallsRecorded: balls.length,
      hasPlayerData: scorecard.match.hasPlayerData,
      topScorer,
      topBowler,
      target: scorecard.target,
      result: scorecard.result,
      currentInnings: activeInningsEntry
        ? {
            innings: activeInningsEntry.innings,
            runs: activeInningsEntry.runs,
            wickets: activeInningsEntry.wickets,
            extras: activeInningsEntry.extras,
            legalBalls: activeInningsEntry.legalBalls,
            overs: activeInningsEntry.overs,
            runRate: activeInningsEntry.runRate,
            fours: activeDetails.fours,
            sixes: activeDetails.sixes,
            dots: activeDetails.dots,
          }
        : null,
      innings: board.innings.map((inn) => ({
        innings: inn.innings,
        runs: inn.runs,
        wickets: inn.wickets,
        extras: inn.extras,
        legalBalls: inn.legalBalls,
        overs: inn.overs,
        runRate: inn.runRate,
      })),
      totalRuns: board.runs,
      wickets: board.wickets,
      extras: board.extras,
      legalBalls: board.legalBalls,
      overs: board.overs,
      runRate: board.runRate,
      fours: matchDetails.fours,
      sixes: matchDetails.sixes,
      dots: matchDetails.dots,
      last6Balls: effectiveBalls.slice(-6).map((b) => ({
        seq: b.seq,
        innings: b.innings,
        over: `${b.over}.${b.ball}`,
        runs: b.runs,
        extras: b.extras,
        wickets: b.wickets,
        isLegal: b.isLegal,
      })),
    };

    const answer = await askMatchGrounded(parsed.data.question, stats);
    return res.json({ answer });
  } catch (err) {
    console.error('Ask error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
