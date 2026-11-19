// What a method is (zumind 0148, 0149): a pure function folded over a city's
// public log, record by record in the city's order, into facts. Facts are a
// cache: they are not signed and not written to any log, and anyone holding
// the same records works out the same facts. The engine that runs the methods
// is @pol/pub; the methods themselves live here, so apps and the host share
// one copy. Nothing here reads a clock, the network, the device or chance.

/** One record of a city's log as a method reads it. */
export interface LogRecord {
  /**
   * The number the city gave it: its place in the city's order. Absent for a
   * record this device wrote that the city has not numbered yet (pending): such
   * records are applied after every numbered one.
   */
  readonly seq?: number;
  /** The record's CID as text. */
  readonly cid: string;
  readonly by: string;
  readonly to: string | undefined;
  readonly type: string;
  readonly key: string;
  /** Milliseconds since 1970, as its signer wrote it. */
  readonly at: number;
  /** When the city received it (milliseconds since 1970), when that is known. */
  readonly got?: number;
  /** The CIDs, as text, of the records it follows. */
  readonly prev: readonly string[];
  /**
   * The body: null when the record removes what it follows at its path (its
   * header names no body); undefined when the body is not held, or was
   * discarded because a removal follows the record.
   */
  readonly body: Readonly<Record<string, unknown>> | null | undefined;
}

/** A city's office (specs/city.md). */
export type Office = "coordinator" | "curator" | "inviter";

/**
 * The city at the point of the fold a record is at: what the governance
 * records before it have produced (specs/city.md "Rules", rule 1). A record is
 * judged by this, never by who holds an office now.
 */
export interface CityAt {
  /** The city's DID. */
  readonly did: string;
  resident(did: string): boolean;
  holds(did: string, office: Office): boolean;
}

/**
 * A method: the facts of some classes of a city's public data, worked out one
 * record at a time. `step` changes the state in place and must give the same
 * state for the same records in the same order, whoever runs it. Its read
 * functions (beside it, taking the state) give the facts.
 */
export interface Method<S> {
  readonly name: string;
  /** Bumped when the facts it works out change: facts of another version are worked out again from the log. */
  readonly version: number;
  /** The classes it reads ("ev" for ev/event, ev/join…); the engine hands it records of these only. */
  readonly classes: readonly string[];
  init(): S;
  step(state: S, rec: LogRecord, city: CityAt): void;
  /** A copy that later steps on either leave the other as it is (the engine applies pending records to a copy). */
  clone(state: S): S;
}

/** The class of a type: "ev" for "ev/event". */
export const classOf = (type: string): string => {
  const slash = type.indexOf("/");
  return slash < 0 ? type : type.slice(0, slash);
};

/** How long before the city received it a record's own time still counts: a weekend away from the network. */
export const GRACE_MS = 3 * 24 * 60 * 60 * 1000;
/** How far after the city received it a record's own time may be (a clock ahead): as the governance chain allows. */
export const AHEAD_MS = 60_000;

/**
 * When a record happened, for the facts: its `at`, unless the city's time of
 * receipt is known and `at` is more than GRACE_MS before it or more than
 * AHEAD_MS after it; then the time of receipt. A record sent late from where
 * there was no network keeps its time; one written back further, or ahead, does not.
 */
export function effectiveAt(rec: Pick<LogRecord, "at" | "got">): number {
  if (rec.got === undefined) return rec.at;
  return rec.at < rec.got - GRACE_MS || rec.at > rec.got + AHEAD_MS ? rec.got : rec.at;
}

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";

/**
 * Orders two CIDs written as text ("b" and lowercase base32) as their bytes
 * order, which is Zu's order (the city's log and query answers sort by it).
 * Comparing the text itself would not do: base32 puts "2"…"7" after "z".
 */
export function compareCid(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a.charCodeAt(i);
    const y = b.charCodeAt(i);
    if (x === y) continue;
    const vx = BASE32.indexOf(a.charAt(i));
    const vy = BASE32.indexOf(b.charAt(i));
    return (vx < 0 ? 32 + x : vx) - (vy < 0 ? 32 + y : vy);
  }
  return a.length - b.length;
}

/** Earlier first: by time, then by CID. The one order for ties everywhere in the facts. */
export function byTime(a: { readonly at: number; readonly cid: string }, b: { readonly at: number; readonly cid: string }): number {
  return a.at - b.at || compareCid(a.cid, b.cid);
}
