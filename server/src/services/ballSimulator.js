import prisma from '../lib/prisma.js';
import { broadcastBall, broadcastEvent } from '../lib/wsHub.js';
import {
  getMatchCompletion,
  MAX_INNINGS,
  MAX_LEGAL_BALLS_PER_INNINGS,
  MAX_WICKETS_PER_INNINGS,
} from '../lib/scoreboard.js';
import {
  deriveInningsCrease,
  generateRealisticDelivery,
  getInningsTeams,
} from '../lib/cricketEngine.js';
import { ensureMatchWithDemoSquads, PLAYER_DEMO_MATCH_ID } from './demoSeed.js';
import { generateBallCommentary, generateFallbackCommentary } from './ai.js';
import { scoreOverPredictions } from '../routes/predictions.js';

export const DEMO_MATCH_ID = 'demo';
export const LIVE_DEMO_MATCH_ID = process.env.SIMULATOR_MATCH_ID?.trim() || DEMO_MATCH_ID;
export const SIMULATOR_INTERVAL_MS = 3000;
export { MAX_LEGAL_BALLS_PER_INNINGS, MAX_INNINGS, MAX_WICKETS_PER_INNINGS };

let timer = null;
let isStarting = false;
let isTicking = false;

function generateRandomDelivery() {
  const roll = Math.random();
  if (roll < 0.06) return { runs: 0, extras: 1, wickets: 0, isLegal: false };
  if (roll < 0.12) return { runs: 0, extras: 0, wickets: 1, isLegal: true };
  if (roll < 0.40) return { runs: 0, extras: 0, wickets: 0, isLegal: true };
  if (roll < 0.70) return { runs: 1, extras: 0, wickets: 0, isLegal: true };
  if (roll < 0.82) return { runs: 2, extras: 0, wickets: 0, isLegal: true };
  if (roll < 0.94) return { runs: 4, extras: 0, wickets: 0, isLegal: true };
  return { runs: 6, extras: 0, wickets: 0, isLegal: true };
}

export async function ensureDemoMatch(
  matchId = LIVE_DEMO_MATCH_ID,
  title = matchId === DEMO_MATCH_ID
    ? 'IND vs AUS - Live Demo T20'
    : 'MMX vs SST - Live Player-Aware Demo T20'
) {
  if (matchId === DEMO_MATCH_ID) {
    return prisma.match.upsert({
      where: { id: matchId },
      update: { status: 'LIVE' },
      create: { id: matchId, title, status: 'LIVE' },
    });
  }
  return ensureMatchWithDemoSquads(matchId, { title });
}

export async function persistBallCommentary(ball) {
  if (!ball?.id || !ball?.matchId) return null;

  try {
    // Prevent duplicate commentary generation for the same delivery
    const existing = await prisma.aICommentary.findUnique({
      where: { ballId: ball.id },
    });
    if (existing) return existing;

    const aiText = await generateBallCommentary(ball);
    const text = aiText || generateFallbackCommentary(ball);
    if (!text) return null;

    const saved = await prisma.aICommentary.create({
      data: {
        matchId: ball.matchId,
        ballId: ball.id,
        text,
      },
    });

    broadcastEvent(ball.matchId, {
      type: 'commentary',
      matchId: ball.matchId,
      ballId: ball.id,
      seq: ball.seq,
      innings: ball.innings,
      over: ball.over,
      ball: ball.ball,
      text: saved.text,
      createdAt: saved.createdAt,
    });

    return saved;
  } catch (err) {
    // Another concurrent worker already saved commentary for this delivery
    if (err.code === 'P2002') {
      return prisma.aICommentary.findUnique({ where: { ballId: ball.id } });
    }
    console.error('Commentary persistence error:', err.message);
    return null;
  }
}

export async function simulateNextBall(matchId = DEMO_MATCH_ID, customDelivery = null) {
  const delivery = customDelivery ? generateRealisticDelivery(customDelivery) : generateRealisticDelivery();

  const isLoopingDemo = matchId === DEMO_MATCH_ID;

  const created = await prisma.$transaction(async (tx) => {
    // Lock match row to serialize concurrent prediction locking and ball commits
    const matchRows = await tx.$queryRaw`
      SELECT "id", "status", "teamAId", "teamBId", "tossWinnerId", "tossDecision"
      FROM "Match"
      WHERE "id" = ${matchId}
      FOR UPDATE
    `;
    if (matchRows.length === 0) {
      const err = new Error('Match not found');
      err.status = 404;
      throw err;
    }
    if (!isLoopingDemo && matchRows[0].status === 'COMPLETED') {
      const err = new Error('Match is already completed; no further deliveries allowed');
      err.status = 409;
      throw err;
    }

    let nextSeq = 1;
    let innings = 1;
    let currentLegal = 0;
    let allBalls = [];

    if (isLoopingDemo) {
      // Continuous official `demo` mode: O(1) aggregate queries so 2,400+ historical balls
      // never slow down or time out the 3-second simulator transaction.
      const maxAgg = await tx.ball.aggregate({
        where: { matchId },
        _max: { seq: true, innings: true },
      });
      nextSeq = (maxAgg._max.seq ?? 0) + 1;
      const maxInnings = maxAgg._max.innings ?? 0;

      if (maxInnings === 0) {
        innings = 1;
        currentLegal = 0;
      } else {
        const [activeLegal, activeWicketAgg] = await Promise.all([
          tx.ball.count({
            where: { matchId, innings: maxInnings, isLegal: true },
          }),
          tx.ball.aggregate({
            where: { matchId, innings: maxInnings },
            _sum: { wickets: true },
          }),
        ]);
        const activeWickets = activeWicketAgg._sum.wickets ?? 0;
        const activeFinished =
          activeLegal >= MAX_LEGAL_BALLS_PER_INNINGS ||
          activeWickets >= MAX_WICKETS_PER_INNINGS;
        if (activeFinished) {
          innings = maxInnings + 1;
          currentLegal = 0;
        } else {
          innings = maxInnings;
          currentLegal = activeLegal;
        }
      }
      if (matchRows[0].status !== 'LIVE') {
        await tx.match.update({
          where: { id: matchId },
          data: { status: 'LIVE' },
        });
      }
    } else {
      // Single query gives seq, innings state, wickets, legal balls, chase status, and player crease
      allBalls = await tx.ball.findMany({
        where: { matchId },
        orderBy: { seq: 'asc' },
        select: {
          seq: true,
          innings: true,
          over: true,
          ball: true,
          runs: true,
          extras: true,
          wickets: true,
          isLegal: true,
          strikerId: true,
          nonStrikerId: true,
          bowlerId: true,
          dismissedPlayerId: true,
          extraType: true,
          wicketType: true,
        },
      });

      const latestBall = allBalls.at(-1) || null;
      nextSeq = latestBall ? latestBall.seq + 1 : 1;
      innings = latestBall ? latestBall.innings : 1;

      const completion = getMatchCompletion(allBalls);

      // If match already finished (chase reached, 10 wickets, or 120 legal balls in innings 2)
      if (completion.matchComplete) {
        await tx.match.update({
          where: { id: matchId },
          data: { status: 'COMPLETED' },
        });
        return { __completed: true };
      }

      currentLegal = completion.inn1.legalBalls;
      if (innings === 1 && completion.inn1Complete) {
        innings = 2;
        currentLegal = 0;
      } else if (innings >= MAX_INNINGS) {
        currentLegal = completion.inn2.legalBalls;
      }
    }

    const over = Math.floor(currentLegal / 6);
    const ballNumber = (currentLegal % 6) + 1;

    // Derive player IDs only when match has team metadata & squads (legacy/demo stays NULL)
    let strikerId = null;
    let nonStrikerId = null;
    let bowlerId = null;
    let dismissedPlayerId = null;
    let extraType = delivery.extraType;
    let wicketType = delivery.wicketType;

    const hasTeams = Boolean(matchRows[0].teamAId && matchRows[0].teamBId);
    const squad = hasTeams
      ? await tx.matchSquadPlayer.findMany({
          where: { matchId },
          include: { player: true },
          orderBy: { battingOrder: 'asc' },
        })
      : [];

    if (squad.length > 0 && hasTeams) {
      const matchMeta = {
        ...matchRows[0],
        teamA: { id: matchRows[0].teamAId },
        teamB: { id: matchRows[0].teamBId },
      };
      const { battingTeam, bowlingTeam } = getInningsTeams(matchMeta, innings);
      const battingSquad = squad.filter((s) => s.teamId === battingTeam?.id);
      const bowlingSquad = squad.filter((s) => s.teamId === bowlingTeam?.id);
      const innBalls = allBalls.filter((b) => b.innings === innings);

      const crease = deriveInningsCrease(innBalls, battingSquad, bowlingSquad);
      strikerId = crease.striker?.id || null;
      nonStrikerId = crease.nonStriker?.id || null;
      bowlerId = crease.bowler?.id || null;

      if ((delivery.wickets ?? 0) > 0) {
        if (wicketType === 'RUN_OUT' && delivery.dismissNonStriker && nonStrikerId) {
          dismissedPlayerId = nonStrikerId;
        } else {
          dismissedPlayerId = strikerId;
        }
        if (!wicketType) {
          wicketType = extraType === 'NO_BALL' ? 'RUN_OUT' : 'CAUGHT';
        }
      } else {
        wicketType = null;
      }
    } else if (!customDelivery) {
      // Preserve legacy anonymous delivery shape for non-squad matches
      extraType = null;
      wicketType = null;
    }

    const ball = await tx.ball.create({
      data: {
        matchId,
        seq: nextSeq,
        innings,
        over,
        ball: ballNumber,
        runs: delivery.runs,
        extras: delivery.extras,
        wickets: delivery.wickets,
        isLegal: delivery.isLegal,
        strikerId,
        nonStrikerId,
        bowlerId,
        dismissedPlayerId,
        extraType,
        wicketType,
      },
    });

    // Mark match COMPLETED immediately if this delivery finishes Innings 2 (non-demo matches only)
    if (!isLoopingDemo && innings >= MAX_INNINGS) {
      const updatedCompletion = getMatchCompletion([...allBalls, ball]);
      if (updatedCompletion.matchComplete) {
        await tx.match.update({
          where: { id: matchId },
          data: { status: 'COMPLETED' },
        });
      }
    }

    return ball;
  }, { maxWait: 10000, timeout: 15000 });

  if (created?.__completed) {
    const err = new Error('Match is already completed; all innings are finished');
    err.status = 409;
    throw err;
  }

  // Broadcast the persisted ball immediately so slow AI commentary never delays live delivery
  broadcastBall(matchId, created);

  // Fire-and-forget asynchronous AI commentary persisted to PostgreSQL
  persistBallCommentary(created).catch((err) => {
    console.error('Async commentary error:', err.message);
  });

  // Score predictions when an over completes (6th legal ball)
  if (created.isLegal && created.ball === 6) {
    try {
      await scoreOverPredictions(matchId, created.innings, created.over);
    } catch (err) {
      console.error('Prediction scoring error:', err.message);
    }
  }

  return created;
}

export async function startDemoSimulator(matchId = LIVE_DEMO_MATCH_ID) {
  if (timer || isStarting) return;
  isStarting = true;
  try {
    const match = await ensureDemoMatch(matchId);
    if (match.status === 'COMPLETED') {
      console.log(`Match "${matchId}" is already completed; simulator not started.`);
      return;
    }
    if (timer) return;
    console.log(`Ball simulator started for match "${matchId}" (every ${SIMULATOR_INTERVAL_MS}ms)`);

    timer = setInterval(async () => {
      if (isTicking) return;
      isTicking = true;
      try {
        await simulateNextBall(matchId);
      } catch (err) {
        if (err.status === 409) {
          console.log(`Match "${matchId}" completed; stopping simulator.`);
          stopDemoSimulator();
        } else {
          console.error('Simulator tick error:', err.message);
        }
      } finally {
        isTicking = false;
      }
    }, SIMULATOR_INTERVAL_MS);
  } finally {
    isStarting = false;
  }
}

export function stopDemoSimulator() {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  isStarting = false;
}
