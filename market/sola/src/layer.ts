// The part of Social Layer's model its parts in other apps' pages read (the
// source `layer`, model.ts SolaLayer) and the actions on the app's records
// and the city's Social Layer service: the city's calendar and the app's
// records, read from this device into one snapshot. The compartment has no
// clock, no timer and no network; the time is ctx.clock's.
//
// It reads when the app comes up, and again whenever records change here.
// Only that first reading may ask the city's host for the city's chain
// (ctx.city.refresh); a reading again reads this device alone
// (ctx.city.settled). A part of the snapshot that did not change keeps its
// reference, so a component that picks it is not drawn again.
//
// Talking to Social Layer with the city's login goes through the city's sola
// service (svc.sola: state, code, login, logout, push, cancel, pull). It is
// optional: when the city does not run it, `served()` is false and those
// methods reject with SERVICE_MISSING (V0.2's words).
//
// Taking a followed group's events in automatically (V0.2's solaauto.py) is
// the city host's job (packages/host sola-intake.ts): a reviewer hands it the
// group by signing sola/auto with the city's DID as `key` (autoOn), and the
// host signs the events as the city and how each round went (sola/host). A
// grant, and the follow it rests on, count by the office their signer held
// when signing them, as the host counts them (app-kit newestByReviewers): they
// stay after the signer leaves office, until a reviewer signs a newer one.
//
// Sending (V0.2's outbox, which ran on its server) has no job on pol's host:
// the host's service signs nothing for it. So the device of a curator or coordinator
// sends, and signs its own sola/sent saying what it sent and where the event
// now is on Social Layer. Automatically, only the device of the one who last
// acted on the event in office (the deciding review, or the city's pick; the
// host's own when they are in office and no one reviewed) sends it, when the
// app reads the records: so an approved event goes out when its reviewer's
// device next reads, and is changed or cancelled there when it changes. Any
// curator or coordinator sends it again by hand (retry). A failed send is
// recorded and waits for a hand; with no network nothing is recorded and the
// next reading tries again.

import {
  type AppContext,
  type CallInput,
  type Cell,
  cell,
  Edits,
  type EventBody,
  Events,
  calendar as fold,
  type Happening,
  HostLists,
  type Item,
  Joins,
  newestByReviewers,
  type PAGE_SERVICES,
  Reviews,
  Seen,
  type Source,
  sliceUnit,
  Trash,
} from "@pol/app-kit";
import {
  FROM,
  SERVICE_MISSING,
  type SolaAccountRow,
  type SolaBind,
  type SolaCity,
  type SolaEvent,
  type SolaFollow,
  type SolaGrant,
  type SolaHost,
  type SolaLayer,
  type SolaModel,
  type SolaPicks,
  type SolaRemote,
  type SolaRule,
  type SolaScope,
  type SolaSent,
  type SolaSource,
  type SolaStatus,
} from "./model.ts";
import { Accounts, Autos, Binds, Follows, HostState, Picks, Rules, Sent, Skips } from "./records.ts";

/** The city's Social Layer service; the app does without it. */
export const OPTIONAL = ["svc.sola"] as const;
type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;
type City = Awaited<ReturnType<Ctx["city"]["refresh"]>>;

const HOUR = 3_600_000;
const SID = /^[\w.:-]{1,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const SRC_HOSTS_MAX = 8;
/** Only to one of its coordinators or curators: what the app says when someone else tries. */
const REVIEWERS_ONLY = "仅协调者和策展人可执行此操作";
const COORDINATORS_ONLY = "仅协调者可连接 Social Layer";

export const placeKey = (place: string): string =>
  String(place || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
const https = (v: unknown): string => (typeof v === "string" && HTTPS.test(v) ? v : "");

/** A Social Layer host list as V0.2 kept it (lib/ev.js cleanSrcHosts): named, each account once, at most eight. */
export function cleanHosts(list: unknown): SolaHost[] {
  const out: SolaHost[] = [];
  const seen = new Set<string>();
  for (const x of Array.isArray(list) ? list : []) {
    if (!x || typeof x !== "object") continue;
    const h = x as Record<string, unknown>;
    const name = str(h.name, 120).trim();
    const id = typeof h.id === "string" && SID.test(h.id) ? h.id : "";
    const k = id ? `i:${id}` : `n:${name}`;
    if (!name || seen.has(k)) continue;
    seen.add(k);
    out.push({ id, name, image: https(h.image), url: https(h.url), ...(h.own === true && id ? { own: true } : {}) });
    if (out.length === SRC_HOSTS_MAX) break;
  }
  return out;
}

function sourceOf(v: unknown): SolaSource | null {
  if (!v || typeof v !== "object") return null;
  const x = v as Record<string, unknown>;
  if (typeof x.from !== "string" || typeof x.id !== "string" || !SID.test(x.id)) return null;
  const sid = (y: unknown): string => (typeof y === "string" && SID.test(y) ? y : "");
  return {
    from: x.from.slice(0, 40),
    id: x.id,
    url: https(x.url),
    group: str(x.group, 120),
    host: str(x.host, 120),
    seen: typeof x.seen === "number" ? x.seen : 0,
    gid: sid(x.gid),
    series: sid(x.series),
  };
}

/** One event of the city's calendar in V0.2's shape, read from the shared kinds (kinds/events.ts). */
export function eventOf(h: Happening, city: string, pending: boolean): SolaEvent {
  const extra = h.body;
  return {
    id: h.ref,
    polis: city,
    host: h.host,
    title: h.body.title,
    about: h.body.about,
    start: h.body.start,
    end: h.body.end,
    tz: str(extra.tz, 64),
    place: h.body.place,
    scope: (extra.scope ?? "public") satisfies SolaScope,
    review: h.standing === "pending" ? "" : h.standing === "declined" ? "no" : "ok",
    state: h.standing === "cancelled" || extra.cancelled === true || extra.state === "cancelled" ? "cancelled" : "upcoming",
    stateFrom: str(extra.stateFrom, 40),
    src: sourceOf(extra.src),
    srcHosts: cleanHosts(extra.srcHosts),
    trash: h.binned !== undefined,
    plan: extra.plan !== undefined && extra.plan >= 1 ? extra.plan : null,
    image: https(extra.image),
    pending,
  };
}

/** The ev/event body for an event taken in from Social Layer (V0.2's snapshot), in the fields pol's event has and those it keeps as signed. */
export function snapshot(x: SolaRemote, now: number): EventBody & Record<string, unknown> {
  const start = x.start;
  const title = (x.title || FROM).trim().slice(0, 80) || FROM;
  return {
    title,
    start,
    end: x.end ?? start + 3 * HOUR,
    place: x.place.slice(0, 120),
    about: x.about.slice(0, 4000),
    ...(x.tz ? { tz: x.tz.slice(0, 64) } : {}),
    ...(x.plan != null ? { plan: x.plan } : {}),
    ...(x.image ? { image: x.image } : {}),
    ...(x.hosts.length ? { srcHosts: cleanHosts(x.hosts).map((h) => ({ ...h })) } : {}),
    src: {
      from: FROM,
      id: x.id,
      url: x.url.slice(0, 2000),
      group: (x.group.nickname || x.group.name).slice(0, 200),
      host: x.host.slice(0, 200),
      seen: now,
      ...(x.group.id ? { gid: x.group.id } : {}),
      ...(x.series ? { series: x.series } : {}),
    },
  };
}

/** The key an event taken in is written at: the same Social Layer event is one record. */
export const takenKey = (sid: string): string => `sola-${sid}`;

/** What should become of an event on Social Layer (V0.2's lib/sola.js want): sent, taken off, cancelled, or left. */
export function want(e: SolaEvent, rule: SolaRule, picks: SolaPicks): "publish" | "unlist" | "cancel" | "hold" {
  if (e.src) return "hold";
  if (e.state === "cancelled" || e.trash) return "cancel";
  if (!e.polis || e.scope !== "public" || e.review !== "ok") return "unlist";
  if (rule.policy === "off") return "hold";
  return picks.host !== false && (picks.city ?? rule.policy === "auto") ? "publish" : "unlist";
}

/** The event as the service's push takes it (SERVICES.md: sola/push). */
/** An event as the sola service's push call takes it. */
export type Outgoing = CallInput<"svc.sola", "push">["event"];

export function outgoing(e: SolaEvent, kind: string, venue: string | undefined): Outgoing {
  return {
    title: e.title,
    about: e.about,
    start: e.start,
    ...(e.end !== null && e.end > e.start ? { end: e.end } : {}),
    ...(e.tz ? { tz: e.tz } : {}),
    kind,
    ...(venue ? { venue } : {}),
  };
}

/** A short mark of what was sent: a send is repeated when the event is no longer what was sent. */
export function markOf(out: Outgoing): string {
  let h = 0;
  for (const ch of JSON.stringify(out)) h = (Math.imul(h, 31) + ch.charCodeAt(0)) >>> 0;
  return h.toString(36);
}

/** A Social Layer event as the service's pull gives it (SERVICES.md), in V0.2's shape; undefined when it is not one. */
export function remoteOf(x: Record<string, unknown>, group: string): SolaRemote | undefined {
  const s = (v: unknown, max: number): string => (typeof v === "string" ? v.slice(0, max) : "");
  const id = s(x.id, 80);
  const start = Number(x.start);
  if (!SID.test(id) || !Number.isSafeInteger(start)) return undefined;
  const end = Number(x.end);
  return {
    id,
    title: s(x.title, 120),
    about: s(x.about, 4000),
    start,
    end: Number.isSafeInteger(end) && end > start ? end : null,
    tz: s(x.tz, 64),
    place: s(x.place, 200),
    url: https(x.url),
    external: "",
    host: "",
    group: { id: group, name: group, nickname: group },
    series: "",
    cancelled: x.status === "cancelled",
    image: https(x.image),
    plan: null,
    hosts: [],
    full: false,
  };
}

interface Read {
  readonly city: City;
  readonly coordinators: ReadonlySet<string>;
  readonly reviewers: ReadonlySet<string>;
  readonly world: ReadonlyMap<string, SolaEvent>;
  /** The bodies as signed, by ref: to write an event again with what changed. */
  readonly bodies: ReadonlyMap<string, EventBody & Record<string, unknown>>;
  readonly bind: SolaBind | null;
  readonly rule: SolaRule;
  /** By event ref, oldest first. */
  readonly picks: ReadonlyMap<string, readonly Item<{ send: boolean; venue?: string; kind?: string }>[]>;
  readonly follows: readonly SolaFollow[];
  readonly skips: ReadonlySet<string>;
  readonly autos: ReadonlyMap<string, SolaGrant>;
  /** A Social Layer account's id → the resident it is matched to. */
  readonly links: ReadonlyMap<string, string>;
  readonly status: SolaStatus | null;
  /** Where each event stands on Social Layer: the newest sola/sent by the city's host or someone in office, by ref. */
  readonly sent: ReadonlyMap<string, SolaSent & { readonly mark?: string }>;
  /** Who last acted on each event in office: whose device sends it on its own. */
  readonly senders: ReadonlyMap<string, string>;
  /** The events a curator or coordinator took off every app: not in the world, taken off Social Layer too. */
  readonly binned: readonly SolaEvent[];
}

/** What the city's service said of its login (sola/state); undefined until asked, or when it could not be asked. */
interface Login {
  readonly on: boolean;
  readonly broken: boolean;
  readonly account: { readonly id: string; readonly name: string } | null;
}

const NO_RULE: SolaRule = { rec: "", policy: "auto", kind: "other", venues: {}, names: {} };
const NO_PICKS: SolaPicks = { host: null, city: null, venue: null, kind: null };
const groupOf = (id: string, b: { name?: string; nickname?: string }) => ({
  id,
  name: b.name ?? "",
  nickname: b.nickname || b.name || id,
});

/** The newest record of each key among those `ok` lets through. `items` is newest first. */
function newest<T>(items: readonly Item<T>[], ok: (by: string) => boolean): Map<string, Item<T>> {
  const out = new Map<string, Item<T>>();
  for (const item of items) if (ok(item.by) && !out.has(item.key)) out.set(item.key, item);
  return out;
}

/** The layer before the first reading. */
export const EMPTY_LAYER: SolaLayer = {
  city: null,
  me: "",
  reviewer: false,
  coordinator: false,
  reviewers: new Set(),
  residents: [],
  served: false,
  events: new Map(),
  bind: null,
  rule: NO_RULE,
  picks: new Map(),
  follows: [],
  skips: new Set(),
  autos: new Map(),
  accounts: [],
  status: null,
};

/** A value as text, maps and sets as their entries: two values that read the same are the same. */
const json = (value: unknown): string =>
  JSON.stringify(value, (_, x: unknown) => (x instanceof Map ? [...x] : x instanceof Set ? [...x] : x)) ?? "";
const same = (a: unknown, b: unknown): boolean => a === b || json(a) === json(b);

/** `next`, its map's entries that read the same as in `was` kept as `was` had them; `was` itself when nothing changed. */
function keptMap<V>(was: ReadonlyMap<string, V>, next: ReadonlyMap<string, V>): ReadonlyMap<string, V> {
  const out = new Map<string, V>();
  let changed = was.size !== next.size;
  for (const [key, value] of next) {
    const had = was.get(key);
    const keep = had !== undefined && same(had, value);
    out.set(key, keep ? had : value);
    if (!keep) changed = true;
  }
  return changed ? out : was;
}

/** `next`, with each part that reads the same as in `was` kept as `was` had it; `was` itself when nothing changed. */
export function keptLayer(was: SolaLayer, next: SolaLayer): SolaLayer {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const layer: SolaLayer = {
    city: keep(was.city, next.city),
    me: next.me,
    reviewer: next.reviewer,
    coordinator: next.coordinator,
    reviewers: keep(was.reviewers, next.reviewers),
    residents: keep(was.residents, next.residents),
    served: next.served,
    events: keptMap(was.events, next.events),
    bind: keep(was.bind, next.bind),
    rule: keep(was.rule, next.rule),
    picks: keptMap(was.picks, next.picks),
    follows: keep(was.follows, next.follows),
    skips: keep(was.skips, next.skips),
    autos: keptMap(was.autos, next.autos),
    accounts: keep(was.accounts, next.accounts),
    status: keep(was.status, next.status),
  };
  return (Object.keys(layer) as (keyof SolaLayer)[]).every((k) => layer[k] === was[k]) ? was : layer;
}

/** The layer's source and the actions on the app's records and the city's Social Layer service. */
export type LayerPart = Omit<SolaModel, "sources" | "save" | "choose"> & { readonly layer: Source<SolaLayer> };

export function layerOf(ctx: Ctx): LayerPart {
  const layer: Cell<SolaLayer> = cell(EMPTY_LAYER);
  let read: Read | undefined;
  let opened = false;
  let running: Promise<void> | undefined;
  let queued: Promise<void> | undefined;
  let login: Login | undefined;
  /** Whether the service's sola/state is to be asked at the next reading. */
  let askLogin = true;
  /** The events being sent now, by ref: one send of an event at a time. */
  const sending = new Set<string>();

  const me = (): string => ctx.city.now().me ?? "";
  const here = (cid: string): boolean => read !== undefined && cid === read.city.did;
  const reviews = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.reviewers.has(who) ?? false);
  const manages = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.coordinators.has(who) ?? false);
  const bindOf = (cid: string): SolaBind | null => (here(cid) ? (read?.bind ?? null) : null);
  const ruleOf = (cid: string): SolaRule => (here(cid) ? (read?.rule ?? NO_RULE) : NO_RULE);
  const autos = (cid: string): ReadonlyMap<string, SolaGrant> => (here(cid) ? (read?.autos ?? new Map()) : new Map());
  const picksOf = (r: Read, e: SolaEvent): SolaPicks => {
    const out: { -readonly [K in keyof SolaPicks]: SolaPicks[K] } = { ...NO_PICKS };
    for (const p of r.picks.get(e.id) ?? []) {
      if (p.by === e.host) out.host = p.body.send;
      if (e.polis === r.city.did && r.reviewers.has(p.by)) {
        out.city = p.body.send;
        if (typeof p.body.venue === "string") out.venue = p.body.venue;
        if (typeof p.body.kind === "string") out.kind = p.body.kind;
      }
    }
    return out;
  };
  const mustReview = (c: SolaCity): void => {
    if (!reviews(c.id)) throw new Error(REVIEWERS_ONLY);
  };
  const mustManage = (c: SolaCity): void => {
    if (!manages(c.id)) throw new Error(COORDINATORS_ONLY);
  };
  const mustServe = (): NonNullable<Ctx["svc.sola"]> => {
    const sola = ctx["svc.sola"];
    if (!sola) throw new Error(SERVICE_MISSING);
    return sola;
  };

  /** The Social Layer accounts that made events taken in here, the busiest first, and the residents they are matched to. */
  const accountsOf = (r: Read): SolaAccountRow[] => {
    const by = new Map<string, { id: string; name: string; image: string; url: string; n: number; last: number }>();
    for (const e of r.world.values()) {
      if (e.src?.from !== FROM) continue;
      const x = e.srcHosts.find((h) => h.own && h.id);
      if (!x) continue;
      const a = by.get(x.id) ?? { id: x.id, name: x.name, image: x.image, url: x.url, n: 0, last: Number.NEGATIVE_INFINITY };
      a.n += 1;
      if (e.start >= a.last) Object.assign(a, { name: x.name, image: x.image, url: x.url, last: e.start });
      by.set(x.id, a);
    }
    return [...by.values()]
      .map(({ last: _last, ...a }): SolaAccountRow => ({ ...a, who: r.links.get(a.id) ?? "" }))
      .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  };

  /** What the parts read, from what was read. */
  const snapshotOf = (r: Read): SolaLayer => {
    const who = me();
    const picks = new Map<string, SolaPicks>();
    for (const e of r.world.values()) if (r.picks.has(e.id)) picks.set(e.id, picksOf(r, e));
    return {
      city: { id: r.city.did, name: r.city.label },
      me: who,
      reviewer: who !== "" && r.reviewers.has(who),
      coordinator: who !== "" && r.coordinators.has(who),
      reviewers: r.reviewers,
      residents: [...r.city.residents],
      served: ctx["svc.sola"] !== undefined,
      events: r.world,
      bind: r.bind,
      rule: r.rule,
      picks,
      follows: r.follows,
      skips: r.skips,
      autos: r.autos,
      accounts: accountsOf(r),
      status: r.status,
    };
  };

  const runOnce = (): Promise<void> => {
    const p = (async () => {
      const city = opened ? await ctx.city.settled() : await ctx.city.refresh();
      opened = true;
      const to = city.did;
      const coordinators = new Set(city.holders.coordinator);
      const reviewers = new Set([...city.holders.coordinator, ...city.holders.curator]);
      const sola = ctx["svc.sola"];
      if (sola && askLogin) {
        askLogin = false;
        login = await sola.call("state", {}).then(
          (st): Login => {
            const a = st.account;
            return {
              on: st.on === true,
              broken: st.broken === true,
              account: a ? { id: String(a.id ?? ""), name: String(a.name ?? "") } : null,
            };
          },
          () => login,
        );
      }
      if (!sola) {
        login = undefined;
        askLogin = true;
      }
      const [
        held,
        joins,
        seen,
        edits,
        hostLists,
        trash,
        binds,
        rules,
        picks,
        follows,
        skips,
        grants,
        accounts,
        sent,
        hosts,
        reviewsSigned,
      ] = await Promise.all([
        Events.list(ctx.store, { to }),
        Joins.list(ctx.store, { to }),
        Seen.list(ctx.store, { to }),
        Edits.list(ctx.store, { to }),
        HostLists.list(ctx.store, { to }),
        Trash.list(ctx.store, { to }),
        Binds.list(ctx.store, { to, key: "bind" }),
        Rules.list(ctx.store, { to, key: "rule" }),
        Picks.list(ctx.store, { to }),
        Follows.list(ctx.store, { to }),
        Skips.list(ctx.store, { to }),
        Autos.list(ctx.store, { to }),
        Accounts.list(ctx.store, { to }),
        Sent.list(ctx.store, { to }),
        HostState.list(ctx.store, { to, by: to, key: "host" }),
        Reviews.list(ctx.store, { to }),
      ]);
      // The calendar every app reads. The events a curator or coordinator took off every app are not in the
      // world, but are kept aside, to be taken off Social Layer too.
      const calendar = fold(city, held, joins, seen, reviewsSigned, { edits, hosts: hostLists, trash, keepBinned: true, grants });
      const pending = new Set(held.filter((e) => e.pending).map((e) => `${e.by}~${e.key}`));
      const world = new Map<string, SolaEvent>();
      const binned: SolaEvent[] = [];
      const bodies = new Map<string, EventBody & Record<string, unknown>>();
      for (const h of calendar) {
        const e = eventOf(h, to, pending.has(h.ref));
        if (e.trash) {
          binned.push(e);
          continue;
        }
        world.set(h.ref, e);
        bodies.set(h.ref, h.body as EventBody & Record<string, unknown>);
      }

      const b = binds.find((x) => coordinators.has(x.by));
      const bind: SolaBind | null =
        b?.body.on && b.body.group !== ""
          ? {
              rec: b.cid,
              by: b.by,
              at: b.at,
              group: groupOf(b.body.group, b.body),
              account: b.body.account ? { id: b.body.account.id, name: b.body.account.name } : null,
              via: b.body.via ?? "",
            }
          : null;

      const r = rules.find((x) => reviewers.has(x.by));
      const rule: SolaRule = r
        ? {
            rec: r.cid,
            policy: r.body.policy,
            kind: r.body.kind || "other",
            venues: Object.fromEntries(r.body.venues.map((v) => [v.place, v.id])),
            names: Object.fromEntries(r.body.venues.filter((v) => v.name !== "").map((v) => [v.id, v.name])),
          }
        : NO_RULE;

      const byEvent = new Map<string, Item<{ send: boolean; venue?: string; kind?: string }>[]>();
      for (const p of [...picks].reverse()) byEvent.set(p.key, [...(byEvent.get(p.key) ?? []), p]);

      const followed = [...newestByReviewers(city, follows).values()]
        .sort((x, y) => x.at - y.at)
        .map(
          (f): SolaFollow => ({
            group: groupOf(f.key, f.body),
            on: f.body.on,
            tags: [...(f.body.tags ?? [])],
            rec: f.cid,
            at: f.at,
          }),
        )
        .filter((f) => f.on);

      const granted = new Map<string, SolaGrant>();
      for (const [gid, g] of newestByReviewers(city, grants)) {
        const on = g.body.on && typeof g.body.key === "string" && g.body.key !== "" && DAY.test(g.body.since ?? "");
        granted.set(gid, {
          id: g.cid,
          by: g.by,
          at: g.at,
          on,
          auto: on ? { key: g.body.key as string, since: g.body.since as string, weekly: g.body.weekly !== false } : null,
          tags: [...(g.body.tags ?? [])],
          host: g.body.host ?? "",
          group: groupOf(gid, g.body),
        });
      }

      const links = new Map<string, string>();
      for (const [id, a] of newest(accounts, (by) => reviewers.has(by)))
        if (a.body.on && a.body.from === FROM && a.body.who !== "") links.set(id, a.body.who);

      const host = hosts[0];
      // Where each event stands: the newest word of the city's host or of a curator or coordinator.
      const standing = new Map<string, SolaSent & { readonly mark?: string }>();
      for (const x of sent) if ((x.by === to || reviewers.has(x.by)) && !standing.has(x.key)) standing.set(x.key, { ...x.body });
      const events: Record<string, SolaSent> = {};
      for (const [key, body] of standing) {
        const { mark: _mark, ...shown } = body;
        events[key] = shown;
      }
      const served = sola !== undefined;
      const status: SolaStatus | null =
        served || host || standing.size > 0
          ? {
              on: served || host !== undefined,
              // pol's city has one host, so a login is always the city's own; a city signed out is shown as broken.
              here: true,
              broken: login ? !login.on || login.broken : (host?.body.broken ?? false),
              account: login?.account ?? (host?.body.account ? { ...host.body.account } : null),
              host: host?.body.host ?? "",
              events,
              auto: host?.body.auto ? { ...host.body.auto } : null,
            }
          : null;

      // Who sends each event on their own: the newest act on it in office: a review, the city's pick, taking it off.
      const senders = new Map<string, string>();
      const acts = new Map<string, { by: string; at: number }>();
      const act = (key: string, by: string, at: number): void => {
        const had = acts.get(key);
        if (!had || at > had.at) acts.set(key, { by, at });
      };
      for (const x of reviewsSigned) if (reviewers.has(x.by)) act(x.key, x.by, x.at);
      for (const p of picks) if (reviewers.has(p.by)) act(p.key, p.by, p.at);
      for (const x of trash) if (reviewers.has(x.by)) act(x.key, x.by, x.at);
      for (const e of [...world.values(), ...binned]) {
        const who = acts.get(e.id)?.by ?? (reviewers.has(e.host) ? e.host : undefined);
        if (who !== undefined) senders.set(e.id, who);
      }

      read = {
        city,
        coordinators,
        reviewers,
        world,
        bodies,
        bind,
        rule,
        picks: byEvent,
        follows: followed,
        // The city's own skip (the upgrade's, for what V0.2's reviewers deleted or skipped) counts as a reviewer's.
        skips: new Set(newest(skips, (by) => reviewers.has(by) || by === to).keys()),
        autos: granted,
        links,
        status,
        sent: standing,
        senders,
        binned,
      };
      layer.set(keptLayer(layer.getSnapshot(), snapshotOf(read)));
    })().finally(() => {
      if (running === p) running = undefined;
    });
    running = p;
    return p.then(() => {
      if (!queued) return sendDue();
      return undefined;
    });
  };
  const load = (): Promise<void> => {
    if (!running) return runOnce();
    queued ??= running.then(() => {
      queued = undefined;
      return runOnce();
    });
    return queued;
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the parts: projection unit + city source drive reloads.
  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(
    sliceUnit("sola.layer", [
      { to: cityDid, type: "ev/*" },
      { to: cityDid, type: "sola/*" },
      { to: cityDid, type: "v02/link" },
    ]),
  );
  const stopRecords = records.subscribe(reload);
  const stopCity = ctx.city.source.subscribe(reload);
  ctx.effect(
    () => () => {
      stopRecords();
      stopCity();
    },
    "sola.layer",
  );
  reload();

  /**
   * Does on Social Layer what the event wants (want): sends it, or the change to it, or takes it off; then signs where
   * it now stands. `novenue` sends it without its venue. A failure is signed too, and thrown; with no network nothing is.
   */
  const send = async (e: SolaEvent, by: "hand" | "self", novenue = false): Promise<boolean> => {
    const r = read;
    const sola = ctx["svc.sola"];
    if (!r || !sola || sending.has(e.id)) return false;
    const b = bindOf(e.polis);
    if (!b) return false;
    const rule = ruleOf(e.polis);
    const picks = picksOf(r, e);
    const was = r.sent.get(e.id);
    // An event that came from V0.2 (its record carries `v02`) was sent, or kept back, by V0.2 before the switch, and
    // pol holds no record of where it stands on Social Layer. A device does not send it on its own, or the group
    // would get it twice; sent once by hand it has its sola/sent here and is followed like any other.
    if (by === "self" && was === undefined && r.bodies.get(e.id)?.v02 !== undefined) return false;
    const what = want(e, rule, picks);
    const kind = picks.kind || rule.kind || "other";
    const venue = picks.venue === null ? rule.venues[placeKey(e.place)] || undefined : picks.venue || undefined;
    // The mark is of what is wanted: a send by hand without the venue is not repeated with it until something changes.
    const mark = markOf(outgoing(e, kind, venue));
    const out = outgoing(e, kind, novenue ? undefined : venue);
    const live = was?.id !== undefined && (was.state === "sent" || was.state === "pending");
    let next: (SolaSent & { mark?: string }) | undefined;
    if (what === "publish") {
      // On its own, a device sends what is not there yet or has changed since, and leaves a failure to a hand.
      if (by === "self" && (was?.state === "failed" || (live && was?.mark === mark))) return false;
    } else if (what === "unlist" || what === "cancel") {
      if (!live) return false;
    } else return false;
    sending.add(e.id);
    try {
      if (what === "publish") {
        const done = await sola.call("push", { group: b.group.id, event: out, ...(was?.id ? { id: was.id } : {}) });
        const id = String(done.id ?? "");
        next = {
          state: done.status === "pending" ? "pending" : "sent",
          ...(id ? { id } : {}),
          ...(typeof done.url === "string" && done.url ? { url: done.url.slice(0, 500) } : {}),
          at: ctx.clock.now(),
          mark,
        };
      } else {
        await sola.call("cancel", { id: was?.id ?? "" });
        next = {
          state: what === "cancel" ? "cancelled" : "unlisted",
          ...(was?.id ? { id: was.id } : {}),
          ...(was?.url ? { url: was.url } : {}),
          at: ctx.clock.now(),
        };
      }
    } catch (err) {
      const word = (err as { word?: string }).word;
      if (word === "offline" || word === "timeout") throw err;
      askLogin = true;
      const message = err instanceof Error ? err.message : String(err);
      const detail = String((err as { detail?: unknown }).detail ?? message);
      // Social Layer's own reason when it refused; otherwise the sentence the device has for the person.
      const said = (word === "refused" ? detail : message).slice(0, 400);
      next = {
        state: "failed",
        ...(was?.id ? { id: was.id } : {}),
        ...(was?.url ? { url: was.url } : {}),
        at: ctx.clock.now(),
        // The city's login was refused or is gone (the service's words): V0.2's "auth".
        ...(/sign/i.test(detail) ? { why: "auth" } : {}),
        said,
      };
      throw err;
    } finally {
      sending.delete(e.id);
      if (next) await Sent.put(ctx.store, { key: e.id, to: e.polis, body: next });
    }
    return true;
  };

  /** Sends, on this device, the events whose last act in office was the person's and that want it. */
  const sendDue = async (): Promise<void> => {
    const r = read;
    const who = me();
    if (!r || who === "" || !ctx["svc.sola"] || !r.reviewers.has(who)) return;
    let signed = false;
    for (const e of [...r.world.values(), ...r.binned]) {
      if (r.senders.get(e.id) !== who || !bindOf(e.polis)) continue;
      // A failure is signed too (and then waits for a hand); with no network nothing is.
      signed = (await send(e, "self").catch((err: { word?: string }) => err.word !== "offline" && err.word !== "timeout")) || signed;
    }
    // What was signed is read again, so the parts say where each event now stands.
    if (signed) await load();
  };

  const putAuto = async (c: SolaCity, f: SolaFollow, on: false): Promise<void> => {
    await Autos.put(ctx.store, { key: f.group.id, to: c.id, body: { name: f.group.name, nickname: f.group.nickname, on } });
  };
  const tagOk = (t: string): boolean => t.length >= 1 && t.length <= 60 && !/\p{Cc}/u.test(t);

  return {
    layer,
    async setRule(c, patch) {
      mustReview(c);
      const cur = ruleOf(c.id);
      const venues = patch.venues ?? cur.venues;
      const names = patch.names ?? cur.names;
      await Rules.put(ctx.store, {
        key: "rule",
        to: c.id,
        body: {
          policy: patch.policy ?? cur.policy,
          kind: patch.kind ?? cur.kind,
          venues: Object.entries(venues).map(([place, id]) => ({ place, id, name: names[id] ?? "" })),
        },
      });
      await load();
    },
    async pick(e, on, extra = {}) {
      await Picks.put(ctx.store, {
        key: e.id,
        to: e.polis,
        body: {
          send: on,
          ...(extra.venue === undefined ? {} : { venue: extra.venue }),
          ...(extra.kind === undefined ? {} : { kind: extra.kind }),
        },
      });
      await load();
      return true;
    },
    async bindGroup(c, group, account, via) {
      mustManage(c);
      await Binds.put(ctx.store, {
        key: "bind",
        to: c.id,
        body: {
          group: group.id,
          on: true,
          name: group.name,
          nickname: group.nickname,
          ...(account ? { account: { id: account.id, name: account.name } } : {}),
          ...(via ? { via } : {}),
        },
      });
      await load();
    },
    async unbindGroup(c) {
      mustManage(c);
      const cur = bindOf(c.id);
      await Binds.put(ctx.store, { key: "bind", to: c.id, body: { group: cur?.group.id ?? "", on: false } });
      await load();
    },
    async follow(c, group, on) {
      mustReview(c);
      await Follows.put(ctx.store, { key: group.id, to: c.id, body: { name: group.name, nickname: group.nickname, on } });
      await load();
    },
    async unfollow(c, f) {
      mustReview(c);
      if (autos(c.id).get(f.group.id)?.auto) await putAuto(c, f, false);
      await Follows.put(ctx.store, { key: f.group.id, to: c.id, body: { name: f.group.name, nickname: f.group.nickname, on: false } });
      await load();
    },
    async skip(c, ids) {
      mustReview(c);
      for (const id of ids) if (SID.test(id)) await Skips.put(ctx.store, { key: id, to: c.id, body: {} });
      await load();
    },
    async take(c, list) {
      mustReview(c);
      for (const x of list) {
        if (!SID.test(x.id)) continue;
        await Events.put(ctx.store, { key: takenKey(x.id), to: c.id, body: snapshot(x, ctx.clock.now()) });
      }
      await load();
      return true;
    },
    async follow2(c, fixes) {
      mustReview(c);
      const mine = me();
      for (const [e, d] of fixes) {
        const body = read?.bodies.get(e.id);
        // pol's events have no edit record yet: an event follows Social Layer only by being written again by whoever took it in.
        if (!body || e.host !== mine) throw new Error(REVIEWERS_ONLY);
        const { cancelled, restore, ...edit } = d;
        const next: Record<string, unknown> = { ...body };
        if (cancelled) Object.assign(next, { cancelled: true, stateFrom: FROM });
        else {
          if (restore) Object.assign(next, { cancelled: false, stateFrom: FROM });
          for (const [k, v] of Object.entries(edit)) {
            if (v === null || v === undefined) delete next[k];
            else next[k] = k === "srcHosts" ? cleanHosts(v).map((h) => ({ ...h })) : v;
          }
          if (next.end === undefined) next.end = (next.start as number) + 3 * HOUR;
        }
        await Events.put(ctx.store, { key: e.id.slice(e.host.length + 1), to: c.id, body: next as EventBody });
      }
      await load();
    },
    async autoOn(c, f, settings) {
      mustReview(c);
      if (!DAY.test(settings.since)) throw new Error("请先填写起始日期");
      // The taker is the city itself: its host signs what it takes in with the city's key (V0.2 wrote its server key's id).
      await Autos.put(ctx.store, {
        key: f.group.id,
        to: c.id,
        body: {
          name: f.group.name,
          nickname: f.group.nickname,
          on: true,
          key: c.id,
          since: settings.since,
          weekly: settings.weekly,
          tags: [...new Set(settings.tags.filter(tagOk))].slice(0, 8),
        },
      });
      await load();
    },
    async autoOff(c, f) {
      mustReview(c);
      await putAuto(c, f, false);
      await load();
    },
    async linkAccount(c, a, who) {
      mustReview(c);
      await Accounts.put(ctx.store, { key: a.id, to: c.id, body: { from: FROM, who, on: true } });
      await load();
    },
    async unlinkAccount(c, a) {
      mustReview(c);
      await Accounts.put(ctx.store, { key: a.id, to: c.id, body: { from: FROM, who: "", on: false } });
      await load();
    },

    async requestCode(c, email) {
      const sola = mustServe();
      mustManage(c);
      await sola.call("code", { email: email.trim() });
    },
    async login(c, email, code) {
      const sola = mustServe();
      mustManage(c);
      const got = await sola.call("login", { email: email.trim(), code: code.trim() });
      const a = got.account;
      const account = a ? { id: String(a.id ?? ""), name: String(a.name ?? "") } : null;
      login = { on: true, broken: false, account };
      askLogin = true;
      await load();
      return { account };
    },
    async logout(c) {
      const sola = mustServe();
      mustManage(c);
      await sola.call("logout", {});
      login = { on: false, broken: false, account: null };
      askLogin = true;
      await load();
    },
    async retry(e, novenue = false) {
      mustServe();
      if (!reviews(e.polis)) throw new Error(REVIEWERS_ONLY);
      const x = read?.world.get(e.id) ?? e;
      await send(x, "hand", novenue);
      await load();
    },
    async pull(c, group, between) {
      const sola = mustServe();
      if (!SID.test(group)) throw new Error("Social Layer 群组链接不正确");
      const got = await sola.call("pull", { group, ...(between ? { from: between.from, to: between.to } : {}) });
      return got.events.map((x) => remoteOf(x, group)).filter((x): x is SolaRemote => x !== undefined && here(c.id));
    },
    async refresh() {
      askLogin = true;
      await load();
    },
  };
}
