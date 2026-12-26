const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_TIMEOUT_MS = 8000;

const LOCAL_ABUSE_PATTERN =
  /\b(fuck|shit|bitch|asshole|slur|idiot|stupid|bastard|dickhead|moron|cunt|kill yourself|i will kill you)\b/i;

function getGeminiConfig() {
  return {
    apiKey: process.env.GEMINI_API_KEY?.trim() || '',
    model: process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
  };
}

async function callGemini(prompt, temperature = 0.2) {
  const { apiKey, model } = getGeminiConfig();
  if (!apiKey) return null;

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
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

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Gemini API ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`);
    }

    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } finally {
    clearTimeout(timer);
  }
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
    console.error(
      'AI commentary error:',
      err.name === 'AbortError' ? 'Request timed out' : err.message
    );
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
    console.error(
      'Ask AI error:',
      err.name === 'AbortError' ? 'Request timed out' : err.message
    );
    return buildDeterministicStatsAnswer(question, stats);
  }
}
