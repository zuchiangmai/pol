// A record in the shape V0.2's views read (sibian-os src/lib/os.d.ts,
// OsRecord), made from a record as pol's apps read it. For an app's logic to
// hand a V0.2 view what it was written against; the app's own code reads
// items (record.ts).

/** What is read of an item (record.ts `Item`). Said again here: a contract imports nothing from the kernel, so that the views' side of the type check can read it. */
interface Read<T> {
  readonly cid: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly body: T;
  readonly pending: boolean;
}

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

export function osRecord<T>(type: string, item: Read<T>, links: readonly string[] = []): OsRecord<T> {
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
