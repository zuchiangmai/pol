import type { SolaDrift, SolaEvent, SolaGroupRef, SolaHost, SolaRemote } from "./model.ts";

export type Publish = "everyone" | "member" | "manager";

export interface Group extends SolaGroupRef {
  readonly image: string;
  readonly publish: Publish;
  readonly approval: boolean;
  readonly count: number | null;
  readonly timezone: string;
  readonly venues: readonly { readonly id: string; readonly name: string }[];
  readonly tags?: readonly string[];
}

export interface MemberGroup extends Group {
  readonly role: string;
}

export type Peeked = SolaRemote | { readonly id: string; readonly gone: true };

export type PullState = "taken" | "ours" | "cancelled" | "skipped" | "open";

export interface PullContext {
  readonly taken: ReadonlyMap<string, SolaEvent>;
  readonly ours: (x: SolaRemote) => boolean;
  readonly skips: ReadonlySet<string>;
}

const placeKey = (place: string): string =>
  String(place || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const localTz = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};

export function dayOf(x: { readonly start: number; readonly tz: string }): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: x.tz || localTz(),
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(x.start);
  const byType = Object.fromEntries(parts.map((p) => [p.type, p.value])) as Record<string, string>;
  return `${byType.year}-${byType.month}-${byType.day}`;
}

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

export const shiftMonth = (key: string, n: number): string => {
  const [y = 0, m = 1] = key.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};

export function pullState(x: SolaRemote, { taken, ours, skips }: PullContext): PullState {
  if (taken.has(x.id)) return "taken";
  if (ours(x)) return "ours";
  if (x.cancelled) return "cancelled";
  return skips.has(x.id) ? "skipped" : "open";
}

export function seriesRest(x: SolaRemote, pool: readonly SolaRemote[], ctx: PullContext): SolaRemote[] {
  if (!x.series) return [];
  const out = new Map<string, SolaRemote>();
  for (const y of pool)
    if (y.series === x.series && y.id !== x.id && y.start > x.start && !out.has(y.id) && pullState(y, ctx) === "open") out.set(y.id, y);
  return [...out.values()].sort((a, b) => a.start - b.start);
}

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
  if (x.full) {
    const fallback = (e.src?.group || x.group.nickname || x.group.name || "Social Layer").trim();
    const raw = (x.hosts || []).map((h) => (h.name.trim() ? h : { ...h, name: fallback }));
    const nextHosts: SolaHost[] = raw.length > 0 ? raw : fallback ? [{ id: "", name: fallback, image: "", url: "" }] : [];
    if (JSON.stringify(nextHosts) !== JSON.stringify(e.srcHosts || [])) d.srcHosts = nextHosts;
  }
  return Object.keys(d).length ? d : null;
}
