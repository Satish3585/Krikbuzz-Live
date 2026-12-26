export const MAX_LEGAL_BALLS_PER_INNINGS = 120;
export const MAX_WICKETS_PER_INNINGS = 10;
export const MAX_INNINGS = 2;

export function summarizeInnings(balls) {
  let battingRuns = 0;
  let extras = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const ball of balls) {
    battingRuns += ball.runs ?? 0;
    extras += ball.extras ?? 0;
    wickets += ball.wickets ?? 0;
    if (ball.isLegal) legalBalls += 1;
  }

  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInOver = legalBalls % 6;

  return {
    runs: battingRuns + extras,
    battingRuns,
    wickets,
    extras,
    legalBalls,
    completedOvers,
    ballsInOver,
    overs: `${completedOvers}.${ballsInOver}`,
    runRate: legalBalls === 0 ? '0.00' : ((battingRuns + extras) * 6 / legalBalls).toFixed(2),
  };
}

export function getMatchCompletion(balls = []) {
  const inn1Balls = [];
  const inn2Balls = [];

  for (const ball of balls) {
    if (ball.innings === 1) inn1Balls.push(ball);
    else if (ball.innings === 2) inn2Balls.push(ball);
  }

  const inn1 = summarizeInnings(inn1Balls);
  const inn2 = summarizeInnings(inn2Balls);

  const inn1Complete =
    inn1.legalBalls >= MAX_LEGAL_BALLS_PER_INNINGS ||
    inn1.wickets >= MAX_WICKETS_PER_INNINGS;

  const inn2Started = inn2Balls.length > 0;
  const chaseReached = inn2Started && inn2.runs > inn1.runs;
  const inn2Complete =
    chaseReached ||
    inn2.legalBalls >= MAX_LEGAL_BALLS_PER_INNINGS ||
    inn2.wickets >= MAX_WICKETS_PER_INNINGS;

  return {
    inn1,
    inn2,
    inn1Complete,
    inn2Started,
    inn2Complete,
    chaseReached,
    matchComplete: inn2Complete,
  };
}

export function computeScoreboard(balls = []) {
  const inningsByNumber = new Map();

  for (const ball of balls) {
    if (!inningsByNumber.has(ball.innings)) inningsByNumber.set(ball.innings, []);
    inningsByNumber.get(ball.innings).push(ball);
  }

  const innings = [...inningsByNumber.entries()]
    .sort(([left], [right]) => left - right)
    .map(([inningsNumber, inningsBalls]) => ({
      innings: inningsNumber,
      ...summarizeInnings(inningsBalls),
    }));

  return {
    ...summarizeInnings(balls),
    innings,
  };
}
