// The file a person keeps their records in (README.md "The file"): JSON a
// person can open, holding for each record the exact DRISL bytes of its
// signed header and of its body, base64. The bytes are what was signed and
// hashed, so a record read back from the file has the same CID and checks
// the same way. Reading a file only takes it apart; checking and keeping are
// the store's work (index.ts).

import {
  base64Decode,
  base64Encode,
  bodyMatches,
  Cid,
  DRISL,
  decode,
  decodeHeader,
  encode,
  type Header,
  recordCid,
  type ValueMap,
} from "@pol/zu";

export const FORMAT = "pol/records";
export const VERSION = 1;

/** One record as it goes into a file: its header, and its body when there is one to give. */
export interface Outgoing {
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

/** One record read from a file, its header decoded and its body checked against the CID the header names. */
export interface Incoming {
  readonly index: number;
  readonly cid: string;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

/** An entry of a file that is not a record this device could take, and why, for the person. */
export interface Unreadable {
  readonly index: number;
  readonly id: string;
  readonly why: string;
}

export class ArchiveError extends Error {
  override name = "ArchiveError";
}

/** Writes the file: oldest record first, so a record comes after the records its `prev` names. */
export function writeArchive(records: readonly Outgoing[], by: string, at: Date): string {
  const sorted = [...records].sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)));
  return JSON.stringify(
    {
      format: FORMAT,
      v: VERSION,
      by,
      at: at.toISOString(),
      records: sorted.map(({ header, body }) => ({
        cid: recordCid(header).toString(),
        header: base64Encode(encode(header)),
        ...(body === undefined || header.body === null ? {} : { body: base64Encode(encode(body)) }),
      })),
    },
    null,
    1,
  );
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Takes a file apart. Throws when the text is not such a file at all; an
 * entry that is not a record it can take is listed in `unreadable`, and the
 * rest are read.
 */
export function readArchive(text: string): { readonly records: Incoming[]; readonly unreadable: Unreadable[] } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ArchiveError("这不是 JSON。");
  }
  if (!isObject(data) || data.format !== FORMAT) throw new ArchiveError("这不是 pol 导出的记录文件。");
  if (data.v !== VERSION) throw new ArchiveError(`这个文件是第 ${String(data.v)} 版的格式，这里只认第 ${VERSION} 版。`);
  if (!Array.isArray(data.records)) throw new ArchiveError("其中没有记录");
  const records: Incoming[] = [];
  const unreadable: Unreadable[] = [];
  data.records.forEach((entry: unknown, index: number) => {
    const named = isObject(entry) && typeof entry.cid === "string" ? entry.cid : "";
    const read = readEntry(entry, named);
    if (typeof read === "string") unreadable.push({ index, id: named, why: read });
    else records.push({ index, ...read });
  });
  return { records, unreadable };
}

/** One entry of a file: the record, or why it is not one. */
function readEntry(entry: unknown, named: string): Omit<Incoming, "index"> | string {
  if (!isObject(entry) || typeof entry.header !== "string") return "这一项不是一条记录。";
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(entry.header);
  } catch {
    return "签名的字节不是 base64。";
  }
  const header = decodeHeader(bytes);
  if (typeof header === "string") return "不是一条记录的头。";
  const cid = Cid.of(DRISL, bytes).toString();
  // A record's CID is the hash of its header's canonical encoding: bytes that decode but are not that encoding are not the record.
  if (cid !== recordCid(header).toString()) return "头的编码不是规范的编码。";
  if (named !== "" && named !== cid) return "写着的指纹和内容对不上。";
  if (entry.body === undefined) return { cid, header, body: undefined };
  if (typeof entry.body !== "string" || header.body === null) return "这条记录没有正文，却带着正文。";
  let bodyBytes: Uint8Array;
  try {
    bodyBytes = base64Decode(entry.body);
  } catch {
    return "正文的字节不是 base64。";
  }
  if (!bodyMatches(header, bodyBytes)) return "正文和它的指纹对不上。";
  return { cid, header, body: decode(bodyBytes) as ValueMap };
}
