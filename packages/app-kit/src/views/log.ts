// What 日志 hands to its view (ctx.slots.show("log", log)). The view came
// with pol and is V0.2's (packages/ui/src/views/log/); this is what it reads
// and does. 日志 is a plugin that came with pol (packages/app-log): it reads
// every record this device holds, checks them again, and writes and reads the
// file a person keeps them in. Every reader answers at once, from what the
// plugin has already read; `watch` says when the answers changed.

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
  /**
   * For an entry the city keeps from V0.2 in its author's place (a reading, v02-ev/event, kinds/v02.ts): the type of
   * the record it stands for (ev/event, tape/part…), which its author's device signs again once they upgrade.
   * Undefined otherwise.
   */
  readonly stands?: string;
}

/** What the person on this device has, counted. */
export interface LogStats {
  readonly authors: number;
  /** Signed by the person on this device. */
  readonly mine: number;
  readonly pending: number;
  readonly refused: number;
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

/** Where the list is when the view leaves; it outlives the view, so coming back finds it as it was (V0.2's kept). */
export interface LogKept {
  type: string;
  limit: number;
  list: number;
  frame: number;
}

/** The app on this device that signs a kind of record. */
export interface LogSigner {
  /** Its title, as its listing or its plugin gives it. */
  readonly title: string;
  /** The short name its title is said in in the person's language (@pol/ui/words appTitle); absent for a resident's app, whose title is as they wrote it. */
  readonly name?: string;
}

export interface LogApi {
  /** The DID of the person on this device; empty when none is unlocked. */
  me(): string;
  readonly kept: LogKept;
  /** Every record this device holds, oldest first; refused ones included. */
  list(): readonly LogRecord[];
  get(id: string): LogRecord | undefined;
  /** The record as data a person can read: its header and its body in the JSON form of the data model. */
  json(id: string): unknown;
  stats(): LogStats;
  /** The app on this device that signs records of `type`, for the list to name a kind no word covers; undefined when none does. */
  signer(type: string): LogSigner | undefined;
  /** Checks every record again, as a record from elsewhere is checked: signature, the signer's key, `prev`, and the body against its CID. */
  check(): Promise<LogCheck>;
  /** The file a person keeps: the signed bytes and the bodies (packages/app-log README). */
  exportText(kind: LogExportKind): Promise<string>;
  /** Reads such a file: every record is checked before it is kept. Throws when the text is not such a file. */
  importText(text: string): Promise<LogImport>;
  /** Hands records to a device nearby (V0.2's 当面发送). Waits for a transport: it throws, saying so. */
  give(): Promise<void>;
  /** Takes records from a device nearby (V0.2's 当面接收). Waits for a transport: it throws, saying so. */
  take(): Promise<void>;
  /** Calls `changed` when the answers above changed; what it returns stops it. */
  watch(changed: () => void): () => void;
}
