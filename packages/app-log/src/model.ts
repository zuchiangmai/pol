// What 日志's two sides share (packages/ui/README.md): the object layer
// (index.ts, book.ts) reads every record this device holds and provides this
// model as the service `model.log`; the interface plugin (client/) draws it
// at /settings/log. Types only; neither side imports the other's code.
//
// 日志 reads every record the store holds, checks them again, and writes and
// reads the file a person keeps them in (README.md "文件").

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 日志's model, provided by the plugin itself (it is a row of pol's own tree, with its real ctx). */
    "model.log": LogModel;
  }
}

/** One record this device holds, as the list shows it. */
export interface LogRecord {
  /** Its CID, in its string form: the record's fingerprint. */
  readonly id: string;
  readonly type: string;
  readonly key: string;
  /** The DID that signed it. */
  readonly by: string;
  /** The DID it is addressed to, if any. */
  readonly to: string | undefined;
  /** When it was signed, in milliseconds. */
  readonly at: number;
  /** The CIDs of the records at its path that it follows (V0.2: deps). */
  readonly prev: readonly string[];
  /** A removal: a header with no body. */
  readonly removal: boolean;
  /** Written on this device and not kept by the city's host yet. */
  readonly pending: boolean;
  /** The host's word for not keeping it; undefined when the host did not refuse it. */
  readonly refused: string | undefined;
}

/** What the person on this device has, counted. */
export interface LogStats {
  readonly authors: number;
  /** Signed by the person on this device. */
  readonly mine: number;
  readonly pending: number;
  readonly refused: number;
}

/** The app on this device that signs a kind of record. */
export interface LogSigner {
  /** Its title, as its listing or its plugin gives it. */
  readonly title: string;
  /** The short name its title is said in in the person's language (@pol/ui/words appTitle); absent for a resident's app, whose title is as they wrote it. */
  readonly name?: string;
}

/** The records as the plugin last read them from this device. A part that did not change keeps its reference. */
export interface LogBook {
  /** Every record this device holds, oldest first; refused ones included. */
  readonly records: readonly LogRecord[];
  /** The same records, by CID. */
  readonly byId: ReadonlyMap<string, LogRecord>;
  readonly stats: LogStats;
  /** For each type held that an app here signs, that app: the list names a kind no word covers by it. */
  readonly signers: Readonly<Record<string, LogSigner>>;
}

/** A record that did not pass, and why, in a word a person can read. */
export interface LogFailure {
  readonly id: string;
  readonly type: string;
  readonly why: string;
}

/** What checking every record again found. */
export interface LogCheck {
  /** How many were checked to the end. */
  readonly passed: number;
  readonly failed: readonly LogFailure[];
  /** Not checked to the end: the signer's keys could not be read now (no network, say). */
  readonly unchecked: number;
}

/** A record in a file that was not kept, and why. `id` is empty when the entry does not read as a record at all. */
export interface LogRefusal {
  readonly index: number;
  readonly id: string;
  readonly why: string;
}

/** What reading a file found. */
export interface LogImport {
  /** New on this device, checked and kept. */
  readonly kept: number;
  /** Here already. */
  readonly held: number;
  readonly refused: readonly LogRefusal[];
}

/** Which records go into a file: all this device holds, or only those the person signed. */
export type LogExportKind = "all" | "mine";

export interface LogModel {
  /** The records, read only while someone looks at them (a subscription), and again when they change meanwhile. */
  readonly sources: { readonly book: Source<LogBook> };
  /** The record as data a person can read: its header and its body in the JSON form of the data model; undefined when it is not held. */
  json(id: string): Promise<unknown>;
  /** Checks every record again, as a record from elsewhere is checked: signature, the signer's key, `prev`, and the body against its CID. */
  check(): Promise<LogCheck>;
  /** The file a person keeps: the signed bytes and the bodies (README.md "文件"). */
  exportText(kind: LogExportKind): Promise<string>;
  /** Reads such a file: every record is checked before it is kept. Rejects when the text is not such a file. */
  importText(text: string): Promise<LogImport>;
  /** Hands records to a device nearby (V0.2's 当面发送). Waits for a transport: it rejects, saying so. */
  give(): Promise<void>;
  /** Takes records from a device nearby (V0.2's 当面接收). Waits for a transport: it rejects, saying so. */
  take(): Promise<void>;
}
