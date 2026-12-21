import { z } from "zod";
import { formatEther, formatGwei } from "viem";
import type { RpcClient } from "./rpc.js";

export type Handler = (args: any) => Promise<unknown>;
export type Register = (name: string, description: string, shape: z.ZodRawShape, handler: Handler) => void;

export const address = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "0x-prefixed 20-byte address");
export const hash32 = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "0x-prefixed 32-byte hash");
export const hexData = z.string().regex(/^0x([0-9a-fA-F]{2})*$/, "0x-prefixed hex bytes");
export const quantity = z.union([z.number().int().nonnegative(), z.string().regex(/^(0x[0-9a-fA-F]+|\d+)$/)]);
export const blockTag = z
  .union([z.enum(["latest", "pending", "earliest", "safe", "finalized"]), z.number().int().nonnegative(), z.string().regex(/^0x[0-9a-fA-F]+$/)])
  .optional()
  .describe("Block number, hex number, or tag (latest, pending, earliest, safe, finalized). Default latest.");

export const toHex = (n: number | bigint) => `0x${BigInt(n).toString(16)}`;
export const big = (v: string | number | bigint | undefined | null) => (v == null ? 0n : BigInt(v));
export const atv = (wei: string | bigint) => `${formatEther(BigInt(wei))} ATV`;
export const gwei = (wei: string | bigint) => `${formatGwei(BigInt(wei))} gwei`;
export const qty = (v: string | number) => (typeof v === "number" ? toHex(v) : v.startsWith("0x") ? v : toHex(BigInt(v)));

// The RPC rejects `safe` and `finalized` (-39001), so they become head minus a configurable depth.
export async function resolveTag(rpc: RpcClient, tag: string | number | undefined): Promise<string> {
  if (tag === undefined) return "latest";
  if (typeof tag === "number") return toHex(tag);
  if (tag === "safe" || tag === "finalized") {
    const depth = tag === "safe" ? rpc.net.safeDepth : rpc.net.finalizedDepth;
    return toHex(Math.max(0, (await rpc.head()) - depth));
  }
  return tag;
}

const DIFFICULTY_CODE = "0x4460005260206000f3"; // DIFFICULTY PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
const difficultyCache = new Map<string, bigint>();

// The DIFFICULTY opcode at a block returns its real PoW value. Atveno's block JSON lacked `difficulty` until
// 2026-12-21; it carries it now, and this stays as the fallback (and backs get_difficulty).
export async function difficultyAt(rpc: RpcClient, blockNumberHex: string, blockHash?: string): Promise<bigint> {
  const key = blockHash ?? blockNumberHex;
  const hit = difficultyCache.get(key);
  if (hit !== undefined) return hit;
  const d = BigInt(await rpc.call<string>("eth_call", [{ data: DIFFICULTY_CODE }, blockNumberHex]));
  if (blockHash) {
    if (difficultyCache.size >= 4096) difficultyCache.delete(difficultyCache.keys().next().value!);
    difficultyCache.set(key, d);
  }
  return d;
}

export type RawBlock = Record<string, any> & { number: string; hash: string; timestamp: string; transactions: unknown[] };

// Fills `difficulty` only if a block lacks it (Atveno's RPC returns it since 2026-12-21), labelled so nobody
// mistakes it for a field Atveno returned.
export async function enrichBlock(rpc: RpcClient, b: RawBlock) {
  const out: Record<string, unknown> = { ...b };
  if (!("difficulty" in b)) {
    // the pending block has no hash and its number is not callable yet, so read it at the "pending" tag
    out.difficulty = toHex(b.hash ? await difficultyAt(rpc, b.number, b.hash) : await difficultyAt(rpc, "pending"));
    out.difficulty_source = `DIFFICULTY opcode via eth_call (the RPC omits this field)${b.hash ? "" : "; pending block, may change"}`;
  }
  out.summary = {
    number: Number(b.number),
    time: new Date(Number(b.timestamp) * 1000).toISOString(),
    miner: b.miner,
    txs: b.transactions.length,
    gas_used_pct: b.gasLimit ? +((Number(b.gasUsed) / Number(b.gasLimit)) * 100).toFixed(3) : undefined,
    base_fee: b.baseFeePerGas ? gwei(b.baseFeePerGas) : undefined,
    uncles: Array.isArray(b.uncles) ? b.uncles.length : 0,
  };
  return out;
}

export async function getBlock(rpc: RpcClient, tag: string | number | undefined, full = false) {
  const t = await resolveTag(rpc, tag);
  const b = await rpc.call<RawBlock | null>("eth_getBlockByNumber", [t, full]);
  if (!b) throw Object.assign(new Error(`Unknown block ${t}`), { code: -39001 });
  return b;
}

const REVERT_ERROR = "0x08c379a0"; // Error(string)
const REVERT_PANIC = "0x4e487b71"; // Panic(uint256)

export function decodeRevert(data: unknown): string | undefined {
  if (typeof data !== "string" || data.length < 10) return undefined;
  const sel = data.slice(0, 10);
  const body = data.slice(10);
  if (sel === REVERT_ERROR && body.length >= 128) {
    const len = Number(BigInt(`0x${body.slice(64, 128)}`));
    return `Error("${Buffer.from(body.slice(128, 128 + len * 2), "hex").toString("utf8")}")`;
  }
  if (sel === REVERT_PANIC) return `Panic(0x${BigInt(`0x${body.slice(0, 64)}`).toString(16)})`;
  return `custom error ${sel}`;
}
