const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 8000;
const GEMINI_QUOTA_COOLDOWN_MS = 120_000; // 2 min cooldown after HTTP 429
const GEMINI_ERROR_COOLDOWN_MS = 30_000;  // 30s cooldown after repeated errors
const GEMINI_MAX_RETRIES = 1;

// Circuit breaker state so quota exhaustion never spams Gemini or stalls ticks
let geminiCooldownUntil = 0;
let geminiLastError = null;
let geminiConsecutiveErrors = 0;

export function resetGeminiCircuit() {
  geminiCooldownUntil = 0;
  geminiLastError = null;
  geminiConsecutiveErrors = 0;
}

export function getGeminiCircuitState() {
  const remainingMs = Math.max(0, geminiCooldownUntil - Date.now());
  return {
    open: remainingMs > 0,
    remainingMs,
    lastError: geminiLastError,
    consecutiveErrors: geminiConsecutiveErrors,
  };
}

function openGeminiCircuit(ms, reason) {
  geminiCooldownUntil = Date.now() + ms;
  geminiLastError = reason;
}

const LOCAL_ABUSE_PATTERN =
  /\b(fuck|fucking|fucker|shit|bullshit|bitch|asshole|bastard|dickhead|moron|cunt|slut|whore|nigger|faggot|retard|slur|idiot|stupid|loser|die|kill yourself|i will kill you|murder you|beat you up|hurt you|go to hell)\b/i;

function getGeminiConfig() {
  return {
    apiKey: process.env.GEMINI_API_KEY?.trim() || '',
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
  };
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function callGemini(prompt, temperature = 0.2) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) return null;

  if (Date.now() < geminiCooldownUntil) {
    const err = new Error(`Gemini circuit open (${geminiLastError || 'cooldown'})`);
    err.code = 'CIRCUIT_OPEN';
    err.status = 429;
    throw err;
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  for (let attempt = 0; attempt <= GEMINI_MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS);

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature },
        }),
        signal: controller.signal,
      });

      if (res.status === 429) {
        const errText = await res.text().catch(() => '');
        openGeminiCircuit(GEMINI_QUOTA_COOLDOWN_MS, 'quota-exhausted');
        const err = new Error(`Gemini API 429${errText ? `: ${errText.slice(0, 160)}` : ''}`);
        err.status = 429;
        throw err;
      }

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        if (res.status >= 500 && attempt < GEMINI_MAX_RETRIES) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        geminiConsecutiveErrors += 1;
        if (geminiConsecutiveErrors >= 3) {
          openGeminiCircuit(GEMINI_ERROR_COOLDOWN_MS, `http-${res.status}`);
        }
        const err = new Error(`Gemini API ${res.status}${errText ? `: ${errText.slice(0, 160)}` : ''}`);
        err.status = res.status;
        throw err;
      }

      const data = await res.json();
      geminiConsecutiveErrors = 0;
      geminiLastError = null;
      return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
    } catch (err) {
      if (err.status === 429 || err.code === 'CIRCUIT_OPEN') {
        throw err;
      }
      if (attempt < GEMINI_MAX_RETRIES && err.name !== 'AbortError') {
        await sleep(400 * (attempt + 1));
        continue;
      }
      geminiConsecutiveErrors += 1;
      if (geminiConsecutiveErrors >= 3) {
        openGeminiCircuit(GEMINI_ERROR_COOLDOWN_MS, err.name === 'AbortError' ? 'timeout' : 'network');
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  return null;
}

export async function moderateMessage(text) {
  // Fast local blocklist first (blocks clear abuse/threats immediately)
  if (LOCAL_ABUSE_PATTERN.test(text)) {
    return {
      allowed: false,
      unavailable: false,
      reason: 'Abusive or threatening language detected',
      source: 'local-blocklist',
    };
  }

  const { apiKey } = getGeminiConfig();
  if (!apiKey) {
    return {
      allowed: false,
      unavailable: true,
      reason: 'AI moderation is not configured (missing GEMINI_API_KEY)',
      source: 'unconfigured',
    };
  }

  try {
    const reply = await callGemini(
      `Moderate this live cricket fan chat message for abuse, hate speech, threats, or harassment.
Reply strictly with JSON: {"allowed": true|false, "reason": "short reason"}
Message: ${JSON.stringify(text)}`,
      0
    );

    if (!reply) {
      return {
        allowed: false,
        unavailable: true,
        reason: 'AI moderation returned an empty response',
        source: 'provider-error',
      };
    }

    const cleaned = reply.replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(cleaned);
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.allowed !== 'boolean') {
      return {
        allowed: false,
        unavailable: true,
        reason: 'AI moderation returned an invalid response format',
        source: 'provider-error',
      };
    }

    return {
      allowed: parsed.allowed,
      unavailable: false,
      reason: typeof parsed.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim()
        : parsed.allowed
        ? 'ok'
        : 'Message violates community guidelines',
      source: 'gemini',
    };
  } catch (err) {
    console.error('AI moderation error:', err.name === 'AbortError' ? 'Request timed out' : err.message);

    // Safe deterministic fallback ONLY on Gemini quota exhaustion (HTTP 429 / circuit open)
    if (err.status === 429 || err.code === 'CIRCUIT_OPEN') {
      if (LOCAL_ABUSE_PATTERN.test(text)) {
        return {
          allowed: false,
          unavailable: false,
          reason: 'Abusive or threatening language detected',
          source: 'local-blocklist',
        };
      }
      return {
        allowed: true,
        unavailable: false,
        reason: 'Passed fallback safety check (AI quota cooling down)',
        source: 'local-fallback',
      };
    }

    return {
      allowed: false,
      unavailable: true,
      reason:
        err.name === 'AbortError'
          ? 'AI moderation provider timed out'
          : 'AI moderation provider unavailable',
      source: 'provider-error',
    };
  }
}

export const UNSUPPORTED_DATA_REPLY =
  "I don't have enough match data to answer that. Stored match data only includes ball-by-ball runs, extras, wickets, overs, and run rate — not player names, individual player stats, venue, toss, weather, or umpires.";

const UNSUPPORTED_QUESTION_PATTERN =
  /\b(player|players|batter|batters|batsman|batsmen|bowler|bowlers|striker|non[- ]?striker|captain|coach|umpire|referee|keeper|wicket[- ]?keeper|kohli|rohit|bumrah|starc|cummins|smith|warner|head|gill|pant|hardik|jadeja|maxwell|venue|stadium|ground|city|pitch|weather|rain|temperature|toss|played xi|playing xi|lineup|squad|injury|injuries|man of the match|player of the match|top scorer|highest scorer|most wickets|who took|who hit|who scored|who is batting|who is bowling|who won the toss)\b/i;

function extractAllowedNumbers(stats, question = '') {
  const allowed = new Set();

  const collect = (val) => {
    if (typeof val === 'number' && Number.isFinite(val)) {
      allowed.add(String(val));
    } else if (typeof val === 'string') {
      const matches = val.match(/\d+(?:\.\d+)?/g);
      if (matches) {
        for (const m of matches) {
          allowed.add(m);
          const n = Number(m);
          if (Number.isFinite(n)) allowed.add(String(n));
        }
      }
    } else if (Array.isArray(val)) {
      val.forEach(collect);
    } else if (val && typeof val === 'object') {
      Object.values(val).forEach(collect);
    }
  };

  collect(stats);
  collect(question);
  // Structural constants safe in cricket commentary about recent deliveries
  allowed.add('0');
  allowed.add('1');
  allowed.add('2');
  allowed.add('4');
  allowed.add('6');
  return allowed;
}

export function validateGroundedAnswer(answer, stats, question = '') {
  if (!answer || typeof answer !== 'string') return false;
  const trimmed = answer.trim();
  if (!trimmed) return false;
  if (trimmed === UNSUPPORTED_DATA_REPLY) return true;

  const allowed = extractAllowedNumbers(stats, question);
  const numbersInAnswer = trimmed.match(/\d+(?:\.\d+)?/g) || [];
  for (const raw of numbersInAnswer) {
    const normalized = String(Number(raw));
    if (!allowed.has(raw) && !allowed.has(normalized)) {
      return false;
    }
  }
  return true;
}

export function isUnsupportedMatchQuestion(question) {
  return UNSUPPORTED_QUESTION_PATTERN.test(question || '');
}

export function generateFallbackCommentary(ball) {
  if (!ball || typeof ball !== 'object') return null;

  const overLabel = `${ball.over ?? 0}.${ball.ball ?? 1}`;
  const runs = ball.runs ?? 0;
  const extras = ball.extras ?? 0;
  const wickets = ball.wickets ?? 0;
  const overEnd = ball.isLegal && ball.ball === 6 ? ` End of over ${(ball.over ?? 0) + 1}.` : '';

  if (wickets > 0) {
    const how = ball.wicketType
      ? ball.wicketType.toLowerCase().replace(/_/g, ' ')
      : 'dismissed';
    return `Wicket on ${overLabel} (${how}).${overEnd}`;
  }
  if (ball.extraType === 'WIDE') {
    return `Wide ball on ${overLabel}, +${extras} extra run${extras === 1 ? '' : 's'}.`;
  }
  if (ball.extraType === 'NO_BALL') {
    const total = runs + extras;
    return `No-ball on ${overLabel}, +${total} run${total === 1 ? '' : 's'} added.`;
  }
  if (ball.extraType === 'BYE') {
    return `Bye taken on ${overLabel}, +${extras} run${extras === 1 ? '' : 's'}.${overEnd}`;
  }
  if (ball.extraType === 'LEG_BYE') {
    return `Leg-bye on ${overLabel}, +${extras} run${extras === 1 ? '' : 's'}.${overEnd}`;
  }
  if (extras > 0 && !ball.isLegal) {
    return `Extra delivery on ${overLabel}, +${extras} run${extras === 1 ? '' : 's'}.`;
  }
  if (runs === 6) {
    return `Six runs hit off ${overLabel}.${overEnd}`;
  }
  if (runs === 4) {
    return `Four runs scored off ${overLabel}.${overEnd}`;
  }
  if (runs === 0) {
    return `Dot ball on ${overLabel}.${overEnd}`;
  }
  return `${runs} run${runs === 1 ? '' : 's'} taken off ${overLabel}.${overEnd}`;
}

export async function generateBallCommentary(ball) {
  if (!ball || typeof ball !== 'object') return null;
  if (!getGeminiConfig().apiKey) return null;

  const ballData = {
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    runs: ball.runs ?? 0,
    extras: ball.extras ?? 0,
    wickets: ball.wickets ?? 0,
    isLegal: Boolean(ball.isLegal),
    ...(ball.extraType ? { extraType: ball.extraType } : {}),
    ...(ball.wicketType ? { wicketType: ball.wicketType } : {}),
  };

  try {
    const text = await callGemini(
      `Write ONE short, natural cricket commentary line (max 16 words) using ONLY this ball data.
Do NOT invent player names, venues, match situations, or scores not in the data.
Return plain text only (no quotes, no markdown).
Data: ${JSON.stringify(ballData)}`,
      0.4
    );

    if (!text) return null;
    const singleLine = text
      .replace(/\s+/g, ' ')
      .replace(/^["'`]+|["'`]+$/g, '')
      .trim();

    return singleLine || null;
  } catch (err) {
    if (err.code !== 'CIRCUIT_OPEN') {
      console.error(
        'AI commentary error:',
        err.name === 'AbortError' ? 'Request timed out' : err.message
      );
    }
    return null;
  }
}

function buildDeterministicStatsAnswer(question, stats) {
  const q = (question || '').toLowerCase();
  const current = stats.currentInnings || {
    innings: 1,
    runs: stats.totalRuns,
    wickets: stats.wickets,
    overs: stats.overs,
    runRate: stats.runRate,
    extras: stats.extras,
    fours: stats.fours ?? 0,
    sixes: stats.sixes ?? 0,
    dots: stats.dots ?? 0,
    legalBalls: stats.legalBalls,
  };

  if (stats.hasPlayerData) {
    if ((q.includes('top scorer') || q.includes('highest scorer') || q.includes('most runs')) && stats.topScorer) {
      return `Top scorer so far is ${stats.topScorer.name} with ${stats.topScorer.runs} runs off ${stats.topScorer.balls} balls (SR ${stats.topScorer.strikeRate}).`;
    }
    if ((q.includes('most wickets') || q.includes('top wicket') || q.includes('best bowler')) && stats.topBowler) {
      return `Leading wicket-taker is ${stats.topBowler.name} with ${stats.topBowler.wickets} wicket${stats.topBowler.wickets === 1 ? '' : 's'} for ${stats.topBowler.runs} runs in ${stats.topBowler.overs} overs (ECON ${stats.topBowler.economy}).`;
    }
  }

  if ((q.includes('required') || q.includes('need') || q.includes('target')) && stats.target) {
    if (stats.target.chaseReached) {
      return `Target of ${stats.target.target} has already been reached.`;
    }
    return `Target is ${stats.target.target}. ${stats.target.runsNeeded} runs required off ${stats.target.ballsRemaining} legal balls (RRR ${stats.target.requiredRunRate}).`;
  }

  if (q.includes('remaining') || q.includes('left')) {
    const ballsLeft = Math.max(0, 120 - (current.legalBalls ?? 0));
    const oversLeft = `${Math.floor(ballsLeft / 6)}.${ballsLeft % 6}`;
    return `Innings ${current.innings} has ${oversLeft} overs (${ballsLeft} legal balls) remaining.`;
  }

  if (q.includes('previous over') || q.includes('last over') || q.includes('last 6')) {
    const recent = (stats.last6Balls || [])
      .map((b) => (b.wickets > 0 ? 'W' : b.extras > 0 ? `${b.extras}E` : String(b.runs)))
      .join(', ');
    return recent
      ? `Last ${stats.last6Balls.length} deliveries: ${recent}. Current score: ${current.runs}/${current.wickets} (${current.overs} ov).`
      : `No recent deliveries recorded yet.`;
  }

  if (q.includes('run rate') || q.includes('rr')) {
    return `Innings ${current.innings} run rate is ${current.runRate} (${current.runs}/${current.wickets} in ${current.overs} overs).`;
  }
  if (q.includes('extra')) {
    return `Innings ${current.innings} has ${current.extras} extras conceded (${current.runs}/${current.wickets} in ${current.overs} overs).`;
  }
  if (q.includes('boundar') || q.includes('four') || q.includes('six')) {
    return `Innings ${current.innings} has ${current.fours} fours and ${current.sixes} sixes (${current.runs}/${current.wickets} in ${current.overs} overs).`;
  }
  if (q.includes('dot')) {
    return `Innings ${current.innings} has ${current.dots} dot balls in ${current.overs} overs.`;
  }
  if (q.includes('wicket')) {
    return `Innings ${current.innings} has ${current.wickets} wickets fallen (${current.runs}/${current.wickets} in ${current.overs} overs).`;
  }
  if (q.includes('over')) {
    return `Innings ${current.innings} is at ${current.overs} overs (${current.runs}/${current.wickets}, RR ${current.runRate}).`;
  }

  return `Based on stored match data for Innings ${current.innings}: ${current.runs}/${current.wickets} in ${current.overs} overs (RR ${current.runRate}, Extras ${current.extras}).`;
}

export async function askMatchGrounded(question, stats) {
  if (!stats || stats.totalBallsRecorded === 0) {
    return `No deliveries have been recorded yet for match "${stats?.matchId || 'unknown'}".`;
  }

  const playerQuestion = /\b(top scorer|highest scorer|most runs|most wickets|top wicket|best bowler)\b/i.test(
    question || ''
  );
  if (playerQuestion && stats.hasPlayerData && (stats.topScorer || stats.topBowler)) {
    return buildDeterministicStatsAnswer(question, stats);
  }

  if (isUnsupportedMatchQuestion(question)) {
    return UNSUPPORTED_DATA_REPLY;
  }

  if (!getGeminiConfig().apiKey) {
    return buildDeterministicStatsAnswer(question, stats);
  }

  const prompt = `You are Krikbuzz Live's match analyst.
Answer the user's question using ONLY the provided match statistics JSON.
NEVER invent numbers, player names, venues, toss results, weather, or facts not present in the JSON.
When reporting the current score, use currentInnings (which matches the live scoreboard).
If the JSON does not contain the data needed to answer, reply exactly:
${UNSUPPORTED_DATA_REPLY}

Match Stats JSON:
${JSON.stringify(stats)}

Question: ${question}`;

  try {
    const answer = await callGemini(prompt, 0);
    if (!answer) {
      return buildDeterministicStatsAnswer(question, stats);
    }

    const cleaned = answer.trim();
    if (UNSUPPORTED_QUESTION_PATTERN.test(question)) {
      return UNSUPPORTED_DATA_REPLY;
    }

    if (!validateGroundedAnswer(cleaned, stats, question)) {
      return UNSUPPORTED_DATA_REPLY;
    }

    return cleaned;
  } catch (err) {
    if (err.code !== 'CIRCUIT_OPEN') {
      console.error(
        'Ask AI error:',
        err.name === 'AbortError' ? 'Request timed out' : err.message
      );
    }
    return buildDeterministicStatsAnswer(question, stats);
  }
}
