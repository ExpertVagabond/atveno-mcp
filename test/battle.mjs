// Battle test: spawns the built server over stdio and calls every tool against the live Atveno testnet.
// Read-only by default. `--wallet` (with ATVENO_PRIVATE_KEY set) adds the wallet tools: RPC-side rejections
// (nonce too low, intrinsic gas, block gas limit; nothing is mined) plus three tiny txs: a 1-wei self-transfer,
// a raw self-transfer and a 10-byte London contract deploy.
// Usage: npm run build && node test/battle.mjs [--wallet] [--json out.json]
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { encodeAbiParameters, encodeEventTopics, parseAbiItem, serializeTransaction } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { writeFileSync } from "node:fs";

const RPC = "https://rpc-testnet.atveno.ai";
const HELLO = "0x7D11796dBaC0Bbe2DfEffb037C61508F6db97103";
const WALLET = "0xDf53664EE5BD6f15CC76B8F2A06F2927d0e49954";
const DEPLOY_TX = "0x4f100eb94f7b76c4d305821edb5cf496d946c85d73f1f9a0a4a2c017fc798e57";
const KEY = process.env.ATVENO_PRIVATE_KEY;
const WALLET_MODE = process.argv.includes("--wallet") && !!KEY;
const gwei = 10n ** 9n;

async function connect(extraEnv = {}, withKey = false) {
  const env = { ...process.env, ...extraEnv };
  if (!withKey) delete env.ATVENO_PRIVATE_KEY;
  const c = new Client({ name: "atveno-battle", version: "0.1.0" });
  await c.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "ignore" }));
  return c;
}

async function rpcHead() {
  for (let i = 0; i < 5; i++) {
    try {
      const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' });
      return Number((await r.json()).result);
    } catch {
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  throw new Error("RPC unreachable from the test itself");
}

const results = [];
let client = await connect({}, WALLET_MODE);

// SDK input-validation failures come back as plain text ("MCP error -32602 ..."), not our JSON.
const parse = (t) => {
  try {
    return JSON.parse(t);
  } catch {
    return { raw: t };
  }
};

async function run(name, tool, args, check, { expectError = false, on = client } = {}) {
  const t0 = Date.now();
  let body, isError, pass, note;
  try {
    const r = await on.callTool({ name: tool, arguments: args }, undefined, { timeout: 330_000 });
    isError = !!r.isError;
    body = parse(r.content[0].text);
    pass = isError === expectError && (check ? !!check(body) : true);
  } catch (e) {
    pass = false;
    note = e.message;
  }
  const ms = Date.now() - t0;
  results.push({ name, tool, pass, ms, isError, note, body });
  console.log(`${pass ? "PASS" : "FAIL"}  ${name.padEnd(52)} ${String(ms).padStart(6)} ms${pass ? "" : `  ${note ?? JSON.stringify(body).slice(0, 300)}`}`);
  return body;
}
const section = (s) => console.log(`\n# ${s}`);

const tools = (await client.listTools()).tools.map((t) => t.name);
console.log(`server lists ${tools.length} tools (wallet mode: ${WALLET_MODE})`);
let head = await rpcHead();

section("chain");
await run("chain info, chain ID matches", "get_chain_info", {}, (b) => b.chain_id_matches && b.head >= head - 5);
await run("latest block has real difficulty", "get_block", {}, (b) => BigInt(b.difficulty) > 0n);
const b151859 = await run("block 151859 holds the HelloAtveno deploy", "get_block", { block: 151859, full_transactions: true }, (b) =>
  b.transactions.some((t) => t.hash === DEPLOY_TX),
);
await run("same block by hex number", "get_block", { block: "0x25133" }, (b) => b.hash === b151859?.hash);
await run("block by hash round-trips", "get_block_by_hash", { hash: b151859?.hash }, (b) => b.summary.number === 151859);
await run("unknown hash -> found:false", "get_block_by_hash", { hash: `0x${"ab".repeat(32)}` }, (b) => b.found === false);
await run("genesis (earliest)", "get_block", { block: "earliest" }, (b) => b.summary.number === 0);
await run("pending block (no hash) has difficulty", "get_block", { block: "pending" }, (b) => b.summary.number >= head && BigInt(b.difficulty) > 0n && (!b.difficulty_source || /pending/.test(b.difficulty_source)));
await run("difficulty at pending", "get_difficulty", { block: "pending" }, (b) => BigInt(b.difficulty) > 0n);
head = await rpcHead();
await run("safe tag -> head-12", "get_block", { block: "safe" }, (b) => Math.abs(b.summary.number - (head - 12)) <= 3);
await run("finalized tag -> head-64", "get_block", { block: "finalized" }, (b) => Math.abs(b.summary.number - (head - 64)) <= 3);
await run("future block -> error", "get_block", { block: head + 100000 }, (b) => /Unknown block/.test(b.message), { expectError: true });
await run("difficulty at 151940 = 13,790,669,504", "get_difficulty", { block: 151940 }, (b) => b.difficulty === "13790669504");
await run("difficulty at latest", "get_difficulty", {}, (b) => BigInt(b.difficulty) > 0n);
await run("block reward by number (hash workaround)", "get_block_reward", { block: 151859 }, (b) => b.miner_reward_atv && b.beneficiary);
await run("block reward latest", "get_block_reward", {}, (b) => b.blockHash);
await run("fees: maxFee covers base", "get_fees", {}, (b) => BigInt(b.suggested.maxFeePerGas) > BigInt(b.base_fee_wei));
await run("fee history 10", "get_fee_history", { block_count: 10 }, (b) => b.baseFeePerGas?.length === 11);
await run("fee history 1024 (max)", "get_fee_history", { block_count: 1024, reward_percentiles: [25, 75] }, (b) => b.baseFeePerGas?.length >= 1000);
await run("network stats 100 blocks", "network_stats", { blocks: 100 }, (b) => b.blocks_read === 100 && b.distinct_miners > 0);
await run("network stats 600 blocks (30 batches)", "network_stats", { blocks: 600 }, (b) => b.blocks_read === 600 && b.failed_reads === 0);

section("account");
await run("balance of wallet", "get_balance", { address: WALLET }, (b) => BigInt(b.balance_wei) > 0n);
await run("balance at block 151858 (pre-deploy)", "get_balance", { address: WALLET, block: 151858 }, (b) => BigInt(b.balance_wei) > 0n);
await run("lowercase address accepted", "get_balance", { address: WALLET.toLowerCase() }, (b) => b.balance);
await run("nonce latest + pending", "get_nonce", { address: WALLET }, (b) => b.latest > 0 && b.pending >= b.latest);
await run("code of HelloAtveno", "get_code", { address: HELLO }, (b) => b.is_contract && b.size_bytes > 0 && b.size_bytes < 24576);
await run("code of EOA is empty", "get_code", { address: WALLET }, (b) => !b.is_contract && b.size_bytes === 0);
await run("code before deploy (block 151858)", "get_code", { address: HELLO, block: 151858 }, (b) => !b.is_contract);
await run("storage slot 0 (decimal)", "get_storage_at", { address: HELLO, slot: 0 }, (b) => /^0x[0-9a-f]{64}$/.test(b.value));
await run("storage slot 0x0 (hex)", "get_storage_at", { address: HELLO, slot: "0x0" }, (b) => b.slot === "0x0");
await run("account info (reth extension)", "get_account_info", { address: WALLET }, (b) => b.nonce > 0 && !b.is_contract);
await run("account info of contract", "get_account_info", { address: HELLO }, (b) => b.is_contract && b.code_size_bytes > 0);

section("transactions");
await run("deploy tx", "get_transaction", { hash: DEPLOY_TX }, (b) => b.found && b.to === null && b.value_atv === "0 ATV");
await run("deploy receipt -> contract address", "get_transaction_receipt", { hash: DEPLOY_TX }, (b) => b.succeeded && b.contract_address?.toLowerCase() === HELLO.toLowerCase());
await run("receipt unknown hash -> found:false", "get_transaction_receipt", { hash: `0x${"ef".repeat(32)}` }, (b) => b.found === false);
await run("tx_status deep + canonical", "tx_status", { hash: DEPLOY_TX }, (b) => b.state === "mined" && b.depth_level === "finalized-depth");
await run("tx_status unknown hash", "tx_status", { hash: `0x${"cd".repeat(32)}` }, (b) => b.state === "unknown");
await run("wait: already mined, 3 confs", "wait_for_transaction", { hash: DEPLOY_TX, confirmations: 3 }, (b) => b.state === "mined" && !b.timed_out);
await run("wait: unknown hash times out at 5 s", "wait_for_transaction", { hash: `0x${"cd".repeat(32)}`, timeout_seconds: 5 }, (b) => b.timed_out && b.waited_seconds <= 9);
await run("tx by sender + nonce 0", "get_transaction_by_sender_and_nonce", { sender: WALLET, nonce: 0 }, (b) => b.found && b.hash);
await run("tx by sender + unused nonce", "get_transaction_by_sender_and_nonce", { sender: WALLET, nonce: 999999 }, (b) => b.found === false);

section("contracts");
await run("call message() decoded", "call", { to: HELLO, signature: "message() view returns (string)" }, (b) => typeof b.decoded === "string" && b.decoded.length > 0);
await run("call raw data", "call", { to: HELLO, data: "0xe21f37ce" }, (b) => b.raw?.length > 2);
await run("call at historical block", "call", { to: HELLO, signature: "message() returns (string)", block: 151860 }, (b) => typeof b.decoded === "string");
await run("call without returns -> raw + note", "call", { to: HELLO, signature: "message()" }, (b) => b.note && b.raw);
await run("call unknown selector -> revert error", "call", { to: HELLO, data: "0xdeadbeef" }, (b) => /revert/i.test(b.message) && b.errorCategory === "business", { expectError: true });
await run("call bad signature -> error", "call", { to: HELLO, signature: "not a sig((" }, (b) => b.message, { expectError: true });
await run("estimate gas transfer = 21000", "estimate_gas", { from: WALLET, to: WALLET, value: "1" }, (b) => b.gas === 21000 && b.padded_gas_limit === 25200);
await run("estimate PUSH0 deploy -> NotActivated + london hint", "estimate_gas", { from: WALLET, data: "0x5f5ff3" }, (b) => /NotActivated/.test(b.message) && /london/.test(b.hint), { expectError: true });
await run("estimate London deploy works", "estimate_gas", { from: WALLET, data: "0x600a600c600039600a6000f3602a60005260206000f3" }, (b) => b.gas > 53000);
head = await rpcHead();
await run("get_logs 3,000 blocks, to past head (chunked+clamped)", "get_logs", { from_block: head - 2999, to_block: head + 500 }, (b) => b.to_block <= head + 5 && b.count > 0 && (b.chunks === 3 || (b.truncated && b.count === 1000)));
await run("get_logs default range (last ~1,000)", "get_logs", {}, (b) => b.chunks === 1 && Array.isArray(b.logs));
await run("get_logs with Transfer decode", "get_logs", { event: "Transfer(address indexed from, address indexed to, uint256 value)", from_block: head - 999 }, (b) => b.logs.every((l) => "decoded" in l));
await run("get_logs from > to -> error", "get_logs", { from_block: head, to_block: head - 10 }, (b) => /after/.test(b.message), { expectError: true });
await run("get_logs span > 50,000 -> error", "get_logs", { from_block: 0, to_block: 60000 }, (b) => /50,000/.test(b.message), { expectError: true });
await run("get_logs safe..finalized tags", "get_logs", { from_block: "finalized", to_block: "safe" }, (b) => b.to_block - b.from_block === 52);
await run("encode transfer(address,uint256)", "encode_function_data", { signature: "transfer(address,uint256)", args: [WALLET, "1000000000000000000"] }, (b) => b.selector === "0xa9059cbb");
await run("encode with tuple + array args", "encode_function_data", { signature: "function f((uint256 a, address b) t, uint8[] xs)", args: [{ a: "7", b: WALLET }, ["1", 2]] }, (b) => b.data.length > 10);
await run(
  "decode transfer calldata",
  "decode_function_data",
  { data: `0xa9059cbb${encodeAbiParameters([{ type: "address" }, { type: "uint256" }], [WALLET, 5n]).slice(2)}`, signature: "transfer(address to, uint256 amount)" },
  (b) => b.args[1] === "5",
);
await run("decode without signature -> selector", "decode_function_data", { data: "0xa9059cbb" }, (b) => b.selector === "0xa9059cbb");
const transfer = parseAbiItem("event Transfer(address indexed from, address indexed to, uint256 value)");
await run(
  "decode Transfer event",
  "decode_event_log",
  {
    event: "event Transfer(address indexed from, address indexed to, uint256 value)",
    topics: encodeEventTopics({ abi: [transfer], eventName: "Transfer", args: { from: WALLET, to: HELLO } }),
    data: encodeAbiParameters([{ type: "uint256" }], [42n]),
  },
  (b) => b.event === "Transfer" && b.args.value === "42",
);
await run("decode event with wrong signature -> error", "decode_event_log", { event: "Approval(address indexed a, address indexed b, uint256 v)", topics: [`0x${"11".repeat(32)}`], data: "0x" }, (b) => b.message, { expectError: true });

section("build / simulate");
await run("build transfer tx", "build_transaction", { from: WALLET, to: WALLET, value: "1" }, (b) => b.transaction.chainId === 20261117 && b.unsigned_serialized.startsWith("0x02") && !b.warnings.length);
await run("build with explicit fees + nonce", "build_transaction", { from: WALLET, to: WALLET, value: "0x1", gas_limit: 21000, max_fee_per_gas: "3000000000", max_priority_fee_per_gas: "1000000000", nonce: 99 }, (b) => b.transaction.nonce === 99 && b.transaction.gas === "0x5208");
await run("build from empty account warns low balance", "build_transaction", { from: privateKeyToAccount(generatePrivateKey()).address, to: WALLET, value: "1", gas_limit: 21000 }, (b) => b.warnings.some((w) => /faucet/.test(w)));
await run("build maxFee below base warns", "build_transaction", { from: WALLET, to: WALLET, gas_limit: 21000, max_fee_per_gas: "1", max_priority_fee_per_gas: "0" }, (b) => b.warnings.some((w) => /base fee/.test(w)));
await run("build PUSH0 deploy warns", "build_transaction", { from: WALLET, data: "0x5f5ff3", gas_limit: 100000 }, (b) => b.warnings.some((w) => /PUSH0/.test(w)));
await run("build contract call by signature", "build_transaction", { from: WALLET, to: HELLO, signature: "message()" }, (b) => b.transaction.data === "0xe21f37ce");
await run("simulate message()", "simulate_transaction", { to: HELLO, signature: "message()" }, (b) => b.success && b.gas_estimate > 21000);
// initcode: PUSH2 len, DUP1, PUSH2 offset, PUSH1 0, CODECOPY, PUSH1 0, REVERT, then the Error("nope") payload
const errData = `0x08c379a0${encodeAbiParameters([{ type: "string" }], ["nope"]).slice(2)}`;
const len = (errData.length - 2) / 2;
const prefix = (o) => `61${len.toString(16).padStart(4, "0")}8061${o.toString(16).padStart(4, "0")}6000396000fd`;
const revertInit = `0x${prefix(prefix(0).length / 2)}${errData.slice(2)}`;
await run("simulate revert decodes Error(string)", "simulate_transaction", { from: WALLET, data: revertInit }, (b) => !b.success && b.revert_reason === 'Error("nope")');
// PUSH1 0x11, PUSH1 0, MSTORE (Panic code 0x11 after selector) -> build Panic(0x11) revert
const panicData = `0x4e487b71${encodeAbiParameters([{ type: "uint256" }], [0x11n]).slice(2)}`;
const pl = (panicData.length - 2) / 2;
const pprefix = (o) => `61${pl.toString(16).padStart(4, "0")}8061${o.toString(16).padStart(4, "0")}6000396000fd`;
await run("simulate revert decodes Panic(0x11)", "simulate_transaction", { from: WALLET, data: `0x${pprefix(pprefix(0).length / 2)}${panicData.slice(2)}` }, (b) => b.revert_reason === "Panic(0x11)");
await run("simulate PUSH0 deploy -> hint", "simulate_transaction", { from: WALLET, data: "0x5f5ff3" }, (b) => !b.success && /london/.test(b.hint));

section("dev");
await run("London check flags PUSH0 + TSTORE", "check_bytecode_london", { bytecode: "0x5f5f5d00" }, (b) => !b.london_compatible && b.findings.map((f) => f.opcode).sort().join() === "PUSH0,TSTORE");
await run("London check flags MCOPY/BLOBHASH/BLOBBASEFEE", "check_bytecode_london", { bytecode: "0x5e494a" }, (b) => b.findings.length === 3);
await run("London check skips PUSH data", "check_bytecode_london", { bytecode: "0x605f600055" }, (b) => b.london_compatible);
await run("London check skips PUSH32 data", "check_bytecode_london", { bytecode: `0x7f${"5f".repeat(32)}00` }, (b) => b.london_compatible);
await run("London check skips solc metadata", "check_bytecode_london", { bytecode: "0x6000a1645f5f5f5f5f0007" }, (b) => b.london_compatible && b.metadata_bytes_skipped === 9);
await run("London check size over EIP-170", "check_bytecode_london", { bytecode: `0x${"00".repeat(24577)}` }, (b) => b.eip170.over_limit && /24,576/.test(b.fix));
await run("London check deployed HelloAtveno", "check_bytecode_london", { address: HELLO }, (b) => b.london_compatible === true);
await run("London check EOA -> no code", "check_bytecode_london", { address: WALLET }, (b) => /no code/.test(b.note));
await run("London check needs input", "check_bytecode_london", {}, (b) => /bytecode or address/.test(b.message), { expectError: true });
await run("rpc capabilities", "rpc_capabilities", {}, (b) => b.ok > 10 && b.not_served.includes("atveno_nodeStatus") && b.methods.some((m) => m.method === "tag: safe" && m.status !== "ok"));
await run("network params", "add_network_params", {}, (b) => b.wallet_addEthereumChain.chainId === "0x13528fd" && /london/.test(b.foundry_toml));
await run("network params with RPC override", "add_network_params", { rpc_url: "http://127.0.0.1:8547" }, (b) => b.wallet_addEthereumChain.rpcUrls[0] === "http://127.0.0.1:8547");
await run("docs: rpc topic", "atveno_docs", { topic: "rpc" }, (b) => b.links.length >= 3);
await run("docs: all topics", "atveno_docs", {}, (b) => Object.keys(b).length === 7);

section("errors: category + hint");
const stranger = privateKeyToAccount(generatePrivateKey()); // fresh key, no funds, discarded
const base = { to: WALLET, value: 1n, gas: 21000n, maxFeePerGas: 2n * gwei, maxPriorityFeePerGas: gwei };
const wrongChain = await stranger.signTransaction({ type: "eip1559", chainId: 1, nonce: 0, ...base });
await run("wrong chain refused locally", "send_raw_transaction", { signed_tx: wrongChain }, (b) => /invalid chain id/.test(b.message) && b.hint && b.isRetryable === false, { expectError: true });
const preEip155 = await stranger.signTransaction({ type: "legacy", nonce: 0, to: WALLET, value: 1n, gas: 21000n, gasPrice: 2n * gwei });
await run("pre-EIP-155 legacy refused locally", "send_raw_transaction", { signed_tx: preEip155 }, (b) => /EIP-155/.test(b.message), { expectError: true });
const type4 = serializeTransaction({ type: "eip7702", chainId: 20261117, nonce: 0, ...base, authorizationList: [] }, { r: `0x${"1".repeat(64)}`, s: `0x${"2".repeat(64)}`, yParity: 0 });
await run("type 4 (EIP-7702) refused locally", "send_raw_transaction", { signed_tx: type4 }, (b) => /London/.test(b.message), { expectError: true });
const broke = await stranger.signTransaction({ type: "eip1559", chainId: 20261117, nonce: 0, ...base });
await run("no funds -> business + faucet hint", "send_raw_transaction", { signed_tx: broke }, (b) => b.errorCategory === "business" && /faucet/.test(b.hint), { expectError: true });
await run("garbage signed tx -> error", "send_raw_transaction", { signed_tx: "0x02deadbeef" }, (b) => b.message, { expectError: true });
await run("bad address -> input validation", "get_balance", { address: "0x123" }, (b) => /address|Invalid|validation/i.test(b.raw ?? b.message), { expectError: true });
await run("bad hash -> input validation", "tx_status", { hash: "0x1234" }, (b) => /hash|Invalid|validation/i.test(b.raw ?? b.message), { expectError: true });
await run("negative block -> input validation", "get_block", { block: -1 }, null, { expectError: true });
await run("network_stats over max -> input validation", "network_stats", { blocks: 601 }, null, { expectError: true });

section("concurrency");
{
  const t0 = Date.now();
  const outs = await Promise.all(
    Array.from({ length: 12 }, (_, i) => client.callTool({ name: "get_block", arguments: { block: 151850 + i } }).then((r) => parse(r.content[0].text))),
  );
  const ok = outs.every((b, i) => b.summary?.number === 151850 + i && BigInt(b.difficulty) > 0n);
  results.push({ name: "12 parallel get_block calls, ordered + difficulty", tool: "get_block", pass: ok, ms: Date.now() - t0 });
  console.log(`${ok ? "PASS" : "FAIL"}  ${"12 parallel get_block calls, ordered + difficulty".padEnd(52)} ${String(Date.now() - t0).padStart(6)} ms`);
}

section("env overrides");
{
  const shallow = await connect({ ATVENO_SAFE_DEPTH: "5", ATVENO_FINALIZED_DEPTH: "20" });
  head = await rpcHead();
  await run("ATVENO_SAFE_DEPTH=5", "get_block", { block: "safe" }, (b) => Math.abs(b.summary.number - (head - 5)) <= 3, { on: shallow });
  await run("ATVENO_FINALIZED_DEPTH=20", "get_chain_info", {}, (b) => /head - 20/.test(b.limits.finalized_tag), { on: shallow });
  await shallow.close();
  const dead = await connect({ ATVENO_RPC_URL: "http://127.0.0.1:9" });
  await run("dead RPC -> transient, retryable (after retries)", "get_chain_info", {}, (b) => b.errorCategory === "transient" && b.isRetryable, { expectError: true, on: dead });
  const deadTools = (await dead.listTools()).tools.length;
  await dead.close();
  const noWallet = !tools.includes("send_transaction") || WALLET_MODE;
  results.push({ name: "wallet tools hidden without key", pass: noWallet && deadTools === 31 });
  console.log(`${noWallet && deadTools === 31 ? "PASS" : "FAIL"}  wallet tools hidden without key (${deadTools} tools)`);
}

if (WALLET_MODE) {
  section("wallet (testnet, tiny txs)");
  const acct = privateKeyToAccount(KEY.startsWith("0x") ? KEY : `0x${KEY}`);
  await run("wallet address", "wallet_address", {}, (b) => b.address.toLowerCase() === WALLET.toLowerCase());
  await run("send refuses PUSH0 initcode (not sent)", "send_transaction", { data: "0x5f5ff3", gas_limit: 100000 }, (b) => /Not sent/.test(b.message), { expectError: true });
  const fees = await run("fees", "get_fees", {});
  const nonceNow = (await run("pending nonce", "get_nonce", { address: WALLET }))?.next_nonce_to_use;
  const sign = (o) => acct.signTransaction({ type: "eip1559", chainId: 20261117, to: WALLET, value: 1n, maxFeePerGas: BigInt(fees.suggested.maxFeePerGas), maxPriorityFeePerGas: BigInt(fees.suggested.maxPriorityFeePerGas), gas: 21000n, ...o });
  await run("RPC: nonce too low + hint", "send_raw_transaction", { signed_tx: await sign({ nonce: 0 }) }, (b) => /nonce too low/.test(b.message) && /get_nonce/.test(b.hint), { expectError: true });
  await run("RPC: intrinsic gas too low + hint", "send_raw_transaction", { signed_tx: await sign({ nonce: nonceNow, gas: 20000n }) }, (b) => /intrinsic gas/.test(b.message) && b.hint, { expectError: true });
  await run("RPC: exceeds block gas limit + hint", "send_raw_transaction", { signed_tx: await sign({ nonce: nonceNow, gas: 30_000_001n }) }, (b) => /gas limit/.test(b.message) && /30,000,000/.test(b.hint), { expectError: true });

  const sent = await run("send 1 wei to self", "send_transaction", { to: WALLET, value: "1" }, (b) => /^0x[0-9a-f]{64}$/.test(b.hash));
  if (sent?.hash) {
    await run("tx_status right after send", "tx_status", { hash: sent.hash }, (b) => ["pending", "mined"].includes(b.state));
    await run("wait 1 confirmation", "wait_for_transaction", { hash: sent.hash, timeout_seconds: 300 }, (b) => b.state === "mined" && b.succeeded);
  }
  const n2 = (await run("pending nonce for raw send", "get_nonce", { address: WALLET }))?.next_nonce_to_use;
  const raw = await run("send_raw_transaction (signed outside)", "send_raw_transaction", { signed_tx: await sign({ nonce: n2 }) }, (b) => b.from.toLowerCase() === WALLET.toLowerCase());
  if (raw?.hash) await run("wait raw tx", "wait_for_transaction", { hash: raw.hash, timeout_seconds: 300 }, (b) => b.state === "mined" && b.succeeded);

  // Replacement: A at nonce n, resend A (duplicate), B same fees (underpriced), C at 2x fees (replaces A)
  const n3 = (await run("pending nonce for replacement", "get_nonce", { address: WALLET }))?.next_nonce_to_use;
  const txA = await sign({ nonce: n3 });
  const a = await run("replace: send A", "send_raw_transaction", { signed_tx: txA }, (b) => b.hash);
  await run("replace: resend A -> already known + hint", "send_raw_transaction", { signed_tx: txA }, (b) => /known|imported/i.test(b.message) && /tx_status/.test(b.hint), { expectError: true });
  await run("replace: B same fees -> underpriced + 2x hint", "send_raw_transaction", { signed_tx: await sign({ nonce: n3, value: 2n }) }, (b) => /underpriced/.test(b.message) && /2x/.test(b.hint), { expectError: true });
  const fee2 = { maxFeePerGas: 2n * BigInt(fees.suggested.maxFeePerGas), maxPriorityFeePerGas: 2n * BigInt(fees.suggested.maxPriorityFeePerGas) };
  const c = await run("replace: C at 2x fees accepted", "send_raw_transaction", { signed_tx: await sign({ nonce: n3, value: 3n, ...fee2 }) }, (b) => b.hash);
  if (c?.hash) await run("replace: C mined", "wait_for_transaction", { hash: c.hash, timeout_seconds: 300 }, (b) => b.state === "mined" && b.succeeded);
  if (a?.hash) await run("replace: A no longer findable", "tx_status", { hash: a.hash }, (b) => b.state === "unknown");

  // 10-byte runtime that returns 42: PUSH1 0x2a PUSH1 0 MSTORE PUSH1 32 PUSH1 0 RETURN
  const init = "0x600a600c600039600a6000f3602a60005260206000f3";
  const dep = await run("deploy London contract via send_transaction", "send_transaction", { data: init }, (b) => b.hash && b.to === null);
  if (dep?.hash) {
    const rc = await run("wait deploy", "wait_for_transaction", { hash: dep.hash, timeout_seconds: 300 }, (b) => b.succeeded && b.contract_address);
    if (rc?.contract_address) {
      await run("call deployed contract -> 42", "call", { to: rc.contract_address, signature: "answer() returns (uint256)" }, (b) => b.decoded === "42");
      await run("London check on deployed contract", "check_bytecode_london", { address: rc.contract_address }, (b) => b.london_compatible && b.size_bytes === 10);
      await run("receipt of deploy", "get_transaction_receipt", { hash: dep.hash }, (b) => b.contract_address === rc.contract_address && /ATV/.test(b.fee));
    }
  }
  await run("balance after", "get_balance", { address: WALLET }, (b) => b.balance);
}

await client.close();
const passed = results.filter((r) => r.pass).length;
const exercised = new Set(results.map((r) => r.tool).filter(Boolean));
console.log(`\n${passed}/${results.length} PASS · ${tools.length} tools listed · ${exercised.size} exercised${tools.filter((t) => !exercised.has(t)).length ? ` · NOT exercised: ${tools.filter((t) => !exercised.has(t)).join(", ")}` : ""}`);
const i = process.argv.indexOf("--json");
if (i > 0) writeFileSync(process.argv[i + 1], JSON.stringify({ at: new Date().toISOString(), wallet_mode: WALLET_MODE, passed, total: results.length, results }, null, 2));
process.exit(passed === results.length ? 0 : 1);
