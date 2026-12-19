const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { createClient } = require('redis');
const { run: runMigrations } = require('./db/migrate');

const app = express();

const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || 'https://app.example.com,https://www.example.com')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const PUBLIC_RATE_LIMIT = Number(process.env.RATE_LIMIT_PUBLIC || 60);
const AUTH_RATE_LIMIT = Number(process.env.RATE_LIMIT_AUTH || 300);
const RATE_LIMIT_WINDOW_MS = Number(process.env.RATE_LIMIT_WINDOW_MS || 60 * 1000);

const whitelistedIps = (process.env.RATE_LIMIT_WHITELIST_IPS || '')
  .split(',')
  .map((ip) => ip.trim())
  .filter(Boolean);

const trustedIndexerHooks = (process.env.RATE_LIMIT_TRUSTED_HOOKS || '')
  .split(',')
  .map((hook) => hook.trim())
  .filter(Boolean);

let redisClient = null;
if (process.env.REDIS_URL) {
  redisClient = createClient({ url: process.env.REDIS_URL });
  redisClient.on('error', (err) => {
    console.error('Redis rate limit store error:', err.message);
  });
  redisClient.connect().catch((err) => {
    console.error('Redis rate limit store connection failed:', err.message);
  });
}

// Dedicated Redis Pub/Sub subscriber used by the SSE live market endpoint.
// A single connection is shared across all SSE clients and multiplexed by channel.
let redisSubscriber = null;
if (process.env.REDIS_URL) {
  redisSubscriber = createClient({ url: process.env.REDIS_URL });
  redisSubscriber.on('error', (err) => {
    console.error('Redis SSE subscriber error:', err.message);
  });
  redisSubscriber.connect().catch((err) => {
    console.error('Redis SSE subscriber connection failed:', err.message);
  });
}

// In-memory fallback token bucket store used when Redis is unavailable.
const memoryBuckets = new Map();

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function getWalletAddress(req) {
  const header = req.headers['x-wallet-address'];
  if (typeof header === 'string' && header.trim().length > 0) {
    return header.trim().toLowerCase();
  }
  return null;
}

function isWhitelisted(req) {
  const ip = getClientIp(req);
  if (whitelistedIps.includes(ip)) {
    return true;
  }
  const hook = req.headers['x-indexer-hook'];
  if (typeof hook === 'string' && trustedIndexerHooks.includes(hook.trim())) {
    return true;
  }
  return false;
}

async function consumeToken(key, limit, windowMs) {
  const now = Date.now();
  const refillRate = limit / windowMs;

  if (redisClient && redisClient.isOpen) {
    const script = `
      local key = KEYS[1]
      local limit = tonumber(ARGV[1])
      local now = tonumber(ARGV[2])
      local refill = tonumber(ARGV[3])
      local window = tonumber(ARGV[4])
      local data = redis.call('HMGET', key, 'tokens', 'ts')
      local tokens = tonumber(data[1])
      local ts = tonumber(data[2])
      if tokens == nil then tokens = limit end
      if ts == nil then ts = now end
      local elapsed = math.max(0, now - ts)
      tokens = math.min(limit, tokens + elapsed * refill)
      local allowed = 0
      if tokens >= 1 then
        tokens = tokens - 1
        allowed = 1
      end
      redis.call('HMSET', key, 'tokens', tokens, 'ts', now)
      redis.call('PEXPIRE', key, window)
      return { allowed, math.floor(tokens) }
    `;
    try {
      const result = await redisClient.eval(script, {
        keys: [key],
        arguments: [String(limit), String(now), String(refillRate), String(windowMs)],
      });
      return { allowed: Number(result[0]) === 1, remaining: Number(result[1]) };
    } catch (err) {
      console.error('Redis rate limit eval failed, falling back to memory:', err.message);
    }
  }

  let bucket = memoryBuckets.get(key);
  if (!bucket) {
    bucket = { tokens: limit, ts: now };
  }
  const elapsed = Math.max(0, now - bucket.ts);
  bucket.tokens = Math.min(limit, bucket.tokens + elapsed * refillRate);
  let allowed = false;
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    allowed = true;
  }
  bucket.ts = now;
  memoryBuckets.set(key, bucket);
  return { allowed, remaining: Math.floor(bucket.tokens) };
}

async function rateLimitMiddleware(req, res, next) {
  if (isWhitelisted(req)) {
    return next();
  }

  const wallet = getWalletAddress(req);
  const authenticated = Boolean(wallet);
  const limit = authenticated ? AUTH_RATE_LIMIT : PUBLIC_RATE_LIMIT;
  const key = authenticated ? `ratelimit:wallet:${wallet}` : `ratelimit:ip:${getClientIp(req)}`;

  try {
    const { allowed, remaining } = await consumeToken(key, limit, RATE_LIMIT_WINDOW_MS);
    res.setHeader('RateLimit-Limit', String(limit));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, remaining)));
    if (!allowed) {
      const retryAfter = Math.ceil(RATE_LIMIT_WINDOW_MS / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        error: 'Too Many Requests',
        message: 'Rate limit exceeded. Please retry later.',
        retryAfter,
      });
    }
    return next();
  } catch (err) {
    return next(err);
  }
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://trusted-cdn.example.com'],
        connectSrc: ["'self'", ...allowedOrigins],
        imgSrc: ["'self'", 'data:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: [],
      },
    },
    strictTransportSecurity: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    frameguard: { action: 'deny' },
    noSniff: true,
    referrerPolicy: { policy: 'no-referrer' },
  })
);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.includes(origin)) {
        return callback(null, true);
      }
      return callback(new Error('Not allowed by CORS'));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Wallet-Address', 'X-Indexer-Hook'],
  })
);

app.use(express.json());

app.use(rateLimitMiddleware);

const MARKET_CATEGORIES = ['crypto', 'sports', 'tech', 'politics'];
const MARKET_STATUSES = ['active', 'resolved', 'closed'];

// In-memory market store used by the search/filter endpoint. When a PostgreSQL
// pool is configured, the same query shape is executed against the markets
// table which carries a GIN index on the tsvector of question + description.
const markets = [];

function normalizeMarket(market) {
  return {
    id: market.id,
    question: market.question,
    description: market.description || '',
    category: market.category,
    status: market.status,
    createdAt: market.createdAt || null,
  };
}

function buildMarketSearchQuery({ q, category, status }) {
  const conditions = [];
  const params = [];

  if (q) {
    params.push(q);
    conditions.push(
      `to_tsvector('english', coalesce(question, '') || ' ' || coalesce(description, '')) @@ plainto_tsquery('english', $${params.length})`
    );
  }
  if (category) {
    params.push(category);
    conditions.push(`category = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const orderBy = q
    ? `ORDER BY ts_rank(to_tsvector('english', coalesce(question, '') || ' ' || coalesce(description, '')), plainto_tsquery('english', $1)) DESC`
    : 'ORDER BY created_at DESC';

  return {
    text: `SELECT id, question, description, category, status, created_at FROM markets ${where} ${orderBy}`,
    params,
  };
}

function searchMarketsInMemory({ q, category, status }) {
  const term = q ? q.toLowerCase() : null;
  const results = markets.filter((market) => {
    if (category && market.category !== category) return false;
    if (status && market.status !== status) return false;
    if (term) {
      const haystack = `${market.question} ${market.description}`.toLowerCase();
      if (!haystack.includes(term)) return false;
    }
    return true;
  });

  if (term) {
    results.sort((a, b) => {
      const aScore = `${a.question} ${a.description}`.toLowerCase().split(term).length;
      const bScore = `${b.question} ${b.description}`.toLowerCase().split(term).length;
      return bScore - aScore;
    });
  }

  return results;
}

// ---------------------------------------------------------------------------
// SSE live market updates (GET /api/markets/:id/live)
// ---------------------------------------------------------------------------

const SSE_HEARTBEAT_MS = 25 * 1000;
const SSE_MAX_CONNECTIONS_PER_IP = Number(process.env.SSE_MAX_CONNECTIONS_PER_IP || 5);

function wsMarketChannelFor(marketId) {
  return `stellar:ws:market:${marketId}`;
}

// channel -> Set<{ res, ip }>
const sseListeners = new Map();
// ip -> number of active SSE connections
const sseConnectionsByIp = new Map();

function sseSend(res, payload, eventId) {
  if (res.writableEnded) return;
  if (eventId !== undefined && eventId !== null) {
    res.write(`id: ${eventId}\n`);
  }
  res.write(`data: ${payload}\n\n`);
}

function handleRedisMessage(channel, message) {
  const listeners = sseListeners.get(channel);
  if (!listeners || listeners.size === 0) return;

  let eventId;
  let payload = message;
  try {
    const parsed = JSON.parse(message);
    if (parsed && typeof parsed === 'object') {
      eventId = parsed.eventId || parsed.id || parsed.ledger || parsed.timestamp;
      const body = { bets: parsed.bets, pools: parsed.pools, odds: parsed.odds };
      payload = JSON.stringify(body);
    }
  } catch (_err) {
    // Forward raw message if it is not JSON.
  }

  for (const listener of listeners) {
    try {
      sseSend(listener.res, payload, eventId);
    } catch (err) {
      console.error('SSE write failed:', err.message);
    }
  }
}

if (redisSubscriber) {
  redisSubscriber.on('message', handleRedisMessage);
}

async function subscribeChannel(channel) {
  if (!redisSubscriber || !redisSubscriber.isOpen) return;
  try {
    await redisSubscriber.subscribe(channel, handleRedisMessage);
  } catch (err) {
    console.error(`SSE subscribe failed for ${channel}:`, err.message);
  }
}

async function unsubscribeChannel(channel) {
  if (!redisSubscriber || !redisSubscriber.isOpen) return;
  try {
    await redisSubscriber.unsubscribe(channel);
  } catch (err) {
    console.error(`SSE unsubscribe failed for ${channel}:`, err.message);
  }
}

app.get('/api/markets/:id/live', async (req, res) => {
  const marketId = req.params.id;
  const ip = getClientIp(req);

  const currentCount = sseConnectionsByIp.get(ip) || 0;
  if (currentCount >= SSE_MAX_CONNECTIONS_PER_IP) {
    return res.status(429).json({
      error: 'Too Many Requests',
      message: 'Too many live connections from this IP.',
    });
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const channel = wsMarketChannelFor(marketId);
  const listener = { res, ip };

  let listeners = sseListeners.get(channel);
  if (!listeners) {
    listeners = new Set();
    sseListeners.set(channel, listeners);
  }
  const wasEmpty = listeners.size === 0;
  listeners.add(listener);
  sseConnectionsByIp.set(ip, currentCount + 1);

  if (wasEmpty) {
    await subscribeChannel(channel);
  }

  // Initial comment so clients know the stream is open.
  res.write(': connected\n\n');

  const heartbeat = setInterval(() => {
    if (!res.writableEnded) {
      res.write(': heartbeat\n\n');
    }
  }, SSE_HEARTBEAT_MS);

  const cleanup = () => {
    clearInterval(heartbeat);
    const set = sseListeners.get(channel);
    if (set) {
      set.delete(listener);
      if (set.size === 0) {
        sseListeners.delete(channel);
        unsubscribeChannel(channel);
      }
    }
    const count = sseConnectionsByIp.get(ip) || 0;
    if (count <= 1) {
      sseConnectionsByIp.delete(ip);
    } else {
      sseConnectionsByIp.set(ip, count - 1);
    }
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
});

/* … truncated 7540 chars — edit only what you need near the top … */
