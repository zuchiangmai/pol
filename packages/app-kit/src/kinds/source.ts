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
 * Whether two sources name the same event of the same group on the same platform: `from`, `id` and `gid` are all
 * strings, none empty, and equal exactly. The city's automatic intake (packages/host sola-intake.ts) writes Social
 * Layer's event id as `src.id` and the group's id as `src.gid`, both as strings.
 */
export function sameSource(a: SourceName | undefined, b: SourceName | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const named = (x: SourceName): boolean =>
    typeof x.from === "string" && x.from !== "" && typeof x.id === "string" && x.id !== "" && typeof x.gid === "string" && x.gid !== "";
  return named(a) && named(b) && a.from === b.from && a.id === b.id && a.gid === b.gid;
}
