import { decodePathsSnapshot, encodePathsSnapshot, type PathEntry, type Paths } from "@pol/contract/projection";
import { Cid, decode, encode } from "@pol/zu";
import { MAX_UNIT_SNAPSHOT_BYTES } from "./sqlite-views.ts";

const PATHS = 1;
const DEFLATED_RECORDS = 2;
const MAX_RECORD_BYTES = 4 * MAX_UNIT_SNAPSHOT_BYTES;

function isPathsState(state: unknown): state is Paths<unknown> {
  if (!(state instanceof Map)) return false;
  for (const val of state.values()) {
    if (val === null || typeof val !== "object") return false;
    const entry = val as Partial<PathEntry<unknown>>;
    return (
      typeof entry.cid === "string" &&
      entry.rawCid instanceof Cid &&
      typeof entry.by === "string" &&
      typeof entry.type === "string" &&
      typeof entry.key === "string"
    );
  }
  return true;
}

function foldedFromPaths(paths: Paths<unknown>): Map<string, Map<string, string>> {
  const folded = new Map<string, Map<string, string>>();
  for (const [path, entry] of paths) {
    const stood = `${entry.pending ? "p" : "s"}${entry.value !== undefined ? "b" : "n"}`;
    folded.set(path, new Map([[entry.cid, stood]]));
  }
  return folded;
}

function recordSlice(state: Paths<unknown>): boolean {
  for (const { value } of state.values()) {
    if (value === undefined) continue;
    if (!value || typeof value !== "object" || !("cid" in value) || !(value.cid instanceof Cid) || !("header" in value)) return false;
  }
  return true;
}

async function transform(bytes: Uint8Array, codec: CompressionStream | DecompressionStream, limit: number) {
  const reader = new Blob([bytes.slice()]).stream().pipeThrough(codec).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return;
    }
    parts.push(chunk.value);
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.byteLength;
  }
  return result;
}

export async function encodeUnitState(state: unknown): Promise<Uint8Array | "oversize" | undefined> {
  if (!isPathsState(state)) return undefined;
  const budget = recordSlice(state) ? MAX_RECORD_BYTES : MAX_UNIT_SNAPSHOT_BYTES;
  const raw = encodePathsSnapshot(state, budget);
  if (raw === undefined || raw === "oversize") return raw;
  if (raw.length <= MAX_UNIT_SNAPSHOT_BYTES) {
    const wrapped = encode([PATHS, raw]);
    if (wrapped.length <= MAX_UNIT_SNAPSHOT_BYTES) return wrapped;
  }
  if (budget === MAX_UNIT_SNAPSHOT_BYTES) return "oversize";
  try {
    const compressed = await transform(raw, new CompressionStream("deflate"), MAX_UNIT_SNAPSHOT_BYTES);
    if (!compressed) return "oversize";
    const wrapped = encode([DEFLATED_RECORDS, compressed]);
    return wrapped.length <= MAX_UNIT_SNAPSHOT_BYTES ? wrapped : "oversize";
  } catch {
    return "oversize";
  }
}

export async function decodeUnitState(payload: Uint8Array) {
  if (payload.length > MAX_UNIT_SNAPSHOT_BYTES) return;
  try {
    const envelope = decode(payload);
    if (!Array.isArray(envelope) || envelope.length !== 2 || !(envelope[1] instanceof Uint8Array)) return;
    const [format, data] = envelope;
    if (format !== PATHS && format !== DEFLATED_RECORDS) return;
    const compressed = format === DEFLATED_RECORDS;
    const raw = compressed ? await transform(data, new DecompressionStream("deflate"), MAX_RECORD_BYTES) : data;
    if (!raw) return;
    const state = decodePathsSnapshot(raw);
    if (!isPathsState(state) || (compressed && !recordSlice(state))) return;
    return { state, folded: foldedFromPaths(state), compressed };
  } catch {
    return;
  }
}
