import { fillWords, type Words, type WordValues } from "@pol/contract/refusal";
import {
  base64Decode,
  bodyMatches,
  type CarBlock,
  CarError,
  Cid,
  DRISL,
  decode,
  decodeHeader,
  encode,
  fromUtf8,
  type Header,
  isValueMap,
  RAW,
  readCar,
  recordCid,
  toJson,
  utf8,
  type ValueMap,
  writeCarChunks,
} from "@pol/zu";
import { isPodAttachedSpace, type SealedSpacesBundle, spacesToValue, valueToSpaces } from "./crypto.ts";
import type { PodDiskBlocks, PodMirrorFile } from "./folder.ts";

const POD_MANIFEST_TYPE = "pol/vault";
const LEGACY_POD_MANIFEST_TYPE = "pol/pod";
const POD_MANIFEST_VERSION = 1;
const LEGACY_RECORDS_FORMAT = "pol/records";
const SEALED_TYPE = "me/box";

export interface PodRefusal {
  readonly id: string;
  readonly why: string;
  /** The sentence `why` fills in, when it has values: what the person reads, in their language. */
  readonly words?: Words;
}

export interface OutgoingRecord {
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

export interface OutgoingBlob {
  readonly cid: Cid;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface IncomingRecord {
  readonly cid: string;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

interface IncomingBlob {
  readonly cid: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface ParsedPodArchive {
  readonly format: "car" | "records-json" | "disk";
  readonly exporterDid: string;
  readonly records: readonly IncomingRecord[];
  readonly blobs: readonly IncomingBlob[];
  readonly spaces: SealedSpacesBundle | undefined;
  readonly extraSpaces?: readonly SealedSpacesBundle[];
  readonly refused: readonly PodRefusal[];
}

export class PodArchiveError extends Error {
  override name = "PodArchiveError";
  /** What the person reads: the sentence and the values for its placeholders. */
  readonly words: Words;
  constructor(s: string, values: WordValues = {}) {
    super(fillWords(s, values));
    this.words = { s, values };
  }
}

/** Cross-platform directory name for a DID (`did:zu:abc` -> `did_zu_abc`, compatible with Windows/macOS/Linux/iCloud). */
export function didDirName(did: string): string {
  const trimmed = did.trim();
  if (trimmed === "") return "device_local";
  return trimmed.replace(/[^a-zA-Z0-9._-]/g, "_");
}

function sortRecordsChronologically(records: readonly OutgoingRecord[]): OutgoingRecord[] {
  return [...records].sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || recordCid(a.header).compare(recordCid(b.header)));
}

/** Builds DASL CAR v1 byte chunks containing manifest, signed record headers, DRISL bodies, raw blobs, and sealed spaces. */
export function writePodCarChunks(input: {
  readonly by: string;
  readonly at: number;
  readonly records: readonly OutgoingRecord[];
  readonly blobs: readonly OutgoingBlob[];
  readonly spaces?: SealedSpacesBundle;
}): Uint8Array[] {
  const sorted = sortRecordsChronologically(input.records);
  const blocks = new Map<string, CarBlock>();
  const recordCids: Cid[] = [];

  for (const { header, body } of sorted) {
    const headerBytes = encode(header);
    const hCid = Cid.of(DRISL, headerBytes);
    recordCids.push(hCid);
    blocks.set(hCid.toString(), { cid: hCid, bytes: headerBytes });
    if (body !== undefined && header.body !== null) {
      const bodyBytes = encode(body);
      const bCid = Cid.of(DRISL, bodyBytes);
      if (bCid.equals(header.body)) {
        blocks.set(bCid.toString(), { cid: bCid, bytes: bodyBytes });
      }
    }
  }

  const blobEntries: { cid: Cid; mime: string; size: number }[] = [];
  for (const blob of input.blobs) {
    const key = blob.cid.toString();
    if (!blocks.has(key) && blob.cid.matches(blob.bytes)) {
      blocks.set(key, { cid: blob.cid, bytes: blob.bytes });
      blobEntries.push({ cid: blob.cid, mime: blob.mime, size: blob.bytes.length });
    }
  }

  const manifest: ValueMap = {
    $type: POD_MANIFEST_TYPE,
    v: POD_MANIFEST_VERSION,
    by: input.by,
    at: input.at,
    records: recordCids,
    blobs: blobEntries.map((b) => ({ cid: b.cid, mime: b.mime, size: b.size })),
    ...(input.spaces ? { spaces: spacesToValue(input.spaces) } : {}),
  };
  const manifestBytes = encode(manifest);
  const manifestCid = Cid.of(DRISL, manifestBytes);

  return writeCarChunks([manifestCid], [{ cid: manifestCid, bytes: manifestBytes }, ...blocks.values()]);
}

export function writePodCar(input: Parameters<typeof writePodCarChunks>[0]): Uint8Array {
  const sorted = sortRecordsChronologically(input.records);
  const chunks = writePodCarChunks({ ...input, records: sorted });
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

function looksLikeJson(bytes: Uint8Array): boolean {
  for (let i = 0; i < Math.min(bytes.length, 32); i++) {
    const b = bytes[i];
    if (b === undefined) return false;
    if (b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d) continue;
    return b === 0x7b;
  }
  return false;
}

function parseLegacyRecordsJson(bytes: Uint8Array): ParsedPodArchive {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new PodArchiveError("Not a valid .car or JSON archive.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PodArchiveError("Unrecognized archive format.");
  }
  const doc = parsed as Record<string, unknown>;
  if (doc.format !== LEGACY_RECORDS_FORMAT || doc.v !== 1 || !Array.isArray(doc.records)) {
    throw new PodArchiveError("Unsupported Vault archive or pol/records file.");
  }
  const records: IncomingRecord[] = [];
  const refused: PodRefusal[] = [];
  for (let idx = 0; idx < doc.records.length; idx++) {
    const raw = doc.records[idx];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      refused.push({ id: `#${idx}`, why: "Not a valid record." });
      continue;
    }
    const r = raw as Record<string, unknown>;
    const named = typeof r.cid === "string" ? r.cid : "";
    if (typeof r.header !== "string") {
      refused.push({ id: named || `#${idx}`, why: "Missing signed record header." });
      continue;
    }
    let headerBytes: Uint8Array;
    try {
      headerBytes = base64Decode(r.header);
    } catch {
      refused.push({ id: named || `#${idx}`, why: "Record header is not valid base64." });
      continue;
    }
    const header = decodeHeader(headerBytes);
    if (typeof header === "string") {
      refused.push({ id: named || `#${idx}`, why: "Invalid record header format." });
      continue;
    }
    const cid = recordCid(header).toString();
    if (!encode(header).every((b, i) => b === headerBytes[i]) || (named !== "" && named !== cid)) {
      refused.push({ id: named || cid, why: "Record digest does not match its content." });
      continue;
    }
    let body: ValueMap | undefined;
    if (r.body !== null && r.body !== undefined) {
      if (header.body === null) {
        refused.push({ id: cid, why: "A tombstone record must not include a body." });
        continue;
      }
      let bodyBytes: Uint8Array;
      try {
        if (typeof r.body !== "string") throw new Error("not base64");
        bodyBytes = base64Decode(r.body);
      } catch {
        refused.push({ id: cid, why: "Record body is not valid base64." });
        continue;
      }
      if (!bodyMatches(header, bodyBytes)) {
        refused.push({ id: cid, why: "Record body does not match the header digest." });
        continue;
      }
      const decoded = decode(bodyBytes);
      if (!isValueMap(decoded)) {
        refused.push({ id: cid, why: "Record body is not a valid map." });
        continue;
      }
      body = decoded;
    }
    records.push({ cid, header, body });
  }
  records.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.localeCompare(b.cid));
  return {
    format: "records-json",
    exporterDid: typeof doc.by === "string" ? doc.by : "",
    records,
    blobs: [],
    spaces: undefined,
    refused,
  };
}

/** Parses either a DASL `.car` v1 archive or a legacy `pol/records` JSON export. */
export function parsePodArchive(bytes: Uint8Array): ParsedPodArchive {
  if (bytes.length === 0) throw new PodArchiveError("Archive file is empty.");
  if (looksLikeJson(bytes)) return parseLegacyRecordsJson(bytes);

  let car: ReturnType<typeof readCar>;
  try {
    car = readCar(bytes);
  } catch (err) {
    if (err instanceof CarError) throw new PodArchiveError("CAR archive verification failed: {why}", { why: err.message });
    throw err;
  }

  const drislBlocks = new Map<string, Uint8Array>();
  const rawBlocks = new Map<string, Uint8Array>();
  for (const block of car.blocks) {
    const id = block.cid.toString();
    if (block.cid.codec === DRISL) drislBlocks.set(id, block.bytes);
    else if (block.cid.codec === RAW) rawBlocks.set(id, block.bytes);
  }

  let exporterDid = "";
  let manifestRecordCids: string[] | undefined;
  const blobMimes = new Map<string, string>();
  let spaces: SealedSpacesBundle | undefined;

  const rootId = car.roots[0]?.toString();
  const rootBytes = rootId ? drislBlocks.get(rootId) : undefined;
  if (rootBytes) {
    const rootVal = decode(rootBytes);
    if (isValueMap(rootVal) && (rootVal.$type === POD_MANIFEST_TYPE || rootVal.$type === LEGACY_POD_MANIFEST_TYPE)) {
      if (rootVal.v !== POD_MANIFEST_VERSION) {
        throw new PodArchiveError("Vault archive manifest version {v} is not supported.", { v: String(rootVal.v) });
      }
      if (typeof rootVal.by === "string") exporterDid = rootVal.by;
      if (Array.isArray(rootVal.records)) {
        manifestRecordCids = rootVal.records.filter((c): c is Cid => c instanceof Cid).map((c) => c.toString());
      }
      if (Array.isArray(rootVal.blobs)) {
        for (const item of rootVal.blobs) {
          if (isValueMap(item) && item.cid instanceof Cid && typeof item.mime === "string") {
            blobMimes.set(item.cid.toString(), item.mime);
          }
        }
      }
      spaces = valueToSpaces(rootVal.spaces);
    }
  }

  const candidateIds = manifestRecordCids ?? [...drislBlocks.keys()].filter((id) => id !== rootId);
  const records: IncomingRecord[] = [];
  const refused: PodRefusal[] = [];

  for (const id of candidateIds) {
    const hBytes = drislBlocks.get(id);
    if (!hBytes) {
      if (manifestRecordCids) refused.push({ id, why: "A record block referenced by the manifest is missing." });
      continue;
    }
    const header = decodeHeader(hBytes);
    if (typeof header === "string") {
      if (manifestRecordCids) refused.push({ id, why: "Invalid Zu record header." });
      continue;
    }
    if (recordCid(header).toString() !== id) {
      refused.push({ id, why: "Record header canonical encoding does not match its CID." });
      continue;
    }
    let body: ValueMap | undefined;
    if (header.body !== null) {
      const bBytes = drislBlocks.get(header.body.toString());
      if (bBytes !== undefined) {
        if (!bodyMatches(header, bBytes)) {
          refused.push({ id, why: "Record body does not match the header CID." });
          continue;
        }
        const decodedBody = decode(bBytes);
        if (!isValueMap(decodedBody)) {
          refused.push({ id, why: "Invalid record body structure." });
          continue;
        }
        body = decodedBody;
      }
    }
    records.push({ cid: id, header, body });
  }

  records.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.localeCompare(b.cid));

  const blobs: IncomingBlob[] = [];
  for (const [cid, data] of rawBlocks) {
    blobs.push({ cid, mime: blobMimes.get(cid) ?? "application/octet-stream", bytes: data });
  }

  return { format: "car", exporterDid, records, blobs, spaces, refused };
}

/** Parses incremental content-addressed blocks discovered in `<did_dir>/.zu/` on local disk. */
export function parseDiskBlocks(input: PodDiskBlocks): ParsedPodArchive {
  const records: IncomingRecord[] = [];
  const refused: PodRefusal[] = [];

  for (const hBytes of input.headers) {
    const header = decodeHeader(hBytes);
    if (typeof header === "string") {
      refused.push({ id: "disk-header", why: "Invalid Zu record header." });
      continue;
    }
    const cid = recordCid(header).toString();
    const canonical = encode(header);
    if (canonical.length !== hBytes.length || !canonical.every((b, idx) => b === hBytes[idx])) {
      refused.push({ id: cid, why: "Record header canonical encoding does not match its CID." });
      continue;
    }
    let body: ValueMap | undefined;
    if (header.body !== null) {
      const bBytes = input.bodies.get(header.body.toString());
      if (bBytes !== undefined) {
        if (!bodyMatches(header, bBytes)) {
          refused.push({ id: cid, why: "Record body does not match the header CID." });
          continue;
        }
        try {
          const decodedBody = decode(bBytes);
          if (!isValueMap(decodedBody)) {
            refused.push({ id: cid, why: "Invalid record body structure." });
            continue;
          }
          body = decodedBody;
        } catch {
          refused.push({ id: cid, why: "Invalid record body structure." });
          continue;
        }
      }
    }
    records.push({ cid, header, body });
  }

  records.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.localeCompare(b.cid));

  const extraSpaces: SealedSpacesBundle[] = [];
  for (const raw of input.localSeals) {
    try {
      const parsed = valueToSpaces(decode(raw));
      if (parsed && parsed.boxes.length > 0) extraSpaces.push(parsed);
    } catch {
      refused.push({ id: ".zu/local", why: "Local data bundle is corrupted." });
    }
  }

  return {
    format: "disk",
    exporterDid: input.exporterDid,
    records,
    blobs: input.blobs,
    spaces: extraSpaces[0],
    extraSpaces,
    refused,
  };
}

export function extForMime(mime: string): string {
  const clean = (mime.split(";")[0] ?? "").trim().toLowerCase();
  const map: Readonly<Record<string, string>> = {
    "image/png": "png",
    "image/jpeg": "jpg",
    "image/webp": "webp",
    "image/gif": "gif",
    "image/svg+xml": "svg",
    "audio/mpeg": "mp3",
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/flac": "flac",
    "audio/mp4": "m4a",
    "video/mp4": "mp4",
    "video/quicktime": "mov",
    "video/webm": "webm",
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "application/json": "json",
  };
  return map[clean] ?? "bin";
}

export function mimeForExt(ext: string): string {
  const clean = ext.replace(/^\./, "").toLowerCase();
  const map: Readonly<Record<string, string>> = {
    png: "image/png",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    webp: "image/webp",
    gif: "image/gif",
    svg: "image/svg+xml",
    mp3: "audio/mpeg",
    webm: "audio/webm",
    ogg: "audio/ogg",
    opus: "audio/ogg",
    wav: "audio/wav",
    flac: "audio/flac",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    pdf: "application/pdf",
    txt: "text/plain",
    md: "text/markdown",
    json: "application/json",
  };
  return map[clean] ?? "application/octet-stream";
}

function safeSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 96);
  return cleaned === "" || cleaned === "." || cleaned === ".." ? "item" : cleaned;
}

/** Human-readable JSON export so the person can read all records with plain tools even if Pol disappears. */
export function writeReadableBundle(input: {
  readonly by: string;
  readonly at: number;
  readonly records: readonly OutgoingRecord[];
  readonly sealedSlots: readonly { readonly name: string; readonly label: string; readonly values: readonly ValueMap[] }[];
  readonly blobs: readonly { readonly cid: string; readonly mime: string; readonly size: number }[];
}): string {
  const sorted = sortRecordsChronologically(input.records);
  return JSON.stringify(
    {
      format: "pol/vault-readable",
      v: 1,
      by: input.by,
      exportedAt: new Date(input.at).toISOString(),
      records: sorted.map(({ header, body }) => ({
        cid: recordCid(header).toString(),
        uri: `zu://${header.by}/${header.type}/${header.key}`,
        header: toJson(header),
        body: body === undefined ? null : toJson(body),
      })),
      privateSlots: input.sealedSlots.map((slot) => ({
        slot: slot.name,
        label: slot.label,
        versions: slot.values.map((v) => toJson(v)),
      })),
      files: input.blobs,
    },
    null,
    2,
  );
}

/**
 * Builds the canonical DID-rooted directory tree inside `<did_dir>/`:
 * - `did.json`: owner DID metadata
 * - `<class>/<kind>/<key>.json`: clean working-tree JSON of current public state
 * - `blobs/<cid>.<ext>`: content-addressed raw media files directly playable in OS file browsers
 * - `.zu/headers/<cid>.cbor`: immutable signed record headers
 * - `.zu/bodies/<cid>.cbor`: immutable canonical DRISL bodies (including `me/box`)
 * - `.zu/local/<space>.seal`: `self-key` encrypted Pod-attached local spaces (`personal`)
 */
export function buildMirrorFileTree(input: {
  readonly by: string;
  readonly at: number;
  readonly records: readonly OutgoingRecord[];
  readonly activeRecords: readonly OutgoingRecord[];
  readonly blobs: readonly OutgoingBlob[];
  readonly localSeals?: readonly { readonly space: string; readonly bundle: SealedSpacesBundle }[];
  readonly didDoc?: unknown;
}): PodMirrorFile[] {
  const files: PodMirrorFile[] = [
    {
      path: "did.json",
      bytes: utf8(
        JSON.stringify(
          {
            did: input.by,
            updatedAt: new Date(input.at).toISOString(),
            ...(input.didDoc !== undefined ? { document: input.didDoc } : {}),
          },
          null,
          2,
        ),
      ),
      immutable: false,
    },
  ];

  for (const { header, body } of input.activeRecords) {
    if (header.body === null || header.type === SEALED_TYPE || body === undefined) continue;
    const [cls = "misc", kind = "record"] = header.type.split("/");
    const path = `${safeSegment(cls)}/${safeSegment(kind)}/${safeSegment(header.key)}.json`;
    files.push({
      path,
      bytes: utf8(JSON.stringify(toJson(body), null, 2)),
      immutable: false,
    });
  }

  for (const blob of input.blobs) {
    const ext = extForMime(blob.mime);
    files.push({
      path: `blobs/${blob.cid.toString()}.${ext}`,
      bytes: blob.bytes,
      immutable: true,
    });
  }

  const seenHeaders = new Set<string>();
  const seenBodies = new Set<string>();
  for (const { header, body } of sortRecordsChronologically(input.records)) {
    const hBytes = encode(header);
    const hCid = Cid.of(DRISL, hBytes).toString();
    if (!seenHeaders.has(hCid)) {
      seenHeaders.add(hCid);
      files.push({
        path: `.zu/headers/${hCid}.cbor`,
        bytes: hBytes,
        immutable: true,
      });
    }
    if (body !== undefined && header.body !== null) {
      const bCid = header.body.toString();
      if (!seenBodies.has(bCid)) {
        const bBytes = encode(body);
        if (Cid.of(DRISL, bBytes).equals(header.body)) {
          seenBodies.add(bCid);
          files.push({
            path: `.zu/bodies/${bCid}.cbor`,
            bytes: bBytes,
            immutable: true,
          });
        }
      }
    }
  }

  if (input.localSeals) {
    for (const s of input.localSeals) {
      if (!isPodAttachedSpace(s.space)) continue;
      files.push({
        path: `.zu/local/${safeSegment(s.space)}.seal`,
        bytes: encode(spacesToValue(s.bundle)),
        immutable: false,
      });
    }
  }

  return files;
}
