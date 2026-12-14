import { z } from "zod";
import type { RpcClient } from "../rpc.js";
import { RpcError } from "../rpc.js";
import { checkLondon } from "../london.js";
import { type Register, address, hexData } from "../util.js";

const ZERO = "0x0000000000000000000000000000000000000000";

const DOCS = "https://docs.atveno.ai/en";
const DOC_LINKS: Record<string, { url: string; about: string }[]> = {
  network: [
    { url: `${DOCS}/intro/network`, about: "Chain ID, RPC, faucet, currency" },
    { url: `${DOCS}/intro/faq`, about: "FAQ" },
  ],
  build: [
    { url: `${DOCS}/build/contracts`, about: "Deploying contracts" },
    { url: `${DOCS}/build/differences`, about: "How Atveno differs from Ethereum" },
    { url: `${DOCS}/build/differences/execution`, about: "Execution differences (EVM version)" },
    { url: `${DOCS}/build/differences/rpc`, about: "RPC differences" },
    { url: `${DOCS}/build/differences/transactions`, about: "Transaction differences" },
    { url: `${DOCS}/build/differences/keyless-deployments`, about: "Keyless deployments" },
    { url: `${DOCS}/build/events`, about: "Events and logs" },
    { url: `${DOCS}/build/proofs`, about: "Proofs" },
    { url: `${DOCS}/build/ai`, about: "Building with AI" },
  ],
  transactions: [
    { url: `${DOCS}/build/transactions`, about: "Transactions" },
    { url: `${DOCS}/build/transactions/fees`, about: "Fees" },
    { url: `${DOCS}/build/transactions/submitting`, about: "Submitting transactions" },
  ],
  consensus: [
    { url: `${DOCS}/learn/consensus`, about: "Consensus" },
    { url: `${DOCS}/learn/consensus/fork-choice`, about: "Fork choice" },
    { url: `${DOCS}/learn/finality`, about: "Finality" },
    { url: `${DOCS}/learn/rewards`, about: "Rewards" },
    { url: `${DOCS}/learn/economics`, about: "Economics" },
    { url: `${DOCS}/learn/tensynhash`, about: "TensynHash PoW" },
  ],
  rpc: [
    { url: `${DOCS}/reference/atveno-methods`, about: "Atveno RPC methods" },
    { url: `${DOCS}/reference/atveno-methods/eth-getblockreward`, about: "eth_getBlockReward" },
    { url: `${DOCS}/reference/atveno-methods/node-status`, about: "atveno_nodeStatus" },
    { url: `${DOCS}/reference/atveno-methods/evidence`, about: "atveno_getEvidence" },
    { url: `${DOCS}/reference/atveno-methods/light-methods`, about: "Light-client proof methods" },
  ],
  nodes: [
    { url: `${DOCS}/nodes`, about: "Running nodes" },
    { url: `${DOCS}/nodes/node-roles`, about: "Node roles" },
    { url: `${DOCS}/nodes/local-devnet`, about: "Local devnet" },
    { url: `${DOCS}/nodes/atveno-miner`, about: "atveno-miner" },
    { url: `${DOCS}/nodes/compute-pioneer`, about: "Compute Pioneer program" },
  ],
  community: [
    { url: `${DOCS}/participate/bug-reports`, about: "Bug reports" },
    { url: `${DOCS}/participate/feedback`, about: "Feedback" },
    { url: `${DOCS}/participate/security`, about: "Security disclosures" },
  ],
};

export function registerDevTools(register: Register, rpc: RpcClient) {
  const net = rpc.net;

  register(
    "check_bytecode_london",
    "Scan bytecode (or a deployed contract) for opcodes Atveno's London EVM rejects with NotActivated: PUSH0, TLOAD/TSTORE, MCOPY, BLOBHASH, BLOBBASEFEE. Also checks the 24,576-byte EIP-170 limit. Run before deploying anything built with solc 0.8.20+ defaults.",
    { bytecode: hexData.optional(), address: address.optional() },
    async ({ bytecode, address }) => {
      if (!bytecode && !address) throw new Error("give bytecode or address");
      const code = bytecode ?? (await rpc.call<string>("eth_getCode", [address, "latest"]));
      if (code === "0x") return { address, note: "no code at this address" };
      return { ...(address ? { address } : {}), ...checkLondon(code) };
    },
  );

  register(
    "rpc_capabilities",
    "Probe which JSON-RPC methods the endpoint actually serves (standard, reth extensions, Atveno-specific, and the safe/finalized tags). Read-only.",
    {},
    async () => {
      const latest = await rpc.call<{ hash: string; number: string }>("eth_getBlockByNumber", ["latest", false]);
      const probes: { method: string; params: unknown[]; label?: string }[] = [
        { method: "eth_chainId", params: [] },
        { method: "net_version", params: [] },
        { method: "net_peerCount", params: [] },
        { method: "net_listening", params: [] },
        { method: "web3_clientVersion", params: [] },
        { method: "eth_syncing", params: [] },
        { method: "eth_protocolVersion", params: [] },
        { method: "eth_gasPrice", params: [] },
        { method: "eth_maxPriorityFeePerGas", params: [] },
        { method: "eth_feeHistory", params: ["0x1", "latest", [50]] },
        { method: "eth_getBlockReceipts", params: [latest.number] },
        { method: "eth_getProof", params: [ZERO, [], "latest"] },
        { method: "eth_createAccessList", params: [{ to: ZERO }, "latest"] },
        { method: "eth_getAccountInfo", params: [ZERO, "latest"] },
        { method: "eth_getTransactionBySenderAndNonce", params: [ZERO, "0x0"] },
        { method: "eth_getBlockReward", params: [latest.hash], label: "eth_getBlockReward (by hash)" },
        { method: "eth_getBlockReward", params: [latest.number], label: "eth_getBlockReward (by number)" },
        { method: "eth_getBlockByNumber", params: ["safe", false], label: "tag: safe" },
        { method: "eth_getBlockByNumber", params: ["finalized", false], label: "tag: finalized" },
        { method: "txpool_status", params: [] },
        // zero hash: answers fast whether the namespace exists, without tracing a real block
        { method: "debug_traceTransaction", params: [`0x${"0".repeat(64)}`, {}] },
        { method: "trace_transaction", params: [`0x${"0".repeat(64)}`] },
        { method: "atveno_nodeStatus", params: [] },
        { method: "atveno_getHead", params: [] },
        { method: "atveno_getCapabilities", params: [] },
        { method: "atveno_getEvidence", params: [latest.number] },
        { method: "atveno_getAccountProof", params: [ZERO, latest.number] },
        { method: "atveno_getStorageProof", params: [ZERO, ["0x0"], latest.number] },
        { method: "atveno_getTransactionProof", params: [`0x${"0".repeat(64)}`] },
        { method: "atveno_getReceiptProof", params: [`0x${"0".repeat(64)}`] },
      ];
      const res = await rpc.batch(probes);
      const rows = probes.map((p, i) => {
        const r = res[i];
        const name = p.label ?? p.method;
        if (!(r instanceof RpcError)) return { method: name, status: "ok" };
        if (r.code === -32601) return { method: name, status: "not served", error: r.message };
        return { method: name, status: "served, errored", code: r.code, error: r.message };
      });
      return {
        rpc: net.rpcUrl,
        probed_at_block: Number(latest.number),
        ok: rows.filter((r) => r.status === "ok").length,
        not_served: rows.filter((r) => r.status === "not served").map((r) => r.method),
        methods: rows,
        note: "'served, errored' can mean the method exists but these probe params were refused, or a real bug (e.g. eth_getBlockReward by number).",
      };
    },
  );

  register(
    "add_network_params",
    "Ready-to-paste network config: wallet_addEthereumChain JSON, viem chain, Foundry and Hardhat snippets (London EVM), and env vars.",
    { rpc_url: z.string().url().optional().describe("Override the RPC in the snippets") },
    async ({ rpc_url }) => {
      const url = rpc_url ?? net.rpcUrl;
      return {
        wallet_addEthereumChain: {
          chainId: net.chainIdHex,
          chainName: net.name,
          nativeCurrency: { name: "Atveno", symbol: net.symbol, decimals: net.decimals },
          rpcUrls: [url],
        },
        viem: `import { defineChain } from "viem";\nexport const atvenoTestnet = defineChain({\n  id: ${net.chainId},\n  name: "${net.name}",\n  nativeCurrency: { name: "Atveno", symbol: "${net.symbol}", decimals: ${net.decimals} },\n  rpcUrls: { default: { http: ["${url}"] } },\n  testnet: true,\n});`,
        foundry_toml: `[profile.default]\nevm_version = "london"\n\n[rpc_endpoints]\natveno_testnet = "${url}"`,
        hardhat_config: `solidity: { version: "0.8.28", settings: { evmVersion: "london", optimizer: { enabled: true, runs: 200 } } },\nnetworks: { atvenoTestnet: { url: "${url}", chainId: ${net.chainId}, accounts: [process.env.PRIVATE_KEY] } }`,
        env: `ATVENO_RPC_URL=${url}\nATVENO_CHAIN_ID=${net.chainId}`,
        notes: [
          "Use evm_version london: solc 0.8.20+ emits PUSH0 by default, which fails with NotActivated.",
          "ethers v6 and Foundry fail to parse Atveno blocks (missing `difficulty`) until the RPC adds it; viem and web3.py work. Explicit-fee sends from ethers work.",
          `No public explorer yet. Faucet: ${net.faucetUrl}`,
        ],
      };
    },
  );

  register(
    "atveno_docs",
    "Curated links into docs.atveno.ai by topic: network, build, transactions, consensus, rpc, nodes, community. Omit topic for all.",
    { topic: z.enum(Object.keys(DOC_LINKS) as [string, ...string[]]).optional() },
    async ({ topic }) => (topic ? { topic, links: DOC_LINKS[topic] } : DOC_LINKS),
  );
}
