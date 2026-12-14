import { z } from "zod";
import { encodeFunctionData, serializeTransaction, type Hex } from "viem";
import type { RpcClient } from "../rpc.js";
import { RpcError } from "../rpc.js";
import { checkLondon } from "../london.js";
import { coerceArgs, parseFunction } from "../abi.js";
import { type Register, address, atv, big, decodeRevert, gwei, hexData, quantity, qty, toHex } from "../util.js";

export const txInput = {
  from: address,
  to: address.optional().describe("Omit to deploy a contract (data = initcode)"),
  value: quantity.optional().describe("wei, decimal or 0x hex"),
  data: hexData.optional().describe("Raw calldata or initcode. Or give signature + args."),
  signature: z.string().optional().describe('e.g. "function setMessage(string)"'),
  args: z.array(z.any()).optional(),
  gas_limit: quantity.optional().describe("Default: estimate x 1.2"),
  max_fee_per_gas: quantity.optional().describe("wei. Default: 2 x base fee + tip"),
  max_priority_fee_per_gas: quantity.optional().describe("wei. Default: eth_maxPriorityFeePerGas"),
  nonce: z.number().int().nonnegative().optional().describe("Default: pending nonce"),
};

export interface TxArgs {
  from: string;
  to?: string;
  value?: string | number;
  data?: string;
  signature?: string;
  args?: unknown[];
  gas_limit?: string | number;
  max_fee_per_gas?: string | number;
  max_priority_fee_per_gas?: string | number;
  nonce?: number;
}

export function calldata(a: Pick<TxArgs, "data" | "signature" | "args">): Hex {
  if (a.signature) {
    const fn = parseFunction(a.signature);
    return encodeFunctionData({ abi: [fn], functionName: fn.name, args: coerceArgs(fn.inputs, a.args ?? []) });
  }
  return (a.data ?? "0x") as Hex;
}

// Unsigned EIP-1559 tx with every field filled from the live chain. Shared by build_transaction and the optional wallet.
export async function buildTx(rpc: RpcClient, a: TxArgs) {
  const data = calldata(a);
  const value = a.value !== undefined ? BigInt(qty(a.value)) : 0n;
  const callObj = { from: a.from, ...(a.to ? { to: a.to } : {}), data, value: toHex(value) };
  const [nonce, tip, block, balance] = await rpc.batch([
    { method: "eth_getTransactionCount", params: [a.from, "pending"] },
    { method: "eth_maxPriorityFeePerGas" },
    { method: "eth_getBlockByNumber", params: ["latest", false] },
    { method: "eth_getBalance", params: [a.from, "latest"] },
  ]);
  for (const r of [nonce, tip, block, balance]) if (r instanceof RpcError) throw r;
  const priority = a.max_priority_fee_per_gas !== undefined ? BigInt(qty(a.max_priority_fee_per_gas)) : big(tip as string);
  const base = big((block as Record<string, string>).baseFeePerGas);
  const maxFee = a.max_fee_per_gas !== undefined ? BigInt(qty(a.max_fee_per_gas)) : 2n * base + priority;
  const gas =
    a.gas_limit !== undefined
      ? BigInt(qty(a.gas_limit))
      : (BigInt(await rpc.call<string>("eth_estimateGas", [callObj])) * 12n) / 10n;

  const tx = {
    type: "eip1559" as const,
    chainId: rpc.net.chainId,
    nonce: a.nonce ?? Number(nonce as string),
    ...(a.to ? { to: a.to as Hex } : {}),
    value,
    data,
    gas,
    maxFeePerGas: maxFee,
    maxPriorityFeePerGas: priority,
  };
  const maxCost = gas * maxFee + value;
  const warnings: string[] = [];
  if (maxCost > big(balance as string)) {
    warnings.push(`Balance ${atv(balance as string)} is below the max cost ${atv(maxCost)}. Faucet: ${rpc.net.faucetUrl}`);
  }
  if (maxFee < base) warnings.push(`maxFeePerGas is below the current base fee (${base} wei).`);
  if (!a.to) {
    const london = checkLondon(data);
    if (!london.london_compatible) {
      warnings.push(`Initcode has post-London opcodes (${london.findings.map((f) => f.opcode).join(", ")}); the deploy will fail with NotActivated. ${london.fix}`);
    }
  }
  return { tx, maxCost, warnings };
}

export function registerBuildTools(register: Register, rpc: RpcClient) {
  register(
    "build_transaction",
    "Build an unsigned EIP-1559 tx for Atveno (chainId 20261117) with pending nonce, live tip, base-fee-safe maxFee and padded gas. Omit `to` to deploy. Warns on low balance and on post-London opcodes in initcode. Sign it elsewhere, then send_raw_transaction.",
    txInput,
    async (a: TxArgs) => {
      const { tx, maxCost, warnings } = await buildTx(rpc, a);
      return {
        transaction: {
          ...tx,
          value: toHex(tx.value),
          gas: toHex(tx.gas),
          maxFeePerGas: toHex(tx.maxFeePerGas),
          maxPriorityFeePerGas: toHex(tx.maxPriorityFeePerGas),
        },
        unsigned_serialized: serializeTransaction(tx),
        readable: {
          gas: Number(tx.gas),
          max_fee: gwei(tx.maxFeePerGas),
          tip: gwei(tx.maxPriorityFeePerGas),
          max_cost: atv(maxCost),
        },
        warnings,
        sign_with: "viem account.signTransaction(transaction), ethers Wallet.signTransaction, or a hardware wallet; then send_raw_transaction",
      };
    },
  );

  register(
    "simulate_transaction",
    "Dry-run a tx against the latest state with eth_call and eth_estimateGas. Returns success with return data and gas, or the decoded revert reason. Nothing is sent.",
    { ...txInput, from: address.optional() },
    async (a: Partial<TxArgs>) => {
      const data = calldata(a);
      const callObj = {
        ...(a.from ? { from: a.from } : {}),
        ...(a.to ? { to: a.to } : {}),
        data,
        ...(a.value !== undefined ? { value: qty(a.value) } : {}),
      };
      try {
        const ret = await rpc.call<string>("eth_call", [callObj, "latest"]);
        let gas: number | null = null;
        try {
          gas = Number(await rpc.call<string>("eth_estimateGas", [callObj]));
        } catch {
          gas = null;
        }
        return { success: true, return_data: ret, gas_estimate: gas };
      } catch (e) {
        if (!(e instanceof RpcError)) throw e;
        return {
          success: false,
          error: e.message,
          revert_reason: decodeRevert(e.data) ?? null,
          revert_data: e.data ?? null,
          ...(/NotActivated/.test(e.message) ? { hint: "Post-London opcode. Recompile with evm_version = \"london\"." } : {}),
        };
      }
    },
  );
}
