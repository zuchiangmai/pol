// Pod archive builder and reader: DASL CAR v1 (primary portable format, zumind 0043),
// legacy `pol/records` JSON reader compatibility, human-readable JSON export, and
// browsable directory tree builder for live local folder sync.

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
import { type SealedSpacesBundle, spacesToValue, valueToSpaces } from "./crypto.ts";
import type { PodMirrorFile, PodRefusal } from "./model.ts";

export const POD_MANIFEST_TYPE = "pol/pod";
export const POD_MANIFEST_VERSION = 1;
const LEGACY_RECORDS_FORMAT = "pol/records";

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

export interface IncomingBlob {
  readonly cid: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface ParsedPodArchive {
  readonly format: "car" | "records-json";
  readonly exporterDid: string;
  readonly records: readonly IncomingRecord[];
  readonly blobs: readonly IncomingBlob[];
  readonly spaces: SealedSpacesBundle | undefined;
  readonly refused: readonly PodRefusal[];
}

export class PodArchiveError extends Error {
  override name = "PodArchiveError";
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
    return b === 0x7b; // '{'
  }
  return false;
}

function parseLegacyRecordsJson(bytes: Uint8Array): ParsedPodArchive {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fromUtf8(bytes));
  } catch {
    throw new PodArchiveError("这不是有效的 .car 或 JSON 归档文件。");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new PodArchiveError("归档文件格式无法识别。");
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== LEGACY_RECORDS_FORMAT || obj.v !== 1 || !Array.isArray(obj.records)) {
    throw new PodArchiveError("这不是受支持的 Pod 归档或 pol/records 文件。");
  }
  const records: IncomingRecord[] = [];
  const refused: PodRefusal[] = [];
  for (const [idx, entry] of obj.records.entries()) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      refused.push({ id: `#${idx}`, why: "不是一条记录。" });
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const named = typeof rec.cid === "string" ? rec.cid : "";
    if (typeof rec.header !== "string") {
      refused.push({ id: named || `#${idx}`, why: "缺少签名记录头。" });
      continue;
    }
    let headerBytes: Uint8Array;
    try {
      headerBytes = base64Decode(rec.header);
    } catch {
      refused.push({ id: named || `#${idx}`, why: "记录头不是有效的 base64。" });
      continue;
    }
    const header = decodeHeader(headerBytes);
    if (typeof header === "string") {
      refused.push({ id: named || `#${idx}`, why: "记录头格式不合法。" });
      continue;
    }
    const cid = Cid.of(DRISL, headerBytes).toString();
    if (cid !== recordCid(header).toString() || (named !== "" && named !== cid)) {
      refused.push({ id: named || cid, why: "记录指纹与内容不符。" });
      continue;
    }
    let body: ValueMap | undefined;
    if (rec.body !== undefined) {
      if (typeof rec.body !== "string" || header.body === null) {
        refused.push({ id: cid, why: "删除记录不应携带正文。" });
        continue;
      }
      let bodyBytes: Uint8Array;
      try {
        bodyBytes = base64Decode(rec.body);
      } catch {
        refused.push({ id: cid, why: "正文不是有效的 base64。" });
        continue;
      }
      if (!bodyMatches(header, bodyBytes)) {
        refused.push({ id: cid, why: "正文与记录头指纹不匹配。" });
        continue;
      }
      const decodedBody = decode(bodyBytes);
      if (!isValueMap(decodedBody)) {
        refused.push({ id: cid, why: "正文不是有效的映射结构。" });
        continue;
      }
      body = decodedBody;
    }
    records.push({ cid, header, body });
  }
  return {
    format: "records-json",
    exporterDid: typeof obj.by === "string" ? obj.by : "",
    records,
    blobs: [],
    spaces: undefined,
    refused,
  };
}

/** Reads either a DASL `.car` archive (with or without `pol/pod` manifest) or a legacy `pol/records` JSON file. */
export function parsePodArchive(bytes: Uint8Array): ParsedPodArchive {
  if (bytes.length === 0) throw new PodArchiveError("归档文件为空。");
  if (looksLikeJson(bytes)) return parseLegacyRecordsJson(bytes);

  let car: ReturnType<typeof readCar>;
  try {
    car = readCar(bytes);
  } catch (err) {
    if (err instanceof CarError) {
      throw new PodArchiveError(`CAR 归档校验未通过：${err.message}`);
    }
    throw err;
  }

  const drislBlocks = new Map<string, Uint8Array>();
  const rawBlocks = new Map<string, Uint8Array>();
  for (const block of car.blocks) {
    if (block.cid.codec === DRISL) drislBlocks.set(block.cid.toString(), block.bytes);
    else if (block.cid.codec === RAW) rawBlocks.set(block.cid.toString(), block.bytes);
  }

  let exporterDid = "";
  let manifestRecordCids: string[] | undefined;
  const blobMimes = new Map<string, string>();
  let spaces: SealedSpacesBundle | undefined;

  const rootId = car.roots[0]?.toString();
  const rootBytes = rootId ? drislBlocks.get(rootId) : undefined;
  if (rootBytes) {
    const rootVal = decode(rootBytes);
    if (isValueMap(rootVal) && rootVal.$type === POD_MANIFEST_TYPE) {
      if (rootVal.v !== POD_MANIFEST_VERSION) {
        throw new PodArchiveError(`不支持第 ${String(rootVal.v)} 版 Pod 归档清单。`);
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
      if (manifestRecordCids) refused.push({ id, why: "清单引用的记录块缺失。" });
      continue;
    }
    const header = decodeHeader(hBytes);
    if (typeof header === "string") {
      if (manifestRecordCids) refused.push({ id, why: "不是合法的 Zu 记录头。" });
      continue;
    }
    if (recordCid(header).toString() !== id) {
      refused.push({ id, why: "记录头的规范编码与 CID 不一致。" });
      continue;
    }
    let body: ValueMap | undefined;
    if (header.body !== null) {
      const bBytes = drislBlocks.get(header.body.toString());
      if (bBytes !== undefined) {
        if (!bodyMatches(header, bBytes)) {
          refused.push({ id, why: "正文与记录头 CID 不一致。" });
          continue;
        }
        const decodedBody = decode(bBytes);
        if (!isValueMap(decodedBody)) {
          refused.push({ id, why: "正文结构无效。" });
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

function extForMime(mime: string): string {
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
    "audio/mp4": "m4a",
    "video/mp4": "mp4",
    "application/pdf": "pdf",
    "text/plain": "txt",
    "text/markdown": "md",
    "application/json": "json",
  };
  return map[clean] ?? "bin";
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
      format: "pol/pod-readable",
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

/** Builds a complete local directory mirror (`pod.car` + readable `records/` + `files/`) for live folder sync. */
export function buildMirrorFileTree(input: {
  readonly by: string;
  readonly at: number;
  readonly carBytes: Uint8Array;
  readonly readableJson: string;
  readonly activeRecords: readonly OutgoingRecord[];
  readonly blobs: readonly OutgoingBlob[];
}): PodMirrorFile[] {
  const files: PodMirrorFile[] = [
    { path: "pod.car", bytes: input.carBytes },
    { path: "pod-readable.json", bytes: utf8(input.readableJson) },
  ];
  for (const { header, body } of input.activeRecords) {
    if (header.body === null) continue;
    const [cls = "misc", kind = "record"] = header.type.split("/");
    const path = `records/${safeSegment(cls)}/${safeSegment(kind)}/${safeSegment(header.key)}.json`;
    const doc = JSON.stringify(
      {
        cid: recordCid(header).toString(),
        uri: `zu://${header.by}/${header.type}/${header.key}`,
        at: new Date(Number(header.at)).toISOString(),
        header: toJson(header),
        body: body === undefined ? null : toJson(body),
      },
      null,
      2,
    );
    files.push({ path, bytes: utf8(doc) });
  }
  for (const blob of input.blobs) {
    const ext = extForMime(blob.mime);
    files.push({ path: `files/${blob.cid.toString()}.${ext}`, bytes: blob.bytes });
  }
  return files;
}
