// Atveno Testnet parameters. Source: docs.atveno.ai/en/intro/network, plus limits measured on 2026-12-10
// (atveno-testnet/results). Atveno has not published RPC limits or recommended confirmations yet.

export interface NetworkConfig {
  name: string;
  chainId: number;
  chainIdHex: string;
  rpcUrl: string;
  symbol: string;
  decimals: number;
  faucetUrl: string;
  docsUrl: string;
  evmVersion: string;
  blockGasLimit: number;
  maxBatch: number; // larger JSON-RPC batches return -32600
  logsChunk: number; // eth_getLogs spans of ~1,180 blocks pass; 10,000 return "Limit exceeded"
  // Depth aliases for the `safe` / `finalized` tags, which the RPC rejects (-39001). Our defaults, not Atveno's.
  safeDepth: number;
  finalizedDepth: number;
}

export const ATVENO_TESTNET: NetworkConfig = {
  name: "Atveno Testnet",
  chainId: 20261117,
  chainIdHex: "0x13528fd",
  rpcUrl: "https://rpc-testnet.atveno.ai",
  symbol: "ATV",
  decimals: 18,
  faucetUrl: "https://faucet.atveno.ai/",
  docsUrl: "https://docs.atveno.ai/en",
  evmVersion: "london",
  blockGasLimit: 30_000_000,
  maxBatch: 20,
  logsChunk: 1000,
  safeDepth: 12,
  finalizedDepth: 64,
};

const intEnv = (name: string, fallback: number) => {
  const v = Number(process.env[name]);
  return Number.isInteger(v) && v > 0 ? v : fallback;
};

// ATVENO_RPC_URL matches the variable name Atveno's own docs use.
export function resolveNetwork(): NetworkConfig {
  return {
    ...ATVENO_TESTNET,
    rpcUrl: process.env.ATVENO_RPC_URL || ATVENO_TESTNET.rpcUrl,
    safeDepth: intEnv("ATVENO_SAFE_DEPTH", ATVENO_TESTNET.safeDepth),
    finalizedDepth: intEnv("ATVENO_FINALIZED_DEPTH", ATVENO_TESTNET.finalizedDepth),
  };
}
