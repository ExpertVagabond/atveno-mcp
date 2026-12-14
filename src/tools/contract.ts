import { z } from "zod";
import { decodeEventLog, decodeFunctionData, decodeFunctionResult, encodeEventTopics, encodeFunctionData, type Hex } from "viem";
import type { RpcClient } from "../rpc.js";
import { RpcError } from "../rpc.js";
import { coerceArgs, parseEvent, parseFunction } from "../abi.js";
import { type Register, address, blockTag, decodeRevert, hash32, hexData, quantity, qty, resolveTag, toHex } from "../util.js";

const callTarget = {
  to: address,
  data: hexData.optional().describe("Raw calldata. Or give signature + args instead."),
  signature: z.string().optional().describe('e.g. "function balanceOf(address) view returns (uint256)" or "message() returns (string)"'),
  args: z.array(z.any()).optional().describe("Arguments for signature. Integers as decimal strings."),
  from: address.optional(),
  value: quantity.optional().describe("wei"),
};

function buildData(a: { data?: string; signature?: string; args?: unknown[] }) {
  if (a.signature) {
    const fn = parseFunction(a.signature);
    return { fn, data: encodeFunctionData({ abi: [fn], functionName: fn.name, args: coerceArgs(fn.inputs, a.args ?? []) }) };
  }
  return { fn: undefined, data: (a.data ?? "0x") as Hex };
}

export function registerContractTools(register: Register, rpc: RpcClient) {
  register(
    "call",
    "Read-only eth_call. With signature + args it encodes the call and decodes the result; with raw data it returns raw bytes. Reverts come back decoded (Error(string), Panic, or custom selector).",
    { ...callTarget, block: blockTag },
    async (a) => {
      const { fn, data } = buildData(a);
      const tx = { to: a.to, data, ...(a.from ? { from: a.from } : {}), ...(a.value !== undefined ? { value: qty(a.value) } : {}) };
      try {
        const raw = await rpc.call<Hex>("eth_call", [tx, await resolveTag(rpc, a.block)]);
        if (!fn) return { raw };
        if (!fn.outputs.length) return { raw, note: "signature has no returns(...) clause, so nothing to decode" };
        return { decoded: decodeFunctionResult({ abi: [fn], functionName: fn.name, data: raw }), raw };
      } catch (e) {
        const reason = e instanceof RpcError ? decodeRevert(e.data) : undefined;
        if (reason) throw new RpcError(`${(e as RpcError).message}: ${reason}`, (e as RpcError).code, (e as RpcError).data);
        throw e;
      }
    },
  );

  register(
    "estimate_gas",
    "eth_estimateGas for a call, transfer or deploy (omit `to` to deploy). Also returns a padded limit (x1.2) for build_transaction.",
    { ...callTarget, to: address.optional() },
    async (a) => {
      const { data } = buildData(a);
      const tx = {
        ...(a.to ? { to: a.to } : {}),
        data,
        ...(a.from ? { from: a.from } : {}),
        ...(a.value !== undefined ? { value: qty(a.value) } : {}),
      };
      const g = BigInt(await rpc.call<string>("eth_estimateGas", [tx]));
      return { gas: Number(g), padded_gas_limit: Number((g * 12n) / 10n) };
    },
  );

  register(
    "get_logs",
    "eth_getLogs that works around Atveno's limits: clamps to_block to the head (the RPC errors past it) and splits wide ranges into ~1,000-block chunks. Give `event` to filter by and decode that event. Max span 50,000 blocks, max 1,000 logs returned.",
    {
      address: z.union([address, z.array(address)]).optional(),
      event: z.string().optional().describe('e.g. "event Transfer(address indexed from, address indexed to, uint256 value)"'),
      topics: z.array(z.union([hash32, z.array(hash32), z.null()])).optional().describe("Raw topic filter; ignored when event is given"),
      from_block: blockTag,
      to_block: blockTag,
    },
    async (a) => {
      const head = await rpc.head();
      const resolveNum = async (t: string | number | undefined, dflt: number) => {
        if (t === undefined) return dflt;
        const r = await resolveTag(rpc, t);
        if (r === "latest" || r === "pending") return head;
        if (r === "earliest") return 0;
        return Number(r);
      };
      const to = Math.min(await resolveNum(a.to_block, head), head);
      const from = await resolveNum(a.from_block, Math.max(0, to - rpc.net.logsChunk + 1));
      if (from > to) throw new Error(`from_block ${from} is after to_block ${to}`);
      if (to - from + 1 > 50_000) throw new Error(`span ${to - from + 1} blocks is over 50,000. Narrow the range.`);
      const ev = a.event ? parseEvent(a.event) : undefined;
      const topics = ev ? encodeEventTopics({ abi: [ev], eventName: ev.name } as any) : a.topics;
      const logs: Record<string, any>[] = [];
      let chunks = 0;
      for (let s = from; s <= to && logs.length < 1000; s += rpc.net.logsChunk) {
        const e = Math.min(to, s + rpc.net.logsChunk - 1);
        const part = await rpc.call<Record<string, any>[]>("eth_getLogs", [
          { fromBlock: toHex(s), toBlock: toHex(e), ...(a.address ? { address: a.address } : {}), ...(topics ? { topics } : {}) },
        ]);
        logs.push(...part);
        chunks++;
      }
      const out = logs.slice(0, 1000).map((l) => {
        if (!ev) return l;
        try {
          const d = decodeEventLog({ abi: [ev], data: l.data, topics: l.topics });
          return { ...l, decoded: { event: d.eventName, args: d.args } };
        } catch {
          return { ...l, decoded: null };
        }
      });
      return { from_block: from, to_block: to, head, chunks, count: out.length, truncated: logs.length > 1000, logs: out };
    },
  );

  register(
    "encode_function_data",
    "ABI-encode calldata from a function signature and args (integers as decimal strings).",
    { signature: z.string(), args: z.array(z.any()).optional() },
    async ({ signature, args }) => {
      const fn = parseFunction(signature);
      const data = encodeFunctionData({ abi: [fn], functionName: fn.name, args: coerceArgs(fn.inputs, args ?? []) });
      return { selector: data.slice(0, 10), data };
    },
  );

  register(
    "decode_function_data",
    "Decode calldata against a function signature. Without a signature, returns just the 4-byte selector.",
    { data: hexData, signature: z.string().optional() },
    async ({ data, signature }) => {
      if (!signature) return { selector: data.slice(0, 10), note: "give `signature` to decode the arguments" };
      const fn = parseFunction(signature);
      const d = decodeFunctionData({ abi: [fn], data: data as Hex });
      return { function: d.functionName, args: d.args };
    },
  );

  register(
    "decode_event_log",
    "Decode one log's topics and data against an event signature.",
    { event: z.string(), topics: z.array(hash32).min(1), data: hexData },
    async ({ event, topics, data }) => {
      const ev = parseEvent(event);
      const d = decodeEventLog({ abi: [ev], topics: topics as [Hex, ...Hex[]], data: data as Hex });
      return { event: d.eventName, args: d.args };
    },
  );
}

