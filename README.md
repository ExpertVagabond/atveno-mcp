# atveno-mcp

MCP server for the Atveno Testnet (chain 20261117, RPC `https://rpc-testnet.atveno.ai`, London EVM, PoW).
31 read-only tools, plus 2 wallet tools when a key is set. It also works around the RPC quirks that break standard tooling:

| Quirk | What the server does |
|---|---|
| Block JSON has no `difficulty` | Reads it with the DIFFICULTY opcode via `eth_call`, labelled `difficulty_source` |
| `safe` / `finalized` return -39001 | Maps them to head−12 / head−64 (our defaults; override with env) |
| `eth_getBlockReward` fails by number | Resolves the number to a hash first |
| `eth_getLogs` errors past the head and on wide ranges | Clamps to the head, splits into 1,000-block chunks, caps at 1,000 logs |
| Batches over 20 rejected | Splits batches into 20s |
| London EVM: PUSH0, TSTORE, MCOPY… fail with NotActivated | `check_bytecode_london`, plus warnings and refusals in build/send |
| Pending block has `hash: null` | Reads its difficulty at the `pending` tag |

Errors come back as `isError` with `{errorCategory, isRetryable, message, code?, hint?}`. Hints cover the faucet, nonce, gas, London and range-limit cases.
Reads retry transient failures (network, timeout, 5xx, 429) twice, at 1 s and then 3 s. Broadcasts are never retried; check `tx_status` instead.

## Tools

- **chain:** get_chain_info, get_block, get_block_by_hash, get_difficulty, get_block_reward, get_fees, get_fee_history, network_stats
- **account:** get_balance, get_nonce, get_code, get_storage_at, get_account_info
- **transactions:** get_transaction, get_transaction_receipt, tx_status, wait_for_transaction, get_transaction_by_sender_and_nonce, send_raw_transaction
- **contracts:** call, estimate_gas, get_logs, encode_function_data, decode_function_data, decode_event_log
- **build:** build_transaction, simulate_transaction
- **dev:** check_bytecode_london, rpc_capabilities, add_network_params, atveno_docs
- **wallet** (only with `ATVENO_PRIVATE_KEY`; refuses any chain but 20261117): wallet_address, send_transaction

## Use

```sh
git clone https://github.com/ExpertVagabond/atveno-mcp && cd atveno-mcp
npm install && npm run build
claude mcp add atveno -- node "$PWD/dist/index.js"
```

Environment variables:
- `ATVENO_RPC_URL`
- `ATVENO_SAFE_DEPTH` (default 12)
- `ATVENO_FINALIZED_DEPTH` (default 64)
- `ATVENO_PRIVATE_KEY`, which enables the wallet tools. Use a testnet key only.

## Test

`npm test` runs `test/battle.mjs`, which calls every tool over stdio against the live testnet. The checks cover:
- edge cases
- RPC error paths
- input validation
- 12 parallel calls
- env overrides
- a dead RPC

`--wallet`, with `ATVENO_PRIVATE_KEY` set, adds:
- three RPC-rejected txs (nonce too low, intrinsic gas, over the block gas limit)
- two 1-wei self-transfers
- a replacement sequence: a duplicate send (`already known`), a same-fee replacement (`replacement transaction underpriced`), then a replacement at 2× fees that gets mined
- a 10-byte London contract deploy, then a call to it

Results from 2026-12-12 are in `test/results/`:
- Read-only: 100/100 in 33 s.
- Wallet: 126/126.
  - Deploy tx `0x3fb36e97…0a6e7` at block 180771 created contract `0x1be31bbb677bfdf1f826bb86092497a699defcb6`.
  - Fee: 0.000061137440387296 ATV.
