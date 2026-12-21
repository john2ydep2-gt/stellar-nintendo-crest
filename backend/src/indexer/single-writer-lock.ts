/**
 * Single-writer advisory lock for the indexer.
 *
 * PostgreSQL session advisory locks are released automatically when the
 * underlying TCP connection drops. Without a liveness check, a standby
 * indexer can acquire the lock while the original instance still believes
 * it is the writer, causing split-brain double writes. This module adds a
 * periodic heartbeat ping and disconnect handling so the writer flips to
 * `false` and aborts in-flight work as soon as the session is lost.
 */

export interface LockConnection {
  /** Acquire the advisory lock. Resolves true if acquired, false otherwise. */
  lock(lockId: number): Promise<boolean>;
  /** Release the advisory lock. */
  unlock(lockId: number): Promise<void>;
  /** Liveness probe executed every heartbeatMs. Should reject if the session is dead. */
  ping?(): Promise<void>;
  /** Register a callback invoked when the underlying session closes or errors. */
  onDisconnect?(cb: () => void): void;
}

export interface SingleWriterOptions {
  /** Interval in milliseconds between liveness pings. Defaults to 5000. */
  heartbeatMs?: number;
}

const DEFAULT_HEARTBEAT_MS = 5_000;

export interface SingleWriterHandle {
  /** True while this instance holds the advisory lock and the session is alive. */
  isStillWriter(): boolean;
  /** Aborted when the lock is lost or the session drops. */
  signal: AbortSignal;
  /** Release the lock and stop heartbeating. */
  stop(): Promise<void>;
}

/**
 * Run `poll` as the single writer guarded by a PostgreSQL advisory lock.
 *
 * The returned handle exposes `isStillWriter()` and an `AbortSignal` that is
 * aborted as soon as the lock connection drops or a heartbeat ping fails.
 */
export async function runAsSingleWriter(
  conn: LockConnection,
  lockId: number,
  poll: (signal: AbortSignal) => Promise<void>,
  options: SingleWriterOptions = {},
): Promise<SingleWriterHandle> {
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
  const controller = new AbortController();
  let writer = false;
  let stopped = false;
  let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

  const loseLock = () => {
    if (!writer && controller.signal.aborted) return;
    writer = false;
    if (!controller.signal.aborted) controller.abort();
  };

  const acquired = await conn.lock(lockId);
  if (!acquired) {
    return {
      isStillWriter: () => false,
      signal: controller.signal,
      stop: async () => {},
    };
  }

  writer = true;

  // React immediately to a dropped/errored PG session.
  conn.onDisconnect?.(() => {
    loseLock();
  });

  // Periodic liveness probe. A failed ping means the session is gone and the
  // advisory lock has been released server-side, so stop writing immediately.
  if (conn.ping) {
    heartbeatTimer = setInterval(() => {
      if (stopped || !writer) return;
      conn
        .ping!()
        .then(() => {
          // Session still alive.
        })
        .catch(() => {
          loseLock();
        });
    }, heartbeatMs);
    // Do not keep the event loop alive solely for the heartbeat.
    if (typeof heartbeatTimer === "object" && heartbeatTimer && "unref" in heartbeatTimer) {
      (heartbeatTimer as { unref?: () => void }).unref?.();
    }
  }

  // Kick off the poll loop; it observes the AbortSignal to cancel in-flight work.
  const pollPromise = poll(controller.signal).catch(() => {
    // Poll errors are surfaced by the caller's own handling; here we only
    // ensure the lock is released.
  });

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    writer = false;
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    if (!controller.signal.aborted) controller.abort();
    await pollPromise;
    try {
      await conn.unlock(lockId);
    } catch {
      // Connection may already be closed; the advisory lock is released
      // server-side when the session ends, so this failure is safe to ignore.
    }
  };

  return {
    isStillWriter: () => writer && !controller.signal.aborted,
    signal: controller.signal,
    stop,
  };
}
