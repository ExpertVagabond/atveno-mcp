import { z } from "zod";
import type { RpcClient } from "../rpc.js";
import { RpcError } from "../rpc.js";
import { type RawBlock, type Register, atv, big, blockTag, difficultyAt, enrichBlock, getBlock, gwei, hash32, resolveTag, toHex } from "../util.js";

export function registerChainTools(register: Register, rpc: RpcClient) {
  const net = rpc.net;

  register(
    "get_chain_info",
    "Atveno network parameters plus live state: chain ID check, head block, gas price, client version, sync status. Start here.",
    {},
    async () => {
      const [chainId, head, gasPrice, client, syncing] = await rpc.batch([
        { method: "eth_chainId" },
        { method: "eth_blockNumber" },
        { method: "eth_gasPrice" },
        { method: "web3_clientVersion" },
        { method: "eth_syncing" },
      ]);
      return {
        network: net.name,
        rpc: net.rpcUrl,
        chain_id: net.chainId,
        chain_id_matches: chainId === net.chainIdHex,
        head: Number(head as string),
        gas_price: typeof gasPrice === "string" ? gwei(gasPrice) : String(gasPrice),
        client_version: client instanceof RpcError ? null : client,
        syncing,
        currency: { symbol: net.symbol, decimals: net.decimals },
        consensus: "PoDW proof-of-work (TensynHash), probabilistic finality; uncles are possible",
        evm_version: net.evmVersion,
        block_gas_limit: net.blockGasLimit,
        faucet: net.faucetUrl,
        docs: net.docsUrl,
        explorer: null,
        limits: {
          json_rpc_batch: net.maxBatch,
          get_logs_span_blocks: net.logsChunk,
          safe_tag: `head - ${net.safeDepth} (our default; Atveno has not published confirmation guidance)`,
          finalized_tag: `head - ${net.finalizedDepth} (our default; Atveno has not published confirmation guidance)`,
        },
      };
    },
  );

  register(
    "get_block",
    "Block by number or tag, with the real PoW difficulty (filled in with the DIFFICULTY opcode if the RPC ever leaves it out) and a summary. full_transactions returns tx objects instead of hashes.",
    { block: blockTag, full_transactions: z.boolean().optional() },
    async ({ block, full_transactions }) => enrichBlock(rpc, await getBlock(rpc, block, !!full_transactions)),
  );

  register(
    "get_block_by_hash",
    "Block by hash, with difficulty filled in and a summary. Use for canonical-chain checks after reorgs.",
    { hash: hash32, full_transactions: z.boolean().optional() },
    async ({ hash, full_transactions }) => {
      const b = await rpc.call<RawBlock | null>("eth_getBlockByHash", [hash, !!full_transactions]);
      if (!b) return { found: false, hash, note: "Not known to this RPC (never seen, or an uncle/reorged block)." };
      return enrichBlock(rpc, b);
    },
  );

  register(
    "get_difficulty",
    "PoW difficulty at a block, read with the DIFFICULTY opcode (the only way: block JSON has no difficulty field).",
    { block: blockTag },
    async ({ block }) => {
      const tag = await resolveTag(rpc, block);
      const num = tag.startsWith("0x") ? tag : (await getBlock(rpc, tag)).number;
      // the pending block's number is not callable yet; the "pending" tag is
      const d = await difficultyAt(rpc, tag === "pending" ? "pending" : num);
      return { block: Number(num), ...(tag === "pending" ? { pending: true } : {}), difficulty: d.toString(), difficulty_hex: toHex(d), source: "DIFFICULTY opcode via eth_call" };
    },
  );

  register(
    "get_block_reward",
    "Miner reward and uncle rewards for a block (Atveno's eth_getBlockReward). Takes a number or tag; resolves it to a hash first because the RPC only accepts hashes (by-number fails with 'odd number of digits').",
    { block: blockTag },
    async ({ block }) => {
      const b = await getBlock(rpc, block);
      const r = await rpc.call<Record<string, any>>("eth_getBlockReward", [b.hash]);
      return {
        ...r,
        miner_reward_atv: r?.minerReward ? atv(r.minerReward) : undefined,
        uncles: Array.isArray(r?.uncles)
          ? r.uncles.map((u: Record<string, any>) => ({ ...u, reward_atv: u.reward ? atv(u.reward) : undefined }))
          : r?.uncles,
      };
    },
  );

  register(
    "get_fees",
    "Current fee market: base fee, RPC tip suggestion, gas price, and a suggested EIP-1559 maxFeePerGas (2 x base fee + tip). Base fee sits at 7 wei on this testnet; the tip dominates.",
    {},
    async () => {
      const [gasPrice, tip, blockRaw] = await rpc.batch([
        { method: "eth_gasPrice" },
        { method: "eth_maxPriorityFeePerGas" },
        { method: "eth_getBlockByNumber", params: ["latest", false] },
      ]);
      for (const r of [gasPrice, tip, blockRaw]) if (r instanceof RpcError) throw r;
      const block = blockRaw as RawBlock;
      const base = big(block.baseFeePerGas);
      const priority = big(tip as string);
      const maxFee = 2n * base + priority;
      return {
        block: Number(block.number),
        base_fee_wei: base.toString(),
        max_priority_fee_per_gas: toHex(priority),
        max_priority_fee: gwei(priority),
        gas_price: gwei(gasPrice as string),
        suggested: { maxFeePerGas: toHex(maxFee), maxPriorityFeePerGas: toHex(priority), max_fee: gwei(maxFee) },
        cost_of_21000_gas_transfer_at_max: atv(maxFee * 21000n),
      };
    },
  );

  register(
    "get_fee_history",
    "eth_feeHistory over the last N blocks (max 1024) with reward percentiles, plus readable base fees.",
    {
      block_count: z.number().int().min(1).max(1024).optional().describe("Default 20"),
      newest_block: blockTag,
      reward_percentiles: z.array(z.number().min(0).max(100)).optional().describe("Default [10, 50, 90]"),
    },
    async ({ block_count, newest_block, reward_percentiles }) => {
      const newest = await resolveTag(rpc, newest_block);
      const h = await rpc.call<Record<string, any>>("eth_feeHistory", [toHex(block_count ?? 20), newest, reward_percentiles ?? [10, 50, 90]]);
      const rewards: string[][] = h.reward ?? [];
      return {
        ...h,
        oldest_block: Number(h.oldestBlock),
        median_tip_gwei: rewards.map((r) => (r[Math.floor(r.length / 2)] ? gwei(r[Math.floor(r.length / 2)]) : null)),
      };
    },
  );

  register(
    "network_stats",
    "Health over the last N blocks (default 100, max 600): block-time distribution, miner share, txs per block, gas use, uncles, current difficulty.",
    { blocks: z.number().int().min(2).max(600).optional() },
    async ({ blocks }) => {
      const n = blocks ?? 100;
      const head = await rpc.head();
      const from = Math.max(0, head - n + 1);
      const res = await rpc.batch(
        Array.from({ length: head - from + 1 }, (_, i) => ({ method: "eth_getBlockByNumber", params: [toHex(from + i), false] })),
      );
      const list = res.filter((r): r is RawBlock => !!r && !(r instanceof RpcError)) as RawBlock[];
      const intervals = list.slice(1).map((b, i) => Number(b.timestamp) - Number(list[i].timestamp)).sort((a, b) => a - b);
      const pct = (p: number) => intervals[Math.min(intervals.length - 1, Math.floor((p / 100) * intervals.length))];
      const miners = new Map<string, number>();
      for (const b of list) miners.set(b.miner, (miners.get(b.miner) ?? 0) + 1);
      const txs = list.reduce((s, b) => s + b.transactions.length, 0);
      const gas = list.reduce((s, b) => s + Number(b.gasUsed) / Number(b.gasLimit), 0);
      const uncles = list.reduce((s, b) => s + (Array.isArray(b.uncles) ? b.uncles.length : 0), 0);
      return {
        range: [from, head],
        blocks_read: list.length,
        failed_reads: res.length - list.length,
        block_time_s: {
          mean: +(intervals.reduce((s, x) => s + x, 0) / intervals.length).toFixed(2),
          p50: pct(50),
          p90: pct(90),
          min: intervals[0],
          max: intervals[intervals.length - 1],
        },
        distinct_miners: miners.size,
        top_miners: [...miners.entries()]
          .sort((a, b) => b[1] - a[1])
          .slice(0, 10)
          .map(([miner, count]) => ({ miner, blocks: count, share_pct: +((count / list.length) * 100).toFixed(1) })),
        txs_total: txs,
        txs_per_block: +(txs / list.length).toFixed(3),
        gas_used_pct_mean: +((gas / list.length) * 100).toFixed(4),
        uncles_referenced: uncles,
        difficulty_at_head: (await difficultyAt(rpc, toHex(head))).toString(),
      };
    },
  );
}
