# Changelog

All notable changes to this project are documented here.

Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versioning is [SemVer](https://semver.org/spec/v2.0.0.html).

## [0.1.2] — 2026-12-21

### Changed

- Atveno's RPC returns `difficulty`, `nonce` and `mixHash` on blocks since 2026-12-21 (checked back to block 151940), so ethers v6 and Foundry read it directly. `get_block` now passes the field through and only fills it with the DIFFICULTY opcode if a block lacks it. The README quirk table marks this fixed and records the measured `eth_getLogs` limits (span under 10,000 blocks, 20,000 results).
- The live battle test no longer requires `difficulty_source`, which is only set when the server fills the field in.

## [0.1.1] — 2026-12-17

### Added

- MCP tool annotations on all 33 tools. `send_transaction` and `send_raw_transaction` are marked destructive and not read-only, so hosts can ask before a broadcast. Every other tool is read-only. The five pure encode/decode/docs helpers are marked closed-world. The CI handshake test now fails if any tool is missing one of the four hints.
- Two-tier CI. The hermetic `ci.yml` gates every push: Node 20, 22 and 24, unit tests, and an MCP handshake. The `live.yml` canary runs against the testnet on demand, read-only, with no schedule.
- Hermetic unit tests (`test/unit.test.mjs`):
  - the error classifier, against verbatim testnet error strings
  - the London scan: PUSH data, CBOR metadata, EIP-170
  - ABI coercion
  - the RPC client's retry, no-retry-on-broadcast and batch-split rules, against a local HTTP server
- `test/ci-list-tools.mjs` checks that the server starts with no chain access and registers 31 tools without a key and 33 with one, with unique names and usable descriptions.
- LICENSE (MIT) and `.gitattributes`.

## [0.1.0] — 2026-12-12

First build: 31 read tools plus 2 wallet tools against the Atveno Testnet (chain 20261117).

### Verified against the live testnet, not assumed

- **Blocks carry no `difficulty` field.** The server reads it with the DIFFICULTY opcode through `eth_call` (`0x4460005260206000f3`). The pending block has `hash: null`, so its difficulty is read at the `pending` tag.
- **`safe` and `finalized` return -39001.** They map to head−12 and head−64; both depths can be overridden with env vars.
- **`eth_getBlockReward` works by hash only.** Calls by number are resolved to a hash first.
- **`eth_getLogs` rejects a `toBlock` past the head, and wide ranges.** The server clamps to the head, scans in 1,000-block chunks and caps results at 1,000 logs.
- **JSON-RPC batches over 20 are rejected.** The client splits them.
- **London EVM.** Post-London opcodes fail with `NotActivated`. `check_bytecode_london` finds them, and build/send warn or refuse.
- **Replacement pricing.** A 5% bump was refused and 2× was accepted. Error hints quote the RPC's exact strings: `already known`, `replacement transaction underpriced`, `nonce too low`, `intrinsic gas too low`, `exceeds block gas limit`, `block not found`.

### Infrastructure

- Structured errors: `{errorCategory, isRetryable, message, code?, hint?}`.
- Reads retry transient failures (network, timeout, 5xx, 429) after 1 s and then 3 s. Broadcasts are never retried.
- `test/battle.mjs` results: read-only 100/100; wallet 126/126, including a mined London deploy at block 180771.

[unreleased]: https://github.com/ExpertVagabond/atveno-mcp/compare/main...HEAD
[0.1.1]: https://github.com/ExpertVagabond/atveno-mcp/commits/main
[0.1.0]: https://github.com/ExpertVagabond/atveno-mcp/commits/main
