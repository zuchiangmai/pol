// What Social Layer's parts work out from what they were given, the same
// way V0.2's lib/sola.js did: where a followed group's event stands for the
// city, the rest of its series, a month's days on the calendar, and what
// changed on Social Layer for an event taken in. Also the shapes of what
// Social Layer's public interface answers (remote.ts reads it).

import type { SolaDrift, SolaEvent, SolaGroupRef, SolaHost, SolaRemote } from "../../model.ts";
import { placeKey, wall } from "./ev.ts";

/** Who may post events in a group on Social Layer (can_publish_event). */
export type Publish = "everyone" | "member" | "manager";

/** A group as Social Layer's public interface describes it: its names, who may post, its venues. */
export interface Group extends SolaGroupRef {
  readonly image: string;
  readonly publish: Publish;
  readonly approval: boolean;
  /** How many events it has; null where it does not say. */
  readonly count: number | null;
  readonly timezone: string;
  readonly venues: readonly { readonly id: string; readonly name: string }[];
}

/** A group an account is in, and the account's role there (owner, manager, member). */
export interface MemberGroup extends Group {
  readonly role: string;
}

/** An event read on its own: what it is now, or that it is gone from Social Layer. */
export type Peeked = SolaRemote | { readonly id: string; readonly gone: true };

/** How a followed group's event stands for the city: taken in, sent by the city, cancelled there, skipped, or open. */
export type PullState = "taken" | "ours" | "cancelled" | "skipped" | "open";

/** What a followed group's event is matched against: the events taken in (by Social Layer id), the city's own, the skipped. */
export interface PullContext {
  readonly taken: ReadonlyMap<string, SolaEvent>;
  readonly ours: (x: SolaRemote) => boolean;
  readonly skips: ReadonlySet<string>;
}

/** The day an event on Social Layer falls on, in its own zone (YYYY-MM-DD). */
export const dayOf = (x: { readonly start: number; readonly tz: string }): string => wall(x.start, x.tz).key;

/** A month's cells (`key` is YYYY-MM) from the weekday `ws`, whole weeks; `out` marks the days of the months around it. `from`, `to`: the days to read, one more on each side. */
export function monthCells(
  key: string,
  ws = 1,
): {
  readonly cells: readonly { readonly key: string; readonly d: number; readonly out: boolean }[];
  readonly from: string;
  readonly to: string;
} {
  const [y = 0, m = 1] = key.split("-").map(Number);
  const two = (n: number): string => String(n).padStart(2, "0");
  const at = (ms: number): string => {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}`;
  };
  const DAY = 86_400_000;
  const first = Date.UTC(y, m - 1, 1);
  const lead = (new Date(first).getUTCDay() - ws + 7) % 7;
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const weeks = Math.ceil((lead + days) / 7);
  const start = first - lead * DAY;
  const cells = Array.from({ length: weeks * 7 }, (_, i) => {
    const k = at(start + i * DAY);
    return { key: k, d: Number(k.slice(8)), out: k.slice(0, 7) !== key };
  });
  return { cells, from: at(start - DAY), to: at(start + weeks * 7 * DAY) };
}

/** The month `n` months from `key` (YYYY-MM). */
export const shiftMonth = (key: string, n: number): string => {
  const [y = 0, m = 1] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

/** How a followed group's event stands for the city. */
export function pullState(x: SolaRemote, { taken, ours, skips }: PullContext): PullState {
  if (taken.has(x.id)) return "taken";
  if (ours(x)) return "ours";
  if (x.cancelled) return "cancelled";
  return skips.has(x.id) ? "skipped" : "open";
}

/** The events of `x`'s series after it that are still open; `pool` may hold one event more than once. */
export function seriesRest(x: SolaRemote, pool: readonly SolaRemote[], ctx: PullContext): SolaRemote[] {
  if (!x.series) return [];
  const out = new Map<string, SolaRemote>();
  for (const y of pool)
    if (y.series === x.series && y.id !== x.id && y.start > x.start && !out.has(y.id) && pullState(y, ctx) === "open") out.set(y.id, y);
  return [...out.values()].sort((a, b) => a.start - b.start);
}

/**
 * What changed on Social Layer for an event taken in, to follow: `{ cancelled: true }` when it was cancelled there,
 * `restore` when it was cancelled after Social Layer and is on again there; null when nothing did. The hosts are
 * compared only for an event read whole (a list does not carry co-hosts).
 */
export function drift(e: SolaEvent, x: Peeked | null | undefined): SolaDrift | null {
  if (!x) return null;
  if ("gone" in x || x.cancelled) return e.state === "cancelled" ? null : { cancelled: true };
  if (e.state === "cancelled" && e.stateFrom !== "Social Layer") return null;
  const d: { -readonly [K in keyof SolaDrift]: SolaDrift[K] } = e.state === "cancelled" ? { restore: true } : {};
  if (x.title && x.title !== e.title) d.title = x.title;
  if (x.start !== e.start) d.start = x.start;
  if ((x.end ?? null) !== (e.end ?? null)) d.end = x.end;
  if (placeKey(x.place) !== placeKey(e.place)) d.place = x.place;
  if (x.tz && x.tz !== e.tz) d.tz = x.tz;
  if (x.plan !== undefined && (x.plan ?? null) !== (e.plan ?? null)) d.plan = x.plan ?? null;
  if (x.image !== undefined && (x.image || "") !== (e.image || "")) d.image = x.image || "";
  if (x.full && JSON.stringify(x.hosts || []) !== JSON.stringify(e.srcHosts || [])) d.srcHosts = (x.hosts || []) as SolaHost[];
  return Object.keys(d).length ? d : null;
}
