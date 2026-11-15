// Blob references (specs/data-model.md, "`blob` Type") and giving a file to a
// host (specs/blob.md, "Uploading").
//
// A blob reference has one fixed shape so that a host can find it in any body
// without knowing the record's type (specs/blob.md, "Keeping and Discarding").

import { Cid, RAW } from "./cid.ts";
import type { Value, ValueMap } from "./drisl.ts";

export interface BlobRef extends ValueMap {
  $type: "blob";
  /** The CID of the bytes, with the raw codec. */
  ref: Cid;
  /** The media type, as the writer of the record states it; never empty. */
  mime: string;
  /** The length of the bytes. A bigint only beyond 2^53. */
  size: number | bigint;
}

const FIELDS = new Set(["$type", "ref", "mime", "size"]);

function isMap(v: Value | undefined): v is ValueMap {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !(v instanceof Cid);
}

/**
 * Why `value` is not a blob reference, or undefined when it is one.
 *
 * Unknown `$` fields are ignored, as data-model.md asks of every implementation.
 * Any other extra field breaks the "fixed shape", so the map is not a blob
 * reference; this is the stricter reading of a shape the spec lists but does not
 * close, chosen so that a host keeps files only for what is surely a reference.
 */
export function blobRefProblem(value: Value): string | undefined {
  if (!isMap(value)) return "not a map";
  if (value.$type !== "blob") return "$type is not blob";
  if (!(value.ref instanceof Cid)) return "ref is not a link";
  if (value.ref.codec !== RAW) return "ref is not a CID with the raw codec";
  if (typeof value.mime !== "string" || value.mime === "") return "mime is not a string that is not empty";
  const size = value.size;
  const integer = typeof size === "bigint" || (typeof size === "number" && Number.isSafeInteger(size));
  if (!integer || size < 0) return "size is not a non-negative integer";
  for (const key of Object.keys(value)) {
    if (!FIELDS.has(key) && !key.startsWith("$")) return `field ${JSON.stringify(key)} is not part of a blob reference`;
  }
  return undefined;
}

export function isBlobRef(value: Value): value is BlobRef {
  return blobRefProblem(value) === undefined;
}

/**
 * Every blob reference in a body, at any depth, in the order they appear.
 *
 * A map whose `$type` is `blob` but whose shape is wrong is not a reference:
 * it gives a host no reason to keep a file, and the record is not refused for
 * it (specs/record.md checks a body only against its CID). Such a map is still
 * searched like any other map. The fields of a reference are not searched.
 */
export function findBlobRefs(body: Value): BlobRef[] {
  const found: BlobRef[] = [];
  const visit = (value: Value): void => {
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
    } else if (isMap(value)) {
      if (isBlobRef(value)) found.push(value);
      else for (const item of Object.values(value)) visit(item);
    }
  };
  visit(body);
  return found;
}

/** The blob reference for a file. `mime` is `application/octet-stream` when not known. */
export function blobRef(bytes: Uint8Array, mime = "application/octet-stream"): BlobRef {
  const ref: BlobRef = { $type: "blob", ref: Cid.of(RAW, bytes), mime, size: bytes.length };
  const problem = blobRefProblem(ref);
  if (problem) throw new Error(`not a blob reference: ${problem}`);
  return ref;
}

/** A host refused an upload: 400 the bytes are not the CID, 403 no record it holds refers to them, 413 too large. */
export class BlobUploadError extends Error {
  override name = "BlobUploadError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface UploadOptions {
  /** Defaults to the global fetch. */
  fetch?: typeof fetch;
}

/**
 * Gives a file to a host: PUT /.well-known/zu-blob/<cid> (specs/blob.md,
 * "Uploading"). Deliver the record that refers to the file first; until the
 * host holds it, the host answers 403. `host` is the origin, such as
 * `https://pol.4seas.example`. Returns the CID of the bytes.
 */
export async function uploadBlob(host: string | URL, bytes: Uint8Array, options: UploadOptions = {}): Promise<Cid> {
  const cid = Cid.of(RAW, bytes);
  const url = new URL(`/.well-known/zu-blob/${cid}`, host);
  // A Response body takes bytes on a plain ArrayBuffer; copy only when they are not.
  const body = bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : bytes.slice();
  const res = await (options.fetch ?? fetch)(url, {
    method: "PUT",
    headers: { "content-type": "application/octet-stream" },
    body,
  });
  if (!res.ok) {
    const text = (await res.text()).trim();
    throw new BlobUploadError(res.status, `${url}: ${res.status}${text ? ` ${text}` : ""}`);
  }
  await res.body?.cancel();
  return cid;
}
