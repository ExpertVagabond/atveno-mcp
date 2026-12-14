// Atveno executes London. Opcodes from later forks fail at runtime with revm's `NotActivated`.
const POST_LONDON: Record<number, { name: string; fork: string }> = {
  0x5f: { name: "PUSH0", fork: "Shanghai" },
  0x5c: { name: "TLOAD", fork: "Cancun" },
  0x5d: { name: "TSTORE", fork: "Cancun" },
  0x5e: { name: "MCOPY", fork: "Cancun" },
  0x49: { name: "BLOBHASH", fork: "Cancun" },
  0x4a: { name: "BLOBBASEFEE", fork: "Cancun" },
};

export const EIP170_LIMIT = 24_576;

// solc appends CBOR metadata whose length is the last 2 bytes. It isn't code, so leave it out of the scan.
function stripMetadata(code: Uint8Array): { body: Uint8Array; metadataBytes: number } {
  if (code.length < 4) return { body: code, metadataBytes: 0 };
  const len = (code[code.length - 2] << 8) | code[code.length - 1];
  const start = code.length - 2 - len;
  // CBOR map header (a1..a5) at the metadata start is solc's layout
  if (len > 0 && start > 0 && code[start] >= 0xa1 && code[start] <= 0xa5) {
    return { body: code.subarray(0, start), metadataBytes: len + 2 };
  }
  return { body: code, metadataBytes: 0 };
}

export interface LondonReport {
  size_bytes: number;
  london_compatible: boolean;
  findings: { opcode: string; fork: string; count: number; first_offset: number }[];
  eip170: { limit: number; over_limit: boolean };
  metadata_bytes_skipped: number;
  fix?: string;
  note: string;
}

export function checkLondon(hex: string): LondonReport {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (clean.length % 2 || /[^0-9a-fA-F]/.test(clean)) throw new Error("bytecode must be hex");
  const code = Uint8Array.from(Buffer.from(clean, "hex"));
  const { body, metadataBytes } = stripMetadata(code);
  const hits = new Map<number, { count: number; first: number }>();
  for (let i = 0; i < body.length; i++) {
    const op = body[i];
    if (op >= 0x60 && op <= 0x7f) {
      i += op - 0x5f; // skip PUSH1..PUSH32 immediate data
      continue;
    }
    if (POST_LONDON[op]) {
      const h = hits.get(op);
      hits.set(op, h ? { count: h.count + 1, first: h.first } : { count: 1, first: i });
    }
  }
  const findings = [...hits.entries()].map(([op, h]) => ({
    opcode: POST_LONDON[op].name,
    fork: POST_LONDON[op].fork,
    count: h.count,
    first_offset: h.first,
  }));
  const over = code.length > EIP170_LIMIT;
  const fixes = [
    findings.length ? 'Recompile for London: Foundry `evm_version = "london"` in foundry.toml; Hardhat `evmVersion: "london"` in solidity.settings; solc `--evm-version london`.' : "",
    over ? "Runtime code is over 24,576 bytes (EIP-170): enable the optimizer, lower `runs`, or move code into libraries." : "",
  ].filter(Boolean);
  return {
    size_bytes: code.length,
    london_compatible: findings.length === 0,
    findings,
    eip170: { limit: EIP170_LIMIT, over_limit: over },
    metadata_bytes_skipped: metadataBytes,
    ...(fixes.length ? { fix: fixes.join(" ") } : {}),
    note: "Linear scan skipping PUSH data. Data sections such as constructor args or embedded constants can rarely look like opcodes; the size limit applies to runtime code, not initcode.",
  };
}
