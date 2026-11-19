// A record in the shape V0.2's views read (sibian-os src/lib/os.d.ts,
// OsRecord), made from a record as pol's apps read it. For an app's logic to
// hand a V0.2 view what it was written against; the app's own code reads
// items (record.ts).

import type { Item } from "../record.ts";

export interface OsRecord<T = unknown> {
  /** The record's CID as text (V0.2: its fingerprint). */
  readonly id: string;
  /** The type's name as the view knows it; an app may give V0.2's name for it. */
  readonly type: string;
  readonly by: string;
  /** V0.2: the key that signed it. pol's views are not told: empty. */
  readonly key: string;
  /** What the record points at (V0.2's links), as the app's logic names them. */
  readonly links: readonly string[];
  readonly body: T;
  /** When it was signed, in milliseconds. */
  readonly at: number;
  readonly deps: number;
  /** pol's own: the record's key at its path. */
  readonly path: string;
  /** pol's own: written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

export function osRecord<T>(type: string, item: Item<T>, links: readonly string[] = []): OsRecord<T> {
  return {
    id: item.cid,
    type,
    by: item.by,
    key: "",
    links,
    body: item.body,
    at: item.at,
    deps: links.length,
    path: item.key,
    pending: item.pending,
  };
}
