/**
 * Hermetic CI check: the server must start, complete an MCP handshake, and advertise
 * a well-formed tool set without touching the chain.
 *
 * Guards what a typecheck cannot catch: a module silently failing to register (count drops),
 * wallet tools appearing without a key, and descriptions too thin for a model to pick the right tool.
 * The RPC URL points at a closed port so any accidental chain call at startup fails loudly.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const READ_TOOLS = 31;
const WALLET_TOOLS = ["wallet_address", "send_transaction"];
const MIN_DESCRIPTION = 25;
// Throwaway key generated for this check; never funded. Only proves the wallet tools register.
const DUMMY_KEY = "0x" + "11".repeat(32);

async function listTools(extraEnv) {
  const env = { ...process.env, ATVENO_RPC_URL: "http://127.0.0.1:9", ...extraEnv };
  if (!extraEnv.ATVENO_PRIVATE_KEY) delete env.ATVENO_PRIVATE_KEY;
  const transport = new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env, stderr: "ignore" });
  const client = new Client({ name: "ci", version: "0" });
  await client.connect(transport);
  const { tools } = await client.listTools();
  await transport.close();
  return tools;
}

const failures = [];

const read = await listTools({});
console.log(`${read.length} tools registered without a key`);
if (read.length !== READ_TOOLS) failures.push(`expected ${READ_TOOLS} read tools, got ${read.length}`);
const leaked = read.filter((t) => WALLET_TOOLS.includes(t.name));
if (leaked.length) failures.push(`wallet tools registered without a key: ${leaked.map((t) => t.name).join(", ")}`);

const weak = read.filter((t) => !t.description || t.description.length < MIN_DESCRIPTION);
if (weak.length) failures.push(`weak descriptions: ${weak.map((t) => t.name).join(", ")}`);

const names = read.map((t) => t.name);
const dupes = names.filter((n, i) => names.indexOf(n) !== i);
if (dupes.length) failures.push(`duplicate tool names: ${[...new Set(dupes)].join(", ")}`);

const withKey = await listTools({ ATVENO_PRIVATE_KEY: DUMMY_KEY });
console.log(`${withKey.length} tools registered with a key`);
const missing = WALLET_TOOLS.filter((n) => !withKey.some((t) => t.name === n));
if (withKey.length !== READ_TOOLS + WALLET_TOOLS.length || missing.length) {
  failures.push(`with a key: expected ${READ_TOOLS + WALLET_TOOLS.length} tools, got ${withKey.length}; missing ${missing.join(", ") || "none"}`);
}

// Hosts (and directories that list MCP servers) need all four hints as booleans to warn before a write.
const HINTS = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
const unhinted = withKey.filter((t) => HINTS.some((h) => typeof t.annotations?.[h] !== "boolean"));
if (unhinted.length) failures.push(`tools missing annotation hints: ${unhinted.map((t) => t.name).join(", ")}`);
const writes = withKey.filter((t) => !t.annotations?.readOnlyHint).map((t) => t.name).sort();
if (writes.join() !== "send_raw_transaction,send_transaction") failures.push(`unexpected write tools: ${writes.join(", ")}`);

if (failures.length) {
  for (const f of failures) console.error(`FAIL: ${f}`);
  process.exit(1);
}
console.log("OK");
