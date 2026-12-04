import { fillWords, type Words, type WordValues } from "@pol/contract/refusal";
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
  /** What the person reads: the sentence and the values for its placeholders. */
  readonly words: Words;
  constructor(s: string, values: WordValues = {}) {
    super(fillWords(s, values));
    this.words = { s, values };
  }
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
    throw new ArchiveError("This is not valid JSON.");
  }
  if (!isObject(data) || data.format !== FORMAT) throw new ArchiveError("This is not a record file exported by pol.");
  if (data.v !== VERSION)
    throw new ArchiveError("This file uses format version {v}; only version {supported} is supported.", {
      v: String(data.v),
      supported: VERSION,
    });
  if (!Array.isArray(data.records)) throw new ArchiveError("It contains no records.");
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

function readEntry(entry: unknown, named: string): Omit<Incoming, "index"> | string {
  if (!isObject(entry) || typeof entry.header !== "string") return "This entry is not a record.";
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(entry.header);
  } catch {
    return "Signed header bytes are not valid base64.";
  }
  const header = decodeHeader(bytes);
  if (typeof header === "string") return "Invalid record header.";
  const cid = Cid.of(DRISL, bytes).toString();
  if (cid !== recordCid(header).toString()) return "Header encoding is not canonical.";
  if (named !== "" && named !== cid) return "Recorded digest does not match the content.";
  if (entry.body === undefined) return { cid, header, body: undefined };
  if (typeof entry.body !== "string" || header.body === null) return "This record declares no body, yet includes one.";
  let bodyBytes: Uint8Array;
  try {
    bodyBytes = base64Decode(entry.body);
  } catch {
    return "Body bytes are not valid base64.";
  }
  if (!bodyMatches(header, bodyBytes)) return "Body does not match its digest.";
  return { cid, header, body: decode(bodyBytes) as ValueMap };
}
