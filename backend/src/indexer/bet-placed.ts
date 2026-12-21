/**
 * BetPlaced handler (#20).
 *
 * Turns a `BetPlaced` contract event into one bet row and the matching market totals, in a
 * single transaction, and is idempotent on `(tx_hash, event_index)` so a replayed event is
 * applied once. The store is an interface so the handler runs against PostgreSQL in the indexer
 * and against an in-memory store in tests.
 *
 * Referential integrity (#249): `bets.market_id` is enforced by a foreign key to `markets.id`
 * with `ON DELETE RESTRICT`, so a bet can never reference a missing market. The handler checks
 * the market exists before inserting and surfaces a typed error instead of letting the insert
 * fail on the constraint, keeping historical/orphan events from creating orphan rows.
 */

import { withPooledConnection } from '../db/pool-telemetry.js';

export interface BetPlacedEvent {
  ledgerSequence: number;
  txHash: string;
  eventIndex: number;
  marketId: number;
  bettor: string;
  isYes: boolean;
  grossAmount: bigint;
  netAmount: bigint;
  timestamp: Date;
  /** Contract method invoked by the transaction (e.g. `place_bet`). */
  contractMethod?: string;
  /** Resource telemetry parsed from the transaction envelope result (#219). */
  telemetry?: TxTelemetry;
}

/**
 * Per-transaction gas/resource telemetry (#219). Parsed from the transaction envelope result
 * and stored alongside the bet/market records so protocol developers can track gas trends.
 */
export interface TxTelemetry {
  cpuInstructions: bigint;
  ramBytes: bigint;
  feeStroops: bigint;
}

export interface TxTelemetryRow extends TxTelemetry {
  txHash: string;
  eventIndex: number;
  contractMethod: string;
}

export interface BetRow {
  eventHash: string;
  ledgerSequence: number;
  txHash: string;
  eventIndex: number;
  marketId: number;
  bettor: string;
  isYes: boolean;
  grossAmount: bigint;
  netAmount: bigint;
  timestamp: Date;
}

export interface MarketTotals {
  marketId: number;
  totalYes: bigint;
  totalNo: bigint;
  betCount: number;
}

/** One leaderboard point delta for a user address. */
export interface LeaderboardPointDelta {
  userAddress: string;
  points: bigint;
}

export interface BetStore {
  /** Runs `work` in one transaction; every write in it commits or none does. */
  transaction<T>(work: (tx: BetStoreTx) => Promise<T>): Promise<T>;
}

export interface BetStoreTx {
  findBet(txHash: string, eventIndex: number): Promise<BetRow | undefined>;
  insertBet(row: BetRow): Promise<void>;
  /** Returns whether the referenced market exists; guards the `bets.market_id` FK. */
  marketExists(marketId: number): Promise<boolean>;
  getMarketTotals(marketId: number): Promise<MarketTotals | undefined>;
  setMarketTotals(totals: MarketTotals): Promise<void>;
  /**
   * Atomically adds `points` to `userAddress`'s leaderboard score
   * (`UPDATE ... SET points = points + $1`), inserting the row when absent (UPSERT).
   */
  incrementLeaderboardPoints(userAddress: string, points: bigint): Promise<void>;
}

/**
 * Calendar-quarter partition descriptor for the `bets` table (#252).
 *
 * `name` is the child partition table name (e.g. `bets_2026_q1`) and `[start, end)` is the
 * half-open `placed_at` range it covers, matching PostgreSQL RANGE partition bounds.
 */
export interface BetPartition {
  name: string;
  start: Date;
  end: Date;
}

/**
 * Returns the calendar-quarter partition that covers `date`.
 *
 * Quarters are calendar-aligned: Q1 = Jan–Mar, Q2 = Apr–Jun, Q3 = Jul–Sep, Q4 = Oct–Dec. The
 * returned range is half-open (`start` inclusive, `end` exclusive) so adjacent partitions never
 * overlap, which is required for PostgreSQL RANGE partitioning.
 */
export function betPartitionFor(date: Date): BetPartition {
  const year = date.getUTCFullYear();
  const quarter = Math.floor(date.getUTCMonth() / 3) + 1;
  const startMonth = (quarter - 1) * 3;
  const start = new Date(Date.UTC(year, startMonth, 1, 0, 0, 0, 0));
  const end = new Date(Date.UTC(year, startMonth + 3, 1, 0, 0, 0, 0));
  return { name: `bets_${year}_q${quarter}`, start, end };
}

/**
 * Returns the next `count` calendar-quarter partitions starting at the quarter containing
 * `from`. Used by the partition-management routine to pre-provision upcoming quarters so inserts
 * never fail on a missing partition.
 */
export function upcomingBetPartitions(from: Date, count: number): BetPartition[] {
  const partitions: BetPartition[] = [];
  let cursor = betPartitionFor(from).start;
  for (let i = 0; i < count; i += 1) {
    const partition = betPartitionFor(cursor);
    partitions.push(partition);
    cursor = partition.end;
  }
  return partitions;
}

/**
 * Applies leaderboard point deltas inside an open transaction (#254).
 *
 * Deltas are sorted by `userAddress ASC` before any row is locked/updated so every concurrent
 * transaction acquires row locks in the same global order, which eliminates the classic
 * PostgreSQL deadlock caused by two transactions updating the same rows in opposite orders.
 * Each row is then incremented atomically (`points = points + $1`) rather than read-modify-write.
 */
export async function applyLeaderboardPoints(
  tx: BetStoreTx,
  deltas: readonly LeaderboardPointDelta[],
): Promise<void> {
  const ordered = [...deltas].sort((a, b) =>
    a.userAddress < b.userAddress ? -1 : a.userAddress > b.userAddress ? 1 : 0,
  );
  for (const delta of ordered) {
    if (delta.points === 0n) {
      continue;
    }
    await tx.incrementLeaderboardPoints(delta.userAddress, delta.points);
  }
}

/** Raised when a BetPlaced event references a market that does not exist. */
export class UnknownMarketError extends Error {
  constructor(public readonly marketId: number) {
    super(`BetPlaced references unknown market ${marketId}`);
    this.name = 'UnknownMarketError';
  }
}

/**
 * Minimal Redis surface used to cache market stats. Kept as an interface so the handler can run
 * against ioredis in production and an in-memory fake in tests.
 */
export interface MarketStatsCache {
  /** Returns the cached hash for a market, or `undefined` when the cache is cold. */
  getMarketStats(marketId: number): Promise<MarketTotals | undefined>;
  /** Writes the full stats hash for a market. */
  setMarketStats(totals: MarketTotals): Promise<void>;
  /** Drops the cached stats for a market so the next read falls back to the database. */
  invalidateMarketStats(marketId: number): Promise<void>;
}

/**
 * Deterministic event hash from `(ledger_sequence, tx_hash, event_index)`.
 *
 * The same event always yields the same hash, so a replayed event collides on the UNIQUE
 * constraint and is skipped instead of being applied twice.
 */
export function computeEventHash(ledgerSequence: number, txHash: string, eventIndex: number): string {
  return `${ledgerSequence}:${txHash.toLowerCase()}:${eventIndex}`;
}

/**
 * Applies one BetPlaced event. Returns `false` when the event was already recorded.
 *
 * Throws {@link UnknownMarketError} when the market is missing, so the caller can skip the
 * event rather than violate the `bets.market_id` foreign key.
 */
export async function handleBetPlaced(
  store: BetStore,
  event: BetPlacedEvent,
  cache?: MarketStatsCache,
): Promise<boolean> {
  const applied = await store.transaction(async (tx) => {
    const existing = await tx.findBet(event.txHash, event.eventIndex);
    if (existing) {
      return false;
    }

    if (!(await tx.marketExists(event.marketId))) {
      throw new UnknownMarketError(event.marketId);
    }

    await tx.insertBet({
      txHash: event.txHash,
      eventIndex: event.eventIndex,
      marketId: event.marketId,
      bettor: event.bettor,
      isYes: event.isYes,
      grossAmount: event.grossAmount,
      netAmount: event.netAmount,
      timestamp: event.timestamp,
    });
    if (!betInserted) {
      return false;
    }

    const current = (await tx.getMarketTotals(event.marketId)) ?? {
      marketId: event.marketId,
      totalYes: 0n,
      totalNo: 0n,
      betCount: 0,
    };
    await tx.setMarketTotals({
      marketId: event.marketId,
      totalYes: current.totalYes + (event.isYes ? event.netAmount : 0n),
      totalNo: current.totalNo + (event.isYes ? 0n : event.netAmount),
      betCount: current.betCount + 1,
    });

    return true;
  });

  if (applied && cache) {
    await cache.invalidateMarketStats(event.marketId);
  }
  return applied;
}

/**
 * Minimal `pg` client surface used by {@link PostgresBetStore}. Kept structural so the store can
 * be driven by a pooled `pg` client in production and by a fake in tests without importing `pg`.
 */
export interface PgQueryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null }>;
}

/**
 * PostgreSQL-backed {@link BetStore} (#435).
 *
 * Each `transaction` call checks out a pooled connection via `withPooledConnection`, opens a
 * `BEGIN ... COMMIT` transaction (rolling back on error), and exposes a {@link BetStoreTx} bound
 * to that connection. Batched inserts use a single multi-row `INSERT ... ON CONFLICT
 * (tx_hash, event_index) DO NOTHING` so replaying an already-indexed batch is an idempotent
 * no-op, and telemetry rows are persisted into `tx_telemetry` when present.
 */
export class PostgresBetStore implements BetStore {
  constructor(private readonly pool: unknown) {}

  async transaction<T>(work: (tx: BetStoreTx) => Promise<T>): Promise<T> {
    return withPooledConnection(this.pool as any, async (client: PgQueryable) => {
      await client.query('BEGIN');
      try {
        const result = await work(new PostgresBetStoreTx(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
    });
  }
}

/** {@link BetStoreTx} implementation bound to a single PostgreSQL connection. */
export class PostgresBetStoreTx implements BetStoreTx {
  constructor(private readonly client: PgQueryable) {}

  async findBet(txHash: string, eventIndex: number): Promise<BetRow | undefined> {
    const { rows } = await this.client.query(
      `SELECT event_hash, ledger_sequence, tx_hash, event_index, market_id, bettor, is_yes,
              gross_amount, net_amount, placed_at
         FROM bets
        WHERE tx_hash = $1 AND event_index = $2
        LIMIT 1`,
      [txHash, eventIndex],
    );
    const row = rows[0];
    if (!row) {
      return undefined;
    }
    return {
      eventHash: row.event_hash,
      ledgerSequence: Number(row.ledger_sequence),
      txHash: row.tx_hash,
      eventIndex: Number(row.event_index),
      marketId: Number(row.market_id),
      bettor: row.bettor,
      isYes: Boolean(row.is_yes),
      grossAmount: BigInt(row.gross_amount),
      netAmount: BigInt(row.net_amount),
      timestamp: row.placed_at instanceof Date ? row.placed_at : new Date(row.placed_at),
    };
  }

  async insertBet(row: BetRow): Promise<void> {
    await this.insertBets([row]);
  }

  /**
   * Bulk multi-row insert of bets with `ON CONFLICT (tx_hash, event_index) DO NOTHING` so a
   * replayed batch is a safe idempotent no-op.
   */
  async insertBets(rows: readonly BetRow[]): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    const values: unknown[] = [];
    const placeholders: string[] = [];
    rows.forEach((row, i) => {
      const base = i * 10;
      placeholders.push(
        `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10})`,
      );
      values.push(
        row.eventHash,
        row.ledgerSequence,
        row.txHash,
        row.eventIndex,
        row.marketId,
        row.bettor,
        row.isYes,
        row.grossAmount.toString(),
        row.netAmount.toString(),
        row.timestamp,
      );
    });
    await this.client.query(
      `INSERT INTO bets (event_hash, ledger_sequence, tx_hash, event_index, market_id, bettor,
                         is_yes, gross_amount, net_amount, placed_at)
       VALUES ${placeholders.join(', ')}
       ON CONFLICT (tx_hash, event_index) DO NOTHING`,
      values,
    );
  }

  async marketExists(marketId: number): Promise<boolean> {
    const { rows } = await this.client.query('SELECT 1 FROM markets WHERE id = $1 LIMIT 1', [
      marketId,
    ]);
    return rows.length > 0;
  }

  async getMarketTotals(marketId: number): Promise<MarketTotals | undefined> {
    const { rows } = await this.client.query(
      `SELECT market_id, total_yes, total_no, bet_count FROM market_totals WHERE market_id = $1`,
      [marketId],
    );
    const row = rows[0];
    if (!row) {
      return undefined;
    }
    return {
      marketId: Number(row.market_id),
      totalYes: BigInt(row.total_yes),
      totalNo: BigInt(row.total_no),
      betCount: Number(row.bet_count),
    };
  }

  async setMarketTotals(totals: MarketTotals): Promise<void> {
    await this.client.query(
      `INSERT INTO market_totals (market_id, total_yes, total_no, bet_count)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (market_id) DO UPDATE
         SET total_yes = EXCLUDED.total_yes,
             total_no = EXCLUDED.total_no,
             bet_count = EXCLUDED.bet_count`,
      [totals.marketId, totals.totalYes.toString(), totals.totalNo.toString(), totals.betCount],
    );
  }

  async incrementLeaderboardPoints(userAddress: string, points: bigint): Promise<void> {
    await this.client.query(
      `INSERT INTO leaderboard (user_address, points)
       VALUES ($1, $2)
       ON CONFLICT (user_address) DO UPDATE
         SET points = leaderboard.points + EXCLUDED.points`,
      [userAddress, points.toString()],
    );
  }

  /** Persists a transaction telemetry row into `tx_telemetry` when present. */
  async insertTxTelemetry(row: TxTelemetryRow): Promise<void> {
    await this.client.query(
      `INSERT INTO tx_telemetry (tx_hash, event_index, cpu_instructions, ram_bytes, fee_stroops, contract_method)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (tx_hash, event_index) DO NOTHING`,
      [
        row.txHash,
        row.eventIndex,
        row.cpuInstructions.toString(),
        row.ramBytes.toString(),
        row.feeStroops.toString(),
        row.contractMethod,
      ],
    );
  }
}
