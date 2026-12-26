import { Router } from 'express';
import prisma from '../lib/prisma.js';
import { computeScoreboard } from '../lib/scoreboard.js';
import { buildMatchScorecard } from '../lib/cricketEngine.js';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { simulateNextBall } from '../services/ballSimulator.js';

const router = Router();

router.get('/', async (_req, res) => {
  try {
    const [matches, grouped, lastSeqRows] = await Promise.all([
      prisma.match.findMany({
        orderBy: { createdAt: 'asc' },
        select: { id: true, title: true, status: true, createdAt: true },
      }),
      prisma.ball.groupBy({
        by: ['matchId', 'innings', 'isLegal'],
        _sum: { runs: true, extras: true, wickets: true },
        _count: { _all: true },
      }),
      prisma.ball.groupBy({
        by: ['matchId'],
        _max: { seq: true },
      }),
    ]);

    const lastSeqMap = new Map(lastSeqRows.map((r) => [r.matchId, r._max.seq ?? 0]));

    // Build per-match synthetic summary rows matching computeScoreboard()'s exact contract
    const aggMap = new Map();
    for (const row of grouped) {
      if (!aggMap.has(row.matchId)) aggMap.set(row.matchId, new Map());
      const byInn = aggMap.get(row.matchId);
      const cur = byInn.get(row.innings) || {
        innings: row.innings,
        battingRuns: 0,
        extras: 0,
        wickets: 0,
        legalBalls: 0,
      };
      cur.battingRuns += row._sum.runs ?? 0;
      cur.extras += row._sum.extras ?? 0;
      cur.wickets += row._sum.wickets ?? 0;
      if (row.isLegal) cur.legalBalls += row._count._all ?? 0;
      byInn.set(row.innings, cur);
    }

    const toSummary = (s) => {
      const total = s.battingRuns + s.extras;
      const completedOvers = Math.floor(s.legalBalls / 6);
      const ballsInOver = s.legalBalls % 6;
      return {
        runs: total,
        battingRuns: s.battingRuns,
        wickets: s.wickets,
        extras: s.extras,
        legalBalls: s.legalBalls,
        completedOvers,
        ballsInOver,
        overs: `${completedOvers}.${ballsInOver}`,
        runRate: s.legalBalls === 0 ? '0.00' : ((total * 6) / s.legalBalls).toFixed(2),
      };
    };

    return res.json({
      matches: matches.map((match) => {
        const byInn = aggMap.get(match.id) || new Map();
        const innings = [...byInn.values()]
          .sort((a, b) => a.innings - b.innings)
          .map((inn) => ({
            innings: inn.innings,
            ...toSummary(inn),
          }));

        const totals = innings.reduce(
          (acc, inn) => ({
            battingRuns: acc.battingRuns + inn.battingRuns,
            extras: acc.extras + inn.extras,
            wickets: acc.wickets + inn.wickets,
            legalBalls: acc.legalBalls + inn.legalBalls,
          }),
          { battingRuns: 0, extras: 0, wickets: 0, legalBalls: 0 }
        );

        return {
          ...match,
          lastSeq: lastSeqMap.get(match.id) ?? 0,
          scoreboard: {
            ...toSummary(totals),
            innings,
          },
        };
      }),
    });
  } catch (err) {
    console.error('GET /api/matches error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id', async (req, res) => {
  try {
    const matchId = req.params.id;
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: {
        id: true,
        title: true,
        status: true,
        venue: true,
        format: true,
        oversLimit: true,
        teamAId: true,
        teamBId: true,
        tossWinnerId: true,
        tossDecision: true,
        createdAt: true,
      },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const [grouped, agg] = await Promise.all([
      prisma.ball.groupBy({
        by: ['innings', 'isLegal'],
        where: { matchId },
        _sum: { runs: true, extras: true, wickets: true },
        _count: { _all: true },
      }),
      prisma.ball.aggregate({
        where: { matchId },
        _max: { seq: true },
      }),
    ]);

    const byInn = new Map();
    for (const row of grouped) {
      const cur = byInn.get(row.innings) || {
        innings: row.innings,
        battingRuns: 0,
        extras: 0,
        wickets: 0,
        legalBalls: 0,
      };
      cur.battingRuns += row._sum.runs ?? 0;
      cur.extras += row._sum.extras ?? 0;
      cur.wickets += row._sum.wickets ?? 0;
      if (row.isLegal) cur.legalBalls += row._count._all ?? 0;
      byInn.set(row.innings, cur);
    }

    const toSummary = (s) => {
      const total = s.battingRuns + s.extras;
      const completedOvers = Math.floor(s.legalBalls / 6);
      const ballsInOver = s.legalBalls % 6;
      return {
        runs: total,
        battingRuns: s.battingRuns,
        wickets: s.wickets,
        extras: s.extras,
        legalBalls: s.legalBalls,
        completedOvers,
        ballsInOver,
        overs: `${completedOvers}.${ballsInOver}`,
        runRate: s.legalBalls === 0 ? '0.00' : ((total * 6) / s.legalBalls).toFixed(2),
      };
    };

    const innings = [...byInn.values()]
      .sort((a, b) => a.innings - b.innings)
      .map((inn) => ({
        innings: inn.innings,
        ...toSummary(inn),
      }));

    const totals = innings.reduce(
      (acc, inn) => ({
        battingRuns: acc.battingRuns + inn.battingRuns,
        extras: acc.extras + inn.extras,
        wickets: acc.wickets + inn.wickets,
        legalBalls: acc.legalBalls + inn.legalBalls,
      }),
      { battingRuns: 0, extras: 0, wickets: 0, legalBalls: 0 }
    );

    return res.json({
      ...match,
      lastSeq: agg._max.seq ?? 0,
      scoreboard: {
        ...toSummary(totals),
        innings,
      },
    });
  } catch (err) {
    console.error('GET /api/matches/:id error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id/balls', async (req, res) => {
  try {
    const parsedSince = Number(req.query.since ?? 0);
    const since = Number.isSafeInteger(parsedSince) && parsedSince >= 0 ? parsedSince : 0;
    const balls = await prisma.ball.findMany({
      where: { matchId: req.params.id, seq: { gt: since } },
      orderBy: { seq: 'asc' },
      include: { commentary: { select: { text: true } } },
    });

    return res.json({
      balls: balls.map(({ commentary, ...ball }) => ({
        ...ball,
        commentary: commentary?.text ?? null,
      })),
    });
  } catch (err) {
    console.error('GET /api/matches/:id/balls error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.get('/:id/scorecard', async (req, res) => {
  try {
    const match = await prisma.match.findUnique({
      where: { id: req.params.id },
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
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const balls = await prisma.ball.findMany({
      where: { matchId: req.params.id },
      orderBy: { seq: 'asc' },
    });

    return res.json(buildMatchScorecard(match, balls));
  } catch (err) {
    console.error('GET /api/matches/:id/scorecard error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/simulate', requireAuth, requireAdmin, async (req, res) => {
  try {
    const match = await prisma.match.findUnique({ where: { id: req.params.id } });
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const ball = await simulateNextBall(req.params.id);
    return res.status(201).json({ ball });
  } catch (err) {
    if (err.status === 404 || err.status === 409) {
      return res.status(err.status).json({ error: err.message });
    }
    console.error('POST /api/matches/:id/simulate error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
