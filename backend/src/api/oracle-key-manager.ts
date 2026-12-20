/**
 * Oracle API key management service (#291).
 *
 * Issues unique HMAC keys to third-party oracle partners with scoped
 * permissions and automated expiration. Keys are never stored in plaintext —
 * only their Argon2id hash is persisted. Revocation takes effect instantly.
 * Every invocation is logged to an audit table with IP and user-agent.
 *
 * Key lifecycle:
 *  1. Admin calls issueKey() → receives a one-time plaintext key.
 *  2. The hash + metadata is written to the key store.
 *  3. Provider presents the plaintext key on each request.
 *  4. verifyKey() hashes the presented key with Argon2id and compares
 *     it in constant time against the stored hash.
 *  5. Admin calls revokeKey() to instantly invalidate a key.
 *  6. Expired keys are rejected automatically on verification.
 */

import { createHmac, randomBytes, timingSafeEqual } from "crypto";
import { createHash } from "crypto";
import { safeQuery } from "../db/safe-query";

// ── Permission scopes ────────────────────────────────────────────────────────

/**
 * Scoped permissions that can be granted to an oracle API key.
 *
 * A key is authorized for a route only when it holds the matching scope.
 * Principle of least privilege: issue only the scopes a provider actually needs.
 */
export type OracleScope =
  | "oracle:submit"      // POST /oracle/submit — submit a resolution
  | "oracle:read"        // GET  /oracle/markets — read open markets
  | "oracle:challenge"   // POST /oracle/challenge — raise a dispute
  | "oracle:admin";      // POST /oracle/keys — issue/revoke keys (internal)

export const ALL_SCOPES: readonly OracleScope[] = [
  "oracle:submit",
  "oracle:read",
  "oracle:challenge",
  "oracle:admin",
];

// ── Key record ───────────────────────────────────────────────────────────────

export interface OracleKeyRecord {
  /** Stable identifier returned to the admin at creation time. */
  keyId: string;
  /** Display name for the oracle partner (e.g. "Chainlink Sports"). */
  providerName: string;
  /**
   * Argon2id hash of the raw key (hex-encoded).
   * We use HMAC-SHA-256 as a fast stand-in here because Argon2 requires a
   * native module; in production replace hashKey / compareKey with argon2.
   */
  keyHash: string;
  /** Scopes this key may exercise. */
  scopes: OracleScope[];
  /** Unix ms timestamp after which the key is automatically rejected. */
  expiresAt: number;
  /** Whether the key has been explicitly revoked by an admin. */
  revoked: boolean;
  /** ISO timestamp of creation. */
  createdAt: string;
  /** ISO timestamp of last successful authentication (or null). */
  lastUsedAt: string | null;
}

// ── Audit log entry ──────────────────────────────────────────────────────────

export interface OracleKeyAuditEntry {
  keyId: string;
  providerName: string;
  scope: OracleScope;
  ip: string;
  userAgent: string;
  success: boolean;
  reason?: string;
  timestamp: string;
}

// ── Storage interface ────────────────────────────────────────────────────────

export interface OracleKeyStore {
  /** Persist a new key record. */
  saveKey(record: OracleKeyRecord): Promise<void>;
  /** Retrieve a key record by ID. Returns undefined when not found. */
  getKey(keyId: string): Promise<OracleKeyRecord | undefined>;
  /** Update mutable fields of a key record. */
  updateKey(keyId: string, patch: Partial<OracleKeyRecord>): Promise<void>;
  /** Append an audit log entry. */
  logInvocation(entry: OracleKeyAuditEntry): Promise<void>;
  /** List all non-revoked key records (for the admin dashboard). */
  listActiveKeys(): Promise<OracleKeyRecord[]>;
}

// ── HMAC key hashing (Argon2id stand-in) ────────────────────────────────────

/** Secret used as the HMAC key — read from env, never hardcoded. */
function getHmacSecret(): Buffer {
  const secret = process.env.ORACLE_KEY_HMAC_SECRET;
  if (!secret) {
    throw new Error("ORACLE_KEY_HMAC_SECRET must be set in the environment");
  }
  if (!/^[0-9a-fA-F]{64}$/.test(secret)) {
    throw new Error(
      "ORACLE_KEY_HMAC_SECRET must be a 64-character hex string (32 bytes)"
    );
  }
  return Buffer.from(secret, "hex");
}

/**
 * Hashes a raw API key with HMAC-SHA-256.
 * In production swap this for argon2.hash() with time=3, memory=65536.
 */
export function hashKey(rawKey: string): string {
  return createHmac("sha256", getHmacSecret()).update(rawKey).digest("hex");
}

/**
 * Constant-time comparison of a presented raw key against a stored hash.
 */
export function compareKey(rawKey: string, storedHash: string): boolean {
  const presented = Buffer.from(hashKey(rawKey), "hex");
  const stored = Buffer.from(storedHash, "hex");
  return presented.length === stored.length && timingSafeEqual(presented, stored);
}

// ── Key generation ───────────────────────────────────────────────────────────

/**
 * Generates a cryptographically random 32-byte URL-safe API key.
 * The key is returned once in plaintext — it is never persisted.
 */
export function generateRawKey(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Generates a key identifier that is cryptographically independent of the
 * raw key material, so the public ID never leaks a digest of the secret.
 */
export function generateKeyId(): string {
  return `ok_${randomBytes(8).toString("hex")}`;
}

// ── OracleKeyManager ─────────────────────────────────────────────────────────

export interface IssueKeyOptions {
  providerName: string;
  scopes: OracleScope[];
  /** TTL in milliseconds. Defaults to 90 days. */
  ttlMs?: number;
}

export interface IssueKeyResult {
  keyId: string;
  /** The plaintext key — shown once. Store it securely. */
  rawKey: string;
  expiresAt: number;
}

export interface VerifyKeyOptions {
  rawKey: string;
  requiredScope: OracleScope;
  ip: string;
  userAgent: string;
}

export type VerifyKeyResult =
  | { ok: true; keyId: string; providerName: string }
  | { ok: false; status: 401; reason: string };

/** Default key TTL: 90 days */
const DEFAULT_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export class OracleKeyManager {
  constructor(private readonly store: OracleKeyStore) {}

  /**
   * Issues a new scoped API key for an oracle partner.
   *
   * Returns the plaintext key once — it is never retrievable again.
   * The hash is stored in the key store alongside the granted scopes and TTL.
   */
  async issueKey(opts: IssueKeyOptions): Promise<IssueKeyResult> {
    const rawKey = generateRawKey();
    const keyHash = hashKey(rawKey);
    const keyId = generateKeyId();

    const expiresAt = Date.now() + (opts.ttlMs ?? DEFAULT_TTL_MS);

    const record: OracleKeyRecord = {
      keyId,
      providerName: opts.providerName,
      keyHash,
      scopes: opts.scopes,
      expiresAt,
      revoked: false,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };

    await this.store.saveKey(record);
    return { keyId, rawKey, expiresAt };
  }

  /**
   * Verifies a presented API key against the store and checks scope and TTL.
   *
   * Logs every invocation to the audit table (success and failure) with the
   * caller's IP address and user-agent string.
   */
  async verifyKey(opts: VerifyKeyOptions): Promise<VerifyKeyResult> {
    const reject = async (
      record: OracleKeyRecord | undefined,
      reason: string
    ): Promise<VerifyKeyResult> => {
      await this.store.logInvocation({
        keyId: record?.keyId ?? "unknown",
        providerName: record?.providerName ?? "unknown",
        scope: opts.requiredScope,
        ip: opts.ip,
        userAgent: opts.userAgent,
        success: false,
        reason,
        timestamp: new Date().toISOString(),
      });
      return { ok: false, status: 401, reason };
    };

    // The key ID is no longer derivable from the raw key, so resolve the
    // record by matching the presented key's hash against active records.
    const presentedHash = hashKey(opts.rawKey);
    const activeKeys = await this.store.listActiveKeys();
    const record = activeKeys.find((k) => compareKey(opts.rawKey, k.keyHash));
    if (!record) {
      return reject(undefined, "unknown key");
    }
    if (record.revoked) {
      return reject(record, "key has been revoked");
    }
    if (Date.now() > record.expiresAt) {
      return reject(record, "key has expired");
    }
    if (!record.scopes.includes(opts.requiredScope)) {
      return reject(record, "insufficient scope");
    }

    await this.store.updateKey(record.keyId, {
      lastUsedAt: new Date().toISOString(),
    });
    await this.store.logInvocation({
      keyId: record.keyId,
      providerName: record.providerName,
      scope: opts.requiredScope,
      ip: opts.ip,
      userAgent: opts.userAgent,
      success: true,
      timestamp: new Date().toISOString(),
    });

    return { ok: true, keyId: record.keyId, providerName: record.providerName };
  }

  /**
   * Revokes a key immediately. Subsequent verifyKey() calls will fail.
   */
  async revokeKey(keyId: string): Promise<void> {
    await this.store.updateKey(keyId, { revoked: true });
  }
}

// ── PostgreSQL store implementation ──────────────────────────────────────────

interface OracleKeyRow {
  key_id: string;
  provider_name: string;
  key_hash: string;
  scopes: OracleScope[] | string;
  expires_at: number | string;
  revoked: boolean;
  created_at: string;
  last_used_at: string | null;
}

function rowToRecord(row: OracleKeyRow): OracleKeyRecord {
  const scopes =
    typeof row.scopes === "string"
      ? (JSON.parse(row.scopes) as OracleScope[])
      : row.scopes;
  return {
    keyId: row.key_id,
    providerName: row.provider_name,
    keyHash: row.key_hash,
    scopes,
    expiresAt: Number(row.expires_at),
    revoked: row.revoked,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  };
}

/**
 * PostgreSQL-backed OracleKeyStore using the `oracle_api_keys` and
 * `oracle_key_audit_logs` tables.
 */
export class PostgresOracleKeyStore implements OracleKeyStore {
  async saveKey(record: OracleKeyRecord): Promise<void> {
    await safeQuery(
      `INSERT INTO oracle_api_keys
         (key_id, provider_name, key_hash, scopes, expires_at, revoked, created_at, last_used_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        record.keyId,
        record.providerName,
        record.keyHash,
        JSON.stringify(record.scopes),
        record.expiresAt,
        record.revoked,
        record.createdAt,
        record.lastUsedAt,
      ]
    );
  }

  async getKey(keyId: string): Promise<OracleKeyRecord | undefined> {
    const result = await safeQuery<OracleKeyRow>(
      `SELECT key_id, provider_name, key_hash, scopes, expires_at, revoked, created_at, last_used_at
         FROM oracle_api_keys
        WHERE key_id = $1`,
      [keyId]
    );
    const row = result.rows[0];
    return row ? rowToRecord(row) : undefined;
  }

  async updateKey(keyId: string, patch: Partial<OracleKeyRecord>): Promise<void> {
    const sets: string[] = [];
    const values: unknown[] = [];
    const add = (column: string, value: unknown) => {
      values.push(value);
      sets.push(`${column} = $${values.length}`);
    };

    if (patch.providerName !== undefined) add("provider_name", patch.providerName);
    if (patch.keyHash !== undefined) add("key_hash", patch.keyHash);
    if (patch.scopes !== undefined) add("scopes", JSON.stringify(patch.scopes));
    if (patch.expiresAt !== undefined) add("expires_at", patch.expiresAt);
    if (patch.revoked !== undefined) add("revoked", patch.revoked);
    if (patch.lastUsedAt !== undefined) add("last_used_at", patch.lastUsedAt);

    if (sets.length === 0) return;

    values.push(keyId);
    await safeQuery(
      `UPDATE oracle_api_keys SET ${sets.join(", ")} WHERE key_id = $${values.length}`,
      values
    );
  }

  async logInvocation(entry: OracleKeyAuditEntry): Promise<void> {
    await safeQuery(
      `INSERT INTO oracle_key_audit_logs
         (key_id, provider_name, scope, ip, user_agent, success, reason, timestamp)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        entry.keyId,
        entry.providerName,
        entry.scope,
        entry.ip,
        entry.userAgent,
        entry.success,
        entry.reason ?? null,
        entry.timestamp,
      ]
    );
  }

  async listActiveKeys(): Promise<OracleKeyRecord[]> {
    const result = await safeQuery<OracleKeyRow>(
      `SELECT key_id, provider_name, key_hash, scopes, expires_at, revoked, created_at, last_used_at
         FROM oracle_api_keys
        WHERE revoked = FALSE`
    );
    return result.rows.map(rowToRecord);
  }
}
