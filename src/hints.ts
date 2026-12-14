// Error text the Atveno testnet actually returned during the 2026-12-10 battle test
// (atveno-testnet/results/tx_edge_cases.json, evm_probe.json), mapped to a fix.

export type ErrorCategory = "transient" | "validation" | "business" | "permission";

interface Hint {
  match: RegExp;
  category: ErrorCategory;
  hint: string;
}

const HINTS: Hint[] = [
  { match: /invalid chain id/i, category: "validation", hint: "Sign with chainId 20261117 (0x13528fd)." },
  {
    match: /not EIP-155 replay protected/i,
    category: "validation",
    hint: "Pre-EIP-155 legacy txs are refused. Sign with chainId 20261117, or use type 2 (EIP-1559).",
  },
  {
    match: /transaction type not supported/i,
    category: "validation",
    hint: "Atveno runs London: only types 0, 1 and 2. Type 3 (blobs) and type 4 (EIP-7702) are refused.",
  },
  {
    match: /NotActivated/,
    category: "validation",
    hint: "The bytecode uses a post-London opcode (PUSH0, TLOAD/TSTORE, MCOPY, BLOBHASH...). Recompile with evm_version = \"london\" (Foundry) or evmVersion: \"london\" (Hardhat/solc). check_bytecode_london finds the opcode.",
  },
  {
    match: /CreateContractSizeLimit|max code size/i,
    category: "validation",
    hint: "Deployed code is over 24,576 bytes (EIP-170). Turn on the optimizer, lower runs, or split into libraries.",
  },
  {
    match: /insufficient funds/i,
    category: "business",
    hint: "Balance must cover gas * maxFeePerGas + value. Testnet ATV: https://faucet.atveno.ai/ (1 ATV per claim).",
  },
  {
    match: /nonce too low/i,
    category: "validation",
    hint: "That nonce is already used. Re-read get_nonce (pending) and re-sign.",
  },
  {
    match: /already known|known transaction|already imported/i,
    category: "validation",
    hint: "This exact signed tx is already in the mempool, so the first send worked. Track it with tx_status; don't re-sign.",
  },
  {
    match: /replacement transaction underpriced/i,
    category: "validation",
    hint: "A tx with this nonce is pending. +5% was refused in testing; 2x maxFeePerGas and maxPriorityFeePerGas was accepted.",
  },
  {
    match: /transaction underpriced|max fee per gas less than block base fee/i,
    category: "validation",
    hint: "Fee below the minimum. Use get_fees for the suggested maxFeePerGas / maxPriorityFeePerGas.",
  },
  { match: /intrinsic gas too low/i, category: "validation", hint: "Gas limit is below 21,000 + calldata cost. Use estimate_gas." },
  {
    match: /exceeds block gas limit/i,
    category: "validation",
    hint: "The block gas limit is 30,000,000. Lower the gas limit or split the work.",
  },
  {
    match: /block range extends beyond current head/i,
    category: "validation",
    hint: "eth_getLogs rejects a toBlock past the head. get_logs clamps it for you.",
  },
  { match: /Limit exceeded/i, category: "validation", hint: "Range too wide. Keep eth_getLogs spans under ~1,000 blocks." },
  {
    match: /unknown block|block not found/i,
    category: "validation",
    hint: "Block not found. The RPC also answers `safe` and `finalized` with this (-39001); this server maps those tags to head minus ATVENO_SAFE_DEPTH / ATVENO_FINALIZED_DEPTH.",
  },
  { match: /execution reverted/i, category: "business", hint: "The call reverted. simulate_transaction decodes Error(string) / Panic(uint256)." },
  {
    match: /RPC unreachable|HTTP 5\d\d|HTTP 429|timeout|ECONNRESET|fetch failed/i,
    category: "transient",
    hint: "Network or RPC trouble. Retry after a few seconds.",
  },
];

export interface Classified {
  errorCategory: ErrorCategory;
  isRetryable: boolean;
  message: string;
  code?: number;
  hint?: string;
}

export function classify(err: unknown): Classified {
  const e = err as { message?: string; code?: number; transient?: boolean };
  const message = e?.message ?? String(err);
  const h = HINTS.find((x) => x.match.test(message));
  const errorCategory: ErrorCategory = e?.transient ? "transient" : (h?.category ?? "validation");
  return {
    errorCategory,
    isRetryable: errorCategory === "transient",
    message,
    ...(typeof e?.code === "number" ? { code: e.code } : {}),
    ...(h ? { hint: h.hint } : {}),
  };
}
