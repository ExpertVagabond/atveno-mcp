import type { NetworkConfig } from "./network.js";

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
    readonly transient = false,
  ) {
    super(message);
    this.name = "RpcError";
  }
}

interface JsonRpcResponse {
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const TIMEOUT_MS = 20_000;
const RETRY_DELAYS_MS = [1_000, 3_000];
// A broadcast is never retried: an uncertain send is checked with tx_status, not resent.
const NO_RETRY = new Set(["eth_sendRawTransaction", "eth_sendTransaction"]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class RpcClient {
  private nextId = 1;

  constructor(readonly net: NetworkConfig) {}

  // Retries transient failures (network, timeout, 5xx, 429) for idempotent requests only.
  private async post(body: unknown, retry = true): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.postOnce(body);
      } catch (e) {
        if (!retry || !(e instanceof RpcError) || !e.transient || attempt >= RETRY_DELAYS_MS.length) throw e;
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
  }

  private async postOnce(body: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await fetch(this.net.rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      throw new RpcError(`RPC unreachable (${this.net.rpcUrl}): ${(e as Error).message}`, undefined, undefined, true);
    }
    if (!res.ok) {
      throw new RpcError(`RPC HTTP ${res.status} ${res.statusText}`, res.status, undefined, res.status >= 500 || res.status === 429);
    }
    try {
      return await res.json();
    } catch (e) {
      // the timeout signal also covers reading the body
      throw new RpcError(`RPC response unreadable: ${(e as Error).message}`, undefined, undefined, true);
    }
  }

  async call<T = unknown>(method: string, params: unknown[] = []): Promise<T> {
    const r = (await this.post({ jsonrpc: "2.0", id: this.nextId++, method, params }, !NO_RETRY.has(method))) as JsonRpcResponse;
    if (r.error) throw new RpcError(r.error.message, r.error.code, r.error.data);
    return r.result as T;
  }

  // Splits into batches of net.maxBatch (the RPC rejects larger ones) and returns results in request order.
  // A failed entry comes back as an RpcError instead of failing the whole batch.
  async batch(calls: { method: string; params?: unknown[] }[]): Promise<(unknown | RpcError)[]> {
    const out: (unknown | RpcError)[] = [];
    for (let i = 0; i < calls.length; i += this.net.maxBatch) {
      const chunk = calls.slice(i, i + this.net.maxBatch).map((c) => ({
        jsonrpc: "2.0",
        id: this.nextId++,
        method: c.method,
        params: c.params ?? [],
      }));
      const res = await this.post(chunk, !chunk.some((c) => NO_RETRY.has(c.method)));
      if (!Array.isArray(res)) {
        const err = (res as JsonRpcResponse).error;
        throw new RpcError(`batch rejected: ${err?.message ?? JSON.stringify(res)}`, err?.code);
      }
      const byId = new Map((res as JsonRpcResponse[]).map((r) => [r.id, r]));
      for (const req of chunk) {
        const r = byId.get(req.id);
        if (!r) out.push(new RpcError(`no response for ${req.method}`));
        else if (r.error) out.push(new RpcError(r.error.message, r.error.code, r.error.data));
        else out.push(r.result);
      }
    }
    return out;
  }

  async head(): Promise<number> {
    return Number(await this.call<string>("eth_blockNumber"));
  }
}
