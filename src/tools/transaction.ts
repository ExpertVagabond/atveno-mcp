import { z } from "zod";
import { parseTransaction, recoverTransactionAddress, type TransactionSerialized } from "viem";
import type { RpcClient } from "../rpc.js";
import { type Register, address, atv, big, gwei, hash32, hexData, quantity, qty } from "../util.js";

type Receipt = Record<string, any> & { status: string; blockNumber: string; blockHash: string; gasUsed: string; effectiveGasPrice: string };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function explainReceipt(r: Receipt) {
  const fee = big(r.gasUsed) * big(r.effectiveGasPrice);
  return {
    succeeded: r.status === "0x1",
    status_text:
      r.status === "0x1"
        ? "success"
        : "reverted (status 0): the tx was mined and paid gas, but its state changes were rolled back. simulate_transaction shows the revert reason.",
    block: Number(r.blockNumber),
    gas_used: Number(r.gasUsed),
    effective_gas_price: gwei(r.effectiveGasPrice),
    fee: atv(fee),
    contract_address: r.contractAddress ?? null,
    logs: Array.isArray(r.logs) ? r.logs.length : 0,
  };
}

async function status(rpc: RpcClient, hash: string) {
  const tx = await rpc.call<Record<string, any> | null>("eth_getTransactionByHash", [hash]);
  if (!tx) {
    return {
      hash,
      state: "unknown",
      note: "Not in a block or this node's mempool: never broadcast, dropped, or replaced by another tx with the same nonce.",
    };
  }
  if (!tx.blockNumber) return { hash, state: "pending", from: tx.from, nonce: Number(tx.nonce) };
  const [receipt, head] = await Promise.all([rpc.call<Receipt>("eth_getTransactionReceipt", [hash]), rpc.head()]);
  const canonical = await rpc.call<{ hash: string } | null>("eth_getBlockByNumber", [receipt.blockNumber, false]);
  const confirmations = head - Number(receipt.blockNumber) + 1;
  const net = rpc.net;
  return {
    hash,
    state: canonical?.hash === receipt.blockHash ? "mined" : "reorged",
    confirmations,
    depth_level:
      confirmations >= net.finalizedDepth ? "finalized-depth" : confirmations >= net.safeDepth ? "safe-depth" : "shallow",
    depth_note: `safe = ${net.safeDepth}, finalized = ${net.finalizedDepth} confirmations (our defaults; PoW finality is probabilistic and Atveno has not published guidance)`,
    ...explainReceipt(receipt),
  };
}

export function registerTransactionTools(register: Register, rpc: RpcClient) {
  register(
    "get_transaction",
    "Transaction by hash, with value in ATV and fee fields in gwei. Returns found: false if this RPC does not know it.",
    { hash: hash32 },
    async ({ hash }) => {
      const tx = await rpc.call<Record<string, any> | null>("eth_getTransactionByHash", [hash]);
      if (!tx) return { found: false, hash };
      return {
        found: true,
        pending: !tx.blockNumber,
        value_atv: atv(tx.value),
        max_fee: tx.maxFeePerGas ? gwei(tx.maxFeePerGas) : undefined,
        max_priority_fee: tx.maxPriorityFeePerGas ? gwei(tx.maxPriorityFeePerGas) : undefined,
        ...tx,
      };
    },
  );

  register(
    "get_transaction_receipt",
    "Receipt with a plain-language status (status 0 = mined but reverted), fee paid in ATV, deployed contract address and logs.",
    { hash: hash32 },
    async ({ hash }) => {
      const r = await rpc.call<Receipt | null>("eth_getTransactionReceipt", [hash]);
      if (!r) return { found: false, hash, note: "No receipt: still pending, dropped, or unknown. tx_status tells which." };
      return { found: true, ...explainReceipt(r), receipt: r };
    },
  );

  register(
    "tx_status",
    "One-shot status of a tx: unknown / pending / mined / reorged, confirmations, depth level, success or revert, fee. Checks the block hash against the canonical chain, since PoW reorgs happen.",
    { hash: hash32 },
    async ({ hash }) => status(rpc, hash),
  );

  register(
    "wait_for_transaction",
    "Poll until a tx is mined with N confirmations (default 1) or the timeout passes (default 120 s, max 300 s). Atveno block times median ~9 s with outliers past 80 s.",
    {
      hash: hash32,
      confirmations: z.number().int().min(1).max(128).optional(),
      timeout_seconds: z.number().int().min(5).max(300).optional(),
    },
    async ({ hash, confirmations, timeout_seconds }) => {
      const want = confirmations ?? 1;
      const deadline = Date.now() + (timeout_seconds ?? 120) * 1000;
      const started = Date.now();
      let last: Record<string, any> = {};
      while (Date.now() < deadline) {
        last = await status(rpc, hash);
        if (last.state === "mined" && last.confirmations >= want) {
          return { ...last, waited_seconds: Math.round((Date.now() - started) / 1000) };
        }
        await sleep(3000);
      }
      return { ...last, timed_out: true, waited_seconds: Math.round((Date.now() - started) / 1000) };
    },
  );

  register(
    "get_transaction_by_sender_and_nonce",
    "Find the tx an address sent with a given nonce (Atveno's eth_getTransactionBySenderAndNonce, a reth extension). Useful after a replacement or a lost hash.",
    { sender: address, nonce: quantity },
    async ({ sender, nonce }) => {
      const tx = await rpc.call<Record<string, any> | null>("eth_getTransactionBySenderAndNonce", [sender, qty(nonce)]);
      return tx ? { found: true, ...tx } : { found: false, sender, nonce: Number(qty(nonce)) };
    },
  );

  register(
    "send_raw_transaction",
    "Broadcast an already-signed tx. Decodes it first and refuses locally if the chain ID is not 20261117 or the type is 3/4 (London only). RPC errors come back with an Atveno-specific fix hint.",
    { signed_tx: hexData.describe("RLP-encoded signed transaction") },
    async ({ signed_tx }) => {
      const tx = parseTransaction(signed_tx as TransactionSerialized);
      const net = rpc.net;
      if (tx.type === "eip4844" || tx.type === "eip7702") {
        throw new Error(`transaction type not supported: ${tx.type}. Atveno runs London (types 0, 1, 2).`);
      }
      if (tx.chainId !== undefined && tx.chainId !== net.chainId) {
        throw new Error(`invalid chain id: tx is signed for ${tx.chainId}, Atveno Testnet is ${net.chainId}. Not sent.`);
      }
      if (tx.chainId === undefined) {
        throw new Error("legacy transaction is not EIP-155 replay protected. Not sent.");
      }
      const from = await recoverTransactionAddress({ serializedTransaction: signed_tx as TransactionSerialized });
      const hash = await rpc.call<string>("eth_sendRawTransaction", [signed_tx]);
      return {
        hash,
        from,
        to: tx.to ?? null,
        nonce: tx.nonce,
        type: tx.type,
        next: "tx_status or wait_for_transaction with this hash",
      };
    },
  );
}

