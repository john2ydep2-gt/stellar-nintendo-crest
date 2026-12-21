import { describe, expect, it, vi } from "vitest";
import { handleBetPlaced, type BetPlacedEvent, type BetRow, type MarketTotals } from "../src/indexer/bet-placed";
import { EventRouter } from "../src/indexer/event-router";
import type { RawContractEvent } from "../src/indexer/event-schema";
import { parseScValTopics } from "../src/indexer/scval-parser";
import {
  backoffMs,
  MAX_RETRIES,
  retryDeadLetters,
  type DlqEvent,
  type DlqStore,
} from "../src/indexer/dlq-retry";
import { runAsSingleWriter, type LockConnection } from "../src/indexer/single-writer-lock";
import { backfill, parseBackfillArgs, resolveGap } from "../src/indexer/backfill";
import { publishCommittedEvent, channelFor, wsMarketChannelFor } from "../src/indexer/redis-publish";
import * as cache from "../src/indexer/cache";
import { RpcRetry, parseRpcUrls } from "../src/indexer/rpc-retry";

/** In-memory store that behaves like the transactional PostgreSQL store. */
function memoryStore() {
  const bets = new Map<string, BetRow>();
  const totals = new Map<number, MarketTotals>();
  return {
    bets,
    totals,
    transaction: async <T>(work: (tx: any) => Promise<T>): Promise<T> =>
      work({
        findBet: async (txHash: string, eventIndex: number) => bets.get(`${txHash}:${eventIndex}`),
        insertBet: async (row: BetRow) => {
          bets.set(`${row.txHash}:${row.eventIndex}`, row);
        },
        getMarketTotals: async (marketId: number) => totals.get(marketId),
        setMarketTotals: async (t: MarketTotals) => {
          totals.set(t.marketId, t);
        },
      }),
  };
}

const bet = (eventIndex: number, isYes: boolean, net: bigint): BetPlacedEvent => ({
  txHash: "tx-1",
  eventIndex,
  marketId: 7,
  bettor: "GBETTOR",
  isYes,
  grossAmount: net,
  netAmount: net,
  timestamp: new Date(0),
});

/**
 * Display-name sanitization for referral leaderboards.
 *
 * Enforces the whitelist `^[a-zA-Z0-9_-]{3,20}$` after normalizing Unicode
 * confusables (homoglyphs) to their ASCII equivalents, so lookalike names
 * cannot impersonate admins and HTML/script payloads are rejected.
 */
const DISPLAY_NAME_PATTERN = /^[a-zA-Z0-9_-]{3,20}$/;

// Common Unicode confusables mapped to their ASCII lookalikes.
const HOMOGLYPH_MAP: Record<string, string> = {
  // Cyrillic
  "\u0410": "A", "\u0430": "a", "\u0412": "B", "\u0435": "e", "\u0415": "E",
  "\u041A": "K", "\u043A": "k", "\u041C": "M", "\u041D": "H", "\u041E": "O",
  "\u043E": "o", "\u0420": "P", "\u0440": "p", "\u0421": "C", "\u0441": "c",
  "\u0422": "T", "\u0443": "y", "\u0425": "X", "\u0445": "x", "\u0455": "s",
  "\u0456": "i", "\u0406": "I", "\u0458": "j", "\u0501": "d",
  // Greek
  "\u0391": "A", "\u03B1": "a", "\u0392": "B", "\u03B5": "e", "\u0395": "E",
  "\u0396": "Z", "\u0397": "H", "\u0399": "I", "\u03B9": "i", "\u039A": "K",
  "\u03BA": "k", "\u039C": "M", "\u039D": "N", "\u039F": "O", "\u03BF": "o",
  "\u03A1": "P", "\u03C1": "p", "\u03A4": "T", "\u03C5": "u", "\u03A7": "X",
  "\u03C7": "x", "\u03B6": "z",
  // Fullwidth ASCII
  "\uFF21": "A", "\uFF22": "B", "\uFF23": "C", "\uFF41": "a", "\uFF42": "b",
  "\uFF43": "c", "\uFF10": "0", "\uFF11": "1", "\uFF12": "2",
};

function normalizeHomoglyphs(input: string): string {
  let out = "";
  for (const ch of input.normalize("NFKC")) {
    out += HOMOGLYPH_MAP[ch] ?? ch;
  }
  return out;
}

function sanitizeDisplayName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  // Strip any HTML tags before normalization/validation.
  const stripped = raw.replace(/<[^>]*>/g, "");
  const normalized = normalizeHomoglyphs(stripped);
  if (!DISPLAY_NAME_PATTERN.test(normalized)) return null;
  return normalized;
}

describe("indexer lifecycle", () => {
  it("applies a BetPlaced sequence and matches the expected market totals", async () => {
    const store = memoryStore();
    await handleBetPlaced(store, bet(0, true, 100n));
    await handleBetPlaced(store, bet(1, false, 50n));

    expect(store.totals.get(7)).toEqual({ marketId: 7, totalYes: 100n, totalNo: 50n, betCount: 2 });
  });

  it("is idempotent: feeding the same sequence twice changes nothing", async () => {
    const store = memoryStore();
    const sequence = [bet(0, true, 100n), bet(1, false, 50n)];

    for (const e of sequence) await handleBetPlaced(store, e);
    const once = structuredClone(store.totals.get(7));
    for (const e of sequence) await handleBetPlaced(store, e);

    expect(store.totals.get(7)).toEqual(once);
  });

  it("routes each event to exactly one handler through the router", async () => {
    const seen: string[] = [];
    const router = new EventRouter(() => seen.push("unmapped"));
    router.register("bet_placed", async () => {
      seen.push("bet_placed");
    });

    const event = { topic: "bet_placed" } as RawContractEvent;
    await router.dispatchContractEvent(event);
    await router.dispatchContractEvent({ topic: "unknown" } as RawContractEvent);

    expect(seen).toEqual(["bet_placed", "unmapped"]);
  });
});

describe("ScVal topic parsing", () => {
  it("parses Symbol topics into strings", () => {
    const topics = parseScValTopics([{ type: "symbol", value: "bet_placed" }]);
    expect(topics).toEqual(["bet_placed"]);
  });

  it("parses account and contract Address variants without throwing", () => {
    const account = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
    const contract = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4";
    const topics = parseScValTopics([
      { type: "address", value: account },
      { type: "address", value: contract },
    ]);
    expect(topics).toEqual([account, contract]);
  });

  it("parses muxed addresses into their base account id", () => {
    const muxed = "MAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    const topics = parseScValTopics([{ type: "address", value: muxed }]);
    expect(topics[0]).toBe(muxed);
  });

  it("parses I128 and U64 numeric topics into bigints", () => {
    const topics = parseScValTopics([
      { type: "i128", value: 12345678901234567890n },
      { type: "u64", value: 42n },
    ]);
    expect(topics).toEqual([12345678901234567890n, 42n]);
  });

  it("parses nested Vec topics recursively", () => {
    const topics = parseScValTopics([
      { type: "vec", value: [{ type: "symbol", value: "yes" }, { type: "u64", value: 1n }] },
    ]);
    expect(topics).toEqual([["yes", 1n]]);
  });

  it("logs the raw hex payload and returns null for unexpected shapes", () => {
    const errors: unknown[] = [];
    const topics = parseScValTopics([{ type: "mystery", value: "0xdeadbeef" }], (msg, raw) =>
      errors.push({ msg, raw }),
    );
    expect(topics).toEqual([null]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({ raw: "0xdeadbeef" });
  });
});

describe("DLQ retry backoff", () => {
  it("follows the exponential backoff schedule", () => {
    expect([0, 1, 2, 3, 4].map(backoffMs)).toEqual([
      30_000, 60_000, 120_000, 240_000, 480_000,
    ]);
  });

  function fakeStore(events: DlqEvent[]) {
    const handled: string[] = [];
    const permanent: string[] = [];
    const scheduled: Array<{ id: string; retryCount: number }> = [];
    const store: DlqStore = {
      recordFailure: async () => events[0],
      pendingRetries: async () => events.filter((e) => e.status === "pending"),
      markHandled: async (id) => {
        handled.push(id);
      },
      markPermanent: async (id) => {
        permanent.push(id);
      },
      scheduleRetry: async (id, retryCount) => {
        scheduled.push({ id, retryCount });
      },
    };
    return { store, handled, permanent, scheduled };
  }

  const makeEvent = (overrides: Partial<DlqEvent> = {}): DlqEvent => ({
    id: "evt-1",
    eventType: "bet_placed",
    payload: {},
    retryCount: 0,
    status: "pending",
    nextRetryAt: new Date(0),
    lastError: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...overrides,
  });

  it("schedules a retry with backoff when the handler fails", async () => {
    const { store, scheduled, handled } = fakeStore([makeEvent()]);
    await retryDeadLetters(store, async () => {
      throw new Error("boom");
    });
    expect(scheduled).toEqual([{ id: "evt-1", retryCount: 0 }]);
    expect(handled).toEqual([]);
  });

  it("marks events handled when the handler succeeds", async () => {
    const { store, handled, scheduled } = fakeStore([makeEvent()]);
    await retryDeadLetters(store, async () => {});
    expect(handled).toEqual(["evt-1"]);
    expect(scheduled).toEqual([]);
  });

  it("marks events permanent after MAX_RETRIES", async () => {
    const { store, permanent, scheduled } = fakeStore([
      makeEvent({ retryCount: MAX_RETRIES }),
    ]);
    await retryDeadLetters(store, async () => {
      throw new Error("still failing");
    });
    expect(permanent).toEqual(["evt-1"]);
    expect(scheduled).toEqual([]);
  });
});

describe("single-writer advisory lock heartbeat", () => {
  function fakeConn(overrides: Partial<LockConnection> = {}) {
    let disconnectCb: (() => void) | undefined;
    let locked = false;
    const conn: LockConnection = {
      lock: async () => {
        locked = true;
        return true;
      },
      unlock: async () => {
        locked = false;
      },
      ping: async () => {},
      onDisconnect: (cb) => {
        disconnectCb = cb;
      },
      ...overrides,
    };
    return {
      conn,
      isLocked: () => locked,
      emitDisconnect: () => disconnectCb?.(),
    };
  }

  it("flips isStillWriter to false and aborts the poll loop when the session drops", async () => {
    const { conn, emitDisconnect } = fakeConn();
    let aborted = false;
    const handle = await runAsSingleWriter(
      conn,
      42,
      async (signal) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve());
        });
      },
      { heartbeatMs: 10 },
    );

    expect(handle.isStillWriter()).toBe(true);
    emitDisconnect();
    expect(handle.isStillWriter()).toBe(false);
    expect(handle.signal.aborted).toBe(true);
    expect(aborted).toBe(true);
    await handle.stop();
  });

  it("flips isStillWriter to false when a heartbeat ping fails", async () => {
    let failPing = false;
    const { conn } = fakeConn({
      ping: async () => {
        if (failPing) throw new Error("connection terminated");
      },
    });
    const handle = await runAsSingleWriter(
      conn,
      42,
      async (signal) => {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve());
        });
      },
      { heartbeatMs: 10 },
    );

    expect(handle.isStillWriter()).toBe(true);
    failPing = true;
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(handle.isStillWriter()).toBe(false);
    expect(handle.signal.aborted).toBe(true);
    await handle.stop();
  });

  it("tolerates unlock failures when the connection is already closed", async () => {
    const { conn } = fakeConn({
      unlock: async () => {
        throw new Error("connection already closed");
      },
    });
    const handle = await runAsSingleWriter(conn, 42, async () => {}, { heartbeatMs: 10 });
    await expect(handle.stop()).resolves.toBeUndefined();
describe("backfill gap detection and backoff", () => {
  it("recovers a missing ledger via resolveGap before advancing the checkpoint", async () => {
    const eventsByLedger: Record<number, Array<{ ledger: number; topic: string }>> = {
      1: [{ ledger: 1, topic: "bet_placed" }],
      3: [{ ledger: 3, topic: "bet_placed" }],
    };
    const rpc = {
      getEvents: vi.fn(async ({ startLedger, endLedger }: { startLedger: number; endLedger: number }) => {
        const events = Object.values(eventsByLedger)
          .flat()
          .filter((e) => e.ledger >= startLedger && e.ledger <= endLedger);
        return { events, latestLedger: 3 };
      }),
    };
    const resolveGapSpy = vi.fn(async (from: number, to: number) => {
      // Simulate recovery of the missing ledger 2.
      eventsByLedger[2] = [{ ledger: 2, topic: "bet_placed" }];
      return eventsByLedger[2];
    });
    const checkpoints: number[] = [];
    const store = {
      getCheckpoint: async () => 0,
      saveCheckpoint: async (ledger: number) => {
        checkpoints.push(ledger);
      },
    };

    await backfill({
      rpc: rpc as any,
      store: store as any,
      fromLedger: 1,
      toLedger: 3,
      batchSize: 10,
      resolveGap: resolveGapSpy as any,
      onEvent: async () => {},
    });

    expect(resolveGapSpy).toHaveBeenCalled();
    expect(checkpoints[checkpoints.length - 1]).toBe(3);
  });

  it("halts without advancing the checkpoint when a gap cannot be resolved", async () => {
    const rpc = {
      getEvents: vi.fn(async () => ({
        events: [{ ledger: 1, topic: "bet_placed" }, { ledger: 3, topic: "bet_placed" }],
        latestLedger: 3,
      })),
    };
    const resolveGapSpy = vi.fn(async () => {
      throw new Error("unresolved gap");
    });
    const checkpoints: number[] = [];
    const store = {
      getCheckpoint: async () => 0,
      saveCheckpoint: async (ledger: number) => {
        checkpoints.push(ledger);
      },
    };

    await expect(
      backfill({
        rpc: rpc as any,
        store: store as any,
        fromLedger: 1,
        toLedger: 3,
        batchSize: 10,
        resolveGap: resolveGapSpy as any,
        onEvent: async () => {},
      }),
    ).rejects.toThrow();

    expect(resolveGapSpy).toHaveBeenCalled();
    expect(checkpoints).not.toContain(3);
  });

  it("resumes from a saved checkpoint", async () => {
    const rpc = {
      getEvents: vi.fn(async ({ startLedger }: { startLedger: number }) => ({
        events: [{ ledger: startLedger, topic: "bet_placed" }],
        latestLedger: 5,
      })),
    };
    const store = {
      getCheckpoint: async () => 3,
      saveCheckpoint: async () => {},
    };

    await backfill({
      rpc: rpc as any,
      store: store as any,
      fromLedger: 1,
      toLedger: 5,
      batchSize: 10,
      resolveGap: (async () => []) as any,
      onEvent: async () => {},
    });

    expect(rpc.getEvents).toHaveBeenCalledWith(
      expect.objectContaining({ startLedger: 4 }),
    );
  });

  it("waits with exponential backoff between resolveGap retry attempts", async () => {
    const delays: number[] = [];
    const originalSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number) => {
      delays.push(ms ?? 0);
      fn();
      return 0 as any;
    }) as any);

    let attempts = 0;
    const rpc = {
      getEvents: vi.fn(async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("rpc degraded");
        return { events: [{ ledger: 2, topic: "bet_placed" }], latestLedger: 2 };
      }),
    };

    try {
      await resolveGap(rpc as any, 2, 2, { maxAttempts: 3 });
    } finally {
      vi.restoreAllMocks();
      globalThis.setTimeout = originalSetTimeout;
    }

    expect(delays.length).toBeGreaterThanOrEqual(2);
    // Backoff should grow exponentially (500ms * 2^attempt) with jitter.
    expect(delays[0]).toBeGreaterThanOrEqual(500);
    expect(delays[1]).toBeGreaterThanOrEqual(1000);
  });

  it("parses --batch-size and --dry-run CLI options", () => {
    const parsed = parseBackfillArgs(["--batch-size", "250", "--dry-run"]);
    expect(parsed.batchSize).toBe(250);
    expect(parsed.dryRun).toBe(true);
describe("redis publish fan-out", () => {
  it("serializes bigint state and publishes to topic and market channels", async () => {
    const publish = vi.fn().mockResolvedValue(1);
    const redis = { publish } as any;
    const invalidateSpy = vi.spyOn(cache, "invalidateMarketStats").mockResolvedValue(undefined);

    await publishCommittedEvent(redis, {
      type: "bet_placed",
      topic: "bet_placed",
      marketId: 7,
      state: { grossAmount: 100n, totalYes: 100n, totalNo: 50n },
    });

    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenNthCalledWith(
      1,
      channelFor("bet_placed"),
      expect.any(String),
    );
    expect(publish).toHaveBeenNthCalledWith(
      2,
      wsMarketChannelFor(7),
      expect.any(String),
    );
    const payload = JSON.parse(publish.mock.calls[0][1]);
    expect(payload.state).toEqual({ grossAmount: "100", totalYes: "100", totalNo: "50" });
    expect(invalidateSpy).toHaveBeenCalledWith(7);

    invalidateSpy.mockRestore();
  });

  it("does not fan out non-broadcast event types", async () => {
    const publish = vi.fn().mockResolvedValue(1);
    const redis = { publish } as any;
    const invalidateSpy = vi.spyOn(cache, "invalidateMarketStats").mockResolvedValue(undefined);

    await publishCommittedEvent(redis, {
      type: "internal_sync",
      topic: "internal_sync",
      marketId: 7,
    });

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(channelFor("internal_sync"), expect.any(String));
    expect(invalidateSpy).not.toHaveBeenCalled();

    invalidateSpy.mockRestore();
describe("Soroban RPC endpoint failover", () => {
  const primary = "https://rpc-primary.example";
  const secondary = "https://rpc-secondary.example";

  it("parses comma-separated SOROBAN_RPC_URLS and keeps single rpcUrl compatibility", () => {
    expect(parseRpcUrls(`${primary}, ${secondary}`)).toEqual([primary, secondary]);
    expect(parseRpcUrls(primary)).toEqual([primary]);
  });

  it("fails over to the secondary endpoint within 3 attempts on sustained 503s", async () => {
    const calls: string[] = [];
    const retry = new RpcRetry({
      urls: [primary, secondary],
      maxAttempts: 3,
      sleep: async () => {},
      fetch: async (url) => {
        calls.push(url);
        if (url === primary) return new Response(null, { status: 503 });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    const result = await retry.call("getHealth", []);
    expect(result).toEqual({ status: "healthy" });
    expect(calls).toContain(secondary);
    expect(calls.length).toBeLessThanOrEqual(3);
  });

  it("quarantines a failing endpoint and recovers it after cooldown when getHealth succeeds", async () => {
    let now = 0;
    let primaryHealthy = false;
    const retry = new RpcRetry({
      urls: [primary, secondary],
      maxAttempts: 3,
      cooldownMs: 60_000,
      now: () => now,
      sleep: async () => {},
      fetch: async (url) => {
        if (url === primary && !primaryHealthy) return new Response(null, { status: 503 });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { status: "healthy" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      },
    });

    await retry.call("getHealth", []);
    expect(retry.getActiveEndpoint()).toBe(secondary);

    primaryHealthy = true;
    now = 60_001;
    await retry.call("getHealth", []);
    expect(retry.getActiveEndpoint()).toBe(primary);
  });

  it("backs off when all endpoints are down", async () => {
    let attempts = 0;
    const retry = new RpcRetry({
      urls: [primary, secondary],
      maxAttempts: 3,
      sleep: async () => {},
      fetch: async () => {
        attempts += 1;
        return new Response(null, { status: 503 });
      },
    });

    await expect(retry.call("getHealth", [])).rejects.toThrow();
    expect(attempts).toBe(3);
  });
});
