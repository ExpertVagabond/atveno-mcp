#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { resolveNetwork } from "./network.js";
import { RpcClient } from "./rpc.js";
import { classify } from "./hints.js";
import type { Register } from "./util.js";
import { registerChainTools } from "./tools/chain.js";
import { registerAccountTools } from "./tools/account.js";
import { registerTransactionTools } from "./tools/transaction.js";
import { registerContractTools } from "./tools/contract.js";
import { registerBuildTools } from "./tools/build.js";
import { registerDevTools } from "./tools/dev.js";
import { registerWalletTools } from "./tools/wallet.js";

const net = resolveNetwork();
const rpc = new RpcClient(net);
const server = new McpServer({ name: "atveno-mcp", version: "0.1.2" });

const json = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x), 2);

// Every tool reads, except the two that broadcast. Hosts use these hints to confirm before a write.
const WRITES = new Set(["send_transaction", "send_raw_transaction"]);
// Pure local helpers: no RPC call.
const OFFLINE = new Set(["encode_function_data", "decode_function_data", "decode_event_log", "add_network_params", "atveno_docs"]);
const annotationsFor = (name: string): ToolAnnotations => ({
  readOnlyHint: !WRITES.has(name),
  // A broadcast spends ATV and cannot be undone.
  destructiveHint: WRITES.has(name),
  // Re-sending the same signed tx is a no-op; send_transaction signs a fresh nonce each call.
  idempotentHint: name !== "send_transaction",
  openWorldHint: !OFFLINE.has(name),
});

let toolCount = 0;
const register: Register = (name, description, shape, handler) => {
  toolCount++;
  server.tool(name, description, shape, annotationsFor(name), async (args: unknown) => {
    try {
      return { content: [{ type: "text" as const, text: json(await handler(args)) }] };
    } catch (e) {
      return { isError: true, content: [{ type: "text" as const, text: json(classify(e)) }] };
    }
  });
};

registerChainTools(register, rpc);
registerAccountTools(register, rpc);
registerTransactionTools(register, rpc);
registerContractTools(register, rpc);
registerBuildTools(register, rpc);
registerDevTools(register, rpc);

const key = process.env.ATVENO_PRIVATE_KEY;
if (key) registerWalletTools(register, rpc, key);

await server.connect(new StdioServerTransport());
console.error(`atveno-mcp: ${toolCount} tools, ${net.name} (${net.chainId}) via ${net.rpcUrl}${key ? ", wallet enabled" : ""}`);
