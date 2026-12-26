import { WebSocketServer, WebSocket } from 'ws';
import prisma from './prisma.js';
import { isOriginAllowed } from './security.js';

// Map<matchId, Set<ClientState>>
const rooms = new Map();
const MAX_CLIENT_BUFFERED_BYTES = 1024 * 1024; // 1 MB backpressure guard

function getRoom(matchId) {
  if (!rooms.has(matchId)) {
    rooms.set(matchId, new Set());
  }
  return rooms.get(matchId);
}

function removeClient(client) {
  const room = rooms.get(client.matchId);
  if (!room) return;
  room.delete(client);
  if (room.size === 0) {
    rooms.delete(client.matchId);
  }
}

export function parseSinceParam(raw) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return 0;
  const num = Number(raw);
  return Number.isSafeInteger(num) && num >= 0 ? num : 0;
}

export function parseMatchIdParam(raw) {
  if (typeof raw !== 'string') return 'demo';
  const trimmed = raw.trim();
  if (!trimmed) return 'demo';
  if (trimmed.length > 128) return null;
  return trimmed;
}

function safeSend(client, payload) {
  const ws = client.ws;
  if (ws.readyState !== WebSocket.OPEN) return false;

  // Prevent a slow/stalled consumer from building unbounded memory or blocking fan-out
  if (ws.bufferedAmount > MAX_CLIENT_BUFFERED_BYTES) {
    removeClient(client);
    try {
      ws.terminate();
    } catch {}
    return false;
  }

  try {
    ws.send(typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  } catch {
    removeClient(client);
    return false;
  }
}

function serializeBall(ball) {
  const commentaryText =
    typeof ball.commentary === 'string'
      ? ball.commentary
      : ball.commentary?.text ?? null;

  return JSON.stringify({
    type: 'ball',
    seq: ball.seq,
    matchId: ball.matchId,
    innings: ball.innings,
    over: ball.over,
    ball: ball.ball,
    runs: ball.runs,
    extras: ball.extras,
    wickets: ball.wickets,
    isLegal: ball.isLegal,
    id: ball.id,
    strikerId: ball.strikerId ?? null,
    nonStrikerId: ball.nonStrikerId ?? null,
    bowlerId: ball.bowlerId ?? null,
    dismissedPlayerId: ball.dismissedPlayerId ?? null,
    extraType: ball.extraType ?? null,
    wicketType: ball.wicketType ?? null,
    commentary: commentaryText,
  });
}

export function broadcastBall(matchId, ball) {
  const room = rooms.get(matchId);
  if (!room || room.size === 0) return;

  const message = serializeBall(ball);

  for (const client of [...room]) {
    if (client.synced) {
      if (ball.seq > client.lastSentSeq) {
        if (safeSend(client, message)) {
          client.lastSentSeq = ball.seq;
        }
      }
    } else {
      client.buffer.push({ seq: ball.seq, raw: message });
    }
  }
}

export function broadcastEvent(matchId, eventObj) {
  const room = rooms.get(matchId);
  if (!room || room.size === 0) return;
  const raw = JSON.stringify(eventObj);
  for (const client of [...room]) {
    safeSend(client, raw);
  }
}

export function getRoomClientCount(matchId) {
  return rooms.get(matchId)?.size ?? 0;
}

export function attachWebSocketServer(server) {
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    verifyClient: ({ origin }, done) => {
      if (isOriginAllowed(origin)) {
        return done(true);
      }
      return done(false, 403, 'Origin not allowed');
    },
  });

  wss.on('connection', async (ws, req) => {
    let url;
    try {
      url = new URL(req.url || '/ws', 'http://localhost');
    } catch {
      ws.close(1008, 'Invalid WebSocket URL');
      return;
    }

    const matchId = parseMatchIdParam(url.searchParams.get('matchId'));
    if (!matchId) {
      ws.close(1008, 'Invalid matchId');
      return;
    }

    const since = parseSinceParam(url.searchParams.get('since'));

    const client = {
      ws,
      matchId,
      synced: false,
      lastSentSeq: since,
      buffer: [],
    };

    // Subscribe BEFORE starting replay so live deliveries arriving during DB query are buffered
    const room = getRoom(matchId);
    room.add(client);

    ws.on('close', () => {
      removeClient(client);
    });

    ws.on('error', () => {
      removeClient(client);
    });

    try {
      // 1. Replay missed balls from Postgres in strict ascending seq order (with persisted AI commentary).
      // For initial connects (`since === 0`) on the continuously looping `demo` match, fetch the
      // latest 300 deliveries (a full T20 cycle) so initial tabs never pull thousands of old cycles.
      const missedBalls =
        matchId === 'demo' && since === 0
          ? (
              await prisma.ball.findMany({
                where: { matchId },
                orderBy: { seq: 'desc' },
                take: 300,
                include: { commentary: { select: { text: true } } },
              })
            ).reverse()
          : await prisma.ball.findMany({
              where: { matchId, seq: { gt: since } },
              orderBy: { seq: 'asc' },
              include: { commentary: { select: { text: true } } },
            });

      if (ws.readyState !== WebSocket.OPEN) {
        client.buffer = [];
        removeClient(client);
        return;
      }

      for (const b of missedBalls) {
        if (b.seq > client.lastSentSeq) {
          if (!safeSend(client, serializeBall(b))) {
            client.buffer = [];
            return;
          }
          client.lastSentSeq = b.seq;
        }
      }

      // 2. Drain any live balls buffered during the DB query in ascending seq order, deduplicated
      client.buffer.sort((a, b) => a.seq - b.seq);
      for (const item of client.buffer) {
        if (item.seq > client.lastSentSeq) {
          if (!safeSend(client, item.raw)) {
            client.buffer = [];
            return;
          }
          client.lastSentSeq = item.seq;
        }
      }
      client.buffer = [];
      client.synced = true;
    } catch (err) {
      console.error('WS replay error:', err);
      client.buffer = [];
      removeClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, 'Replay failed');
      }
    }
  });

  return wss;
}
