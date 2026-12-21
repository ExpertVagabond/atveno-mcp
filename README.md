<div align="center">

<img src="assets/banner.svg" alt="atveno-mcp" width="100%" />

**Give Claude, Cursor or any MCP client first-class access to the Atveno Testnet.**<br/>
Blocks with real PoW difficulty, fees, transactions, logs, contract calls and London-EVM checks,<br/>
with every Atveno RPC quirk handled for you.

[![CI](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/ci.yml)
[![Testnet check](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/live.yml/badge.svg)](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/live.yml)
[![npm](https://img.shields.io/npm/v/@purplesquirrel/atveno-mcp?logo=npm&color=cb3837)](https://www.npmjs.com/package/@purplesquirrel/atveno-mcp)
[![M8ven Score](https://m8ven.ai/badge/mcp/expertvagabond-atveno-mcp-svyqez?v=e52e0640df4fd560ea8a0a438c4ccd8e)](https://m8ven.ai/mcp/expertvagabond-atveno-mcp-svyqez?s=readme)
![Node](https://img.shields.io/badge/node-%E2%89%A520-339933?logo=node.js&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?logo=typescript&logoColor=white)
![MCP SDK](https://img.shields.io/badge/MCP_SDK-1.32-6f42c1)
![Chain](https://img.shields.io/badge/chain-20261117-5eead4)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Quickstart](#-quickstart) · [Try it](#-try-it) · [Tools](#-tools) · [Atveno vs Ethereum](#-how-atveno-differs-from-ethereum) · [Errors](#-errors) · [Development](#-development)

<img src="assets/demo.gif" alt="Claude Code answering a question about the live Atveno Testnet through atveno-mcp" width="100%" />

<sub>A real answer from the live testnet through Claude Code. The ~15 s wait for the answer is cut. Re-record with <code>vhs assets/demo.tape</code>.</sub>

</div>

---

## ✨ Why this exists

Atveno's RPC looks like Ethereum's but differs in ways that trip up standard tooling. `safe` and `finalized` error out. `eth_getLogs` rejects ranges past the head and spans of 10,000 blocks or more. Batches over 20 calls are rejected whole. Post-London opcodes fail at runtime. (Until 2026-12-21 blocks also had no `difficulty` field, which broke ethers v6 and Foundry. Atveno fixed that; the server still fills it in if it is ever missing.)

This server smooths all of that over, so an agent can just ask:

- **33 tools**: 31 read-only, plus 2 wallet tools that appear only when you set a testnet key
- **Every quirk handled**, measured on the live testnet rather than assumed ([details](#-how-atveno-differs-from-ethereum))
- **Errors an agent can act on**: a category, a retryable flag and a fix-it hint matched to Atveno's real error strings
- **Safe by default**: read-only without a key, broadcasts are never auto-retried, and the wallet refuses every chain but 20261117
- **Tested**: 28 offline unit tests on every push, plus a live run that passed 126/126 tools and scenarios, including a mined contract deploy

## 🚀 Quickstart

> **Requirements:** Node.js 20 or newer. Nothing to clone or build: `npx` fetches [`@purplesquirrel/atveno-mcp`](https://www.npmjs.com/package/@purplesquirrel/atveno-mcp) from npm.

<details open>
<summary><b>Claude Code</b></summary>

```bash
claude mcp add atveno -- npx -y @purplesquirrel/atveno-mcp
```

</details>

<details>
<summary><b>Claude Desktop</b></summary>

Add this to `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`):

```json
{
  "mcpServers": {
    "atveno": {
      "command": "npx",
      "args": ["-y", "@purplesquirrel/atveno-mcp"]
    }
  }
}
```

</details>

<details>
<summary><b>Cursor</b></summary>

Add this to `.cursor/mcp.json` in your project, or to `~/.cursor/mcp.json` for every project:

```json
{
  "mcpServers": {
    "atveno": {
      "command": "npx",
      "args": ["-y", "@purplesquirrel/atveno-mcp"]
    }
  }
}
```

</details>

<details>
<summary><b>Enable the wallet tools (optional)</b></summary>

```json
{
  "mcpServers": {
    "atveno": {
      "command": "npx",
      "args": ["-y", "@purplesquirrel/atveno-mcp"],
      "env": { "ATVENO_PRIVATE_KEY": "0x…" }
    }
  }
}
```

In Claude Code: `claude mcp add atveno -e ATVENO_PRIVATE_KEY=0x… -- npx -y @purplesquirrel/atveno-mcp`

> [!WARNING]
> Use a throwaway **testnet** key only. Get free ATV from the [faucet](https://faucet.atveno.ai/) (1 ATV per claim).

</details>

<details>
<summary><b>From source</b></summary>

```bash
git clone https://github.com/ExpertVagabond/atveno-mcp.git
cd atveno-mcp
npm install && npm run build
claude mcp add atveno -- node "$PWD/dist/index.js"
```

</details>

## 💬 Try it

Ask your agent things like:

- *"What's the current difficulty and block time on Atveno?"*
- *"Is this contract London-compatible? `0x…`"*
- *"Show me the logs for this contract over the last 5,000 blocks."*
- *"Did my transaction `0x…` make it in, and how many confirmations does it have?"*
- *"Give me a Foundry config for Atveno."*

Real responses from the live testnet:

```jsonc
// get_difficulty
{
  "block": 184449,
  "difficulty": "25812416267",
  "difficulty_hex": "0x6028a370b",
  "source": "DIFFICULTY opcode via eth_call"
}
```

```jsonc
// send_raw_transaction while the mempool already holds that nonce at the same fee
{
  "errorCategory": "validation",
  "isRetryable": false,
  "message": "replacement transaction underpriced",
  "code": -32000,
  "hint": "A tx with this nonce is pending. +5% was refused in testing; 2x maxFeePerGas and maxPriorityFeePerGas was accepted."
}
```

## 🧰 Tools

Parameters marked `?` are optional. Block parameters accept a number or a tag: `latest`, `pending`, `earliest`, `safe` or `finalized`.

#### Chain

| Tool | What it does | Key params |
| --- | --- | --- |
| `get_chain_info` | Network parameters plus live head, gas price, client and sync status. **Start here.** | |
| `get_block` | Block with its PoW difficulty (filled in if ever missing), plus a summary | `block?`, `full_transactions?` |
| `get_block_by_hash` | The same, by hash; useful for canonical-chain checks after reorgs | `hash` |
| `get_difficulty` | PoW difficulty at a block, read with the DIFFICULTY opcode | `block?` |
| `get_block_reward` | Miner and uncle rewards (`eth_getBlockReward`); a number is resolved to a hash for you | `block?` |
| `get_fees` | Base fee, tip and a suggested EIP-1559 `maxFeePerGas` | |
| `get_fee_history` | `eth_feeHistory` with reward percentiles and readable base fees | `block_count?`, `reward_percentiles?` |
| `network_stats` | Block-time distribution, miner share, gas use and uncles over N blocks | `blocks?` |

#### Accounts

| Tool | What it does | Key params |
| --- | --- | --- |
| `get_balance` | Balance in wei and ATV | `address`, `block?` |
| `get_nonce` | Mined and pending nonce; a gap means transactions are waiting | `address` |
| `get_code` | Deployed bytecode and its size against the EIP-170 limit | `address` |
| `get_storage_at` | Raw 32-byte storage slot | `address`, `slot` |
| `get_account_info` | Balance, nonce and code in one call (`eth_getAccountInfo`) | `address` |

#### Transactions

| Tool | What it does | Key params |
| --- | --- | --- |
| `get_transaction` | Transaction with value in ATV and fees in gwei | `hash` |
| `get_transaction_receipt` | Receipt with plain-language status, fee paid, contract address and logs | `hash` |
| `tx_status` | One-shot status (unknown, pending, mined or reorged) with confirmations and depth | `hash` |
| `wait_for_transaction` | Poll until mined with N confirmations, or time out | `hash`, `confirmations?`, `timeout_seconds?` |
| `get_transaction_by_sender_and_nonce` | Find the transaction an address sent at a nonce; useful after a replacement | `sender`, `nonce` |
| `send_raw_transaction` | Broadcast a signed transaction; refuses the wrong chain or type 3/4 locally first | `signed_tx` |

#### Contracts

| Tool | What it does | Key params |
| --- | --- | --- |
| `call` | `eth_call` that encodes and decodes from a signature and decodes reverts | `to`, `signature?`, `args?`, `data?` |
| `estimate_gas` | Gas estimate plus a padded limit (×1.2); omit `to` to estimate a deploy | `to?`, `data?`, `value?` |
| `get_logs` | `eth_getLogs` clamped to the head and split into 1,000-block chunks, with optional decoding | `address?`, `event?`, `from_block?`, `to_block?` |
| `encode_function_data` | ABI-encode calldata from a signature | `signature`, `args?` |
| `decode_function_data` | Decode calldata, or return just the selector | `data`, `signature?` |
| `decode_event_log` | Decode one log against an event signature | `event`, `topics`, `data` |

#### Build and simulate

| Tool | What it does | Key params |
| --- | --- | --- |
| `build_transaction` | Unsigned EIP-1559 transaction with pending nonce, safe fees and padded gas; omit `to` to deploy | `from`, `to?`, `value?`, `data?` |
| `simulate_transaction` | Dry run with `eth_call` and `eth_estimateGas`; returns gas used or the decoded revert | `from?`, `to?`, `data?` |

#### Developer

| Tool | What it does | Key params |
| --- | --- | --- |
| `check_bytecode_london` | Finds PUSH0, TLOAD/TSTORE, MCOPY and other post-London opcodes; checks EIP-170 | `bytecode?` or `address?` |
| `rpc_capabilities` | Probes which of 29 JSON-RPC methods the endpoint actually serves | |
| `add_network_params` | Ready-to-paste config for wallets, viem, Foundry and Hardhat | `rpc_url?` |
| `atveno_docs` | Curated links into docs.atveno.ai by topic | `topic?` |

#### Wallet (only with `ATVENO_PRIVATE_KEY`)

| Tool | What it does | Key params |
| --- | --- | --- |
| `wallet_address` | The server wallet's address and balance | |
| `send_transaction` | Build, sign and broadcast; refuses post-London initcode or an unaffordable transaction | `to?`, `value?`, `data?`, `signature?`, `args?` |

## 🔍 How Atveno differs from Ethereum

Each row was measured against the live testnet:

| Quirk | Effect on standard tooling | What this server does |
| --- | --- | --- |
| ~~Block JSON has no `difficulty`~~ fixed by Atveno 2026-12-21 | ethers v6 and Foundry failed to parse blocks | Fallback only: if a block lacks it, reads it with the `DIFFICULTY` opcode via `eth_call` and labels the source |
| `safe` / `finalized` return `-39001` | Finality-aware clients break | Maps them to head − 12 / head − 64 (configurable) |
| `eth_getBlockReward` fails by number | Reward lookups fail | Resolves the number to a hash first |
| `eth_getLogs` rejects ranges past the head, spans of 10,000+ blocks, or more than 20,000 results | Indexers and log scans error | Clamps to the head, chunks the range, caps results at 1,000 logs |
| JSON-RPC batches over 20 are rejected | Batching clients fail | Splits batches into groups of 20 |
| London EVM (no Shanghai or Cancun) | Code from solc 0.8.20+ hits `NotActivated` at runtime | `check_bytecode_london`, plus warnings and refusals before you deploy |
| The pending block has `hash: null` | Lookups by pending hash fail | Reads pending difficulty at the `pending` tag |

## 🚨 Errors

Every failure comes back as an MCP error (`isError: true`) with a JSON body an agent can act on:

```jsonc
{
  "errorCategory": "business",   // transient | validation | business | permission
  "isRetryable": false,          // true only for transient errors
  "message": "insufficient funds for gas * price + value: have 0 want 42000000000001",
  "code": -32003,
  "hint": "Balance must cover gas * maxFeePerGas + value. Testnet ATV: https://faucet.atveno.ai/ (1 ATV per claim)."
}
```

- **Reads** retry transient failures (network, timeout, 5xx, 429) twice, after 1 s and then 3 s.
- **Broadcasts are never retried.** An uncertain send is checked with `tx_status` instead, so nothing is double-sent.

## ⚙️ Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `ATVENO_RPC_URL` | `https://rpc-testnet.atveno.ai` | Point at another node |
| `ATVENO_SAFE_DEPTH` | `12` | Blocks behind the head that `safe` resolves to |
| `ATVENO_FINALIZED_DEPTH` | `64` | Blocks behind the head that `finalized` resolves to |
| `ATVENO_PRIVATE_KEY` | *unset* | Enables the wallet tools. **Testnet keys only.** |

#### Network

| | |
| --- | --- |
| Chain ID | `20261117` (`0x13528fd`) |
| RPC | `https://rpc-testnet.atveno.ai` |
| Currency | ATV, 18 decimals |
| EVM | London |
| Block gas limit | 30,000,000 |
| Faucet | https://faucet.atveno.ai/ |
| Docs | https://docs.atveno.ai/en |

## 🔒 Security

- With no `ATVENO_PRIVATE_KEY`, the server **cannot sign or send anything**: the wallet tools are not registered at all.
- With a key set, the wallet refuses every chain ID except `20261117` and checks the balance before signing.
- The key is read from the environment only. It is never logged or written to disk, and never returned by any tool.
- Broadcasts are never retried automatically.

## 🛠 Development

```bash
npm install
npm test            # build, then the offline unit tests and the tool-list handshake
npm run test:live   # every tool against the live testnet (read-only)
npm run quality     # typecheck + npm test
```

| Script | What it does |
| --- | --- |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm run dev` | Recompile on change |
| `npm run type-check` | `tsc --noEmit` |
| `npm test` | Offline: 28 unit tests plus an MCP handshake (31 tools without a key, 33 with one) |
| `npm run test:live` | `test/battle.mjs`: about 100 live checks. Add `--wallet` with a funded testnet key for 126 |

<details>
<summary><b>Project structure</b></summary>

```text
src/
├── index.ts          # MCP server, tool registration, error envelope
├── network.ts        # Atveno Testnet parameters and env overrides
├── rpc.ts            # JSON-RPC client: timeouts, retries, batch splitting
├── hints.ts          # Atveno error strings → category + fix-it hint
├── london.ts         # Post-London opcode and EIP-170 scanner
├── abi.ts            # Signature parsing and argument coercion
├── util.ts           # Shared schemas, block enrichment, difficulty
└── tools/
    ├── chain.ts      # blocks, difficulty, rewards, fees, stats
    ├── account.ts    # balances, nonces, code, storage
    ├── transaction.ts  # lookups, status, wait, raw broadcast
    ├── contract.ts   # call, estimate, logs, encode/decode
    ├── build.ts      # unsigned tx builder, simulation
    ├── dev.ts        # London check, RPC probe, network params, docs
    └── wallet.ts     # signing tools (only with a key)
test/
├── unit.test.mjs     # offline unit tests
├── ci-list-tools.mjs # offline MCP handshake
├── battle.mjs        # live end-to-end run
└── results/          # recorded live runs
```

</details>

### Continuous integration

| Workflow | When it runs | What it checks |
| --- | --- | --- |
| [`ci.yml`](.github/workflows/ci.yml) | Every push and PR | Typecheck, build and dist check on Node 20, 22 and 24, then the unit tests and the MCP handshake. **No chain access.** |
| [`live.yml`](.github/workflows/live.yml) | On demand | Every read tool against the live testnet. A failure means the testnet changed, not the code. Runs without a key, so it sends nothing. |

## 📊 Status

**v0.1.0**, published on npm as [`@purplesquirrel/atveno-mcp`](https://www.npmjs.com/package/@purplesquirrel/atveno-mcp). See the [CHANGELOG](CHANGELOG.md).

Last full live runs, on 2026-12-12 (raw output in [`test/results/`](test/results)):

| Run | Result |
| --- | --- |
| Read-only | ✅ 100/100 |
| Wallet | ✅ 126/126, including a mined London deploy at block 180771 ([`0x1be31bbb…defcb6`](test/results/wallet-2026-12-12.json)) |

## 📄 License

[MIT](LICENSE)
