export function getAllowedOrigins() {
  const configured = process.env.CLIENT_URL || 'http://localhost:5173';
  return configured
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
}

export function isOriginAllowed(origin) {
  // Non-browser / server-to-server / CLI requests do not send an Origin header
  if (!origin) return true;
  const normalized = String(origin).trim().replace(/\/+$/, '');
  return getAllowedOrigins().includes(normalized);
}

export function createCorsOptions() {
  return {
    origin(origin, callback) {
      if (isOriginAllowed(origin)) {
        return callback(null, true);
      }
      const err = new Error('Origin not allowed by CORS');
      err.status = 403;
      return callback(err);
    },
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false,
    maxAge: 600,
  };
}

export function createIpRateLimiter({
  windowMs,
  maxRequests,
  message = 'Too many requests. Please try again later.',
}) {
  const buckets = new Map(); // Map<string, number[]>

  const middleware = (req, res, next) => {
    // Uses req.ip (respects Express trust proxy setting safely instead of trusting raw headers)
    const key = req.ip || req.socket?.remoteAddress || 'unknown';
    const now = Date.now();
    const existing = buckets.get(key);
    const hits = existing ? existing.filter((ts) => now - ts < windowMs) : [];

    if (hits.length >= maxRequests) {
      buckets.set(key, hits);
      const retryAfterSeconds = Math.max(1, Math.ceil((windowMs - (now - hits[0])) / 1000));
      res.set('Retry-After', String(retryAfterSeconds));
      return res.status(429).json({
        error: message,
        retryAfterSeconds,
      });
    }

    hits.push(now);
    buckets.set(key, hits);

    if (buckets.size > 1000) {
      for (const [k, timestamps] of buckets.entries()) {
        const fresh = timestamps.filter((ts) => now - ts < windowMs);
        if (fresh.length === 0) buckets.delete(k);
        else buckets.set(k, fresh);
      }
    }

    return next();
  };

  middleware.reset = () => buckets.clear();
  return middleware;
}

export function jsonErrorHandler(err, _req, res, _next) {
  if (!err) {
    return res.status(500).json({ error: 'Internal server error' });
  }

  // Malformed JSON request body from express.json()
  if (err.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400 && 'body' in err)) {
    return res.status(400).json({ error: 'Invalid JSON payload' });
  }

  // Oversized request body
  if (err.type === 'entity.too.large' || err.status === 413) {
    return res.status(413).json({ error: 'Request payload too large' });
  }

  const status =
    Number.isInteger(err.status) && err.status >= 400 && err.status < 600
      ? err.status
      : 500;

  if (status >= 500) {
    console.error('Unhandled server error:', err.message);
    return res.status(status).json({ error: 'Internal server error' });
  }

  return res.status(status).json({
    error: err.message || 'Request failed',
  });
}
