import type { ValueMap } from "@pol/zu";
import type { ConvertContext } from "./convert.ts";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType } from "./corpus.ts";

/** The V0.2 types read here. */
export const SOLA_CONVERTED: readonly string[] = [
  "polis/sola",
  "sola/follow",
  "sola/rule",
  "sola/bind",
  "sola/pick",
  "sola/skip",
  "polis/account",
];

/** The V0.3 types written here: the device's upgrade row is granted them. */
export const SOLA_WRITES = ["sola/auto", "sola/follow", "sola/rule", "sola/bind", "sola/pick", "sola/skip", "sola/account"] as const;

/**
 * The settings that count only from someone who could review the city's events when signing them (zumind 0152;
 * app-kit newestByReviewers, by which market/sola and the host's sola-intake.ts read them): a grant and the follow it
 * rests on. One signed again before its signer is a curator or coordinator again would never count, so the device
 * signs these only once its person holds such an office in the city (device.ts).
 */
export const BY_OFFICE: ReadonlySet<string> = new Set(["sola/auto", "sola/follow"]);

/** A record at a setting's path to the city, as the upgrade weighs it. */
export interface AtPath {
  readonly by: string;
  readonly at: number;
  /** Its body names the V0.2 record it stands for (`v02`): an upgrade signed it again, nobody chose it in V0.3. */
  readonly v02: boolean;
}

/**
 * Whether the records at a setting's path leave `me`'s V0.2 one unsigned: a word made in V0.3, anyone's, or one `me`
 * signed already. For a type in BY_OFFICE, one `me` signed again from V0.2 stands only if it counts (`counts`: its
 * signer was a curator or coordinator when signing it); one that does not is signed again.
 */
export function settled(type: string, me: string, recs: readonly AtPath[], counts: (by: string, at: number) => boolean): boolean {
  return recs.some((r) => !r.v02 || (r.by === me && (!BY_OFFICE.has(type) || counts(r.by, r.at))));
}

const FROM = "Social Layer";
const SID = /^[\w.:-]{1,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HEX = /^[0-9a-f]{64}$/;
const KINDS = [
  "talk",
  "panel",
  "workshop",
  "activity",
  "seminar",
  "conference",
  "meetup",
  "networking",
  "training",
  "exhibition",
  "other",
  "hackathon",
  "demoday",
  "social",
  "openmic",
  "wellness",
];
const POLICIES = ["auto", "pick", "off"];

interface SolaSteps {
  readonly open: (list: readonly Kept[]) => Kept[];
  readonly add: (r: Kept, author: string, type: string, key: string, body: ValueMap, from?: readonly string[]) => void;
  readonly wait: (author: string, type: string, from: readonly string[], needs: readonly string[]) => void;
  readonly eventRef: (id: string | undefined) => { ref: string } | { needs: string } | undefined;
  readonly provenance: (r: Kept, cut: ReadonlySet<string>) => ValueMap;
}

const obj = (v: unknown): Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};

function str(v: unknown, max: number, field: string, cut: Set<string>): string {
  const s = typeof v === "string" ? v : "";
  if (s.length <= max) return s;
  cut.add(field);
  return s.slice(0, max);
}

function names(g: Record<string, unknown>, cut: Set<string>): ValueMap {
  const name = str(String(g.name ?? ""), 200, "name", cut);
  const nickname = str(String(g.nickname || g.name || ""), 200, "nickname", cut);
  return { ...(name ? { name } : {}), ...(nickname ? { nickname } : {}) };
}

function tags(v: unknown, cut: Set<string>): string[] {
  const list = (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === "string").slice(0, 8);
  const out = list.filter((t) => t.length >= 1 && t.length <= 60);
  if (out.length < list.length) cut.add("tags");
  return out;
}

function deciding(list: readonly Kept[], counted: ReadonlySet<string> | undefined, keyOf: (r: Kept) => string | undefined): Kept[] {
  if (counted) return list.filter((r) => counted.has(r.id) && keyOf(r) !== undefined);
  const last = new Map<string, Kept>();
  for (const r of [...list].sort(byTime)) {
    const k = keyOf(r);
    if (k !== undefined) last.set(k, r);
  }
  return [...last.values()];
}

/** Converts the Social Layer setup of the city in `ctx`; `s` is convert()'s, so `only` and the order hold as for the rest. */
export function convertSola(corpus: Corpus, ctx: ConvertContext, s: SolaSteps): void {
  if (ctx.reading) return;
  const toCity = (r: Kept): boolean => linkOf(r, 0) === ctx.city;
  const own = (type: string): Kept[] => s.open(ofType(corpus, type));
  const groupId = (r: Kept): string | undefined => {
    const id = obj(bodyOf(r).group).id;
    return typeof id === "string" && SID.test(id) ? id : undefined;
  };

  for (const r of deciding(own("polis/sola").filter(toCity), ctx.sola, groupId)) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const on = b.on !== false && typeof b.key === "string" && HEX.test(b.key) && typeof b.since === "string" && DAY.test(b.since);
    const body: ValueMap = { ...names(obj(b.group), cut), on };
    if (on) Object.assign(body, { key: ctx.cityDid, since: b.since as string, weekly: b.weekly !== false, tags: tags(b.tags, cut) });
    if (typeof b.host === "string" && b.host !== "") cut.add("host");
    body.v02 = s.provenance(r, cut);
    s.add(r, r.author as string, "sola/auto", groupId(r) as string, body);
  }

  for (const r of deciding(own("sola/follow").filter(toCity), ctx.sola, groupId)) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const body: ValueMap = { ...names(obj(b.group), cut), on: b.on !== false };
    const t = tags(b.tags, cut);
    if (t.length > 0) body.tags = t;
    body.v02 = s.provenance(r, cut);
    s.add(r, r.author as string, "sola/follow", groupId(r) as string, body);
  }

  for (const r of deciding(own("sola/rule").filter(toCity), ctx.sola, () => "rule")) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const venueNames = obj(b.names);
    const venues: ValueMap[] = [];
    for (const [place, id] of Object.entries(obj(b.venues))) {
      if (typeof id !== "string") continue;
      if (venues.length === 200) {
        cut.add("venues");
        break;
      }
      const name = venueNames[id];
      venues.push({
        place: str(place, 200, "venues", cut),
        id: str(id, 80, "venues", cut),
        name: str(typeof name === "string" ? name : "", 200, "venues", cut),
      });
    }
    const body: ValueMap = {
      policy: POLICIES.includes(b.policy as string) ? (b.policy as string) : "auto",
      kind: KINDS.includes(b.kind as string) ? (b.kind as string) : "other",
      venues,
      v02: s.provenance(r, cut),
    };
    s.add(r, r.author as string, "sola/rule", "rule", body);
  }

  for (const r of deciding(own("sola/bind").filter(toCity), ctx.sola, () => "bind")) {
    const b = bodyOf(r);
    const cut = new Set<string>();
    const g = obj(b.group);
    const id = typeof g.id === "string" ? g.id : "";
    let body: ValueMap;
    if (id === "") body = { group: "", on: false };
    else {
      body = { group: str(id, 200, "group", cut), on: true, ...names(g, cut) };
      const a = obj(b.account);
      if (b.account !== undefined && b.account !== null)
        body.account = { id: str(String(a.id ?? ""), 80, "account", cut), name: str(String(a.name ?? ""), 200, "account", cut) };
    }
    if (typeof b.via === "string" && b.via !== "") cut.add("via");
    body.v02 = s.provenance(r, cut);
    s.add(r, r.author as string, "sola/bind", "bind", body);
  }

  const picks = own("sola/pick").filter((r) => linkOf(r, 1) === ctx.city && typeof bodyOf(r).on === "boolean");
  const pickKey = (r: Kept): string | undefined => (linkOf(r, 0) ? `${r.author} ${linkOf(r, 0)}` : undefined);
  for (const r of deciding(picks, ctx.sola, pickKey)) {
    const ev = s.eventRef(linkOf(r, 0));
    if (!ev) continue;
    if ("needs" in ev) {
      s.wait(r.author as string, "sola/pick", [r.id], [ev.needs]);
      continue;
    }
    const b = bodyOf(r);
    const cut = new Set<string>();
    const body: ValueMap = { send: b.on as boolean };
    if (typeof b.venue === "string") body.venue = str(b.venue, 80, "venue", cut);
    if (typeof b.kind === "string") body.kind = str(b.kind, 40, "kind", cut);
    body.v02 = s.provenance(r, cut);
    s.add(r, r.author as string, "sola/pick", ev.ref, body);
  }

  const skipped = new Set<string>();
  for (const r of deciding(own("sola/skip").filter(toCity), ctx.sola, (x) => x.id)) {
    const rawIds = bodyOf(r).ids;
    const ids: readonly unknown[] = Array.isArray(rawIds) ? rawIds : [];
    for (const id of ids) {
      if (typeof id !== "string" || !SID.test(id) || skipped.has(`${r.author} ${id}`)) continue;
      skipped.add(`${r.author} ${id}`);
      s.add(r, r.author as string, "sola/skip", id, { v02: s.provenance(r, new Set()) });
    }
  }

  const accountId = (r: Kept): string | undefined => {
    const b = bodyOf(r);
    return b.from === FROM && typeof b.id === "string" && SID.test(b.id) ? b.id : undefined;
  };
  const accounts = own("polis/account").filter((r) => {
    if (!toCity(r) || accountId(r) === undefined) return false;
    return bodyOf(r).on === false ? r.rec.e.links.length === 1 : r.rec.e.links.length === 2 && linkOf(r, 1) !== undefined;
  });
  for (const r of deciding(accounts, ctx.sola, accountId)) {
    const id = accountId(r) as string;
    if (bodyOf(r).on === false) {
      s.add(r, r.author as string, "sola/account", id, { from: FROM, who: "", on: false, v02: s.provenance(r, new Set()) });
      continue;
    }
    const resident = linkOf(r, 1) as string;
    const did = ctx.successor(resident);
    if (did === undefined) s.wait(r.author as string, "sola/account", [r.id], [resident]);
    else s.add(r, r.author as string, "sola/account", id, { from: FROM, who: did, on: true, v02: s.provenance(r, new Set()) });
  }
}

type SkipWhy = "deleted" | "skipped";

interface CitySkip {
  readonly key: string;
  readonly body: ValueMap;
  readonly why: SkipWhy;
}

/**
 * The Social Layer events V0.2's reviewers deleted or skipped, for the city to sign one sola/skip each: the deleted
 * are the city's events in `trashed` (the roster's, V0.2's own verdict; without it, those whose newest polis/trash
 * says on) that came from Social Layer; the skipped are the ids of the skips that count (`sola`, else every skip to
 * the city: leaning to not taking in). A deletion that said "the rest of the series too" (polis/trash `series`)
 * carries the series in `series`, which the intake honours from the city as from a reviewer. Ordered by key, the same
 * for the same data.
 */
export function citySkips(
  corpus: Corpus,
  o: { readonly city: string; readonly trashed?: ReadonlySet<string>; readonly sola?: ReadonlySet<string> },
): CitySkip[] {
  const out = new Map<string, CitySkip>();
  const at = (r: Kept): ValueMap => ({ id: r.id, at: Math.round(r.rec.e.at) });
  const trash = new Map<string, Kept>();
  for (const t of ofType(corpus, "polis/trash")) if (linkOf(t, 0) === o.city && linkOf(t, 1)) trash.set(linkOf(t, 1) as string, t);
  for (const r of ofType(corpus, "ev/event")) {
    const b = bodyOf(r);
    const src = obj(b.src);
    if (b.polis !== o.city || src.from !== FROM || typeof src.id !== "string" || !SID.test(src.id)) continue;
    const last = trash.get(r.id);
    const gone = o.trashed ? o.trashed.has(r.id) : bodyOf(last ?? r).on === true && last !== undefined;
    if (!gone || out.has(src.id)) continue;
    const body: ValueMap = { v02: at(r) };
    if (last && bodyOf(last).on === true && bodyOf(last).series === true && typeof src.series === "string" && SID.test(src.series))
      body.series = src.series;
    out.set(src.id, { key: src.id, body, why: "deleted" });
  }
  for (const r of ofType(corpus, "sola/skip")) {
    if (linkOf(r, 0) !== o.city || r.author === null || (o.sola && !o.sola.has(r.id))) continue;
    const rawIds = bodyOf(r).ids;
    const ids: readonly unknown[] = Array.isArray(rawIds) ? rawIds : [];
    for (const id of ids)
      if (typeof id === "string" && SID.test(id) && !out.has(id)) out.set(id, { key: id, body: { v02: at(r) }, why: "skipped" });
  }
  return [...out.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}
