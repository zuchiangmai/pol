import { base64urlEncode, Cid } from "@pol/zu";

const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/** Converts DRISL values (`Uint8Array`, `Cid`, `bigint`) into JSON-safe values. */
export function normalizeForJson(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "bigint") {
    return value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT ? Number(value) : value.toString();
  }
  if (value instanceof Uint8Array) {
    return base64urlEncode(value);
  }
  if (ArrayBuffer.isView(value)) {
    return base64urlEncode(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
  }
  if (Cid.isCid(value)) {
    return value.toString();
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => normalizeForJson(item));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = normalizeForJson(v);
      }
    }
    return out;
  }
  return String(value);
}

/** Serializes any command value as JSON after DRISL normalization. */
export function stringifyJson(value: unknown, space?: number): string {
  const normalized = normalizeForJson(value);
  return JSON.stringify(normalized === undefined ? null : normalized, undefined, space);
}
