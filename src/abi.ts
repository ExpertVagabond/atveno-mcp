import { type AbiEvent, type AbiFunction, type AbiParameter, parseAbiItem } from "viem";

// Accepts a human-readable signature ("function balanceOf(address) view returns (uint256)", "transfer(address,uint256)")
// or a JSON ABI fragment.
export function parseFunction(sig: string): AbiFunction {
  const s = sig.trim();
  if (s.startsWith("{")) return JSON.parse(s) as AbiFunction;
  const item = parseAbiItem(s.startsWith("function ") ? s : `function ${s}`);
  if (item.type !== "function") throw new Error(`not a function signature: ${sig}`);
  return item as AbiFunction;
}

export function parseEvent(sig: string): AbiEvent {
  const s = sig.trim();
  if (s.startsWith("{")) return JSON.parse(s) as AbiEvent;
  const item = parseAbiItem(s.startsWith("event ") ? s : `event ${s}`);
  if (item.type !== "event") throw new Error(`not an event signature: ${sig}`);
  return item as AbiEvent;
}

// JSON can't carry bigints, so integer args arrive as strings or numbers. Convert them per the ABI type.
export function coerceArgs(params: readonly AbiParameter[], args: unknown[]): unknown[] {
  return params.map((p, i) => coerce(p, args[i]));
}

function coerce(p: AbiParameter, v: unknown): unknown {
  const arr = p.type.match(/^(.*)\[\d*\]$/);
  if (arr) {
    if (!Array.isArray(v)) throw new Error(`${p.name || p.type}: expected an array`);
    return v.map((x) => coerce({ ...p, type: arr[1] } as AbiParameter, x));
  }
  if (p.type === "tuple" && "components" in p) {
    const comps = p.components;
    if (Array.isArray(v)) return coerceArgs(comps, v);
    const obj = v as Record<string, unknown>;
    return Object.fromEntries(comps.map((c) => [c.name, coerce(c, obj?.[c.name!])]));
  }
  if (/^u?int\d*$/.test(p.type) && (typeof v === "string" || typeof v === "number")) return BigInt(v);
  return v;
}
