# atveno-mcp

[![CI](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/ci.yml)
[![Live testnet canary](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/live.yml/badge.svg)](https://github.com/ExpertVagabond/atveno-mcp/actions/workflows/live.yml)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

MCP server for the **Atveno Testnet**, a London-EVM proof-of-work chain.

**31 read-only tools**, plus 2 wallet tools when a testnet key is set. They cover blocks with real difficulty, fees, transactions, logs, contract calls, unsigned transaction builders, London bytecode checks and Atveno-aware error hints.

**Read-only by default.** Without `ATVENO_PRIVATE_KEY`, the wallet tools are not registered and nothing can be signed or sent. With a key set, the wallet refuses every chain except 20261117.

## Network

| Network | Chain ID | RPC | Currency |
| --- | --- | --- | --- |
| Atveno Testnet | `20261117` (`0x13528fd`) | `https://rpc-testnet.atveno.ai` | ATV, 18 decimals |

Faucet: https://faucet.atveno.ai/ (1 ATV per claim). There is no public explorer yet. The chain ID was confirmed with `eth_chainId` against the live RPC.

## RPC quirks this server handles

Standard tooling stumbles on several of these. Each one was measured on the live testnet:

| Quirk | What the server does |
|---|---|
| Block JSON has no `difficulty` | Reads it with the DIFFICULTY opcode via `eth_call` and labels it with `difficulty_source` |
| `safe` / `finalized` return -39001 | Maps them to head−12 / head−64 (our defaults; override with env) |
| `eth_getBlockReward` fails by number | Resolves the number to a hash first |
| `eth_getLogs` errors past the head and on wide ranges | Clamps to the head, splits into 1,000-block chunks, caps at 1,000 logs |
| Batches over 20 are rejected | Splits batches into groups of 20 |
| London EVM: PUSH0, TSTORE, MCOPY… fail with NotActivated | `check_bytecode_london`, plus warnings and refusals in build/send |
| Pending block has `hash: null` | Reads its difficulty at the `pending` tag |

The missing `difficulty` field is the one that matters most outside this server: ethers v6 and Foundry fail to parse Atveno blocks until the RPC adds it, while viem and web3.py work.

## Install

```sh
git clone https://github.com/ExpertVagabond/atveno-mcp && cd atveno-mcp
npm install && npm run build
claude mcp add atveno -- node "$PWD/dist/index.js"
```

Or in any MCP client config:

```json
{
  "mcpServers": {
    "atveno": {
      "command": "node",
      "args": ["/path/to/atveno-mcp/dist/index.js"]
    }
  }
}
```

| Variable | Default | Purpose |
| --- | --- | --- |
| `ATVENO_RPC_URL` | `https://rpc-testnet.atveno.ai` | Point at another node |
| `ATVENO_SAFE_DEPTH` | `12` | Blocks behind head that `safe` resolves to |
| `ATVENO_FINALIZED_DEPTH` | `64` | Blocks behind head that `finalized` resolves to |
| `ATVENO_PRIVATE_KEY` | unset | Enables `wallet_address` and `send_transaction`. Use a testnet key only. |

## Tools

- **chain:** get_chain_info, get_block, get_block_by_hash, get_difficulty, get_block_reward, get_fees, get_fee_history, network_stats
- **account:** get_balance, get_nonce, get_code, get_storage_at, get_account_info
- **transactions:** get_transaction, get_transaction_receipt, tx_status, wait_for_transaction, get_transaction_by_sender_and_nonce, send_raw_transaction
- **contracts:** call, estimate_gas, get_logs, encode_function_data, decode_function_data, decode_event_log
- **build:** build_transaction, simulate_transaction
- **dev:** check_bytecode_london, rpc_capabilities, add_network_params, atveno_docs
- **wallet** (only with `ATVENO_PRIVATE_KEY`): wallet_address, send_transaction

### Errors

Failures come back as `isError` with `{errorCategory, isRetryable, message, code?, hint?}`. Categories are `transient`, `validation`, `business` and `permission`; only `transient` is retryable.

The hints are matched against the error text the testnet actually returns. For example:

- `already known`: the first send worked, so the hint says to track it and not re-sign.
- `replacement transaction underpriced`: a 5% bump was refused in testing and 2× was accepted.
- `insufficient funds`: points to the faucet.

Reads retry transient failures (network, timeout, 5xx, 429) twice, after 1 s and then 3 s. Broadcasts are never retried, because an uncertain send is checked with `tx_status` rather than resent.

## Development

```sh
npm install
npm test           # build + hermetic unit tests + tool-list handshake
npm run test:live  # every tool against the live testnet, read-only
npm run quality    # typecheck + npm test
```

### CI split

There are two workflows, kept separate on purpose:

- **`ci.yml`** gates every push. It runs a typecheck, a build and a dist-shape check on Node 20, 22 and 24, then the unit tests and an MCP handshake.
  - The unit tests cover the error classifier against the real testnet error strings, the London scan, ABI coercion, and the RPC client's retry rules against a local HTTP server.
  - The handshake asserts 31 tools without a key, 33 with one, unique names and usable descriptions.
  - It is fully hermetic: no chain access.
- **`live.yml`** runs on demand (`gh workflow run live.yml`); there is no schedule, so it sends no recurring traffic to Atveno's RPC. It calls every read tool against the testnet, so a failure means *the testnet changed*, not the code. Examples: the RPC starts serving `difficulty`, `safe` starts resolving, a limit moves, or an error string changes and a hint stops matching. It runs without a key, so it sends nothing.

### Battle test

`test/battle.mjs` drives the built server over stdio. Read-only mode covers:

- every tool, plus edge cases
- RPC error paths
- input validation
- 12 parallel calls
- env overrides
- a dead RPC

`--wallet`, with `ATVENO_PRIVATE_KEY` set, adds:

- three RPC-rejected transactions: nonce too low, intrinsic gas, and over the block gas limit
- two 1-wei self-transfers
- a replacement sequence:
  - a duplicate send (`already known`)
  - a same-fee replacement (`replacement transaction underpriced`)
  - a 2× replacement that gets mined
- a 10-byte London contract deploy, then a call to it

## Status

v0.1.0. Private, not published to npm.

Last full runs, on 2026-12-12 (raw output in `test/results/`):

- **Read-only:** 100/100 in 33 s.
- **Wallet:** 126/126. Deploy tx `0x3fb36e97…0a6e7` at block 180771 created contract `0x1be31bbb677bfdf1f826bb86092497a699defcb6`, for a fee of 0.000061137440387296 ATV.
