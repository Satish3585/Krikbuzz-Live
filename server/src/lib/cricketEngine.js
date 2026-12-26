import { MAX_LEGAL_BALLS_PER_INNINGS, MAX_WICKETS_PER_INNINGS, summarizeInnings } from './scoreboard.js';

export const FICTIONAL_DEMO_TEAMS = [
  {
    code: 'MMX',
    name: 'Mumbai Mavericks (Demo)',
    shortName: 'MMX',
    players: [
      { name: 'Aarav Deshmukh', role: 'BATTER', battingOrder: 1, isCaptain: true, isKeeper: false },
      { name: 'Rohan Kulkarni', role: 'WICKETKEEPER', battingOrder: 2, isCaptain: false, isKeeper: true },
      { name: 'Kabir Mehta', role: 'BATTER', battingOrder: 3, isCaptain: false, isKeeper: false },
      { name: 'Devansh Nair', role: 'BATTER', battingOrder: 4, isCaptain: false, isKeeper: false },
      { name: 'Siddharth Rao', role: 'ALL_ROUNDER', battingOrder: 5, isCaptain: false, isKeeper: false },
      { name: 'Vihaan Joshi', role: 'ALL_ROUNDER', battingOrder: 6, isCaptain: false, isKeeper: false },
      { name: 'Arjun Verma', role: 'ALL_ROUNDER', battingOrder: 7, isCaptain: false, isKeeper: false },
      { name: 'Pranav Iyer', role: 'BOWLER', battingOrder: 8, isCaptain: false, isKeeper: false },
      { name: 'Kunal Bansal', role: 'BOWLER', battingOrder: 9, isCaptain: false, isKeeper: false },
      { name: 'Nikhil Sharma', role: 'BOWLER', battingOrder: 10, isCaptain: false, isKeeper: false },
      { name: 'Tushar Patel', role: 'BOWLER', battingOrder: 11, isCaptain: false, isKeeper: false },
    ],
  },
  {
    code: 'SST',
    name: 'Sydney Strikers (Demo)',
    shortName: 'SST',
    players: [
      { name: 'Liam Mercer', role: 'BATTER', battingOrder: 1, isCaptain: true, isKeeper: false },
      { name: 'Noah Callahan', role: 'WICKETKEEPER', battingOrder: 2, isCaptain: false, isKeeper: true },
      { name: 'Ethan Gallagher', role: 'BATTER', battingOrder: 3, isCaptain: false, isKeeper: false },
      { name: 'Jack Thornton', role: 'BATTER', battingOrder: 4, isCaptain: false, isKeeper: false },
      { name: 'Oliver Hayes', role: 'ALL_ROUNDER', battingOrder: 5, isCaptain: false, isKeeper: false },
      { name: 'Mason Brooks', role: 'ALL_ROUNDER', battingOrder: 6, isCaptain: false, isKeeper: false },
      { name: 'Lucas Bennett', role: 'ALL_ROUNDER', battingOrder: 7, isCaptain: false, isKeeper: false },
      { name: 'Caleb Dawson', role: 'BOWLER', battingOrder: 8, isCaptain: false, isKeeper: false },
      { name: 'Ryan Fletcher', role: 'BOWLER', battingOrder: 9, isCaptain: false, isKeeper: false },
      { name: 'Samir Reid', role: 'BOWLER', battingOrder: 10, isCaptain: false, isKeeper: false },
      { name: 'Harry Sutton', role: 'BOWLER', battingOrder: 11, isCaptain: false, isKeeper: false },
    ],
  },
];

export const MAX_LEGAL_BALLS_PER_BOWLER = 24; // 4 overs in T20

const NON_NO_BALL_DISMISSALS = ['BOWLED', 'CAUGHT', 'LBW', 'STUMPED', 'HIT_WICKET'];

export function generateRealisticDelivery(customDelivery = null) {
  if (customDelivery) {
    const extraType = customDelivery.extraType ?? null;
    const isLegal =
      typeof customDelivery.isLegal === 'boolean'
        ? customDelivery.isLegal
        : extraType !== 'WIDE' && extraType !== 'NO_BALL';
    let wicketType = customDelivery.wicketType ?? null;
    if ((customDelivery.wickets ?? 0) > 0 && !wicketType) {
      wicketType = extraType === 'NO_BALL' ? 'RUN_OUT' : 'CAUGHT';
    }
    if (extraType === 'NO_BALL' && NON_NO_BALL_DISMISSALS.includes(wicketType)) {
      wicketType = 'RUN_OUT';
    }
    return {
      runs: customDelivery.runs ?? 0,
      extras: customDelivery.extras ?? 0,
      wickets: customDelivery.wickets ?? 0,
      isLegal,
      extraType,
      wicketType,
      dismissNonStriker: Boolean(customDelivery.dismissNonStriker),
    };
  }

  const roll = Math.random();
  if (roll < 0.04) {
    return { runs: 0, extras: 1, wickets: 0, isLegal: false, extraType: 'WIDE', wicketType: null };
  }
  if (roll < 0.06) {
    return { runs: 1, extras: 1, wickets: 0, isLegal: false, extraType: 'NO_BALL', wicketType: null };
  }
  if (roll < 0.08) {
    return { runs: 0, extras: 1, wickets: 0, isLegal: true, extraType: 'LEG_BYE', wicketType: null };
  }
  if (roll < 0.09) {
    return { runs: 0, extras: 2, wickets: 0, isLegal: true, extraType: 'BYE', wicketType: null };
  }
  if (roll < 0.145) {
    const wRoll = Math.random();
    const wicketType =
      wRoll < 0.4 ? 'CAUGHT' : wRoll < 0.65 ? 'BOWLED' : wRoll < 0.8 ? 'LBW' : wRoll < 0.9 ? 'RUN_OUT' : 'STUMPED';
    return {
      runs: 0,
      extras: 0,
      wickets: 1,
      isLegal: true,
      extraType: null,
      wicketType,
      dismissNonStriker: wicketType === 'RUN_OUT' && Math.random() < 0.45,
    };
  }
  if (roll < 0.40) return { runs: 0, extras: 0, wickets: 0, isLegal: true, extraType: null, wicketType: null };
  if (roll < 0.70) return { runs: 1, extras: 0, wickets: 0, isLegal: true, extraType: null, wicketType: null };
  if (roll < 0.83) return { runs: 2, extras: 0, wickets: 0, isLegal: true, extraType: null, wicketType: null };
  if (roll < 0.94) return { runs: 4, extras: 0, wickets: 0, isLegal: true, extraType: null, wicketType: null };
  return { runs: 6, extras: 0, wickets: 0, isLegal: true, extraType: null, wicketType: null };
}

export function getInningsTeams(match, innings) {
  if (!match?.teamA || !match?.teamB) {
    return { battingTeam: null, bowlingTeam: null };
  }
  const teamABatsFirst =
    !match.tossWinnerId || !match.tossDecision
      ? true
      : match.tossWinnerId === match.teamA.id
      ? match.tossDecision === 'BAT'
      : match.tossDecision === 'BOWL';

  const firstBatting = teamABatsFirst ? match.teamA : match.teamB;
  const firstBowling = teamABatsFirst ? match.teamB : match.teamA;

  return innings % 2 === 1
    ? { battingTeam: firstBatting, bowlingTeam: firstBowling }
    : { battingTeam: firstBowling, bowlingTeam: firstBatting };
}

export function getBowlingCandidates(squadEntries) {
  const dedicated = squadEntries.filter(
    (s) => s.player.role === 'BOWLER' || s.player.role === 'ALL_ROUNDER'
  );
  if (dedicated.length >= 5) return dedicated;
  return squadEntries.filter((s) => !s.isKeeper);
}

export function pickNextBowler(bowlingCandidates, lastOverBowlerId, bowlerLegalCounts, overIndex) {
  const eligible = bowlingCandidates.filter((entry) => {
    const used = bowlerLegalCounts.get(entry.playerId) || 0;
    return used < MAX_LEGAL_BALLS_PER_BOWLER && entry.playerId !== lastOverBowlerId;
  });

  if (eligible.length > 0) {
    // Rotate evenly by choosing bowlers with fewest balls bowled so far, breaking ties stably
    eligible.sort((a, b) => {
      const diff = (bowlerLegalCounts.get(a.playerId) || 0) - (bowlerLegalCounts.get(b.playerId) || 0);
      if (diff !== 0) return diff;
      return ((a.battingOrder + overIndex) % bowlingCandidates.length) -
        ((b.battingOrder + overIndex) % bowlingCandidates.length);
    });
    return eligible[0].player;
  }

  // Fallback only if fewer than 5 eligible bowlers exist in a custom minimal test squad
  const underLimit = bowlingCandidates.filter(
    (entry) => (bowlerLegalCounts.get(entry.playerId) || 0) < MAX_LEGAL_BALLS_PER_BOWLER
  );
  return (underLimit[0] || bowlingCandidates[0])?.player || null;
}

export function deriveInningsCrease(inningsBalls, battingSquad, bowlingSquad) {
  const sortedBatters = [...battingSquad].sort((a, b) => a.battingOrder - b.battingOrder);
  const bowlers = getBowlingCandidates(bowlingSquad);
  if (sortedBatters.length < 2 || bowlers.length === 0) {
    return { striker: null, nonStriker: null, bowler: null, dismissedIds: new Set() };
  }

  const playerMap = new Map();
  for (const s of [...sortedBatters, ...bowlingSquad]) {
    playerMap.set(s.playerId, s.player);
  }

  let strikerId = sortedBatters[0].playerId;
  let nonStrikerId = sortedBatters[1].playerId;
  let nextBatterIdx = 2;
  const dismissedIds = new Set();
  const bowlerLegalCounts = new Map();
  let currentOver = 0;
  let lastOverBowlerId = null;
  let currentBowlerId = pickNextBowler(bowlers, null, bowlerLegalCounts, 0)?.id || null;
  let legalBallsInCurrentOver = 0;

  for (const b of inningsBalls) {
    if (b.bowlerId) {
      currentBowlerId = b.bowlerId;
    }
    if (b.strikerId) strikerId = b.strikerId;
    if (b.nonStrikerId) nonStrikerId = b.nonStrikerId;

    if (b.isLegal) {
      if (currentBowlerId) {
        bowlerLegalCounts.set(currentBowlerId, (bowlerLegalCounts.get(currentBowlerId) || 0) + 1);
      }
      legalBallsInCurrentOver += 1;
    }

    // Track dismissal and promote next unused batter
    if (b.wickets > 0) {
      const outId = b.dismissedPlayerId || strikerId;
      dismissedIds.add(outId);

      const replacement =
        nextBatterIdx < sortedBatters.length ? sortedBatters[nextBatterIdx++].playerId : null;
      if (outId === strikerId) {
        strikerId = replacement;
      } else if (outId === nonStrikerId) {
        nonStrikerId = replacement;
      }
    }

    // Rotate strike on odd batting runs (or odd bye/leg-bye extras)
    const runsForStrike =
      b.extraType === 'BYE' || b.extraType === 'LEG_BYE' ? b.extras || 0 : b.runs || 0;
    if (runsForStrike % 2 === 1 && strikerId && nonStrikerId) {
      [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
    }

    // End of over: rotate strike and select next eligible bowler
    if (b.isLegal && legalBallsInCurrentOver >= 6) {
      if (strikerId && nonStrikerId) {
        [strikerId, nonStrikerId] = [nonStrikerId, strikerId];
      }
      lastOverBowlerId = currentBowlerId;
      currentOver += 1;
      legalBallsInCurrentOver = 0;
      currentBowlerId =
        pickNextBowler(bowlers, lastOverBowlerId, bowlerLegalCounts, currentOver)?.id || null;
    }
  }

  return {
    striker: strikerId ? playerMap.get(strikerId) || null : null,
    nonStriker: nonStrikerId ? playerMap.get(nonStrikerId) || null : null,
    bowler: currentBowlerId ? playerMap.get(currentBowlerId) || null : null,
    dismissedIds,
    bowlerLegalCounts,
  };
}

function formatDismissal(wicketType, bowlerName) {
  const b = bowlerName ? `b ${bowlerName}` : '';
  switch (wicketType) {
    case 'BOWLED':
      return b || 'bowled';
    case 'CAUGHT':
      return bowlerName ? `c & b ${bowlerName}` : 'caught';
    case 'LBW':
      return bowlerName ? `lbw b ${bowlerName}` : 'lbw';
    case 'STUMPED':
      return bowlerName ? `st b ${bowlerName}` : 'stumped';
    case 'HIT_WICKET':
      return bowlerName ? `hit wicket b ${bowlerName}` : 'hit wicket';
    case 'RUN_OUT':
      return 'run out';
    case 'RETIRED_HURT':
      return 'retired hurt';
    case 'OBSTRUCTING_FIELD':
      return 'obstructing the field';
    default:
      return bowlerName ? `out b ${bowlerName}` : 'out';
  }
}

export function buildMatchScorecard(match, balls) {
  const squad = match.squad || [];
  const hasPlayerData =
    squad.length > 0 && balls.some((b) => Boolean(b.strikerId || b.bowlerId));

  const playerMap = new Map();
  for (const s of squad) {
    playerMap.set(s.playerId, {
      id: s.player.id,
      name: s.player.name,
      role: s.player.role,
      teamId: s.teamId,
      battingOrder: s.battingOrder,
      isCaptain: s.isCaptain,
      isKeeper: s.isKeeper,
    });
  }

  const rawInningsNumbers = [...new Set(balls.map((b) => b.innings))].sort((a, b) => a - b);
  let effectiveBalls = balls;
  let demoCycle = null;

  if (match.id === 'demo' && rawInningsNumbers.some((n) => n > 2)) {
    const maxInn = rawInningsNumbers.at(-1);
    const cycleStartInn = maxInn % 2 === 1 ? maxInn : maxInn - 1;
    demoCycle = Math.floor((cycleStartInn - 1) / 2) + 1;
    effectiveBalls = balls
      .filter((b) => b.innings === cycleStartInn || b.innings === cycleStartInn + 1)
      .map((b) => ({
        ...b,
        innings: b.innings === cycleStartInn ? 1 : 2,
      }));
  }

  const inningsNumbers = [...new Set(effectiveBalls.map((b) => b.innings))].sort((a, b) => a - b);
  const isLegacy =
    demoCycle === null &&
    (inningsNumbers.some((n) => n > 2) ||
      inningsNumbers.some(
        (n) =>
          effectiveBalls.filter((b) => b.innings === n && b.isLegal).length >
          MAX_LEGAL_BALLS_PER_INNINGS
      ));

  const inningsSummaries = [];

  for (const innNum of inningsNumbers) {
    const innBalls = effectiveBalls
      .filter((b) => b.innings === innNum)
      .sort((a, b) => a.seq - b.seq);
    const summary = summarizeInnings(innBalls);
    const { battingTeam, bowlingTeam } = getInningsTeams(match, innNum);

    const extrasBreakdown = { wide: 0, noBall: 0, bye: 0, legBye: 0, unspecified: 0, total: 0 };
    const batStats = new Map();
    const bowlStats = new Map();
    const overBowlRuns = new Map(); // key: `${over}-${bowlerId}`
    const fallOfWickets = [];
    const partnerships = [];

    let cumRuns = 0;
    let cumWickets = 0;
    let pRuns = 0;
    let pBalls = 0;
    let pLegal = 0;
    let pBat1 = null;
    let pBat2 = null;

    const ensureBat = (pid) => {
      if (!pid || !playerMap.has(pid)) return null;
      if (!batStats.has(pid)) {
        const p = playerMap.get(pid);
        batStats.set(pid, {
          playerId: p.id,
          name: p.name,
          role: p.role,
          battingOrder: p.battingOrder,
          isCaptain: p.isCaptain,
          isKeeper: p.isKeeper,
          runs: 0,
          balls: 0,
          fours: 0,
          sixes: 0,
          isOut: false,
          dismissal: 'not out',
        });
      }
      return batStats.get(pid);
    };

    const ensureBowl = (pid) => {
      if (!pid || !playerMap.has(pid)) return null;
      if (!bowlStats.has(pid)) {
        const p = playerMap.get(pid);
        bowlStats.set(pid, {
          playerId: p.id,
          name: p.name,
          role: p.role,
          legalBalls: 0,
          maidens: 0,
          runs: 0,
          wickets: 0,
          wides: 0,
          noBalls: 0,
        });
      }
      return bowlStats.get(pid);
    };

    for (const b of innBalls) {
      const ballTotal = (b.runs || 0) + (b.extras || 0);
      cumRuns += ballTotal;
      pRuns += ballTotal;
      pBalls += 1;
      if (b.isLegal) pLegal += 1;
      if (b.strikerId) pBat1 = pBat1 || b.strikerId;
      if (b.nonStrikerId) pBat2 = pBat2 || b.nonStrikerId;

      if (b.extras > 0) {
        extrasBreakdown.total += b.extras;
        if (b.extraType === 'WIDE') extrasBreakdown.wide += b.extras;
        else if (b.extraType === 'NO_BALL') extrasBreakdown.noBall += b.extras;
        else if (b.extraType === 'BYE') extrasBreakdown.bye += b.extras;
        else if (b.extraType === 'LEG_BYE') extrasBreakdown.legBye += b.extras;
        else extrasBreakdown.unspecified += b.extras;
      }

      if (b.strikerId) {
        const bat = ensureBat(b.strikerId);
        if (bat) {
          if (b.extraType !== 'WIDE') bat.balls += 1;
          bat.runs += b.runs || 0;
          if (b.runs === 4) bat.fours += 1;
          if (b.runs === 6) bat.sixes += 1;
        }
      }
      if (b.nonStrikerId) ensureBat(b.nonStrikerId);

      if (b.bowlerId) {
        const bowl = ensureBowl(b.bowlerId);
        if (bowl) {
          if (b.isLegal) bowl.legalBalls += 1;
          const bowlerChargedRuns =
            b.extraType === 'BYE' || b.extraType === 'LEG_BYE' ? 0 : ballTotal;
          bowl.runs += bowlerChargedRuns;
          if (b.extraType === 'WIDE') bowl.wides += 1;
          if (b.extraType === 'NO_BALL') bowl.noBalls += 1;
          if (b.wickets > 0 && b.wicketType !== 'RUN_OUT' && b.wicketType !== 'RETIRED_HURT') {
            bowl.wickets += b.wickets;
          }

          const obKey = `${b.over}-${b.bowlerId}`;
          const ob = overBowlRuns.get(obKey) || { bowlerId: b.bowlerId, runs: 0, legalBalls: 0 };
          ob.runs += bowlerChargedRuns;
          if (b.isLegal) ob.legalBalls += 1;
          overBowlRuns.set(obKey, ob);
        }
      }

      if (b.wickets > 0) {
        cumWickets += b.wickets;
        const outId = b.dismissedPlayerId || b.strikerId || null;
        const outBat = outId ? ensureBat(outId) : null;
        const bowlerInfo = b.bowlerId ? playerMap.get(b.bowlerId) : null;
        if (outBat) {
          outBat.isOut = true;
          outBat.dismissal = formatDismissal(b.wicketType, bowlerInfo?.name || null);
        }

        fallOfWickets.push({
          wicket: cumWickets,
          score: cumRuns,
          over: `${b.over}.${b.ball}`,
          seq: b.seq,
          playerId: outId,
          playerName: outBat?.name || null,
          wicketType: b.wicketType || null,
        });

        partnerships.push({
          wicketNumber: cumWickets,
          runs: pRuns,
          balls: pBalls,
          legalBalls: pLegal,
          batter1: pBat1 ? playerMap.get(pBat1)?.name || null : null,
          batter2: pBat2 ? playerMap.get(pBat2)?.name || null : null,
        });
        pRuns = 0;
        pBalls = 0;
        pLegal = 0;
        pBat1 = null;
        pBat2 = null;
      }
    }

    if (pBalls > 0) {
      partnerships.push({
        wicketNumber: cumWickets + 1,
        runs: pRuns,
        balls: pBalls,
        legalBalls: pLegal,
        batter1: pBat1 ? playerMap.get(pBat1)?.name || null : null,
        batter2: pBat2 ? playerMap.get(pBat2)?.name || null : null,
        unbroken: true,
      });
    }

    for (const ob of overBowlRuns.values()) {
      if (ob.legalBalls >= 6 && ob.runs === 0 && bowlStats.has(ob.bowlerId)) {
        bowlStats.get(ob.bowlerId).maidens += 1;
      }
    }

    const batting = [...batStats.values()]
      .sort((a, b) => a.battingOrder - b.battingOrder)
      .map((row) => ({
        ...row,
        strikeRate: row.balls === 0 ? '0.00' : ((row.runs * 100) / row.balls).toFixed(2),
      }));

    const bowling = [...bowlStats.values()].map((row) => ({
      playerId: row.playerId,
      name: row.name,
      role: row.role,
      overs: `${Math.floor(row.legalBalls / 6)}.${row.legalBalls % 6}`,
      legalBalls: row.legalBalls,
      maidens: row.maidens,
      runs: row.runs,
      wickets: row.wickets,
      economy: row.legalBalls === 0 ? '0.00' : ((row.runs * 6) / row.legalBalls).toFixed(2),
      wides: row.wides,
      noBalls: row.noBalls,
    }));

    inningsSummaries.push({
      innings: innNum,
      battingTeam: battingTeam ? { id: battingTeam.id, code: battingTeam.code, name: battingTeam.name, shortName: battingTeam.shortName } : null,
      bowlingTeam: bowlingTeam ? { id: bowlingTeam.id, code: bowlingTeam.code, name: bowlingTeam.name, shortName: bowlingTeam.shortName } : null,
      ...summary,
      extrasBreakdown,
      batting,
      bowling,
      fallOfWickets,
      partnerships,
    });
  }

  const activeInningsNum = inningsSummaries.at(-1)?.innings || 1;
  const inn1 = inningsSummaries.find((i) => i.innings === 1) || null;
  const inn2 = inningsSummaries.find((i) => i.innings === 2) || null;

  let target = null;
  let result = null;

  if (!isLegacy && inn1) {
    const targetRuns = inn1.runs + 1;
    const inn2Runs = inn2?.runs || 0;
    const inn2Legal = inn2?.legalBalls || 0;
    const inn2Wickets = inn2?.wickets || 0;
    const chaseReached = Boolean(inn2 && inn2Runs > inn1.runs);
    const ballsRemaining = Math.max(0, MAX_LEGAL_BALLS_PER_INNINGS - inn2Legal);
    const runsNeeded = Math.max(0, targetRuns - inn2Runs);
    target = {
      target: targetRuns,
      runsNeeded,
      ballsRemaining,
      requiredRunRate:
        chaseReached || ballsRemaining === 0
          ? '0.00'
          : ((runsNeeded * 6) / ballsRemaining).toFixed(2),
      chaseReached,
    };

    const matchDone =
      match.status === 'COMPLETED' ||
      chaseReached ||
      inn2Wickets >= MAX_WICKETS_PER_INNINGS ||
      inn2Legal >= MAX_LEGAL_BALLS_PER_INNINGS;

    if (matchDone && inn2) {
      const inn1Name = inn1.battingTeam?.shortName || 'Innings 1 team';
      const inn2Name = inn2.battingTeam?.shortName || 'Innings 2 team';
      if (chaseReached) {
        const wktsLeft = Math.max(0, MAX_WICKETS_PER_INNINGS - inn2Wickets);
        result = `${inn2Name} won by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}`;
      } else if (inn2Runs === inn1.runs) {
        result = 'Match tied';
      } else {
        const margin = inn1.runs - inn2Runs;
        result = `${inn1Name} won by ${margin} run${margin === 1 ? '' : 's'}`;
      }
    }
  }

  let currentCrease = null;
  if (hasPlayerData) {
    const { battingTeam, bowlingTeam } = getInningsTeams(match, activeInningsNum);
    const activeBalls = effectiveBalls.filter((b) => b.innings === activeInningsNum);
    const battingSquad = battingTeam ? squad.filter((s) => s.teamId === battingTeam.id) : [];
    const bowlingSquad = bowlingTeam ? squad.filter((s) => s.teamId === bowlingTeam.id) : [];
    const derived = deriveInningsCrease(activeBalls, battingSquad, bowlingSquad);
    currentCrease = {
      innings: activeInningsNum,
      striker: derived.striker ? { id: derived.striker.id, name: derived.striker.name } : null,
      nonStriker: derived.nonStriker ? { id: derived.nonStriker.id, name: derived.nonStriker.name } : null,
      bowler: derived.bowler ? { id: derived.bowler.id, name: derived.bowler.name } : null,
    };
  }

  return {
    match: {
      id: match.id,
      title: match.title,
      status: match.status,
      venue: match.venue || null,
      format: match.format || null,
      oversLimit: match.oversLimit || null,
      teamA: match.teamA
        ? { id: match.teamA.id, code: match.teamA.code, name: match.teamA.name, shortName: match.teamA.shortName }
        : null,
      teamB: match.teamB
        ? { id: match.teamB.id, code: match.teamB.code, name: match.teamB.name, shortName: match.teamB.shortName }
        : null,
      tossWinner: match.tossWinner
        ? { id: match.tossWinner.id, code: match.tossWinner.code, name: match.tossWinner.name, shortName: match.tossWinner.shortName }
        : null,
      tossDecision: match.tossDecision || null,
      isLegacy,
      hasPlayerData,
      ...(demoCycle !== null ? { demoCycle } : {}),
    },
    currentInnings: activeInningsNum,
    currentCrease,
    target,
    result,
    innings: inningsSummaries,
  };
}
