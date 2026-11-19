// What Social Layer hands to the views that came with pol (V0.2's parts): the
// city's calendar and the app's records, read from this device and kept in
// memory so the views never wait. The compartment has no clock, no timer and
// no network; the time is ctx.clock's. Talking to Social Layer with the
// city's login waits for the city's host to offer that service: those
// methods reject with SERVICE_MISSING.

import { type AppContext, type EventBody, Events, type Happening, type Item, type PAGE_SERVICES, readCalendar } from "@pol/app-kit";
import {
  FROM,
  SERVICE_MISSING,
  type SolaAccountRow,
  type SolaApi,
  type SolaBind,
  type SolaCity,
  type SolaEvent,
  type SolaFollow,
  type SolaGrant,
  type SolaHost,
  type SolaPicks,
  type SolaRemote,
  type SolaRule,
  type SolaSent,
  type SolaSource,
  type SolaStatus,
} from "@pol/app-kit/views/sola";
import { Accounts, Autos, Binds, Follows, HostState, Picks, Rules, Sent, Skips } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;
type City = Awaited<ReturnType<Ctx["city"]["refresh"]>>;

const HOUR = 3_600_000;
const SID = /^[\w.:-]{1,80}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const HTTPS = /^https:\/\/[^\s]{1,500}$/;
const SRC_HOSTS_MAX = 8;
/** Only to one of its coordinators or curators: what the app says when someone else tries. */
const REVIEWERS_ONLY = "只有协调者和策展人能做这一步";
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

/** One event of the city's calendar in V0.2's shape. What pol's event has no field for is read from the body as signed. */
export function eventOf(h: Happening, city: string, pending: boolean): SolaEvent {
  const extra = h.body as EventBody & Record<string, unknown>;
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
    scope: "public",
    review: h.standing === "pending" ? "" : h.standing === "declined" ? "no" : "ok",
    state: h.standing === "cancelled" ? "cancelled" : "upcoming",
    stateFrom: str(extra.stateFrom, 40),
    src: sourceOf(extra.src),
    srcHosts: cleanHosts(extra.srcHosts),
    trash: false,
    plan: typeof extra.plan === "number" && Number.isInteger(extra.plan) && extra.plan >= 1 ? extra.plan : null,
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
    ...(x.tz ? { tz: x.tz } : {}),
    ...(x.plan != null ? { plan: x.plan } : {}),
    ...(x.image ? { image: x.image } : {}),
    ...(x.hosts.length ? { srcHosts: cleanHosts(x.hosts).map((h) => ({ ...h })) } : {}),
    src: {
      from: FROM,
      id: x.id,
      url: x.url,
      group: x.group.nickname || x.group.name,
      host: x.host,
      seen: now,
      ...(x.group.id ? { gid: x.group.id } : {}),
      ...(x.series ? { series: x.series } : {}),
    },
  };
}

/** The key an event taken in is written at: the same Social Layer event is one record. */
export const takenKey = (sid: string): string => `sola-${sid}`;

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
}

const NO_RULE: SolaRule = { rec: "", policy: "auto", kind: "other", venues: {}, names: {} };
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

export function layerOf(ctx: Ctx): SolaApi {
  const listeners = new Set<() => void>();
  let read: Read | undefined;
  let reading = false;
  let again = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  const load = async (): Promise<void> => {
    // One reading at a time; a change that comes meanwhile is read once more after it.
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const city = await ctx.city.refresh();
      const to = city.did;
      const coordinators = new Set(city.holders.coordinator);
      const reviewers = new Set([...city.holders.coordinator, ...city.holders.curator]);
      const [calendar, held, binds, rules, picks, follows, skips, autos, accounts, sent, hosts] = await Promise.all([
        readCalendar(ctx.store, city),
        Events.list(ctx.store, { to }),
        Binds.list(ctx.store, { to, key: "bind" }),
        Rules.list(ctx.store, { to, key: "rule" }),
        Picks.list(ctx.store, { to }),
        Follows.list(ctx.store, { to }),
        Skips.list(ctx.store, { to }),
        Autos.list(ctx.store, { to }),
        Accounts.list(ctx.store, { to }),
        Sent.list(ctx.store, { to, by: to }),
        HostState.list(ctx.store, { to, by: to, key: "host" }),
      ]);
      const pending = new Set(held.filter((e) => e.pending).map((e) => `${e.by}~${e.key}`));
      const world = new Map<string, SolaEvent>();
      const bodies = new Map<string, EventBody & Record<string, unknown>>();
      for (const h of calendar) {
        world.set(h.ref, eventOf(h, to, pending.has(h.ref)));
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

      const followed = [...newest(follows, (by) => reviewers.has(by)).values()]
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

      const grants = new Map<string, SolaGrant>();
      for (const [gid, g] of newest(autos, (by) => reviewers.has(by))) {
        const on = g.body.on && typeof g.body.key === "string" && g.body.key !== "" && DAY.test(g.body.since ?? "");
        grants.set(gid, {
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
      const events: Record<string, SolaSent> = {};
      for (const x of sent) if (!(x.key in events)) events[x.key] = { ...x.body };
      const status: SolaStatus | null =
        host || sent.length > 0
          ? {
              on: true,
              here: host !== undefined,
              broken: host?.body.broken ?? false,
              account: host?.body.account ? { ...host.body.account } : null,
              host: host?.body.host ?? "",
              events,
              auto: host?.body.auto ? { ...host.body.auto } : null,
            }
          : null;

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
        skips: new Set(newest(skips, (by) => reviewers.has(by)).keys()),
        autos: grants,
        links,
        status,
      };
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);

  // Records change behind the views: read again.
  const stop = ctx.store.watch({}, reload);
  ctx.effect(() => stop, "sola.layer");
  reload();

  const me = (): string => ctx.city.now().me ?? "";
  const here = (cid: string): boolean => read !== undefined && cid === read.city.did;
  const reviews = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.reviewers.has(who) ?? false);
  const manages = (cid: string, who: string = me()): boolean => here(cid) && who !== "" && (read?.coordinators.has(who) ?? false);
  const isHost = (e: SolaEvent, who: string): boolean => who !== "" && (who === e.host || (e.src !== null && reviews(e.polis, who)));
  const mustReview = (c: SolaCity): void => {
    if (!reviews(c.id)) throw new Error(REVIEWERS_ONLY);
  };
  const mustManage = (c: SolaCity): void => {
    if (!manages(c.id)) throw new Error(COORDINATORS_ONLY);
  };
  const missing = async (): Promise<never> => {
    throw new Error(SERVICE_MISSING);
  };
  const autos = (cid: string): ReadonlyMap<string, SolaGrant> => (here(cid) ? (read?.autos ?? new Map()) : new Map());

  const putAuto = async (c: SolaCity, f: SolaFollow, on: false): Promise<void> => {
    await Autos.put(ctx.store, { key: f.group.id, to: c.id, body: { name: f.group.name, nickname: f.group.nickname, on } });
  };

  const api: SolaApi = {
    get me() {
      return me();
    },
    world: () => read?.world ?? new Map(),
    bind: (cid) => (here(cid) ? (read?.bind ?? null) : null),
    rule: (cid) => (here(cid) ? (read?.rule ?? NO_RULE) : NO_RULE),
    picks(e) {
      const out: { -readonly [K in keyof SolaPicks]: SolaPicks[K] } = { host: null, city: null, venue: null, kind: null };
      for (const p of read?.picks.get(e.id) ?? []) {
        if (p.by === e.host) out.host = p.body.send;
        if (reviews(e.polis, p.by)) {
          out.city = p.body.send;
          if (typeof p.body.venue === "string") out.venue = p.body.venue;
          if (typeof p.body.kind === "string") out.kind = p.body.kind;
        }
      }
      return out;
    },
    reviews,
    manages,
    follows: (cid) => (here(cid) ? (read?.follows ?? []) : []),
    skips: (cid) => (here(cid) ? (read?.skips ?? new Set()) : new Set()),
    autos,
    binned: () => new Map(),
    accounts(cid) {
      if (!read || !here(cid)) return [];
      const by = new Map<string, { id: string; name: string; image: string; url: string; n: number; last: number }>();
      for (const e of read.world.values()) {
        if (e.src?.from !== FROM) continue;
        const x = e.srcHosts.find((h) => h.own && h.id);
        if (!x) continue;
        const a = by.get(x.id) ?? { id: x.id, name: x.name, image: x.image, url: x.url, n: 0, last: Number.NEGATIVE_INFINITY };
        a.n += 1;
        if (e.start >= a.last) Object.assign(a, { name: x.name, image: x.image, url: x.url, last: e.start });
        by.set(x.id, a);
      }
      return [...by.values()]
        .map(({ last: _last, ...a }): SolaAccountRow => ({ ...a, who: read?.links.get(a.id) ?? "" }))
        .sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    },
    status: (cid) => (here(cid) ? (read?.status ?? null) : null),
    autoCovers(cid, e) {
      const g = e.src?.gid ? autos(cid).get(e.src.gid) : undefined;
      return !!g?.auto && reviews(cid, g.by);
    },
    isHost,
    placeKey,
    online: () => true,
    served: () => false,
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    refresh: reload,

    async setRule(c, patch) {
      mustReview(c);
      const cur = api.rule(c.id);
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
      const cur = api.bind(c.id);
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
    restore: async () => {
      throw new Error("events carry no bin yet: nothing to restore");
    },

    requestCode: missing,
    login: missing,
    logout: missing,
    retry: missing,
    async autoOn(c) {
      mustReview(c);
      return missing();
    },
  };
  return api;
}
