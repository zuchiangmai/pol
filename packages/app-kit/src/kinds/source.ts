// Where an event taken in from another platform came from (kinds/events.ts
// EventSource), compared: so a reader can tell two records of the same
// Social Layer event apart from two events.

/** The parts of an event's `src` that name the event: the platform, its id there, and its group's id there. */
export interface SourceName {
  readonly from?: string;
  readonly id?: string;
  readonly gid?: string;
}

/**
 * Whether two sources name the same event on the same platform: `from` and `id` are strings, neither empty, and
 * equal exactly; and where both say which group (`gid`), the groups are the same. A platform numbers its events by
 * itself (Social Layer's event ids are its own, across groups), and V0.2 took events in by hand before it wrote a
 * group's id into the source: such a record names the same event as the city's own, which always has the `gid`.
 * The city's automatic intake (packages/host sola-intake.ts) writes Social Layer's event id as `src.id` and the
 * group's id as `src.gid`, both as strings.
 */
export function sameSource(a: SourceName | undefined, b: SourceName | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const text = (x: unknown): x is string => typeof x === "string" && x !== "";
  if (!text(a.from) || !text(a.id) || !text(b.from) || !text(b.id)) return false;
  if (a.from !== b.from || a.id !== b.id) return false;
  return !text(a.gid) || !text(b.gid) || a.gid === b.gid;
}
