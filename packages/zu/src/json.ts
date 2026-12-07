import { base64Decode, base64Encode } from "./base.ts";
import { Cid } from "./cid.ts";
import type { Value, ValueMap } from "./drisl.ts";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * Converts a data-model value to JSON. Integers beyond 2^53 cannot be written as JSON numbers here,
 * and a map with a `$link` or `$bytes` key has no JSON form because those keys mark a link or bytes.
 */
export function toJson(value: Value): Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") throw new Error("integer beyond 2^53 has no exact JSON number in JavaScript");
  if (value instanceof Uint8Array) return { $bytes: base64Encode(value) };
  if (Cid.isCid(value)) return { $link: Cid.fromBytes(value.bytes).toString() };
  if (Array.isArray(value)) return value.map(toJson);
  if (Object.hasOwn(value, "$link") || Object.hasOwn(value, "$bytes")) {
    throw new Error("a map with a $link or $bytes key has no JSON form");
  }
  const out: { [key: string]: Json } = {};
  for (const [k, v] of Object.entries(value)) {
    Object.defineProperty(out, k, { value: toJson(v), enumerable: true, writable: true, configurable: true });
  }
  return out;
}

/** Reads the JSON form. `$link` and `$bytes` objects must have that single key. */
export function fromJson(json: unknown): Value {
  if (json === null || typeof json === "boolean" || typeof json === "string") return json;
  if (typeof json === "number") {
    if (!Number.isSafeInteger(json)) throw new Error(`not an integer: ${json}; floats are not allowed in Zu`);
    return json;
  }
  if (Array.isArray(json)) return json.map(fromJson);
  if (typeof json !== "object") throw new Error(`not JSON: ${typeof json}`);
  const obj = json as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.includes("$link")) {
    if (keys.length !== 1 || typeof obj.$link !== "string") throw new Error("a $link object has one string field");
    return Cid.parse(obj.$link);
  }
  if (keys.includes("$bytes")) {
    if (keys.length !== 1 || typeof obj.$bytes !== "string") throw new Error("a $bytes object has one string field");
    return base64Decode(obj.$bytes);
  }
  const out: ValueMap = {};
  for (const k of keys) {
    Object.defineProperty(out, k, { value: fromJson(obj[k]), enumerable: true, writable: true, configurable: true });
  }
  return out;
}
