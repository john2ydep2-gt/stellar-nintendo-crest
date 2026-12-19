const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const { Keypair, Networks, TransactionBuilder, Transaction, Operation, Account, BASE_FEE } = require('@stellar/stellar-sdk');

const app = express();

const ORACLE_HMAC_SECRET = process.env.ORACLE_HMAC_SECRET || '';
const ORACLE_TIMESTAMP_TOLERANCE_SECONDS = 300;

const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || 'https://app.example.com,https://www.example.com')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

// Whitelist for referral display names: alphanumerics, underscore and hyphen only.
const DISPLAY_NAME_PATTERN = /^[a-zA-Z0-9_-]{3,20}$/;

// Common Unicode confusables mapped to their ASCII lookalikes so that
// homoglyph impersonation attempts are normalized before validation.
const HOMOGLYPH_MAP = {
  // Cyrillic
  '\u0410': 'A', '\u0412': 'B', '\u0415': 'E', '\u041A': 'K', '\u041C': 'M',
  '\u041D': 'H', '\u041E': 'O', '\u0420': 'P', '\u0421': 'C', '\u0422': 'T',
  '\u0425': 'X', '\u0423': 'Y', '\u0405': 'S', '\u0406': 'I', '\u0408': 'J',
  '\u0430': 'a', '\u0435': 'e', '\u043E': 'o', '\u0440': 'p', '\u0441': 'c',
  '\u0443': 'y', '\u0445': 'x', '\u0455': 's', '\u0456': 'i', '\u0458': 'j',
  // Greek
  '\u0391': 'A', '\u0392': 'B', '\u0395': 'E', '\u0396': 'Z', '\u0397': 'H',
  '\u0399': 'I', '\u039A': 'K', '\u039C': 'M', '\u039D': 'N', '\u039F': 'O',
  '\u03A1': 'P', '\u03A4': 'T', '\u03A5': 'Y', '\u03A7': 'X', '\u03BF': 'o',
  '\u03B1': 'a', '\u03B5': 'e', '\u03B9': 'i', '\u03BA': 'k', '\u03BD': 'v',
  '\u03C1': 'p', '\u03C5': 'u', '\u03C7': 'x',
  // Fullwidth Latin
  '\uFF21': 'A', '\uFF22': 'B', '\uFF23': 'C', '\uFF24': 'D', '\uFF25': 'E',
  '\uFF26': 'F', '\uFF27': 'G', '\uFF28': 'H', '\uFF29': 'I', '\uFF2A': 'J',
  '\uFF2B': 'K', '\uFF2C': 'L', '\uFF2D': 'M', '\uFF2E': 'N', '\uFF2F': 'O',
  '\uFF30': 'P', '\uFF31': 'Q', '\uFF32': 'R', '\uFF33': 'S', '\uFF34': 'T',
  '\uFF35': 'U', '\uFF36': 'V', '\uFF37': 'W', '\uFF38': 'X', '\uFF39': 'Y',
  '\uFF3A': 'Z',
  '\uFF41': 'a', '\uFF42': 'b', '\uFF43': 'c', '\uFF44': 'd', '\uFF45': 'e',
  '\uFF46': 'f', '\uFF47': 'g', '\uFF48': 'h', '\uFF49': 'i', '\uFF4A': 'j',
  '\uFF4B': 'k', '\uFF4C': 'l', '\uFF4D': 'm', '\uFF4E': 'n', '\uFF4F': 'o',
  '\uFF50': 'p', '\uFF51': 'q', '\uFF52': 'r', '\uFF53': 's', '\uFF54': 't',
  '\uFF55': 'u', '\uFF56': 'v', '\uFF57': 'w', '\uFF58': 'x', '\uFF59': 'y',
  '\uFF5A': 'z',
};

/**
 * Normalize Unicode confusable characters to their ASCII equivalents.
 * @param {string} value
 * @returns {string}
 */
function normalizeHomoglyphs(value) {
  return value.replace(/[\u0080-\uFFFF]/g, (char) => HOMOGLYPH_MAP[char] || char);
}

/**
 * Sanitize a referral display name against XSS and homoglyph impersonation.
 * Strips HTML/script content, normalizes confusables, then enforces the
 * `^[a-zA-Z0-9_-]{3,20}$` whitelist and length constraint.
 * @param {string} name
 * @returns {string|null} sanitized name, or null when invalid
 */
function sanitizeDisplayName(name) {
  if (typeof name !== 'string') {
    return null;
  }

  // Remove any HTML tags and script content before further processing.
  const stripped = name
    .replace(/<[^>]*>/g, '')
    .replace(/[<>"'`]/g, '')
    .trim();

  const normalized = normalizeHomoglyphs(stripped);

  if (!DISPLAY_NAME_PATTERN.test(normalized)) {
    return null;
  }

  return normalized;
}

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://trusted-cdn.example.com'],
        connectSrc: ["'self'", 'https://api.example.com'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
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
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Oracle-Signature', 'X-Oracle-Timestamp'],
    credentials: true,
    maxAge: 86400,
  })
);

app.use(express.json());

// ---------------------------------------------------------------------------
// SEP-10 authentication routes
// POST /api/auth/challenge, POST /api/auth/verify, POST /api/auth/refresh
// ---------------------------------------------------------------------------
const CHALLENGE_TTL_SECONDS = 300;
const REFRESH_TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7;
const STELLAR_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const AUTH_SERVER_KEYPAIR = process.env.SEP10_SERVER_SECRET
  ? Keypair.fromSecret(process.env.SEP10_SERVER_SECRET)
  : Keypair.random();
const AUTH_HOME_DOMAIN = process.env.SEP10_HOME_DOMAIN || 'localhost';
const AUTH_WEB_AUTH_DOMAIN = process.env.SEP10_WEB_AUTH_DOMAIN || AUTH_HOME_DOMAIN;

function challengeKey(nonce) {
  return `sep10:challenge:${nonce}`;
}

function refreshKey(token) {
  return `sep10:refresh:${token}`;
}

function revokedRefreshKey(token) {
  return `sep10:refresh:revoked:${token}`;
}

function getRedis(req) {
  return req.app.get('redis') || null;
}

function buildChallenge(account) {
  const nonce = crypto.randomBytes(24).toString('hex');
  const now = Math.floor(Date.now() / 1000);
  const manageData = Operation.manageData({
    name: 'SEP-10 challenge',
    value: nonce,
  });
  const tx = new TransactionBuilder(new Account(AUTH_SERVER_KEYPAIR.publicKey(), '0'), {
    fee: BASE_FEE,
    networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
    timebounds: { minTime: 0, maxTime: now + CHALLENGE_TTL_SECONDS },
  })
    .addOperation(manageData)
    .addMemo(require('@stellar/stellar-sdk').Memo.text(nonce))
    .build();
  tx.sign(AUTH_SERVER_KEYPAIR);
  return {
    nonce,
    account,
    networkPassphrase: STELLAR_NETWORK_PASSPHRASE,
    transaction: tx.toXDR(),
    expiresAt: now + CHALLENGE_TTL_SECONDS,
  };
}

function verifyChallengeSignature(challengeXdr, account, signature) {
  if (typeof challengeXdr !== 'string' || typeof account !== 'string' || typeof signature !== 'string') {
    return false;
  }
  try {
    const tx = new Transaction(challengeXdr, STELLAR_NETWORK_PASSPHRASE);
    const keypair = Keypair.fromPublicKey(account);
    const sigBuffer = Buffer.from(signature, 'base64');
    if (sigBuffer.length !== 64) {
      return false;
    }
    const txHash = tx.hash();
    return keypair.verify(txHash, sigBuffer);
  } catch (err) {
    return false;
  }
}

function issueTokens(account) {
  const accessToken = crypto.randomBytes(32).toString('hex');
  const refreshToken = crypto.randomBytes(32).toString('hex');
  return { accessToken, refreshToken, account };
}

app.post('/api/auth/challenge', async (req, res, next) => {
  try {
    const { account } = req.body || {};
    if (typeof account !== 'string' || !account) {
      return res.status(400).json({ error: 'account is required' });
    }
    try {
      Keypair.fromPublicKey(account);
    } catch (err) {
      return res.status(400).json({ error: 'invalid Stellar account' });
    }

    const challenge = buildChallenge(account);
    const redis = getRedis(req);
    if (redis) {
      await redis.set(challengeKey(challenge.nonce), JSON.stringify({ account, transaction: challenge.transaction }), 'EX', CHALLENGE_TTL_SECONDS);
    }

    return res.json({
      transaction: challenge.transaction,
      network_passphrase: challenge.networkPassphrase,
      home_domain: AUTH_HOME_DOMAIN,
      web_auth_domain: AUTH_WEB_AUTH_DOMAIN,
      expires_at: challenge.expiresAt,
    });
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/verify', async (req, res, next) => {
  try {
    const { transaction, account, signature } = req.body || {};
    if (typeof transaction !== 'string' || typeof account !== 'string' || typeof signature !== 'string') {
      return res.status(400).json({ error: 'transaction, account and signature are required' });
    }

    let tx;
    try {
      tx = new Transaction(transaction, STELLAR_NETWORK_PASSPHRASE);
    } catch (err) {
      return res.status(401).json({ error: 'invalid challenge transaction' });
    }

    const memo = tx.memo && tx.memo.value ? tx.memo.value.toString() : '';
    const nonce = memo;
    if (!nonce) {
      return res.status(401).json({ error: 'missing challenge nonce' });
    }

    const redis = getRedis(req);
    if (redis) {
      const stored = await redis.get(challengeKey(nonce));
      if (!stored) {
        return res.status(401).json({ error: 'challenge expired or already used' });
      }
      const parsed = JSON.parse(stored);
      if (parsed.account !== account) {
        return res.status(401).json({ error: 'challenge account mismatch' });
      }
      // Single-use: delete before verifying so replay always fails.
      await redis.del(challengeKey(nonce));
    }

    if (!verifyChallengeSignature(transaction, account, signature)) {
      return res.status(401).json({ error: 'invalid signature' });
    }

    const tokens = issueTokens(account);
    if (redis) {
      await redis.set(refreshKey(tokens.refreshToken), account, 'EX', REFRESH_TOKEN_TTL_SECONDS);
    }
    return res.json(tokens);
  } catch (err) {
    return next(err);
  }
});

app.post('/api/auth/refresh', async (req, res, next) => {
  try {
    const { refreshToken } = req.body || {};
    if (typeof refreshToken !== 'string' || !refreshToken) {
      return res.status(400).json({ error: 'refreshToken is required' });
    }

    const redis = getRedis(req);
    if (!redis) {
      return res.status(503).json({ error: 'Token store unavailable' });
    }

    const revoked = await redis.get(revokedRefreshKey(refreshToken));
    if (revoked) {
      return res.status(401).json({ error: 'refresh token revoked' });
    }

    const account = await redis.get(refreshKey(refreshToken));
    if (!account) {
      return res.status(401).json({ error: 'invalid refresh token' });
    }

    // Rotate: revoke the presented token and issue a fresh pair.
    await redis.del(refreshKey(refreshToken));
    await redis.set(revokedRefreshKey(refreshToken), '1', 'EX', REFRESH_TOKEN_TTL_SECONDS);

    const tokens = issueTokens(account);
    await redis.set(refreshKey(tokens.refreshToken), account, 'EX', REFRESH_TOKEN_TTL_SECONDS);
    return res.json(tokens);
  } catch (err) {
    return next(err);
  }
});

// Audit log querying API for security auditors.
// Reads from the immutable `audit_logs` table (see migration 0011).
// Supports filtering by actor, action, entity_type, entity_id and time range.
const AUDIT_LOG_MAX_LIMIT = 200;
const AUDIT_LOG_DEFAULT_LIMIT = 50;

function parseAuditLogFilters(query) {
  const filters = {};
  const where = [];
  const params = [];

  const addEq = (column, value) => {
    if (value === undefined || value === null || value === '') return;
    params.push(value);
    where.push(`${column} = $${params.length}`);
  };

  addEq('actor', query.actor);
  addEq('action', query.action);
  addEq('entity_type', query.entity_type);
  addEq('entity_id', query.entity_id);

  if (query.from) {
    params.push(query.from);
    where.push(`created_at >= $${params.length}`);
  }
  if (query.to) {
    params.push(query.to);
    where.push(`created_at <= $${params.length}`);
  }

  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = AUDIT_LOG_DEFAULT_LIMIT;
  if (limit > AUDIT_LOG_MAX_LIMIT) limit = AUDIT_LOG_MAX_LIMIT;

  let offset = parseInt(query.offset, 10);
  if (!Number.isFinite(offset) || offset < 0) offset = 0;

  filters.where = where.length ? `WHERE ${where.join(' AND ')}` : '';
  filters.params = params;
  filters.limit = limit;
  filters.offset = offset;
  return filters;
}

app.get('/api/audit-logs', async (req, res, next) => {
  try {
    const db = req.app.get('db');
    if (!db) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const { where, params, limit, offset } = parseAuditLogFilters(req.query);
    const listParams = params.concat([limit, offset]);
    const sql = `
      SELECT id, actor, action, entity_type, entity_id, ip_address, metadata, created_at
      FROM audit_logs
      ${where}
      ORDER BY created_at DESC, id DESC
      LIMIT $${listParams.length - 1} OFFSET $${listParams.length}
    `;

    const { rows } = await db.query(sql, listParams);
    return res.json({ data: rows, limit, offset });
  } catch (err) {
    return next(err);
  }
});

app.get('/api/audit-logs/:id', async (req, res, next) => {
  try {
    const db = req.app.get('db');
    if (!db) {
      return res.status(503).json({ error: 'Database unavailable' });
    }

    const { rows } = await db.query(
      `SELECT id, actor, action, entity_type, entity_id, ip_address, metadata, created_at
       FROM audit_logs WHERE id = $1`,
      [req.params.id]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Audit log entry not found' });
    }
    return res.json({ data: rows[0] });
  } catch (err) {
    return next(err);
  }
});

// ---------------------------------------------------------------------------
// SSE live market updates (GET /api/markets/:id/live)
// Bridges Redis Pub/Sub messages published by backend/src/indexer/redis-publish.ts
// on channel `stellar:ws:market:<marketId>` to EventSource clients.
// ---------------------------------------------------------------------------
const SSE_HEARTBEAT_INTERVAL_MS = 25000;
const SSE_MAX_CONNECTIONS_PER_IP = 5;
const SSE_REPLAY_BUFFER_SIZE = 50;

function wsMarketChannelFor(marketId) {
  return `stellar:ws:market:${marketId}`;
}

// Shared multiplexer state: one Redis subscription per market channel, fanned
// out to all connected SSE clients for that market.

/* … truncated 4213 chars — edit only what you need near the top … */
