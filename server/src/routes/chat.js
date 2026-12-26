import { Router } from 'express';
import { z } from 'zod';
import prisma from '../lib/prisma.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { moderateMessage } from '../services/ai.js';
import { broadcastEvent } from '../lib/wsHub.js';

const router = Router();

const RATE_LIMIT_WINDOW_MS = 10_000;
const RATE_LIMIT_MAX_MESSAGES = 5;
const rateLimitMap = new Map(); // Map<userId, number[]> (timestamps in ms)

const chatSchema = z.object({
  text: z.string().trim().min(1).max(300),
});

export function checkChatRateLimit(userId, now = Date.now()) {
  const existing = rateLimitMap.get(userId);
  const hits = existing ? existing.filter((t) => now - t < RATE_LIMIT_WINDOW_MS) : [];

  if (hits.length >= RATE_LIMIT_MAX_MESSAGES) {
    rateLimitMap.set(userId, hits);
    const retryAfterMs = Math.max(1000, RATE_LIMIT_WINDOW_MS - (now - hits[0]));
    return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
  }

  hits.push(now);
  rateLimitMap.set(userId, hits);

  // Opportunistic cleanup of stale user buckets
  if (rateLimitMap.size > 500) {
    for (const [uid, timestamps] of rateLimitMap.entries()) {
      const fresh = timestamps.filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
      if (fresh.length === 0) rateLimitMap.delete(uid);
      else rateLimitMap.set(uid, fresh);
    }
  }

  return { allowed: true, retryAfterSeconds: 0 };
}

export function resetChatRateLimit(userId) {
  if (userId) rateLimitMap.delete(userId);
  else rateLimitMap.clear();
}

// POST /api/matches/:id/chat
router.post('/:id/chat', requireAuth, requireRole('FAN', 'ADMIN'), async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid chat message' });
  }

  const matchId = req.params.id;

  try {
    const match = await prisma.match.findUnique({
      where: { id: matchId },
      select: { id: true },
    });
    if (!match) {
      return res.status(404).json({ error: 'Match not found' });
    }

    const rate = checkChatRateLimit(req.user.id);
    if (!rate.allowed) {
      res.set('Retry-After', String(rate.retryAfterSeconds));
      return res.status(429).json({
        error: 'Rate limit exceeded: max 5 messages per 10 seconds',
        retryAfterSeconds: rate.retryAfterSeconds,
      });
    }

    const mod = await moderateMessage(parsed.data.text);
    if (mod.unavailable) {
      return res.status(503).json({
        error: 'Moderation service unavailable',
        reason: mod.reason,
      });
    }
    if (!mod.allowed) {
      return res.status(422).json({
        error: 'Message blocked by moderation',
        reason: mod.reason,
      });
    }

    const message = await prisma.chatMessage.create({
      data: {
        userId: req.user.id,
        matchId,
        text: parsed.data.text,
      },
      include: { user: { select: { name: true, role: true } } },
    });

    broadcastEvent(matchId, { type: 'chat', message });
    return res.status(201).json({ message });
  } catch (err) {
    if (err.code === 'P2003') {
      return res.status(404).json({ error: 'Match not found' });
    }
    console.error('Chat error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/matches/:id/chat
router.get('/:id/chat', async (req, res) => {
  try {
    const messages = await prisma.chatMessage.findMany({
      where: { matchId: req.params.id },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: { user: { select: { name: true, role: true } } },
    });
    return res.json({ messages: messages.reverse() });
  } catch (err) {
    console.error('GET chat error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

export default router;
