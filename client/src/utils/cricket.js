export function computeInningsStats(balls, targetInnings = null) {
  if (!balls.length) {
    return {
      innings: 1,
      runs: 0,
      wickets: 0,
      extras: 0,
      legalBalls: 0,
      overs: "0.0",
      runRate: "0.00",
      currentOver: 0,
      fours: 0,
      sixes: 0,
      dots: 0,
      singles: 0,
    };
  }

  const innings = targetInnings ?? balls[balls.length - 1].innings;
  const innBalls = balls.filter((b) => b.innings === innings);

  let runs = 0;
  let wickets = 0;
  let extras = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dots = 0;
  let singles = 0;

  for (const b of innBalls) {
    runs += (b.runs || 0) + (b.extras || 0);
    extras += b.extras || 0;
    wickets = Math.min(10, wickets + (b.wickets || 0));
    if (b.isLegal) legalBalls += 1;
    if (b.runs === 4) fours += 1;
    if (b.runs === 6) sixes += 1;
    if (b.runs === 1) singles += 1;
    if (b.isLegal && b.runs === 0 && b.extras === 0 && b.wickets === 0) dots += 1;
  }

  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate = legalBalls === 0 ? "0.00" : (runs / (legalBalls / 6)).toFixed(2);
  const currentOver = Math.floor(legalBalls / 6);

  return {
    innings,
    runs,
    wickets,
    extras,
    legalBalls,
    overs,
    runRate,
    currentOver,
    fours,
    sixes,
    dots,
    singles,
  };
}

export function getAvailableInnings(balls) {
  return [...new Set(balls.map((b) => b.innings))].sort((a, b) => a - b);
}

export function isLegacyCorruptedMatch(balls) {
  if (!balls.length) return false;
  const inningsList = getAvailableInnings(balls);
  if (inningsList.some((inn) => inn > 2)) return true;
  for (const inn of inningsList) {
    const legal = balls.filter((b) => b.innings === inn && b.isLegal).length;
    if (legal > 120) return true;
  }
  return false;
}

/**
 * For the continuous official `demo` match (which keeps historical DB rows intact
 * while monotonically incrementing innings internally), project the active 2-innings
 * T20 cycle so the UI ONLY ever displays valid Innings 1 and Innings 2.
 */
export function getActiveT20ViewBalls(balls, matchId) {
  if (!balls.length) return { viewBalls: [], demoCycle: null, isContinuousDemo: false };
  if (matchId !== "demo") {
    return { viewBalls: balls, demoCycle: null, isContinuousDemo: false };
  }

  const maxInn = balls.reduce((m, b) => (b.innings > m ? b.innings : m), 1);
  if (maxInn <= 2) {
    return { viewBalls: balls, demoCycle: 1, isContinuousDemo: true };
  }

  // Pair innings into valid T20 cycles: (1,2) -> cycle 1, (3,4) -> cycle 2, ...
  const cycleStartInn = maxInn % 2 === 1 ? maxInn : maxInn - 1;
  const demoCycle = Math.floor((cycleStartInn - 1) / 2) + 1;

  const viewBalls = balls
    .filter((b) => b.innings === cycleStartInn || b.innings === cycleStartInn + 1)
    .map((b) => ({
      ...b,
      rawInnings: b.innings,
      innings: b.innings === cycleStartInn ? 1 : 2,
    }));

  return { viewBalls, demoCycle, isContinuousDemo: true };
}

export function groupByOver(balls, targetInnings = null) {
  const filtered =
    targetInnings === null ? balls : balls.filter((b) => b.innings === targetInnings);
  const map = new Map();
  for (const b of filtered) {
    const key = `${b.innings}-${b.over}`;
    if (!map.has(key)) {
      map.set(key, {
        key,
        innings: b.innings,
        over: b.over,
        runs: 0,
        wickets: 0,
        extras: 0,
        balls: [],
      });
    }
    const g = map.get(key);
    g.runs += (b.runs || 0) + (b.extras || 0);
    g.wickets += b.wickets || 0;
    g.extras += b.extras || 0;
    g.balls.push(b);
  }
  return [...map.values()]
    .map((ov) => ({ ...ov, balls: [...ov.balls].sort((a, b) => a.seq - b.seq) }))
    .sort((a, b) => b.innings - a.innings || b.over - a.over);
}

export function computeTargetStats(balls, maxLegalBalls = 120) {
  if (!balls.length || isLegacyCorruptedMatch(balls)) return null;
  const inn1Balls = balls.filter((b) => b.innings === 1);
  const inn2Balls = balls.filter((b) => b.innings === 2);
  if (!inn1Balls.length) return null;

  const inn1 = computeInningsStats(balls, 1);
  const inn2 = computeInningsStats(balls, 2);
  const target = inn1.runs + 1;
  const runsNeeded = Math.max(0, target - inn2.runs);
  const ballsRemaining = Math.max(0, maxLegalBalls - inn2.legalBalls);
  const chaseReached = inn2Balls.length > 0 && inn2.runs > inn1.runs;
  const allOut = inn2.wickets >= 10;
  const oversComplete = inn2.legalBalls >= maxLegalBalls;
  const requiredRunRate =
    chaseReached || ballsRemaining === 0
      ? "0.00"
      : ((runsNeeded * 6) / ballsRemaining).toFixed(2);

  return {
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    chaseReached,
    allOut,
    oversComplete,
    inn1Runs: inn1.runs,
    inn2Runs: inn2.runs,
    inn2Wickets: inn2.wickets,
  };
}

export function computeMatchResult(balls, matchStatus = "") {
  if (!balls.length || isLegacyCorruptedMatch(balls)) return null;
  const targetStats = computeTargetStats(balls);
  if (!targetStats) return null;

  const inn2Finished =
    targetStats.chaseReached ||
    targetStats.allOut ||
    targetStats.oversComplete ||
    matchStatus === "COMPLETED";

  if (!inn2Finished) return null;

  if (targetStats.chaseReached) {
    const wicketsLeft = Math.max(0, 10 - targetStats.inn2Wickets);
    return `AUS won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
  }
  if (targetStats.inn2Runs === targetStats.inn1Runs) {
    return "Match tied";
  }
  const margin = targetStats.inn1Runs - targetStats.inn2Runs;
  return `IND won by ${margin} run${margin === 1 ? "" : "s"}`;
}

export function computePartnership(balls, targetInnings) {
  const innBalls = balls
    .filter((b) => b.innings === targetInnings)
    .sort((a, b) => a.seq - b.seq);
  let runs = 0;
  let totalBalls = 0;
  let legalBalls = 0;

  for (const b of innBalls) {
    if (b.wickets > 0) {
      runs = 0;
      totalBalls = 0;
      legalBalls = 0;
    } else {
      runs += (b.runs || 0) + (b.extras || 0);
      totalBalls += 1;
      if (b.isLegal) legalBalls += 1;
    }
  }

  return { runs, balls: totalBalls, legalBalls };
}

export function computeFallOfWickets(balls, targetInnings) {
  const innBalls = balls.filter((b) => b.innings === targetInnings);
  let runs = 0;
  let wickets = 0;
  const fow = [];

  for (const b of innBalls) {
    runs += (b.runs || 0) + (b.extras || 0);
    if (b.wickets > 0) {
      wickets = Math.min(10, wickets + b.wickets);
      fow.push({
        wicket: wickets,
        score: runs,
        over: `${b.over}.${b.ball}`,
        seq: b.seq,
      });
    }
  }
  return fow;
}

export function computeOverByOverSeries(balls, targetInnings) {
  const innBalls = balls.filter((b) => b.innings === targetInnings);
  const byOver = new Map();
  for (const b of innBalls) {
    if (!byOver.has(b.over)) {
      byOver.set(b.over, { over: b.over + 1, runs: 0, wickets: 0, legalBalls: 0 });
    }
    const o = byOver.get(b.over);
    o.runs += (b.runs || 0) + (b.extras || 0);
    o.wickets += b.wickets || 0;
    if (b.isLegal) o.legalBalls += 1;
  }

  const rows = [...byOver.values()].sort((a, b) => a.over - b.over);
  let cumRuns = 0;
  let cumBalls = 0;
  return rows.map((r) => {
    cumRuns += r.runs;
    cumBalls += r.legalBalls;
    const runRate = cumBalls > 0 ? Number((cumRuns / (cumBalls / 6)).toFixed(2)) : 0;
    return { ...r, cumRuns, runRate };
  });
}

export function getBallBadge(b) {
  if (b.wickets > 0) return { label: "W", cls: "bg-red-600 text-white ring-red-500/40" };
  if (b.extras > 0) return { label: `${b.extras}E`, cls: "bg-amber-500 text-slate-950 ring-amber-400/40" };
  if (b.runs === 6) return { label: "6", cls: "bg-violet-600 text-white ring-violet-400/40" };
  if (b.runs === 4) return { label: "4", cls: "bg-emerald-500 text-slate-950 ring-emerald-400/40" };
  if (b.runs === 0) return { label: "•", cls: "bg-slate-700 text-slate-200 ring-slate-600/40" };
  return { label: String(b.runs), cls: "bg-slate-700 text-white ring-slate-500/40" };
}
