import { Pool } from "pg";

/** Maximum number of retry attempts before a dead-letter event is marked permanent. */
export const MAX_RETRIES = 5;

/** Base delay in milliseconds for the exponential backoff schedule. */
const BASE_BACKOFF_MS = 30_000;

/**
 * Exponential backoff schedule for DLQ retries: 30s, 60s, 120s, 240s, 480s.
 */
export function backoffMs(retryCount: number): number {
  return BASE_BACKOFF_MS * 2 ** Math.max(0, retryCount);
}

export type DlqStatus = "pending" | "handled" | "permanent";

export interface DlqEvent {
  id: string;
  eventType: string;
  payload: unknown;
  retryCount: number;
  status: DlqStatus;
  nextRetryAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Canonical PostgreSQL-backed DLQ store targeting the `dlq_events` table.
 * Used by both the retry worker and the admin CLI.
 */
export interface DlqStore {
  recordFailure(eventType: string, payload: unknown, error: string): Promise<DlqEvent>;
  pendingRetries(): Promise<DlqEvent[]>;
  markHandled(id: string): Promise<void>;
  markPermanent(id: string): Promise<void>;
  scheduleRetry(id: string, retryCount: number, error: string): Promise<void>;
}

/** @deprecated Use {@link DlqStore}; kept as an alias for existing imports. */
export type IndexerDlqStore = DlqStore;

function mapRow(row: any): DlqEvent {
  return {
    id: row.id,
    eventType: row.event_type,
    payload: row.payload,
    retryCount: row.retry_count,
    status: row.status,
    nextRetryAt: row.next_retry_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class PostgresDlqStore implements DlqStore {
  constructor(private readonly pool: Pool) {}

  async recordFailure(eventType: string, payload: unknown, error: string): Promise<DlqEvent> {
    const retryCount = 0;
    const delay = backoffMs(retryCount);
    const { rows } = await this.pool.query(
      `INSERT INTO dlq_events (event_type, payload, retry_count, status, next_retry_at, last_error)
       VALUES ($1, $2, $3, 'pending', NOW() + ($4 || ' milliseconds')::interval, $5)
       RETURNING *`,
      [eventType, JSON.stringify(payload), retryCount, delay, error],
    );
    return mapRow(rows[0]);
  }

  async pendingRetries(): Promise<DlqEvent[]> {
    const { rows } = await this.pool.query(
      `SELECT * FROM dlq_events
       WHERE status = 'pending'
         AND next_retry_at <= NOW()
         AND retry_count < $1
       ORDER BY next_retry_at ASC`,
      [MAX_RETRIES],
    );
    return rows.map(mapRow);
  }

  async markHandled(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE dlq_events SET status = 'handled', updated_at = NOW() WHERE id = $1`,
      [id],
    );
  }

  async markPermanent(id: string): Promise<void> {
    await this.pool.query(
      `UPDATE dlq_events SET status = 'permanent', updated_at = NOW() WHERE id = $1`,
      [id],
    );
  }

  async scheduleRetry(id: string, retryCount: number, error: string): Promise<void> {
    const nextCount = retryCount + 1;
    if (nextCount >= MAX_RETRIES) {
      await this.pool.query(
        `UPDATE dlq_events
         SET retry_count = $2, status = 'permanent', last_error = $3, updated_at = NOW()
         WHERE id = $1`,
        [id, nextCount, error],
      );
      return;
    }
    const delay = backoffMs(nextCount);
    await this.pool.query(
      `UPDATE dlq_events
       SET retry_count = $2,
           next_retry_at = NOW() + ($3 || ' milliseconds')::interval,
           last_error = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [id, nextCount, delay, error],
    );
  }
}

/**
 * Retry all pending dead-letter events whose backoff window has elapsed.
 */
export async function retryDeadLetters(
  store: DlqStore,
  handler: (event: DlqEvent) => Promise<void>,
): Promise<void> {
  const due = await store.pendingRetries();
  for (const event of due) {
    try {
      await handler(event);
      await store.markHandled(event.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await store.scheduleRetry(event.id, event.retryCount, message);
    }
  }
}
