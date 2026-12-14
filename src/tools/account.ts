import { z } from "zod";
import type { RpcClient } from "../rpc.js";
import { RpcError } from "../rpc.js";
import { type Register, address, atv, blockTag, quantity, qty, resolveTag } from "../util.js";

export function registerAccountTools(register: Register, rpc: RpcClient) {
  register(
    "get_balance",
    "ATV balance of an address, in wei and ATV.",
    { address, block: blockTag },
    async ({ address, block }) => {
      const wei = await rpc.call<string>("eth_getBalance", [address, await resolveTag(rpc, block)]);
      return { address, balance_wei: BigInt(wei).toString(), balance: atv(wei) };
    },
  );

  register(
    "get_nonce",
    "Next nonce for an address: mined (latest) and including the mempool (pending). A gap between them means txs are waiting.",
    { address },
    async ({ address }) => {
      const [latest, pending] = await rpc.batch([
        { method: "eth_getTransactionCount", params: [address, "latest"] },
        { method: "eth_getTransactionCount", params: [address, "pending"] },
      ]);
      if (latest instanceof RpcError) throw latest;
      const l = Number(latest as string);
      const p = pending instanceof RpcError ? null : Number(pending as string);
      return { address, latest: l, pending: p, queued_in_mempool: p === null ? null : p - l, next_nonce_to_use: p ?? l };
    },
  );

  register(
    "get_code",
    "Deployed bytecode at an address, with its size against the 24,576-byte EIP-170 limit. Empty code means an EOA or nothing deployed.",
    { address, block: blockTag },
    async ({ address, block }) => {
      const code = await rpc.call<string>("eth_getCode", [address, await resolveTag(rpc, block)]);
      const size = (code.length - 2) / 2;
      return { address, is_contract: size > 0, size_bytes: size, eip170_limit: 24576, code };
    },
  );

  register(
    "get_storage_at",
    "Raw 32-byte storage slot of a contract.",
    { address, slot: quantity.describe("Slot index, decimal or 0x hex"), block: blockTag },
    async ({ address, slot, block }) => ({
      address,
      slot: qty(slot),
      value: await rpc.call<string>("eth_getStorageAt", [address, qty(slot), await resolveTag(rpc, block)]),
    }),
  );

  register(
    "get_account_info",
    "Balance, nonce and code in one call (Atveno's eth_getAccountInfo, a reth extension).",
    { address, block: blockTag },
    async ({ address, block }) => {
      const r = await rpc.call<{ balance: string; nonce: string | number; code: string }>("eth_getAccountInfo", [
        address,
        await resolveTag(rpc, block),
      ]);
      return {
        address,
        balance: atv(r.balance),
        balance_wei: BigInt(r.balance).toString(),
        nonce: Number(r.nonce),
        is_contract: !!r.code && r.code !== "0x",
        code_size_bytes: r.code ? (r.code.length - 2) / 2 : 0,
      };
    },
  );
}
