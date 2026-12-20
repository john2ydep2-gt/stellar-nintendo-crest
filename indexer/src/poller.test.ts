import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LedgerPoller } from './poller';

describe('LedgerPoller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('processes every missed ledger in strict sequence without skipping', async () => {
    const processed: number[] = [];
    const rpc = {
      getLatestLedger: vi.fn().mockResolvedValue({ sequence: 108 }),
      getEvents: vi.fn().mockImplementation(async (start: number, end: number) => {
        const events = [];
        for (let seq = start; seq <= end; seq++) {
          events.push({ ledger: seq, type: 'bet', payload: { seq } });
        }
        return events;
      }),
    };

    const poller = new LedgerPoller({
      rpc: rpc as any,
      startLedger: 100,
      batchSize: 4,
      pollIntervalMs: 1000,
      onLedger: async (ledger: number) => {
        processed.push(ledger);
      },
    });

    await poller.pollOnce();

    expect(processed).toEqual([101, 102, 103, 104, 105, 106, 107, 108]);
    expect(poller.getLastLedger()).toBe(108);
  });

  it('does not advance lastLedger when a batch fails and retries without loss', async () => {
    const processed: number[] = [];
    let failOnce = true;
    const rpc = {
      getLatestLedger: vi.fn().mockResolvedValue({ sequence: 104 }),
      getEvents: vi.fn().mockImplementation(async (start: number, end: number) => {
        if (failOnce && start === 103) {
          failOnce = false;
          throw new Error('RPC outage');
        }
        const events = [];
        for (let seq = start; seq <= end; seq++) {
          events.push({ ledger: seq, type: 'bet', payload: { seq } });
        }
        return events;
      }),
    };

    const poller = new LedgerPoller({
      rpc: rpc as any,
      startLedger: 100,
      batchSize: 2,
      pollIntervalMs: 1000,
      onLedger: async (ledger: number) => {
        processed.push(ledger);
      },
    });

    await poller.pollOnce();
    expect(processed).toEqual([101, 102]);
    expect(poller.getLastLedger()).toBe(102);

    await poller.pollOnce();
    expect(processed).toEqual([101, 102, 103, 104]);
    expect(poller.getLastLedger()).toBe(104);
  });

  it('stop() interrupts pending backoff timers within 100ms', async () => {
    const rpc = {
      getLatestLedger: vi.fn().mockResolvedValue({ sequence: 105 }),
      getEvents: vi.fn().mockRejectedValue(new Error('RPC outage')),
    };

    const poller = new LedgerPoller({
      rpc: rpc as any,
      startLedger: 100,
      batchSize: 2,
      pollIntervalMs: 1000,
      backoffMs: 5000,
      onLedger: async () => {},
    });

    const startPromise = poller.start();

    // Let the first poll fail and enter backoff sleep.
    await vi.advanceTimersByTimeAsync(10);

    const stopStart = Date.now();
    await poller.stop();
    await startPromise;
    const elapsed = Date.now() - stopStart;

    expect(elapsed).toBeLessThan(100);
  });
});
