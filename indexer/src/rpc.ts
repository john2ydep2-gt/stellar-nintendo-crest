import { SorobanRpc } from '@stellar/stellar-sdk';

export interface RpcClientOptions {
  url: string;
  timeoutMs?: number;
}

export interface LedgerInfo {
  sequence: number;
  hash: string;
  closedAt: string;
}

export interface ContractEvent {
  ledger: number;
  txHash: string;
  contractId: string;
  topics: string[];
  value: string;
}

export interface GetEventsResult {
  events: ContractEvent[];
  latestLedger: number;
  cursor?: string;
}

export class RpcClient {
  private readonly server: SorobanRpc.Server;
  private readonly timeoutMs: number;

  constructor(options: RpcClientOptions) {
    this.server = new SorobanRpc.Server(options.url, {
      allowHttp: options.url.startsWith('http://'),
    });
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  private async withAbort<T>(
    signal: AbortSignal | undefined,
    fn: () => Promise<T>,
  ): Promise<T> {
    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;

    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`RPC request timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
    });

    const aborted = new Promise<never>((_, reject) => {
      if (!signal) return;
      onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
      signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      return await Promise.race([fn(), timeout, aborted]);
    } finally {
      if (timer) clearTimeout(timer);
      if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  async getLatestLedger(signal?: AbortSignal): Promise<LedgerInfo> {
    const response = await this.withAbort(signal, () =>
      this.server.getLatestLedger(),
    );
    return {
      sequence: response.sequence,
      hash: response.id,
      closedAt: new Date().toISOString(),
    };
  }

  async getEvents(
    startLedger: number,
    endLedger: number,
    signal?: AbortSignal,
  ): Promise<GetEventsResult> {
    const response = await this.withAbort(signal, () =>
      this.server.getEvents({
        startLedger,
        filters: [],
        limit: 200,
      }),
    );

    const events: ContractEvent[] = response.events
      .filter((event) => {
        const ledger = Number(event.ledger);
        return ledger >= startLedger && ledger <= endLedger;
      })
      .map((event) => ({
        ledger: Number(event.ledger),
        txHash: event.txHash,
        contractId: event.contractId?.toString() ?? '',
        topics: event.topic.map((topic) => topic.toXDR('base64')),
        value: event.value.toXDR('base64'),
      }));

    return {
      events,
      latestLedger: response.latestLedger,
      cursor: response.cursor,
    };
  }
}
