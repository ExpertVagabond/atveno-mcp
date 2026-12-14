// Hermetic unit tests. No chain access: the RPC client runs against a local HTTP server.
// Run after a build: `node --test test/unit.test.mjs` (npm test does both).

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

import { classify } from "../dist/hints.js";
import { checkLondon, EIP170_LIMIT } from "../dist/london.js";
import { coerceArgs, parseEvent, parseFunction } from "../dist/abi.js";
import { RpcClient, RpcError } from "../dist/rpc.js";
import { ATVENO_TESTNET } from "../dist/network.js";

// ---------- error classification ----------
// Verbatim texts the Atveno testnet returned during the 2026-12-10/12 battle tests.
const OBSERVED = [
  ["already known", "validation", /already in the mempool/],
  ["replacement transaction underpriced", "validation", /2x maxFeePerGas/],
  ["nonce too low: next nonce 42, tx nonce 41", "validation", /get_nonce/],
  ["intrinsic gas too low", "validation", /estimate_gas/],
  ["exceeds block gas limit", "validation", /30,000,000/],
  ["block not found", "validation", /safe.*finalized/],
  ["insufficient funds for gas * price + value", "business", /faucet\.atveno\.ai/],
  ["execution reverted: nope", "business", /simulate_transaction/],
  ["EVM error: NotActivated", "validation", /london/i],
  ["block range extends beyond current head block", "validation", /clamps/],
];

for (const [message, category, hint] of OBSERVED) {
  test(`classify: "${message}" -> ${category}`, () => {
    const c = classify(new RpcError(message, -32000));
    assert.equal(c.errorCategory, category);
    assert.equal(c.isRetryable, false);
    assert.equal(c.code, -32000);
    assert.match(c.hint ?? "", hint);
  });
}

test("classify: transient flag wins over message text", () => {
  const c = classify(new RpcError("RPC HTTP 503 Service Unavailable", 503, undefined, true));
  assert.equal(c.errorCategory, "transient");
  assert.equal(c.isRetryable, true);
});

test("classify: 'already known' is not mistaken for a replacement", () => {
  // order matters: the replacement hint must not shadow the duplicate-send hint
  assert.doesNotMatch(classify(new Error("already known")).hint ?? "", /underpriced|2x/);
});

test("classify: unknown text defaults to validation with no hint", () => {
  const c = classify(new Error("something new"));
  assert.equal(c.errorCategory, "validation");
  assert.equal(c.hint, undefined);
});

// ---------- London bytecode check ----------
test("london: flags PUSH0 and TSTORE with offsets", () => {
  const r = checkLondon("0x5f5f5d00");
  assert.equal(r.london_compatible, false);
  assert.deepEqual(
    r.findings.map((f) => [f.opcode, f.count, f.first_offset]),
    [["PUSH0", 2, 0], ["TSTORE", 1, 2]],
  );
  assert.ok(r.fix?.includes("london"));
});

test("london: opcode bytes inside PUSH data are skipped", () => {
  // PUSH2 0x5f5d, then STOP
  assert.equal(checkLondon("0x615f5d00").london_compatible, true);
});

test("london: solc CBOR metadata tail is not scanned", () => {
  // body STOP, then a 3-byte "metadata" a1 5f 5d and its 2-byte length 0x0003
  const r = checkLondon("0x00a15f5d0003");
  assert.equal(r.london_compatible, true);
  assert.equal(r.metadata_bytes_skipped, 5);
});

test("london: the 10-byte contract deployed on testnet passes", () => {
  assert.equal(checkLondon("0x600a600c600039600a6000f3602a60005260206000f3").london_compatible, true);
});

test("london: EIP-170 limit", () => {
  const r = checkLondon("0x" + "00".repeat(EIP170_LIMIT + 1));
  assert.equal(r.eip170.over_limit, true);
  assert.match(r.fix ?? "", /24,576/);
});

test("london: rejects non-hex", () => {
  assert.throws(() => checkLondon("0xzz"), /hex/);
  assert.throws(() => checkLondon("0xabc"), /hex/);
});

// ---------- ABI helpers ----------
test("abi: bare and prefixed signatures parse", () => {
  assert.equal(parseFunction("transfer(address,uint256)").name, "transfer");
  assert.equal(parseFunction("function balanceOf(address) view returns (uint256)").stateMutability, "view");
  assert.equal(parseEvent("Transfer(address indexed from, address indexed to, uint256 value)").name, "Transfer");
});

test("abi: an event is not accepted as a function", () => {
  assert.throws(() => parseFunction("event Transfer(address,address,uint256)"));
});

test("abi: integers from JSON become bigints, recursively", () => {
  const fn = parseFunction("f(uint256 a, int8[] b, (uint64 x, address y) c)");
  const out = coerceArgs(fn.inputs, ["1000000000000000000", [-1, "2"], { x: 7, y: "0x00" }]);
  assert.deepEqual(out, [10n ** 18n, [-1n, 2n], { x: 7n, y: "0x00" }]);
});

// ---------- RPC client: retries, batching ----------
// A local JSON-RPC stand-in. `script` maps a method to a queue of responses: a number is an HTTP status,
// an object is a JSON-RPC error, anything else is a result. Each request pops the next entry.
async function fakeRpc(script) {
  const hits = [];
  const batchSizes = [];
  const reply = (req) => {
    const queue = script[req.method] ?? [];
    const next = queue.length > 1 ? queue.shift() : queue[0];
    if (next && typeof next === "object" && "code" in next) return { jsonrpc: "2.0", id: req.id, error: next };
    return { jsonrpc: "2.0", id: req.id, result: next ?? "0x1" };
  };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const parsed = JSON.parse(body);
      const reqs = Array.isArray(parsed) ? parsed : [parsed];
      if (Array.isArray(parsed)) batchSizes.push(parsed.length);
      for (const r of reqs) hits.push(r.method);
      // an HTTP-status entry fails the whole request
      const status = reqs.map((r) => script[r.method]?.[0]).find((s) => typeof s === "number");
      if (status) {
        for (const r of reqs) if (script[r.method].length > 1) script[r.method].shift();
        res.writeHead(status).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(Array.isArray(parsed) ? reqs.map(reply) : reply(parsed)));
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const rpc = new RpcClient({ ...ATVENO_TESTNET, rpcUrl: `http://127.0.0.1:${server.address().port}` });
  return { rpc, hits, batchSizes, close: () => server.close() };
}

test("rpc: a 503 on a read is retried, then succeeds", async () => {
  const f = await fakeRpc({ eth_blockNumber: [503, "0x2a"] });
  try {
    assert.equal(await f.rpc.head(), 42);
    assert.deepEqual(f.hits, ["eth_blockNumber", "eth_blockNumber"]);
  } finally {
    f.close();
  }
});

test("rpc: a broadcast is never retried", async () => {
  const f = await fakeRpc({ eth_sendRawTransaction: [503, "0xhash"] });
  try {
    await assert.rejects(f.rpc.call("eth_sendRawTransaction", ["0x00"]), (e) => e instanceof RpcError && e.transient);
    assert.deepEqual(f.hits, ["eth_sendRawTransaction"]);
  } finally {
    f.close();
  }
});

test("rpc: a JSON-RPC error is not retried and keeps its code", async () => {
  const f = await fakeRpc({ eth_getBlockByNumber: [{ code: -39001, message: "block not found" }] });
  try {
    await assert.rejects(f.rpc.call("eth_getBlockByNumber", ["safe", false]), (e) => e.code === -39001 && !e.transient);
    assert.equal(f.hits.length, 1);
  } finally {
    f.close();
  }
});

test("rpc: a 400 is not retried", async () => {
  const f = await fakeRpc({ eth_chainId: [400] });
  try {
    await assert.rejects(f.rpc.call("eth_chainId"), (e) => e.code === 400 && !e.transient);
    assert.equal(f.hits.length, 1);
  } finally {
    f.close();
  }
});

test("rpc: batches split at 20 and come back in request order, per-entry errors isolated", async () => {
  const f = await fakeRpc({ eth_getBalance: ["0x5"], web3_clientVersion: [{ code: -32601, message: "method not found" }] });
  try {
    const calls = Array.from({ length: 45 }, (_, i) => ({ method: i === 30 ? "web3_clientVersion" : "eth_getBalance" }));
    const out = await f.rpc.batch(calls);
    assert.deepEqual(f.batchSizes, [20, 20, 5]);
    assert.equal(out.length, 45);
    assert.ok(out[30] instanceof RpcError && out[30].code === -32601);
    assert.equal(out.filter((r) => r === "0x5").length, 44);
  } finally {
    f.close();
  }
});

test("rpc: unreachable endpoint is transient", async () => {
  const rpc = new RpcClient({ ...ATVENO_TESTNET, rpcUrl: "http://127.0.0.1:9" });
  // a broadcast, so the check doesn't sit through the read retry delays
  await assert.rejects(rpc.call("eth_sendRawTransaction", ["0x00"]), (e) => e.transient && /unreachable/.test(e.message));
});
