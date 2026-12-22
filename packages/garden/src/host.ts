import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import {
  assignable,
  canServeGardenArticlePath,
  GARDEN_REVOKE_TYPE,
  type GardenSiteRouteInfo,
  inspectGardenSiteRoutes,
  reservedNameOf,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_STEP_TYPES,
  SEAT_WITHDRAW_TYPE,
  type Seat,
  type Seats,
  seatDid,
  seatKey,
  seatLinkOf,
  seatOfDid,
  seatPathOf,
  seatsOf,
  type V02Held,
} from "@pol/app-kit/kinds";
import { ConfigIssue, type Field, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import { iconTypeOf } from "@pol/contract/logo";
import type { PersonStore } from "@pol/host";
import type {} from "@pol/host/quota";
import { Cid, decode, type Header, hasRole, heldAt, INVITE_TYPE, isDid, ROLE_TYPE, resolvePath } from "@pol/zu";
import type { Context } from "cordis";
import {
  buildCityFeedDocument,
  buildCityLlmsFullTxt,
  buildCityLlmsTxt,
  buildCreatorFeedDocument,
  buildCreatorLlmsTxt,
  buildPublicAgentPages,
} from "./aeo.ts";
import { gardenPreview, type Picture, type Preview, sitePath } from "./preview.ts";
import {
  buildPublicIndex,
  buildPublicSitemapEntries,
  creditedWorksForDids,
  gardenPublicationRoutePreview,
  isPublicPreviewRecordType,
  type PublicIndex,
  publicRoutePreview,
} from "./public-preview.ts";
import {
  type ActiveGardenSummary,
  canonicalGardenSubpaths,
  isoDateOf,
  type ManuscriptCache,
  type ResolvedPersonRef,
  type SeoCityContext,
  siteOf,
} from "./seo.ts";

export const name = "garden";
export const inject = ["http", "records", "cities", "did", "quota"];

export const NAME_TYPE = "garden/name";
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const SITE_TYPE = "site/index";
const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
const V02_SHORT = /^[0-9a-f]{16}$/;
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

function bodyOf(store: PersonStore, header: Header): Record<string, unknown> | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

const RESERVED: ReadonlySet<string> = new Set(["admin", "city", "pol", "polis", "root", "www", "zu"]);

export interface Config {
  readonly quota: Volatile<number>;
  readonly guestQuota: Volatile<number>;
  readonly domain: string;
  readonly seatEditors: Volatile<"coordinators" | "issuer">;
}

const seatEditors: Field<"coordinators" | "issuer"> = (value) => {
  const v = value ?? "coordinators";
  if (v !== "coordinators" && v !== "issuer") throw new ConfigIssue('must be "coordinators" or "issuer"');
  return v;
};

export const Config = fields<Config>({
  quota: field.volatile(field.integer(0, 1_000_000_000_000, 200_000_000)),
  guestQuota: field.volatile(field.integer(0, 1_000_000_000_000, 10_000_000)),
  domain: field.string(""),
  seatEditors: field.volatile(seatEditors),
});

export interface Space {
  readonly did: string;
  readonly name: string | null;
  readonly handle?: string;
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

export function apply(ctx: Context, config: LiveFields<Config>): void {
  const root = ctx.records.storage.root;
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "garden.sqlite"));
  db.exec("create table if not exists names (name text primary key, did text not null unique) strict");
  ctx.effect(() => () => db.close(), "garden names");

  const city = (): string | undefined => ctx.cities.city();
  const storage = ctx.records.storage;

  interface Reading {
    readonly names: Map<string, string>;
    readonly links: Map<string, string>;
    readonly olds: Map<string, string>;
    readonly sites: Map<string, Record<string, unknown>>;
    readonly shorts: Map<string, string | null>;
  }
  let reading: Reading | undefined;
  const read = (): Reading => {
    if (reading) return reading;
    const out: Reading = { names: new Map(), links: new Map(), olds: new Map(), sites: new Map(), shorts: new Map() };
    const c = city();
    const store = c === undefined ? undefined : storage.existing(c);
    if (c !== undefined && store) {
      const linkAt = new Map<string, number>();
      for (const { header } of store.select({ type: LINK_TYPE })) {
        if (header.by !== c || header.to !== c || !V02_ID.test(header.key)) continue;
        const b = bodyOf(store, header);
        if (!b || b.id !== header.key || typeof b.did !== "string" || !isDid(b.did) || b.did.startsWith(STAND_IN)) continue;
        const at = Number(header.at);
        if ((linkAt.get(header.key) ?? -1) >= at) continue;
        linkAt.set(header.key, at);
        out.links.set(header.key, b.did);
      }
      for (const [old, did] of out.links) if (!out.olds.has(did)) out.olds.set(did, old);
      const siteAt = new Map<string, number>();
      for (const type of [NAME_TYPE, SITE_TYPE]) {
        for (const { header } of store.select({ type })) {
          if (header.by !== c || header.to !== c) continue;
          const b = bodyOf(store, header);
          const v02 = b?.v02;
          if (!b || !isMap(v02) || typeof v02.by !== "string" || !V02_ID.test(v02.by)) continue;
          const author = v02.by;
          if (type === NAME_TYPE) {
            if (typeof v02.key === "string" && NAME.test(v02.key) && !RESERVED.has(v02.key)) out.names.set(v02.key, author);
          } else if (v02.key === "site") {
            const at = typeof v02.at === "number" ? v02.at : 0;
            if ((siteAt.get(author) ?? -1) >= at) continue;
            siteAt.set(author, at);
            out.sites.set(author, b);
          }
        }
      }
      for (const old of new Set([...out.names.values(), ...out.sites.keys(), ...out.links.keys()])) {
        const short = old.slice(0, 16);
        out.shorts.set(short, out.shorts.has(short) && out.shorts.get(short) !== old ? null : old);
      }
    }
    reading = out;
    return out;
  };
  const isV02StandIn = (did: string): boolean => did.startsWith(STAND_IN) && V02_ID.test(did.slice(STAND_IN.length));
  const v02Revoked = (old: string): boolean => revokedAt(`${STAND_IN}${old}`) !== undefined;
  const v02Of = (n: string): string | undefined => {
    const old = read().names.get(n) ?? (V02_SHORT.test(n) ? (read().shorts.get(n) ?? undefined) : undefined);
    return old !== undefined && v02Revoked(old) ? undefined : old;
  };
  const oldIdOf = (did: string): string | undefined => {
    const id = did.startsWith(STAND_IN) ? did.slice(STAND_IN.length) : undefined;
    return id !== undefined && V02_ID.test(id) ? id : read().olds.get(did);
  };
  const nowOf = (old: string): string => read().links.get(old) ?? `${STAND_IN}${old}`;

  const officeAt =
    (c: string) =>
    (did: string, at: number): boolean =>
      heldAt(ctx.cities.terms(c), did, "coordinator", at);
  const coordinatorNow = (c: string, did: string): boolean => hasRole(ctx.cities.state(c), did, "coordinator");
  const mayEdit = (c: string, s: Seat, did: string): boolean =>
    did === s.by || (readLive(config.seatEditors) === "coordinators" && coordinatorNow(c, did));
  let seated: Seats | undefined;
  const seats = (): Seats => {
    if (seated) return seated;
    const c = city();
    const held: V02Held[] = [];
    if (c !== undefined) {
      for (const inv of ctx.cities.invitations(c)) {
        if (reservedNameOf(inv.header.key) === undefined && seatLinkOf(inv.header.key) === undefined) continue;
        const store = storage.existing(inv.header.by);
        held.push({ cid: inv.cid, header: inv.header, body: store && bodyOf(store, inv.header) });
      }
      for (const type of SEAT_STEP_TYPES)
        for (const store of storage.holders({ type, to: c }))
          for (const { cid, header } of store.select({ type, to: c })) held.push({ cid, header, body: bodyOf(store, header) });
    }
    seated = seatsOf(held, c ?? "", c === undefined ? undefined : officeAt(c));
    return seated;
  };

  let revocations: Map<string, number> | undefined;
  const revokedMap = (): Map<string, number> => {
    if (revocations) return revocations;
    const out = new Map<string, number>();
    const c = city();
    if (c !== undefined) {
      const counts = officeAt(c);
      for (const store of storage.holders({ type: GARDEN_REVOKE_TYPE, to: c })) {
        const keys = new Set<string>();
        for (const { header } of store.select({ type: GARDEN_REVOKE_TYPE, to: c })) keys.add(header.key);
        for (const key of keys) {
          if (!assignable(key) && !isV02StandIn(key)) continue;
          const top = resolvePath(store.atPath(GARDEN_REVOKE_TYPE, key), storage.lookup).current[0];
          if (!top || top.header.to !== c || top.header.body === null) continue;
          const at = Number(top.header.at);
          if (!counts(store.did, at)) continue;
          const prev = out.get(key);
          if (prev === undefined || at > prev) out.set(key, at);
        }
      }
    }
    revocations = out;
    return out;
  };
  const revokedAt = (did: string): number | undefined => revokedMap().get(did);

  const leftAt = (did: string): number | undefined => {
    const c = city();
    return c === undefined ? undefined : ctx.cities.state(c).left.get(did)?.at;
  };
  const before = (did: string, at: number): boolean => {
    const left = leftAt(did);
    return left !== undefined && at <= left;
  };
  const claimedAt = (did: string, n: string): number => {
    let at = Number.NEGATIVE_INFINITY;
    for (const r of storage.existing(did)?.atPath(NAME_TYPE, n) ?? []) if (r.header.to === city()) at = Math.max(at, Number(r.header.at));
    return at;
  };
  const lapsed = (did: string, n: string): boolean => {
    const at = claimedAt(did, n);
    const rev = revokedAt(did);
    return before(did, at) || (rev !== undefined && at <= rev);
  };
  const taken = (n: string): string | undefined => {
    const row = db.prepare("select did from names where name = ?").get(n);
    const did = row ? String(row.did) : undefined;
    return did === undefined || lapsed(did, n) ? undefined : did;
  };
  const tableName = (did: string): string | undefined => {
    const row = db.prepare("select name from names where did = ?").get(did);
    const n = row ? String(row.name) : undefined;
    return n === undefined || lapsed(did, n) ? undefined : n;
  };
  const reservedFor = (n: string): string | undefined => {
    const s = seats().named(n);
    if (!s) return undefined;
    if (s.claim && before(s.claim.by, s.claim.at)) return undefined;
    if (s.claim?.assigned !== undefined) return s.released ? undefined : s.claim.by;
    if (s.claim) return tableName(s.claim.by) === undefined ? s.claim.by : undefined;
    return storage.now() <= s.until ? seatDid(s.cid) : undefined;
  };
  const holder = (n: string): string | undefined => {
    const had = taken(n);
    if (had !== undefined) return had;
    const old = v02Of(n);
    if (old === undefined) return reservedFor(n);
    const did = nowOf(old);
    return leftAt(did) === undefined ? did : undefined;
  };
  const nameOf = (did: string): string | undefined => {
    const row = tableName(did);
    if (row !== undefined) return row;
    const old = oldIdOf(did);
    if (old !== undefined) {
      if (leftAt(did) !== undefined || v02Revoked(old)) return undefined;
      for (const [n, o] of read().names) if (o === old && taken(n) === undefined) return n;
      return undefined;
    }
    for (const s of seats().list) if (taken(s.name) === undefined && reservedFor(s.name) === did) return s.name;
    return undefined;
  };
  const handle = (n: string): string | undefined => (config.domain === "" ? undefined : `${n}.${config.domain}`);
  const release = (n: string): void => {
    db.prepare("delete from names where name = ?").run(n);
    const h = handle(n);
    if (h) ctx.did.handles.remove(h);
  };

  const resident = (did: string): boolean => {
    const c = city();
    return c !== undefined && ctx.cities.state(c).residents.has(did);
  };
  const used = (did: string): number => ctx.records.recordBytes(did);
  const storedPeople = (): string[] => {
    const c = city();
    if (c === undefined) return [];
    return storage.dids().filter((did) => did !== c && used(did) > 0);
  };
  const quota = city() === undefined ? undefined : ctx.quota;
  const meter = quota?.meter({
    service: "garden",
    id: "records",
    label: "Garden storage",
    unit: "bytes",
    window: "total",
    perPerson: config.quota,
    source: {
      used: (did) => used(did),
      cityUsed: () => storedPeople().reduce((sum, did) => sum + used(did), 0),
      people: () => storedPeople(),
      baseOf: (did) => (resident(did) ? undefined : readLive(config.guestQuota)),
    },
  });
  const quotaOf = (did: string): number => meter?.limit(did) ?? (resident(did) ? readLive(config.quota) : readLive(config.guestQuota));

  const seatCheck = (header: Header): "bad" | "deny" | undefined => {
    const c = city();
    if (c === undefined || header.to !== c) return undefined;
    if (header.type === INVITE_TYPE) {
      const linked = seatLinkOf(header.key);
      if (linked !== undefined) {
        const s = seats().seat(linked);
        return s && !s.claim && mayEdit(c, s, header.by) && coordinatorNow(c, header.by) && storage.now() <= s.until ? undefined : "deny";
      }
      if (header.key.startsWith("seat-link:")) return "bad";
      const n = reservedNameOf(header.key);
      if (n === undefined) return header.key.startsWith("seat:") ? "bad" : undefined;
      if (RESERVED.has(n)) return "bad";
      if (!hasRole(ctx.cities.state(c), header.by, "coordinator")) return "deny";
      revocations = undefined;
      return holder(n) === undefined ? undefined : "deny";
    }
    if (header.type === SEAT_CLAIM_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && Number(header.at) <= s.until ? undefined : "deny";
    }
    if (header.type === SEAT_ASSIGN_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && mayEdit(c, s, header.by) && coordinatorNow(c, header.by) && Number(header.at) <= s.until ? undefined : "deny";
    }
    if (header.type === SEAT_WITHDRAW_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && mayEdit(c, s, header.by) ? undefined : "deny";
    }
    if (header.type === SEAT_RELEASE_TYPE) {
      const s = seats().seat(header.key);
      return s?.claim?.by === header.by ? undefined : "deny";
    }
    const path = header.type.startsWith("site/") ? seatPathOf(header.key) : undefined;
    if (!path) return undefined;
    const s = seats().seat(path.seat);
    return s && mayEdit(c, s, header.by) && !s.claim && storage.now() <= s.until ? undefined : "deny";
  };

  ctx.on("records/check", (header, cid) => {
    if (header.body === null) return undefined;
    if (storage.existing(header.by)?.get(cid) !== undefined) return undefined;
    if (header.by === city()) return undefined;
    if (header.type === GARDEN_REVOKE_TYPE) {
      const c = city();
      if (c === undefined || header.to !== c) return "deny";
      const old = isV02StandIn(header.key) ? header.key.slice(STAND_IN.length) : undefined;
      if (old === undefined && !assignable(header.key)) return "bad";
      if (!coordinatorNow(c, header.by) || resident(header.key)) return "deny";
      if (old !== undefined && read().links.has(old)) return "deny";
      return undefined;
    }
    if (used(header.by) > quotaOf(header.by)) return "full";
    if (header.type.startsWith("seat/") && header.to !== city()) return "deny";
    const seat = seatCheck(header);
    if (seat !== undefined) return seat;
    if (
      header.to === city() &&
      !resident(header.by) &&
      revokedAt(header.by) !== undefined &&
      (header.type === NAME_TYPE || (header.type.startsWith("site/") && !seatPathOf(header.key)))
    )
      return "deny";
    if (header.type !== NAME_TYPE) return undefined;
    if (header.to !== city()) return "deny";
    if (!NAME.test(header.key) || RESERVED.has(header.key)) return "bad";
    const held = holder(header.key);
    const theirs = v02Of(header.key);
    if (taken(header.key) === undefined && theirs !== undefined && nowOf(theirs) === header.by) return undefined;
    return held === undefined || held === header.by ? undefined : "deny";
  });

  ctx.on("records/kept", (header) => {
    const currentCity = city();
    if ((header.to === currentCity || header.by === currentCity) && isPublicPreviewRecordType(header.type)) {
      publicIndex = undefined;
      creatorSiteMetaCache.clear();
    }
    if ((header.type === NAME_TYPE || header.type === SITE_TYPE || header.type === LINK_TYPE) && header.by === city()) reading = undefined;
    if ((header.type === INVITE_TYPE || header.type === ROLE_TYPE || header.type.startsWith("seat/")) && header.to === city())
      seated = undefined;
    if ((header.type === ROLE_TYPE || header.type === GARDEN_REVOKE_TYPE) && header.to === city()) {
      revocations = undefined;
      const rows = db.prepare("select name, did from names").all();
      for (const row of rows) if (lapsed(String(row.did), String(row.name))) release(String(row.name));
    }
    if (header.type !== NAME_TYPE || header.to !== city() || !NAME.test(header.key)) return;
    if (header.body === null) {
      if (taken(header.key) === header.by) release(header.key);
      return;
    }
    const row = db.prepare("select name from names where did = ?").get(header.by);
    const before = row ? String(row.name) : undefined;
    if (before !== undefined && before !== header.key) release(before);
    db.prepare("insert into names (name, did) values (?, ?) on conflict (name) do update set did = excluded.did").run(
      header.key,
      header.by,
    );
    const h = handle(header.key);
    if (h) ctx.did.handles.set(h, header.by);
  });

  const seatRecordEntry = (
    cid: string,
    c: string,
    type: string,
    field: string,
  ): { readonly body: Record<string, unknown>; readonly at?: number } | undefined => {
    const s = seats().seat(cid);
    if (!s) return undefined;
    const key = seatKey(cid, field);
    const counts = officeAt(c);
    let best: { store: PersonStore; header: Header; cid: Cid } | undefined;
    for (const store of storage.holders({ type, to: c, key })) {
      for (const r of store.atPath(type, key)) {
        const at = Number(r.header.at);
        if (r.header.to !== c || (r.header.by !== s.by && !counts(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
        const was = best && Number(best.header.at);
        if (was === undefined || at > was || (at === was && r.cid.compare(best?.cid ?? r.cid) > 0))
          best = { store, header: r.header, cid: r.cid };
      }
    }
    return best ? { body: bodyOf(best.store, best.header) ?? {}, at: Number(best.header.at) } : undefined;
  };

  const siteRecordEntry = (
    did: string,
    field: "site" | "card",
  ): { readonly body: Record<string, unknown>; readonly at?: number } | undefined => {
    const type = field === "site" ? SITE_TYPE : "site/card";
    const c = city();
    if (c === undefined) return undefined;
    const seat = seatOfDid(did);
    if (seat !== undefined) return seatRecordEntry(seat, c, type, field);
    if (!did.startsWith(STAND_IN)) {
      const store = storage.existing(did);
      const rev = revokedAt(did);
      const own = store
        ?.atPath(type, field)
        .find((r) => r.header.to === c && r.header.by === did && (rev === undefined || Number(r.header.at) > rev));
      if (store && own) return { body: bodyOf(store, own.header) ?? {}, at: Number(own.header.at) };
      for (const s of seats().list) {
        if (s.claim?.by !== did) continue;
        const got = seatRecordEntry(s.cid, c, type, field);
        if (got) return got;
      }
    }
    if (field === "card") return undefined;
    const old = oldIdOf(did);
    if (old === undefined || v02Revoked(old)) return undefined;
    const v02Body = read().sites.get(old);
    if (!v02Body) return undefined;
    const v02At = isMap(v02Body.v02) && typeof v02Body.v02.at === "number" ? v02Body.v02.at : undefined;
    return { body: v02Body, ...(v02At ? { at: v02At } : {}) };
  };

  const siteRecord = (did: string, field: "site" | "card"): Record<string, unknown> | undefined => siteRecordEntry(did, field)?.body;

  const resolvePersonDid = (did: string): string => {
    const seat = seatOfDid(did);
    if (seat !== undefined) {
      const s = seats().seat(seat);
      if (s?.claim && !s.released) return s.claim.by;
      return did;
    }
    if (isV02StandIn(did)) return nowOf(did.slice(STAND_IN.length));
    return did;
  };

  const equivalentDidsOf = (did: string): ReadonlySet<string> => {
    const canonical = resolvePersonDid(did);
    const out = new Set<string>([did, canonical]);
    const old = oldIdOf(canonical);
    if (old !== undefined) out.add(`${STAND_IN}${old}`);
    for (const s of seats().list) {
      if (!s.released && s.claim?.by === canonical) out.add(seatDid(s.cid));
    }
    return out;
  };

  const resolvePerson = (did: string): ResolvedPersonRef => {
    const canonical = resolvePersonDid(did);
    const h = nameOf(canonical) ?? nameOf(did);
    const card = siteRecord(canonical, "card");
    const cardName = typeof card?.name === "string" ? card.name.trim() : "";
    return {
      did: canonical,
      ...(h ? { handle: h } : {}),
      ...(cardName ? { name: cardName } : {}),
    };
  };

  const gardenPageEntriesOf = (
    did: string,
    index?: Record<string, unknown>,
  ): readonly { readonly key: string; readonly slug?: string; readonly title: string; readonly text: string }[] => {
    const c = city();
    const store = c === undefined ? undefined : storage.existing(did);
    if (!c || !store) return [];
    const listedKeys = Array.isArray(index?.pages)
      ? new Set([
          ...index.pages.filter((k): k is string => typeof k === "string" && k.trim() !== ""),
          ...(typeof index.root === "string" && index.root.trim() !== "" ? [index.root] : []),
        ])
      : undefined;
    const rev = revokedAt(did);
    const items: {
      readonly key: string;
      readonly slug?: string;
      readonly title: string;
      readonly text: string;
      readonly order: number;
      readonly at: number;
    }[] = [];
    for (const { header } of store.select({ type: "site/page", to: c })) {
      if (header.by !== did || header.body === null) continue;
      if (listedKeys && !listedKeys.has(header.key)) continue;
      const at = Number(header.at);
      if (rev !== undefined && at <= rev) continue;
      const top = resolvePath(store.atPath("site/page", header.key), storage.lookup).current[0];
      if (!top || top.header.body === null || Number(top.header.at) !== at) continue;
      const b = bodyOf(store, top.header);
      if (!b || typeof b.title !== "string" || typeof b.text !== "string") continue;
      const order = typeof b.order === "number" && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
      const slug = typeof b.slug === "string" ? b.slug : undefined;
      items.push({ key: header.key, ...(slug ? { slug } : {}), title: b.title, text: b.text, order, at });
    }
    items.sort((a, b) => a.order - b.order || b.at - a.at);
    return items.map(({ key, slug, title, text }) => ({ key, ...(slug ? { slug } : {}), title, text }));
  };

  const resolveGardenSite = (did: string): GardenSiteRouteInfo | undefined => {
    const canonical = resolvePersonDid(did);
    if (leftAt(canonical) !== undefined) return undefined;
    const h = nameOf(canonical) ?? nameOf(did);
    const index = siteRecord(canonical, "site");
    const pages = index && index.kind !== "static" ? gardenPageEntriesOf(canonical, index) : undefined;
    return inspectGardenSiteRoutes({
      did: canonical,
      handle: h,
      index,
      pages,
    });
  };

  const activeGardens = (): readonly ActiveGardenSummary[] => {
    const candidates = new Set<string>();
    for (const row of db.prepare("select name from names").all()) {
      const n = String(row.name).toLowerCase();
      if (NAME.test(n)) candidates.add(n);
    }
    for (const s of seats().list) {
      const n = s.name.toLowerCase();
      if (NAME.test(n)) candidates.add(n);
    }
    const r = read();
    for (const n of r.names.keys()) if (NAME.test(n)) candidates.add(n);

    const out: ActiveGardenSummary[] = [];
    for (const who of [...candidates].sort()) {
      const did = holder(who);
      if (!did) continue;
      const entry = siteRecordEntry(did, "site");
      const index = entry?.body;
      if (!index || index.off === true || (index.kind !== "static" && index.kind !== "garden")) continue;
      const card = siteRecord(did, "card");
      const snap = isMap(index.coverSnap) ? index.coverSnap : undefined;
      const cardName = typeof card?.name === "string" ? card.name.trim() : "";
      const snapHead = typeof snap?.headline === "string" ? snap.headline.trim() : "";
      const cardBio = typeof card?.bio === "string" ? card.bio.trim() : "";
      const snapSub = typeof snap?.subline === "string" ? snap.subline.trim() : "";
      const subpaths = index.kind === "static" && isMap(index.files) ? canonicalGardenSubpaths(index.files) : [];
      const lastmod = isoDateOf(entry.at);
      out.push({
        handle: who,
        did,
        name: cardName || snapHead || `@${who}`,
        bio: cardBio || snapSub,
        ...(lastmod ? { lastmod } : {}),
        subpaths,
      });
    }
    return out;
  };

  const seoCityContext = (pubIdx?: PublicIndex): SeoCityContext => {
    const card = ctx.cities.card();
    const site = siteOf(ctx.cities.site());
    const cityName = card?.name.trim() ?? "";
    const cityTagline = cityName === "" ? "" : (card?.tagline?.trim() ?? "");
    const cityAbout = card?.about?.trim() ?? "";
    const logoHash = card?.logo ? createHash("sha256").update(card.logo).digest("hex").slice(0, 16) : undefined;
    const logoPath = logoHash ? `/.well-known/pol-head/logo?v=${logoHash}` : undefined;
    const ogImagePath = card?.logo && logoHash && iconTypeOf(card.logo) ? `/.well-known/pol-head/og.png?v=${logoHash}` : undefined;
    const currentCity = city();
    return {
      ...(site ? { site } : {}),
      ...(currentCity ? { cityDid: currentCity } : {}),
      cityName,
      cityTagline,
      cityAbout,
      ...(logoPath ? { logoPath } : {}),
      ...(ogImagePath ? { ogImagePath } : {}),
      now: storage.now(),
      resolvePerson,
      activeGardens,
      resolveGardenSite: pubIdx?.resolveGardenSite ?? resolveGardenSite,
    };
  };

  const cidOf = (file: unknown) => {
    if (!isMap(file)) return undefined;
    const ref = isMap(file.blob) ? file.blob.ref : undefined;
    return ref instanceof Cid ? ref : typeof file.hash === "string" && file.hash.startsWith("b") ? Cid.parse(file.hash) : undefined;
  };
  const readPreviewFile = async (file: unknown, limit: number, prefix = false) => {
    const cid = cidOf(file);
    if (!cid) return undefined;
    const blob = await ctx.records.openBlob(cid);
    if (!blob) return undefined;
    try {
      if (blob.size <= limit) return await blob.file.readFile();
      if (!prefix) return undefined;
      const bytes = new Uint8Array(limit);
      const { bytesRead } = await blob.file.read(bytes, 0, limit, 0);
      return bytes.subarray(0, bytesRead);
    } finally {
      await blob.file.close();
    }
  };
  const MAX_CREATOR_META_CACHE_ITEMS = 256;
  interface CachedCreatorSiteMeta {
    readonly key: string;
    readonly authorName: string;
    readonly bio: string;
    readonly iconPath?: string;
    readonly image?: Picture;
    readonly icon?: Picture;
    readonly sameAs: readonly string[];
  }
  const creatorSiteMetaCache = new Map<string, CachedCreatorSiteMeta>();
  const manuscriptCache: ManuscriptCache = new Map();
  let publicIndex: PublicIndex | undefined;
  let publicIndexChainHead: string | undefined;
  const readPublicIndex = () => {
    const c = city();
    if (c === undefined) return undefined;
    const currentHead = ctx.cities.chain(c).chain.at(-1)?.cid.toString();
    if (!publicIndex || publicIndexChainHead !== currentHead) {
      publicIndexChainHead = currentHead;
      publicIndex = buildPublicIndex(storage, c, ctx.cities.state(c), ctx.cities.terms(c), { resolveGardenSite });
    }
    return publicIndex;
  };
  const resolveCreatorSiteMeta = async (
    who: string,
    did: string,
    siteEntry: { readonly body: Record<string, unknown>; readonly at?: number },
    cardEntry: { readonly body: Record<string, unknown>; readonly at?: number } | undefined,
  ): Promise<CachedCreatorSiteMeta | undefined> => {
    const index = siteEntry.body;
    const card = cardEntry?.body;
    const currentSite = ctx.cities.site();
    const key = `${who}|${did}|${siteEntry.at ?? 0}|${cardEntry?.at ?? 0}|${currentSite ?? ""}`;
    const hit = creatorSiteMetaCache.get(who);
    if (hit && hit.key === key) {
      creatorSiteMetaCache.delete(who);
      creatorSiteMetaCache.set(who, hit);
      return hit;
    }
    const rootPreview = await gardenPreview(who, "/", index, card, currentSite, readPreviewFile);
    if (!rootPreview) return undefined;
    const snap = isMap(index.coverSnap) ? index.coverSnap : undefined;
    const authorName =
      rootPreview.page.author ||
      (typeof card?.name === "string" && card.name.trim() ? card.name.trim() : "") ||
      (typeof snap?.headline === "string" && snap?.headline.trim() ? snap.headline.trim() : "") ||
      rootPreview.page.title ||
      `@${who}`;
    const bio =
      rootPreview.page.description ||
      (typeof card?.bio === "string" && card.bio.trim() ? card.bio.trim() : "") ||
      (typeof snap?.subline === "string" && snap?.subline.trim() ? snap.subline.trim() : "");
    const iconPath = rootPreview.page.icon?.href ?? rootPreview.page.image?.path;
    const entry: CachedCreatorSiteMeta = {
      key,
      authorName,
      bio,
      ...(iconPath ? { iconPath } : {}),
      ...(rootPreview.image ? { image: rootPreview.image } : {}),
      ...(rootPreview.icon ? { icon: rootPreview.icon } : {}),
      sameAs: rootPreview.sameAs ?? [],
    };
    if (creatorSiteMetaCache.size >= MAX_CREATOR_META_CACHE_ITEMS) {
      const oldest = creatorSiteMetaCache.keys().next().value;
      if (oldest !== undefined) creatorSiteMetaCache.delete(oldest);
    }
    creatorSiteMetaCache.set(who, entry);
    return entry;
  };
  const readBlobBytes = async (cid: Cid, limit: number): Promise<Uint8Array | undefined> => {
    const blob = await ctx.records.openBlob(cid);
    if (!blob) return undefined;
    try {
      if (blob.size > limit) return undefined;
      return await blob.file.readFile();
    } finally {
      await blob.file.close();
    }
  };
  const preview = async (path: string, lang?: string): Promise<Preview | undefined> => {
    try {
      const [name = "", ...parts] = path.slice(2).split("/");
      const who = name.toLowerCase();
      if (!NAME.test(who) || parts.length > 24 || path.length > 2048 || /%(?:2e|2f|5c)|\\|\/\.\.?(?:\/|$)/i.test(path)) return undefined;
      const did = holder(who);
      if (!did) return undefined;
      const siteEntry = siteRecordEntry(did, "site");
      const index = siteEntry?.body;
      if (!siteEntry || !index || index.off === true || (index.kind !== "static" && index.kind !== "garden")) return undefined;
      const decodedParts = parts.filter(Boolean).map(decodeURIComponent);
      const subpath = decodedParts.length === 0 ? "/" : `/${decodedParts.join("/")}`;
      const cardEntry = siteRecordEntry(did, "card");
      const card = cardEntry?.body;
      const pubIdx = readPublicIndex();
      const canonicalDid = resolvePersonDid(did);
      const staticFiles = index.kind === "static" && isMap(index.files) ? index.files : undefined;
      const staticLeaf = staticFiles ? sitePath(staticFiles, subpath) : undefined;
      const nativeEntries =
        index.kind === "garden" && (subpath === "/" || decodedParts.length === 1) ? gardenPageEntriesOf(canonicalDid, index) : [];
      const nativeSubpage =
        index.kind === "garden" && decodedParts.length === 1
          ? nativeEntries.find((p) => p.key === decodedParts[0] || p.slug === decodedParts[0])
          : undefined;

      if (subpath === "/" || staticLeaf !== undefined || nativeSubpage !== undefined) {
        const cityCtx = subpath === "/" ? seoCityContext(pubIdx) : undefined;
        const creditedWorks =
          subpath === "/" && pubIdx
            ? await creditedWorksForDids(pubIdx, equivalentDidsOf(did), readBlobBytes, manuscriptCache, cityCtx)
            : [];
        const gardenPages = index.kind === "garden" && subpath === "/" ? nativeEntries.map(({ title, text }) => ({ title, text })) : [];
        return await gardenPreview(who, subpath, index, card, ctx.cities.site(), readPreviewFile, {
          creditedWorks,
          gardenPages,
          ...(nativeSubpage && decodedParts[0]
            ? { nativePage: { segment: decodedParts[0], title: nativeSubpage.title, text: nativeSubpage.text } }
            : {}),
        });
      }

      if (decodedParts[0] === "articles" && (decodedParts.length === 1 || decodedParts.length === 2) && pubIdx) {
        const slug = decodedParts[1];
        const siteRoute = (pubIdx.resolveGardenSite ?? resolveGardenSite)(did);
        if (!canServeGardenArticlePath(siteRoute, slug)) return undefined;
        const siteMeta = await resolveCreatorSiteMeta(who, did, siteEntry, cardEntry);
        return await gardenPublicationRoutePreview(pubIdx, readBlobBytes, {
          handle: who,
          ownerDids: equivalentDidsOf(did),
          authorName: siteMeta?.authorName ?? `@${who}`,
          siteDescription: siteMeta?.bio ?? "",
          ...(siteMeta?.image ? { siteImage: siteMeta.image } : {}),
          ...(siteMeta?.icon ? { siteIcon: siteMeta.icon } : {}),
          ...(slug !== undefined ? { slug } : {}),
          ...(lang ? { lang } : {}),
          city: seoCityContext(pubIdx),
          cache: manuscriptCache,
        });
      }

      return undefined;
    } catch {
      return undefined;
    }
  };
  const publicPreview = async (path: string, lang?: string): Promise<Preview | undefined> => {
    try {
      const idx = readPublicIndex();
      return idx
        ? await publicRoutePreview(path, idx, readBlobBytes, {
            ...(lang ? { lang } : {}),
            city: seoCityContext(idx),
            cache: manuscriptCache,
          })
        : undefined;
    } catch {
      return undefined;
    }
  };
  ctx.on(
    "head/preview",
    async (path, options) => (path.startsWith("/@") ? await preview(path, options?.lang) : await publicPreview(path, options?.lang))?.page,
  );
  ctx.on("head/sitemap", async () => {
    try {
      const idx = readPublicIndex();
      return idx ? await buildPublicSitemapEntries(idx, seoCityContext(idx), readBlobBytes, manuscriptCache) : undefined;
    } catch {
      return undefined;
    }
  });
  const resolveActiveCreator = async (
    rawHandle: string,
    options?: { readonly includeCreditedWorks?: boolean; readonly city?: SeoCityContext },
  ) => {
    const who = rawHandle.toLowerCase();
    if (!NAME.test(who)) return undefined;
    const did = holder(who);
    if (!did) return undefined;
    const siteEntry = siteRecordEntry(did, "site");
    const index = siteEntry?.body;
    if (!siteEntry || !index || index.off === true || (index.kind !== "static" && index.kind !== "garden")) return undefined;
    const cardEntry = siteRecordEntry(did, "card");
    const siteMeta = await resolveCreatorSiteMeta(who, did, siteEntry, cardEntry);
    if (!siteMeta) return undefined;
    const pubIdx = readPublicIndex();
    const dids = equivalentDidsOf(did);
    const creditedWorks =
      options?.includeCreditedWorks && pubIdx ? await creditedWorksForDids(pubIdx, dids, readBlobBytes, manuscriptCache, options.city) : [];
    const subpaths = index.kind === "static" && isMap(index.files) ? canonicalGardenSubpaths(index.files) : [];
    return {
      handle: who,
      dids,
      authorName: siteMeta.authorName,
      bio: siteMeta.bio,
      subpaths,
      sameAs: siteMeta.sameAs,
      creditedWorks,
      ...(siteMeta.iconPath ? { iconPath: siteMeta.iconPath } : {}),
      pubIdx,
    };
  };
  ctx.on("head/llms", async (options) => {
    try {
      const idx = readPublicIndex();
      const cityCtx = seoCityContext(idx);
      if (options?.handle !== undefined) {
        const creator = await resolveActiveCreator(options.handle, { includeCreditedWorks: true, city: cityCtx });
        if (!creator) return undefined;
        return buildCreatorLlmsTxt({
          handle: creator.handle,
          authorName: creator.authorName,
          bio: creator.bio,
          subpaths: creator.subpaths,
          sameAs: creator.sameAs,
          creditedWorks: creator.creditedWorks,
          city: cityCtx,
        });
      }
      if (!idx) return undefined;
      return options?.full
        ? await buildCityLlmsFullTxt(idx, cityCtx, readBlobBytes, manuscriptCache)
        : await buildCityLlmsTxt(idx, cityCtx, readBlobBytes, manuscriptCache);
    } catch {
      return undefined;
    }
  });
  ctx.on("head/feed", async (options) => {
    try {
      const idx = readPublicIndex();
      const cityCtx = seoCityContext(idx);
      if (options?.handle !== undefined) {
        const creator = await resolveActiveCreator(options.handle);
        if (!creator?.pubIdx) return undefined;
        return await buildCreatorFeedDocument({
          handle: creator.handle,
          dids: creator.dids,
          authorName: creator.authorName,
          bio: creator.bio,
          ...(creator.iconPath ? { iconPath: creator.iconPath } : {}),
          ...(options.scope ? { scope: options.scope } : {}),
          index: creator.pubIdx,
          city: cityCtx,
          readBlob: readBlobBytes,
          cache: manuscriptCache,
        });
      }
      return idx ? await buildCityFeedDocument(idx, cityCtx, readBlobBytes, manuscriptCache) : undefined;
    } catch {
      return undefined;
    }
  });
  ctx.on("head/agent-pages", async () => {
    try {
      const idx = readPublicIndex();
      return idx ? await buildPublicAgentPages(idx, seoCityContext(idx), readBlobBytes, manuscriptCache) : undefined;
    } catch {
      return undefined;
    }
  });
  const site = async ([name = "", ...path]: string[]): Promise<Response> => {
    const did = holder(name.toLowerCase());
    const index = did === undefined ? undefined : siteRecord(did, "site");
    if (index?.kind !== "static" || index.off === true || !isMap(index.files)) return problem(404, "no uploaded site here");
    const files = index.files;
    const want = `/${path.join("/")}`;
    let at = sitePath(files, want);
    let status = 200;
    if (at === undefined && isMap(files["/404.html"])) {
      at = "/404.html";
      status = 404;
    }
    const file = at === undefined ? undefined : (files[at] as Record<string, unknown>);
    const cid = cidOf(file);
    const held = cid === undefined ? undefined : await ctx.records.openBlob(cid);
    if (!file || !held) return problem(404, "no such file in this site");
    const body = Readable.toWeb(held.file.createReadStream({ start: 0 })) as ReadableStream<Uint8Array>;
    return new Response(body, {
      status,
      headers: {
        "content-type": typeof file.mime === "string" && file.mime !== "" ? file.mime : "application/octet-stream",
        "content-length": String(held.size),
        "content-security-policy": SANDBOX,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      },
    });
  };

  ctx.http.mount({
    path: "pol-garden/",
    methods: ["GET", "HEAD"],
    async handle(req, rest) {
      if (rest.startsWith("preview/") || rest.startsWith("icon/") || rest.startsWith("public-preview/")) {
        const data = rest.startsWith("public-preview/")
          ? await publicPreview(`/${rest.slice("public-preview/".length)}`)
          : await preview(`/@${rest.slice(rest.indexOf("/") + 1)}`);
        const image = rest.startsWith("icon/") ? data?.icon : data?.image;
        if (!image || new URL(req.url).searchParams.get("v") !== image.version) return problem(404, "Picture not found");
        return new Response(req.method === "HEAD" ? null : image.bytes.slice(), {
          headers: {
            "content-type": image.type,
            "content-length": String(image.bytes.length),
            "x-content-type-options": "nosniff",
            "cache-control": "no-cache",
            etag: `"${image.version}"`,
          },
        });
      }
      if (req.method !== "GET") return problem(405, "Method not allowed");
      const [what, arg = ""] = rest.split("/").map(decodeURIComponent);
      if (what === "name") {
        const did = holder(arg.toLowerCase());
        if (!did) return problem(404, "no one holds this name");
        return new Response(did, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
      }
      if (what === "site") return site(rest.split("/").slice(1).map(decodeURIComponent));
      if (what === "of" && (isDid(arg) || oldIdOf(arg) !== undefined)) {
        const name = nameOf(arg) ?? null;
        const h = name === null ? undefined : handle(name);
        const space: Space = {
          did: arg,
          name,
          ...(h === undefined ? {} : { handle: h }),
          used: used(arg),
          quota: quotaOf(arg),
          resident: resident(arg),
        };
        return new Response(JSON.stringify(space), { status: 200, headers: { "content-type": "application/json", ...CORS } });
      }
      return problem(404, "nothing here");
    },
  });
}
