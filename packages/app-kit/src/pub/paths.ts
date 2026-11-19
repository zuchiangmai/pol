// Which record a path refers to (specs/record.md), as a fold meets the
// records one at a time: a path's heads are the records at it that no other
// record at it follows; the path refers to the most recent head (greater
// `at`, then greater CID), unless that head is a removal. A record that comes
// after the record following it is noted and never becomes a head.
//
// "Follows" here is the records a record lists in `prev`, and theirs at the
// same path: a writer lists the record it replaces at its path. Zu also
// follows `prev` through records at other paths; a fold over one city's log
// does not hold those, so it does not.

import { compareCid, type LogRecord } from "./method.ts";

/** One record at a path, with what the method noted of it when it came. */
export interface Held<T> {
  readonly cid: string;
  /** The record's own `at` (Zu chooses between heads by it, not by any later notion of time). */
  readonly at: number;
  /** It removes what it follows. */
  readonly removal: boolean;
  readonly data: T;
}

export interface Path<T> {
  heads: Held<T>[];
  /** Every CID a record seen at the path lists. */
  readonly followed: Set<string>;
}

/** A path, as text: who signed, the type, the key. */
export const pathOf = (rec: Pick<LogRecord, "by" | "type" | "key">): string => `${rec.by}\u0000${rec.type}\u0000${rec.key}`;

export const newPath = <T>(): Path<T> => ({ heads: [], followed: new Set() });

export const clonePath = <T>(path: Path<T>): Path<T> => ({ heads: [...path.heads], followed: new Set(path.followed) });

/** Takes in one more record at the path, and gives the path back. */
export function addAt<T>(path: Path<T>, rec: LogRecord, data: T): Path<T> {
  for (const id of rec.prev) path.followed.add(id);
  path.heads = path.heads.filter((h) => !path.followed.has(h.cid));
  if (!path.followed.has(rec.cid) && !path.heads.some((h) => h.cid === rec.cid)) {
    path.heads.push({ cid: rec.cid, at: rec.at, removal: rec.body === null, data });
  }
  return path;
}

/** The record the path refers to now; undefined when it has none or its most recent head is a removal. */
export function refersTo<T>(path: Path<T> | undefined): Held<T> | undefined {
  let top: Held<T> | undefined;
  for (const h of path?.heads ?? []) if (!top || h.at > top.at || (h.at === top.at && compareCid(h.cid, top.cid) > 0)) top = h;
  return top && !top.removal ? top : undefined;
}
