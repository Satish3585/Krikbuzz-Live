import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { computeScoreboard } from '../lib/scoreboard.js';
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
      select: { id: true, title: true, status: true },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const balls = await prisma.ball.findMany({
      where: { matchId },
      orderBy: { seq: 'asc' },
    });

    const board = computeScoreboard(balls);
    const activeInningsEntry = board.innings.at(-1) || null;
    const activeInningsBalls = activeInningsEntry
      ? balls.filter((b) => b.innings === activeInningsEntry.innings)
      : [];
    const activeDetails = computeInningsExtras(activeInningsBalls);
    const matchDetails = computeInningsExtras(balls);

    const stats = {
      matchId,
      title: match.title,
      status: match.status,
      totalBallsRecorded: balls.length,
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
      last6Balls: balls.slice(-6).map((b) => ({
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
