import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { getMatchCompletion } from '../lib/scoreboard.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { broadcastEvent } from '../lib/wsHub.js';

const router = Router();
export const BUCKETS = ['0-5', '6-10', '11+'];

const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0).max(19),
  bucket: z.enum(['0-5', '6-10', '11+']),
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const DEMO_MATCH_ID = 'demo';

/**
 * Resolves the active 2-innings T20 cycle window for continuous `demo` match
 * (whose persisted innings numbers increment monotonically to preserve history).
 * For all normal matches, returns null.
 */
export function resolveDemoCycleWindow(matchId, maxInnings) {
  if (matchId !== DEMO_MATCH_ID || !maxInnings || maxInnings <= 2) {
    return null;
  }
  const cycleStartInn = maxInnings % 2 === 1 ? maxInnings : maxInnings - 1;
  const demoCycle = Math.floor((cycleStartInn - 1) / 2) + 1;
  return {
    cycleStartInn,
    cycleEndInn: cycleStartInn + 1,
    demoCycle,
  };
}

export function getBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export async function getMatchLeaderboard(matchId, client = prisma) {
  let whereClause = { matchId, points: { not: null } };

  if (matchId === DEMO_MATCH_ID) {
    const maxAgg = await client.ball.aggregate({
      where: { matchId },
      _max: { innings: true },
    });
    const cycle = resolveDemoCycleWindow(matchId, maxAgg._max.innings ?? 0);
    if (cycle) {
      whereClause = {
        matchId,
        points: { not: null },
        innings: { in: [cycle.cycleStartInn, cycle.cycleEndInn] },
      };
    }
  }

  const scoredPredictions = await client.prediction.findMany({
    where: whereClause,
    select: {
      userId: true,
      points: true,
      user: { select: { name: true } },
    },
  });

  const statsMap = new Map();
  for (const pred of scoredPredictions) {
    const existing = statsMap.get(pred.userId) || {
      userId: pred.userId,
      name: pred.user?.name || 'Fan',
      points: 0,
      correctPredictions: 0,
      totalPredictions: 0,
    };
    existing.points += pred.points ?? 0;
    existing.totalPredictions += 1;
    if (pred.points === 10) {
      existing.correctPredictions += 1;
    }
    statsMap.set(pred.userId, existing);
  }

  const sorted = Array.from(statsMap.values()).sort((a, b) => {
    if (b.points !== a.points) return b.points - a.points;
    if (b.correctPredictions !== a.correctPredictions) {
      return b.correctPredictions - a.correctPredictions;
    }
    const nameCompare = a.name.localeCompare(b.name);
    if (nameCompare !== 0) return nameCompare;
    return a.userId.localeCompare(b.userId);
  });

  // Standard competition ranking (1, 1, 3) on tied points
  let prevPoints = null;
  let currentRank = 0;
  return sorted.map((entry, idx) => {
    if (prevPoints === null || entry.points !== prevPoints) {
      currentRank = idx + 1;
      prevPoints = entry.points;
    }
    return {
      rank: currentRank,
      userId: entry.userId,
      name: entry.name,
      points: entry.points,
      correctPredictions: entry.correctPredictions,
      totalPredictions: entry.totalPredictions,
    };
  });
}

export async function scoreOverPredictions(matchId, innings, over) {
  const result = await prisma.$transaction(async (tx) => {
    const overBalls = await tx.ball.findMany({
      where: { matchId, innings, over },
    });

    const legalBallCount = overBalls.filter((b) => b.isLegal).length;
    if (legalBallCount < 6) {
      return { scored: 0, skipped: true, reason: 'Over is not complete' };
    }

    const overRuns = overBalls.reduce(
      (sum, b) => sum + (b.runs || 0) + (b.extras || 0),
      0
    );
    const actualBucket = getBucket(overRuns);
    const actualIdx = BUCKETS.indexOf(actualBucket);

    const pending = await tx.$queryRaw`
      SELECT "id", "bucket"
      FROM "Prediction"
      WHERE "matchId" = ${matchId}
        AND "innings" = ${innings}
        AND "over" = ${over}
        AND "points" IS NULL
      FOR UPDATE
    `;

    if (pending.length === 0) {
      return { scored: 0, skipped: false, actualBucket, overRuns };
    }

    let scored = 0;
    for (const p of pending) {
      const predIdx = BUCKETS.indexOf(p.bucket);
      const diff = predIdx === -1 ? 2 : Math.abs(predIdx - actualIdx);
      const points = diff === 0 ? 10 : diff === 1 ? 3 : 0;
      const updated = await tx.prediction.updateMany({
        where: { id: p.id, points: null },
        data: { points },
      });
      scored += updated.count;
    }

    return { scored, skipped: false, actualBucket, overRuns };
  }, { maxWait: 10000, timeout: 15000 });

  if (result.scored > 0) {
    const leaderboard = await getMatchLeaderboard(matchId);
    const projectedInnings =
      matchId === DEMO_MATCH_ID && innings > 2 ? (innings % 2 === 1 ? 1 : 2) : innings;
    broadcastEvent(matchId, {
      type: 'leaderboard_update',
      matchId,
      innings: projectedInnings,
      ...(matchId === DEMO_MATCH_ID && innings > 2 ? { rawInnings: innings } : {}),
      over,
      actualBucket: result.actualBucket,
      overRuns: result.overRuns,
      scored: result.scored,
      leaderboard,
    });
  }

  return result;
}

// POST /api/matches/:id/predictions
router.post('/:id/predictions', requireAuth, requireRole('FAN', 'ADMIN'), async (req, res) => {
  const parsed = predictionSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      error: 'Invalid prediction payload',
      details: parsed.error.flatten(),
    });
  }

  const matchId = req.params.id;
  const { innings, over, bucket } = parsed.data;

  try {
    const prediction = await prisma.$transaction(async (tx) => {
      // Serialize concurrent prediction submissions and ball commits for this match
      const matchRows = await tx.$queryRaw`
        SELECT "id", "status" FROM "Match" WHERE "id" = ${matchId} FOR UPDATE
      `;
      if (matchRows.length === 0) {
        throw new HttpError(404, 'Match not found');
      }
      if (matchRows[0].status === 'COMPLETED') {
        throw new HttpError(409, 'Match is already completed; predictions are closed');
      }

      let cycle = null;
      let rawInnings = innings;
      let allBalls;

      if (matchId === DEMO_MATCH_ID) {
        const maxAgg = await tx.ball.aggregate({
          where: { matchId },
          _max: { innings: true },
        });
        cycle = resolveDemoCycleWindow(matchId, maxAgg._max.innings ?? 0);
        if (cycle) {
          rawInnings = cycle.cycleStartInn + (innings - 1);
          const cycleRows = await tx.ball.findMany({
            where: {
              matchId,
              innings: { in: [cycle.cycleStartInn, cycle.cycleEndInn] },
            },
            select: {
              innings: true,
              over: true,
              runs: true,
              extras: true,
              wickets: true,
              isLegal: true,
            },
          });
          allBalls = cycleRows.map((b) => ({
            ...b,
            innings: b.innings === cycle.cycleStartInn ? 1 : 2,
          }));
        } else {
          allBalls = await tx.ball.findMany({
            where: { matchId },
            select: {
              innings: true,
              over: true,
              runs: true,
              extras: true,
              wickets: true,
              isLegal: true,
            },
          });
        }
      } else {
        allBalls = await tx.ball.findMany({
          where: { matchId },
          select: {
            innings: true,
            over: true,
            runs: true,
            extras: true,
            wickets: true,
            isLegal: true,
          },
        });
      }

      const completion = getMatchCompletion(allBalls);
      if (completion.matchComplete) {
        throw new HttpError(409, 'Match is already completed; predictions are closed');
      }

      if (innings === 1 && (completion.inn1Complete || completion.inn2Started)) {
        throw new HttpError(409, 'Innings 1 has already ended; predictions are closed');
      }
      if (innings === 2 && completion.inn2Complete) {
        throw new HttpError(409, 'Innings 2 has already ended; predictions are closed');
      }

      // Lock when the target over (or a later over in the same innings) has started
      const started = allBalls.some((b) => b.innings === innings && b.over >= over);
      if (started) {
        throw new HttpError(409, 'Over has already started; predictions are locked');
      }

      const created = await tx.prediction.create({
        data: {
          userId: req.user.id,
          matchId,
          innings: rawInnings,
          over,
          bucket,
          points: null,
        },
      });

      return cycle
        ? { ...created, innings, rawInnings, demoCycle: cycle.demoCycle }
        : created;
    }, { maxWait: 10000, timeout: 15000 });

    return res.status(201).json({ prediction });
  } catch (err) {
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message });
    }
    if (err.code === 'P2002') {
      return res.status(409).json({
        error: 'You already submitted a prediction for this over',
      });
    }
    if (err.code === 'P2003') {
      return res.status(404).json({ error: 'Match not found' });
    }
    console.error('Prediction error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/matches/:id/leaderboard
router.get('/:id/leaderboard', async (req, res) => {
  try {
    const leaderboard = await getMatchLeaderboard(req.params.id);
    return res.json({ leaderboard });
  } catch (err) {
    console.error('Leaderboard error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
