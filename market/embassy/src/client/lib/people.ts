// 大使馆's tables, each worked out from the city the model hands the page:
// the residents (who, since when, how they came in), the lineage (who brought
// in whom), the way in (joins waiting, invitations open, newcomers), and the
// offices given (what each inviter and curator did). Pure functions; the
// words are the components'.

import type { EmbassyCity, EmbassyRecord } from "../../model.ts";
import { isSteward, linkLive } from "./polis.ts";

export const DAY = 864e5;
/** A newcomer: someone who came in within this many days. */
export const SETTLE = 30;

/** How a person came in: the city had them before its records say (found); by an invitation (link, `by` opened it); after a join, admitted by `by`. */
export interface Via {
  readonly kind: "found" | "link" | "join";
  readonly by: string;
}

/** One resident: their office, since when they live here and how they came in. */
export interface Resident {
  readonly id: string;
  readonly role: "coord" | "";
  readonly curator: boolean;
  readonly inviter: boolean;
  readonly at: number;
  readonly via: Via;
  readonly admit: EmbassyRecord | null;
}

/** Each person's first admission (one may be admitted more than once). */
function firstAdmits(c: EmbassyCity): Map<string, EmbassyRecord> {
  const first = new Map<string, EmbassyRecord>();
  for (const a of c.admits) {
    const who = a.links[2] ?? "";
    const had = first.get(who);
    if (!had || a.at < had.at) first.set(who, a);
  }
  return first;
}

export function viaOf(c: EmbassyCity, a: EmbassyRecord | undefined): Via {
  if (!a) return { kind: "found", by: "" };
  const inv = c.invites.find((i) => i.key === a.by);
  if (inv) return { kind: "link", by: inv.by };
  return { kind: "join", by: a.by };
}

export function residents(c: EmbassyCity): Resident[] {
  const first = firstAdmits(c);
  return [...c.members].map((id) => {
    const a = first.get(id);
    return {
      id,
      role: isSteward(c, id) ? "coord" : "",
      curator: c.curators.has(id),
      inviter: c.inviters.has(id),
      at: a ? a.at : c.at,
      via: viaOf(c, a),
      admit: a ?? null,
    };
  });
}

/** Who brought in whom: each resident under the one who let them in (newest first); the city's first are on top. */
export interface Lineage {
  readonly up: ReadonlyMap<string, string>;
  readonly kids: ReadonlyMap<string, readonly Resident[]>;
}

export function lineage(c: EmbassyCity): Lineage {
  const up = new Map<string, string>();
  const kids = new Map<string, Resident[]>();
  for (const p of residents(c)) {
    const by = p.via.by;
    if (p.via.kind === "found" || !by || by === p.id) continue;
    up.set(p.id, by);
    kids.set(by, [...(kids.get(by) ?? []), p]);
  }
  for (const xs of kids.values()) xs.sort((a, b) => b.at - a.at);
  return { up, kids };
}

/** How many came in under a person, all the way down (each once). */
export function branchSize(tree: Lineage, who: string): number {
  const seen = new Set([who]);
  const todo = [who];
  while (todo.length) {
    for (const p of tree.kids.get(todo.pop() as string) ?? []) {
      if (seen.has(p.id)) continue;
      seen.add(p.id);
      todo.push(p.id);
    }
  }
  return seen.size - 1;
}

/** The way up to the city's first: [the top, …, the one just above]. */
export function ancestors(tree: Lineage, who: string): string[] {
  const out: string[] = [];
  const seen = new Set([who]);
  for (let x = tree.up.get(who); x && !seen.has(x); x = tree.up.get(x)) {
    seen.add(x);
    out.unshift(x);
  }
  return out;
}

/** A resident's facts, as a sheet that names them shows them: also how many days here and how many came in under them. */
export interface Person extends Resident {
  readonly days: number;
  readonly brought: number;
}

export function peopleOf(c: EmbassyCity, now = Date.now()): Map<string, Person> {
  const tree = lineage(c);
  return new Map(
    residents(c).map((p) => [p.id, { ...p, days: Math.max(0, Math.floor((now - p.at) / DAY)), brought: branchSize(tree, p.id) }]),
  );
}
export const personOf = (c: EmbassyCity, who: string, now = Date.now()): Person | null => peopleOf(c, now).get(who) ?? null;

/** The way in: joins waiting (oldest first), invitations open (newest first), newcomers of the last SETTLE days (newest first). */
export function pipeline(c: EmbassyCity, now = Date.now()) {
  const review = c.pending
    .map((j) => ({ kind: "join" as const, source: "join", id: j.id, who: j.by, at: j.at, j }))
    .sort((a, b) => a.at - b.at);
  const claim = c.invites
    .filter((i) => linkLive(i))
    .map((inv) => ({ kind: "link" as const, source: "link", id: inv.id, at: inv.at, inv }))
    .sort((a, b) => b.at - a.at);
  const settle = residents(c)
    .filter((p) => p.via.kind !== "found" && now - p.at < SETTLE * DAY)
    .sort((a, b) => b.at - a.at)
    .map((p) => ({ kind: "settle" as const, source: p.via.kind, id: p.id, who: p.id, at: p.at, p }));
  return { review, claim, settle };
}

/** The offices a coordinator gives at once: each inviter and curator, since when, by whom, and what they did. */
export function grants(c: EmbassyCity) {
  const since = (log: EmbassyCity["inviterLog"], who: string) => (log.get(who) ?? []).filter((x) => x.on).pop() ?? null;
  const people = residents(c);
  const inviters = [...c.inviters]
    .map((who) => {
      const x = since(c.inviterLog, who);
      const mine = c.invites.filter((i) => i.by === who);
      return {
        who,
        at: x?.at ?? 0,
        by: x?.by ?? "",
        live: mine.filter((i) => linkLive(i)).length,
        brought: people.filter((p) => p.via.kind === "link" && p.via.by === who).length,
      };
    })
    .sort((a, b) => a.at - b.at);
  // pol's city carries no reviews of its own: a curator's are in the log, under 活动.
  const curators = [...c.curators]
    .map((who) => {
      const x = since(c.curatorLog, who);
      return { who, at: x?.at ?? 0, by: x?.by ?? "", reviewed: 0 };
    })
    .sort((a, b) => a.at - b.at);
  return { inviters, curators };
}

/** Rows as CSV that Excel and Numbers both read (a BOM first, so Chinese stays Chinese). */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  const cell = (v: unknown): string => {
    const s = String(v ?? "");
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\uFEFF${rows.map((r) => r.map(cell).join(",")).join("\n")}`;
}
