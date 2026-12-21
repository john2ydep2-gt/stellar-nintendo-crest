/**
 * Ledger reorg detection with a sliding window of recent hashes (#25).
 *
 * The indexer keeps the hashes of the last `WINDOW_SIZE` ledgers it processed. On each poll it
 * checks that the stored hashes still match the chain. The first ledger whose hash differs is the
 * fork point. The caller rolls back from that ledger and re-indexes.
 *
 * The window is persisted to PostgreSQL (`ledger_hashes`) so fork detection survives indexer
 * restarts (#433). Reorgs deeper than the stored window are reported as `deepReorg` so the caller
 * can halt ingestion instead of silently accepting divergent state.
 */

export const WINDOW_SIZE = 32;

/** Maximum number of ledger hashes retained in the persisted window (#433). */
export const PERSISTED_WINDOW_SIZE = 128;

export interface LedgerRef {
  ledger: number;
  hash: string;
  /** Parent hash of the ledger header, used to detect forks on incoming headers (#209). */
  parentHash?: string;
}

export interface IncomingLedgerHeader {
  ledger: number;
  hash: string;
  parentHash: string;
}

export interface ReorgResult {
  /** True when the incoming header does not extend the stored checkpoint. */
  reorg: boolean;
  /** Lowest ledger that no longer matches the chain, when a fork was detected. */
  forkPoint?: number;
  /** True when no common ancestor exists within the stored window (#433). */
  deepReorg?: boolean;
  /** Refs that were dropped from the window during rollback. */
  rolledBack: LedgerRef[];
}

/** Minimal persistence contract for the ledger hash window (#433). */
export interface LedgerHashStore {
  /** Loads the most recent `limit` ledger hashes, oldest first. */
  loadRecent(limit: number): Promise<LedgerRef[]>;
  /** Persists a ledger hash and prunes the table to the latest `limit` ledgers. */
  save(ref: LedgerRef, limit: number): Promise<void>;
  /** Deletes every persisted hash at or after `fromLedger`. */
  deleteFrom(fromLedger: number): Promise<void>;
}

export class ReorgWindow {
  private readonly refs: LedgerRef[] = [];

  constructor(
    private readonly size = WINDOW_SIZE,
    private readonly store?: LedgerHashStore,
    private readonly persistedSize = PERSISTED_WINDOW_SIZE,
  ) {}

  /** Reloads the recent ledger hash window from PostgreSQL on startup/restart (#433). */
  async load(): Promise<void> {
    if (!this.store) {
      return;
    }
    const recent = await this.store.loadRecent(this.persistedSize);
    this.refs.splice(0, this.refs.length, ...recent.slice(-this.size));
  }

  /** Records a ledger after it has been indexed, dropping the oldest once the window is full. */
  async record(ref: LedgerRef): Promise<void> {
    this.refs.push(ref);
    while (this.refs.length > this.size) {
      this.refs.shift();
    }
    if (this.store) {
      await this.store.save(ref, this.persistedSize);
    }
  }

  /** The stored refs, oldest first. */
  snapshot(): readonly LedgerRef[] {
    return this.refs;
  }

  /** The most recently recorded ref, i.e. the current checkpoint. */
  checkpoint(): LedgerRef | undefined {
    return this.refs[this.refs.length - 1];
  }

  /**
   * Compares every stored ref with the chain. Returns the lowest ledger that no longer matches,
   * or `undefined` when the whole window is still on the chain.
   */
  async findForkPoint(hashAt: (ledger: number) => Promise<string>): Promise<number | undefined> {
    let fork: number | undefined;
    for (const ref of this.refs) {
      const chainHash = await hashAt(ref.ledger);
      if (chainHash !== ref.hash) {
        fork = ref.ledger;
        break;
      }
    }
    return fork;
  }

  /**
   * Detects a fork on an incoming ledger header by comparing its sequence and parent hash against
   * the stored checkpoint (#209). Returns `reorg: false` when the header extends the checkpoint.
   */
  detectReorg(header: IncomingLedgerHeader): ReorgResult {
    const checkpoint = this.checkpoint();
    if (!checkpoint) {
      return { reorg: false, rolledBack: [] };
    }

    const extendsCheckpoint =
      header.ledger === checkpoint.ledger + 1 && header.parentHash === checkpoint.hash;
    if (extendsCheckpoint) {
      return { reorg: false, rolledBack: [] };
    }

    // The header does not build on our checkpoint: find the last common ancestor in the window.
    const forkPoint = this.findCommonAncestor(header);
    if (forkPoint === undefined) {
      // No common ancestor within the stored window: a deep reorg (#433).
      return { reorg: true, deepReorg: true, rolledBack: [] };
    }
    return { reorg: true, forkPoint, rolledBack: [] };
  }

  /**
   * Rolls the window back to the last common ancestor of the incoming header, returning the refs
   * that were dropped so the caller can roll back the corresponding DB transactions (#209).
   */
  async reconcile(header: IncomingLedgerHeader): Promise<ReorgResult> {
    const detection = this.detectReorg(header);
    if (!detection.reorg) {
      return detection;
    }
    if (detection.deepReorg) {
      // Deep reorg: do not roll back or accept the header; the caller must halt ingestion (#433).
      return detection;
    }

    const forkPoint = detection.forkPoint ?? header.ledger;
    const rolledBack = this.rollbackFrom(forkPoint);
    if (this.store) {
      await this.store.deleteFrom(forkPoint);
    }
    return { reorg: true, forkPoint, rolledBack };
  }

  /**
   * Finds the highest stored ledger whose hash matches the incoming header's parent hash, i.e. the
   * last common ancestor. Returns `undefined` when no ancestor exists within the window (#433).
   */
  private findCommonAncestor(header: IncomingLedgerHeader): number | undefined {
    for (let i = this.refs.length - 1; i >= 0; i -= 1) {
      const ref = this.refs[i];
      if (ref.hash === header.parentHash) {
        return ref.ledger + 1;
      }
    }
    return undefined;
  }

  /** Drops every ref at or after `fromLedger`, so the next index starts from the fork point. */
  rollbackFrom(fromLedger: number): LedgerRef[] {
    const removed = this.refs.filter((r) => r.ledger >= fromLedger);
    const kept = this.refs.filter((r) => r.ledger < fromLedger);
    this.refs.splice(0, this.refs.length, ...kept);
    return removed;
  }
}
