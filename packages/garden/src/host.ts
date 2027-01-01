import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { photoFileName, rasterPhotoType } from "@pol/app-kit";
import { compilePersonalStaticSite, computeGardenSiteInputHash } from "@pol/app-kit/garden-compiler";
import {
  type ArchiveMaterialItem,
  archiveSlugTitleOf,
  assignable,
  type CachedCompiledWorkPages,
  type CachedRenderedEdition,
  type CardLink,
  type CompiledPersonalStaticSite,
  type CompiledStaticAsset,
  defaultPublicEdition,
  type EventInitiatorCity,
  eventInitiatorDids,
  eventSlug,
  GARDEN_REVOKE_TYPE,
  type GardenCreditActor,
  type GardenEventInput,
  type GardenEvergreenPageInput,
  type GardenImageMeta,
  type GardenSetInput,
  type GardenSiteRouteInfo,
  type GardenStaticThemeInput,
  type GardenThemeStaticAsset,
  type GardenWorkEditionInput,
  type GardenWorkInput,
  type GardenWorkTaxonomy,
  inspectGardenSiteRoutes,
  isPublicOriginalArticleCandidate,
  normalizeArticleLang,
  parseHeld,
  reservedNameOf,
  resolvePublicOriginalArticle,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_STEP_TYPES,
  SEAT_WITHDRAW_TYPE,
  type Seat,
  type Seats,
  SITE_WORK_TYPE,
  SiteWorks,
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
import type { SitemapCatalog } from "@pol/city-head/head";
import { iconTypeOf, pictureSize } from "@pol/contract/logo";
import { recordSlug } from "@pol/contract/routes";
import type { PersonStore } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  Cid,
  decode,
  type Header,
  hasRole,
  heldAt,
  INVITE_TYPE,
  isDid,
  RAW,
  ROLE_TYPE,
  resolvePath,
  sha256,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { buildCityFeedDocument, buildCityLlmsFullTxt, buildCityLlmsTxt, buildPublicAgentPages } from "./aeo.ts";
import { createArticleDelivery } from "./article-delivery.ts";
import { buildFeedPostsDocument } from "./feed-seo.ts";
import { renderGardenOgPng } from "./og-card.ts";
import {
  applyPublicIndexRecord,
  archiveImageUrl,
  buildPublicIndex,
  buildPublicSitemapEntries,
  buildPublicSitemapParts,
  createPublicIndexCache,
  eventEndOf,
  isPublicPreviewRecordType,
  type Preview,
  type PublicIndex,
  type PublicIndexIncrementalCache,
  publicImageBlock,
  publicRoutePreview,
  warmPublicRecaps,
} from "./public-preview.ts";
import {
  type ActiveGardenSummary,
  BCP47_LANG,
  isoLastmodOf,
  loadCachedManuscript,
  type ManuscriptCache,
  markdownTokensOf,
  prefersMarkdown,
  type ResolvedPersonRef,
  resolveWorkCredits,
  retiredHandleHost,
  type SeoCityContext,
  siteOf,
  workCreditsPerson,
  workEditionCredits,
} from "./seo.ts";
import { buildSitemapCatalog, catalogFileEntries, catalogIndexEntries, type GardenSitemapSource } from "./sitemap-catalog.ts";

export const name = "garden";
export const inject = ["http", "records", "cities", "did", "quota"];

export const NAME_TYPE = "garden/name";
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const SITE_TYPE = "site/index";
const CARD_TYPE = "site/card";
const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
const V02_SHORT = /^[0-9a-f]{16}$/;
const SANDBOX =
  "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation";
const THEME_TEMPLATE = /^\/(?:templates\/)?(home|post|page|tag)\.html$/i;
const MAX_INLINE_STATIC_FILE_BYTES = 4 * 1024 * 1024;
const MAX_PUBLIC_ARTICLE_BYTES = 524_288;
const MAX_EDITION_CACHE_ITEMS = 2048;
const MAX_OG_CARD_CACHE_ITEMS = 1024;
const MAX_IMAGE_DIM_CACHE_ITEMS = 1024;

const isMap = (x: unknown): x is ValueMap => x !== null && typeof x === "object" && !Array.isArray(x);

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

function webpSize(bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  if (bytes.length < 30) return undefined;
  const tag = (i: number) => String.fromCharCode(bytes[i] ?? 0, bytes[i + 1] ?? 0, bytes[i + 2] ?? 0, bytes[i + 3] ?? 0);
  if (tag(0) !== "RIFF" || tag(8) !== "WEBP") return undefined;
  const u16 = (i: number) => (bytes[i] ?? 0) | ((bytes[i + 1] ?? 0) << 8);
  const u24 = (i: number) => u16(i) | ((bytes[i + 2] ?? 0) << 16);
  const chunk = tag(12);
  if (chunk === "VP8X") return { w: u24(24) + 1, h: u24(27) + 1 };
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const bits = (u16(21) | (u16(23) << 16)) >>> 0;
    return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === "VP8 " && ((bytes[20] ?? 1) & 1) === 0 && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
    return { w: u16(26) & 0x3fff, h: u16(28) & 0x3fff };
  }
  return undefined;
}

function detectImageDims(bytes: Uint8Array): { readonly w: number; readonly h: number; readonly mime: string } | undefined {
  for (const mime of ["image/jpeg", "image/png", "image/webp"] as const) {
    const size = mime === "image/webp" ? webpSize(bytes) : pictureSize(mime, bytes);
    if (size && size.w > 0 && size.h > 0 && size.w <= 8192 && size.h <= 8192) {
      return { w: size.w, h: size.h, mime };
    }
  }
  return undefined;
}

function boundedSet<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  if (map.has(key)) map.delete(key);
  else if (map.size >= max) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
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

interface LargeStaticBlobEntry {
  readonly cid: Cid;
  readonly mime: string;
}

interface CachedCompiledHandleSite {
  readonly inputHash: string;
  readonly compiled: CompiledPersonalStaticSite;
  readonly unclaimedSeat: boolean;
  readonly largeStaticBlobs: ReadonlyMap<string, LargeStaticBlobEntry>;
  readonly lastCompileMs: number;
  readonly lastmod?: string | undefined;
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
    readonly sites: Map<string, ValueMap>;
    readonly cards: Map<string, ValueMap>;
    readonly shorts: Map<string, string | null>;
  }
  let reading: Reading | undefined;
  const read = (): Reading => {
    if (reading) return reading;
    const out: Reading = {
      names: new Map(),
      links: new Map(),
      olds: new Map(),
      sites: new Map(),
      cards: new Map(),
      shorts: new Map(),
    };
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
      const cardAt = new Map<string, number>();
      for (const type of [NAME_TYPE, SITE_TYPE, CARD_TYPE]) {
        for (const { header } of store.select({ type })) {
          if (header.by !== c || header.to !== c) continue;
          const b = bodyOf(store, header);
          const v02 = b?.v02;
          if (!b || !isMap(v02) || typeof v02.by !== "string" || !V02_ID.test(v02.by)) continue;
          const author = v02.by;
          if (type === NAME_TYPE) {
            if (typeof v02.key === "string" && NAME.test(v02.key) && !RESERVED.has(v02.key)) out.names.set(v02.key, author);
          } else if (type === SITE_TYPE && v02.key === "site") {
            const at = typeof v02.at === "number" ? v02.at : 0;
            if ((siteAt.get(author) ?? -1) >= at) continue;
            siteAt.set(author, at);
            out.sites.set(author, b);
          } else if (type === CARD_TYPE && v02.key === "card") {
            const at = typeof v02.at === "number" ? v02.at : 0;
            if ((cardAt.get(author) ?? -1) >= at) continue;
            cardAt.set(author, at);
            out.cards.set(author, b);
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
      heldAt(ctx.cities.terms(c), did, "coordinator", at) || (c !== "" && did === c);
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

  const compiledSites = new Map<string, CachedCompiledHandleSite>();
  const workPageCachesByHandle = new Map<string, Map<string, CachedCompiledWorkPages>>();
  const lockedWorkSlugsByDid = new Map<string, Map<string, string>>();
  const dirtyHandles = new Set<string>();
  let allHandlesDirty = false;
  const handlesByDid = new Map<string, Set<string>>();
  const handlesByWorkKey = new Map<string, Set<string>>();
  const handlesByEventRef = new Map<string, Set<string>>();
  const handlesByChannelRef = new Map<string, Set<string>>();
  const handlesByBlobCid = new Map<string, Set<string>>();
  const sharedEditionCache = new Map<string, CachedRenderedEdition>();
  const sharedOgCardCache = new Map<string, Uint8Array>();
  const imageDimsCache = new Map<string, { readonly w: number; readonly h: number; readonly mime: string } | null>();

  const evictCompiledHandle = (n: string): void => {
    const lower = n.toLowerCase();
    compiledSites.delete(lower);
    workPageCachesByHandle.delete(lower);
    dirtyHandles.delete(lower);
  };

  const addHandleIndex = (map: Map<string, Set<string>>, key: string | undefined, who: string): void => {
    if (!key) return;
    let set = map.get(key);
    if (!set) {
      set = new Set();
      map.set(key, set);
    }
    set.add(who);
  };

  const markHandlesFromSet = (set: ReadonlySet<string> | undefined): boolean => {
    if (!set || set.size === 0) return false;
    for (const h of set) dirtyHandles.add(h);
    return true;
  };

  const markHandlesForDid = (did: string): boolean => {
    let matched = false;
    const canonical = resolvePersonDid(did);
    for (const target of [did, canonical]) {
      const h = nameOf(target);
      if (h) {
        dirtyHandles.add(h.toLowerCase());
        matched = true;
      }
      if (markHandlesFromSet(handlesByDid.get(target))) matched = true;
    }
    return matched;
  };

  const release = (n: string): void => {
    db.prepare("delete from names where name = ?").run(n);
    evictCompiledHandle(n);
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

  ctx.on("blobs/stored", (cid) => {
    const key = cid.toString();
    publicIndexCache?.presentBlobs.add(key);
    if (publicIndex?.publicArticles?.pendingBlobCids.some((c) => c.toString() === key)) {
      publicIndex = undefined;
    }
    const waiting = handlesByBlobCid.get(key);
    if (waiting && waiting.size > 0) {
      for (const who of waiting) dirtyHandles.add(who);
    } else {
      allHandlesDirty = true;
    }
  });

  ctx.on("records/kept", (header, cid) => {
    const currentCity = city();
    if (publicIndexCache && currentCity && publicIndexCache.city === currentCity) {
      applyPublicIndexRecord(publicIndexCache, storage, header, cid);
    }
    if (header.type === NAME_TYPE && header.to === currentCity && NAME.test(header.key)) {
      if (header.body === null) {
        if (taken(header.key) === header.by) release(header.key);
      } else {
        const row = db.prepare("select name from names where did = ?").get(header.by);
        const prevName = row ? String(row.name) : undefined;
        if (prevName !== undefined && prevName !== header.key) release(prevName);
        db.prepare("insert into names (name, did) values (?, ?) on conflict (name) do update set did = excluded.did").run(
          header.key,
          header.by,
        );
        dirtyHandles.add(header.key.toLowerCase());
        const h = handle(header.key);
        if (h) ctx.did.handles.set(h, header.by);
      }
    }
    if (
      (header.type === NAME_TYPE || header.type === SITE_TYPE || header.type === CARD_TYPE || header.type === LINK_TYPE) &&
      header.by === currentCity
    ) {
      reading = undefined;
      allHandlesDirty = true;
    }
    if ((header.type === INVITE_TYPE || header.type === ROLE_TYPE || header.type.startsWith("seat/")) && header.to === currentCity) {
      seated = undefined;
      allHandlesDirty = true;
    }
    if ((header.type === ROLE_TYPE || header.type === GARDEN_REVOKE_TYPE) && header.to === currentCity) {
      revocations = undefined;
      allHandlesDirty = true;
      if (header.type === GARDEN_REVOKE_TYPE) {
        for (const who of handlesByDid.get(header.key) ?? []) evictCompiledHandle(who);
      }
      const rows = db.prepare("select name, did from names").all();
      for (const row of rows) if (lapsed(String(row.did), String(row.name))) release(String(row.name));
    }
    if ((header.to === currentCity || header.by === currentCity) && isPublicPreviewRecordType(header.type)) {
      publicIndex = undefined;
      if (header.type.startsWith("site/") || header.type === NAME_TYPE) {
        const sp = seatPathOf(header.key);
        if (sp) {
          const s = seats().seat(sp.seat);
          if (s) dirtyHandles.add(s.name.toLowerCase());
          else allHandlesDirty = true;
        } else {
          markHandlesForDid(header.by);
        }
      } else if (header.type === "arc/article") {
        let hit = markHandlesForDid(header.by);
        const recStore = storage.existing(header.by);
        const b = recStore ? bodyOf(recStore, header) : undefined;
        if (b) {
          const wKey = typeof b.work === "string" && b.work.trim() ? `work:${b.work.trim()}` : `article:${header.by}~${header.key}`;
          if (markHandlesFromSet(handlesByWorkKey.get(wKey))) hit = true;
          if (markHandlesFromSet(handlesByWorkKey.get(`${header.by}~${header.key}`))) hit = true;
          if (typeof b.event === "string" && markHandlesFromSet(handlesByEventRef.get(b.event))) hit = true;
          if (Array.isArray(b.creator)) {
            for (const c of b.creator) {
              if (isMap(c) && typeof c.did === "string" && markHandlesForDid(c.did)) hit = true;
            }
          }
        }
        if (!hit) allHandlesDirty = true;
      } else if (header.type === "ev/event") {
        const evRef = `${header.by}~${header.key}`;
        let hit = markHandlesForDid(header.by);
        if (markHandlesFromSet(handlesByEventRef.get(evRef))) hit = true;
        const recStore = storage.existing(header.by);
        const b = recStore ? bodyOf(recStore, header) : undefined;
        if (b && Array.isArray(b.agenda)) {
          for (const part of b.agenda) {
            if (isMap(part) && typeof part.by === "string" && markHandlesForDid(part.by)) hit = true;
          }
        }
        if (!hit) allHandlesDirty = true;
      } else if (header.type === "ev/hosts") {
        let hit = markHandlesFromSet(handlesByEventRef.get(header.key));
        const recStore = storage.existing(header.by);
        const b = recStore ? bodyOf(recStore, header) : undefined;
        if (b && Array.isArray(b.hosts)) {
          for (const entry of b.hosts) {
            if (typeof entry === "string" && entry.startsWith("did:") && markHandlesForDid(entry)) hit = true;
          }
        }
        if (!hit) allHandlesDirty = true;
      } else if (header.type === "sola/account") {
        const recStore = storage.existing(header.by);
        const b = recStore ? bodyOf(recStore, header) : undefined;
        if (b && typeof b.who === "string") markHandlesForDid(b.who);
        allHandlesDirty = true;
      } else if (header.type === "arc/order" || header.type === "arc/channel" || header.type === "arc/connect") {
        const recStore = storage.existing(header.by);
        const b = recStore ? bodyOf(recStore, header) : undefined;
        const chanKey =
          header.type === "arc/order"
            ? header.key
            : header.type === "arc/channel"
              ? `${header.by}~${header.key}`
              : typeof b?.chan === "string"
                ? b.chan
                : undefined;
        if (!markHandlesFromSet(chanKey ? handlesByChannelRef.get(chanKey) : undefined)) {
          if (!markHandlesForDid(header.by)) allHandlesDirty = true;
        }
      } else {
        allHandlesDirty = true;
      }
    }
  });

  const seatRecordEntry = (
    cid: string,
    c: string,
    type: string,
    fieldName: string,
  ): { readonly body: Record<string, unknown>; readonly at?: number } | undefined => {
    const s = seats().seat(cid);
    if (!s) return undefined;
    const key = seatKey(cid, fieldName);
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
    if (!best || best.header.body === null) return undefined;
    return { body: bodyOf(best.store, best.header) ?? {}, at: Number(best.header.at) };
  };

  const siteRecordEntry = (
    did: string,
    fieldName: "site" | "card",
  ): { readonly body: Record<string, unknown>; readonly at?: number } | undefined => {
    const type = fieldName === "site" ? SITE_TYPE : "site/card";
    const c = city();
    if (c === undefined) return undefined;
    const seat = seatOfDid(did);
    if (seat !== undefined) return seatRecordEntry(seat, c, type, fieldName);
    if (!did.startsWith(STAND_IN)) {
      const store = storage.existing(did);
      const rev = revokedAt(did);
      const top = store ? resolvePath(store.atPath(type, fieldName), storage.lookup).current[0] : undefined;
      if (store && top && top.header.to === c && top.header.by === did && (rev === undefined || Number(top.header.at) > rev)) {
        if (top.header.body === null) return undefined;
        return { body: bodyOf(store, top.header) ?? {}, at: Number(top.header.at) };
      }
      for (const s of seats().list) {
        if (s.claim?.by !== did) continue;
        const got = seatRecordEntry(s.cid, c, type, fieldName);
        if (got) return got;
      }
    }
    const old = oldIdOf(did);
    if (old === undefined || v02Revoked(old)) return undefined;
    const v02Body = fieldName === "card" ? read().cards.get(old) : read().sites.get(old);
    if (!v02Body) return undefined;
    const v02At = isMap(v02Body.v02) && typeof v02Body.v02.at === "number" ? v02Body.v02.at : undefined;
    return { body: v02Body, ...(v02At ? { at: v02At } : {}) };
  };

  const siteRecord = (did: string, fieldName: "site" | "card"): Record<string, unknown> | undefined =>
    siteRecordEntry(did, fieldName)?.body;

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

  const delegatedAgentDidsOf = (canonical: string): readonly string[] => {
    const ownerStore = storage.existing(canonical);
    if (!ownerStore) return [];
    const granted: string[] = [];
    const seen = new Set<string>();
    for (const { header } of ownerStore.select({ type: "site/grant" })) {
      if (header.by !== canonical || !header.key.startsWith("did:key:") || seen.has(header.key)) continue;
      seen.add(header.key);
      const grantTop = resolvePath(ownerStore.atPath("site/grant", header.key), storage.lookup).refersTo;
      if (!grantTop) continue;
      const revokeTop = resolvePath(ownerStore.atPath("site/revoke", header.key), storage.lookup).refersTo;
      if (revokeTop && revokeTop.header.at >= grantTop.header.at) continue;
      granted.push(header.key);
    }
    return granted;
  };

  const equivalentDidsOf = (did: string): ReadonlySet<string> => {
    const canonical = resolvePersonDid(did);
    const out = new Set<string>([did, canonical]);
    const old = oldIdOf(canonical);
    if (old !== undefined) out.add(`${STAND_IN}${old}`);
    for (const s of seats().list) {
      if (!s.released && s.claim?.by === canonical) out.add(seatDid(s.cid));
    }
    for (const agentDid of delegatedAgentDidsOf(canonical)) out.add(agentDid);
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

  const gardenPageEntriesOf = (did: string, index?: Record<string, unknown>): readonly GardenEvergreenPageInput[] => {
    const c = city();
    if (!c) return [];
    const authors = [did, ...delegatedAgentDidsOf(resolvePersonDid(did))];
    const rootKey = typeof index?.root === "string" && index.root.trim() !== "" ? index.root.trim() : undefined;
    const listedKeys = Array.isArray(index?.pages)
      ? new Set([...index.pages.filter((k): k is string => typeof k === "string" && k.trim() !== ""), ...(rootKey ? [rootKey] : [])])
      : undefined;
    const rev = revokedAt(did);
    const seenKeys = new Set<string>();
    const items: (GardenEvergreenPageInput & { readonly sortOrder: number; readonly sortAt: number })[] = [];
    for (const authorDid of authors) {
      const store = storage.existing(authorDid);
      if (!store) continue;
      for (const { header } of store.select({ type: "site/page", to: c })) {
        if (header.by !== authorDid || seenKeys.has(header.key)) continue;
        seenKeys.add(header.key);
        if (listedKeys && !listedKeys.has(header.key)) continue;
        const top = resolvePath(store.atPath("site/page", header.key), storage.lookup).current[0];
        if (!top || top.header.body === null) continue;
        const at = Number(top.header.at);
        if (rev !== undefined && at <= rev) continue;
        const b = bodyOf(store, top.header);
        if (!b || typeof b.title !== "string" || typeof b.text !== "string") continue;
        const order = typeof b.order === "number" && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
        const slug = typeof b.slug === "string" && b.slug.trim() ? b.slug.trim() : undefined;
        const prevSlugs = Array.isArray(b.prevSlugs)
          ? b.prevSlugs.filter((x): x is string => typeof x === "string" && x.trim() !== "")
          : undefined;
        const isHome = Boolean(
          b.home === true ||
            (rootKey !== undefined && header.key === rootKey) ||
            (!rootKey && header.key.toLowerCase() === "home" && index?.kind === "garden"),
        );
        items.push({
          key: header.key,
          title: b.title,
          markdown: b.text,
          ...(typeof b.summary === "string" && b.summary.trim() ? { summary: b.summary.trim() } : {}),
          ...(slug ? { explicitSlug: slug } : {}),
          ...(prevSlugs && prevSlugs.length > 0 ? { prevSlugs } : {}),
          ...(Number.isFinite(order) && order < Number.MAX_SAFE_INTEGER ? { order } : {}),
          at,
          updatedAt: at,
          ...(isHome ? { home: true } : {}),
          sortOrder: order,
          sortAt: at,
        });
      }
    }
    items.sort((a, b) => a.sortOrder - b.sortOrder || b.sortAt - a.sortAt);
    return items.map(({ sortOrder: _so, sortAt: _sa, ...rest }) => rest);
  };

  interface RawOwnerCuration {
    readonly key: string;
    readonly title: string;
    readonly note?: string | undefined;
    readonly slug?: string | undefined;
    readonly prevSlugs?: readonly string[] | undefined;
    readonly enabled: boolean;
    readonly order: number;
    readonly at: number;
    readonly channelRef?: string | undefined;
    readonly rawItems: readonly Record<string, unknown>[];
  }

  const gardenCurationEntriesOf = (did: string): readonly RawOwnerCuration[] => {
    const c = city();
    const store = c === undefined ? undefined : storage.existing(did);
    if (!c || !store) return [];
    const rev = revokedAt(did);
    const seenKeys = new Set<string>();
    const items: RawOwnerCuration[] = [];
    for (const { header } of store.select({ type: "site/curation", to: c })) {
      if (header.by !== did || seenKeys.has(header.key)) continue;
      seenKeys.add(header.key);
      const top = resolvePath(store.atPath("site/curation", header.key), storage.lookup).current[0];
      if (!top || top.header.body === null) continue;
      const at = Number(top.header.at);
      if (rev !== undefined && at <= rev) continue;
      const b = bodyOf(store, top.header);
      if (!b || typeof b.title !== "string" || !b.title.trim()) continue;
      const enabled = typeof b.enabled === "boolean" ? b.enabled : true;
      const order = typeof b.order === "number" && Number.isFinite(b.order) ? b.order : Number.MAX_SAFE_INTEGER;
      const slug = typeof b.slug === "string" && b.slug.trim() ? b.slug.trim() : undefined;
      const prevSlugs = Array.isArray(b.prevSlugs)
        ? b.prevSlugs.filter((x): x is string => typeof x === "string" && x.trim() !== "")
        : undefined;
      const channelRef = typeof b.channelRef === "string" && b.channelRef.trim() ? b.channelRef.trim() : undefined;
      const rawItems = Array.isArray(b.items) ? b.items.filter(isMap) : [];
      items.push({
        key: header.key,
        title: b.title.trim(),
        ...(typeof b.note === "string" && b.note.trim() ? { note: b.note.trim() } : {}),
        ...(slug ? { slug } : {}),
        ...(prevSlugs && prevSlugs.length > 0 ? { prevSlugs } : {}),
        enabled,
        order,
        at,
        ...(channelRef ? { channelRef } : {}),
        rawItems,
      });
    }
    items.sort((a, b) => a.order - b.order || b.at - a.at);
    return items;
  };

  const gardenWorkTaxonomiesOf = (did: string): ReadonlyMap<string, GardenWorkTaxonomy> => {
    const c = city();
    const store = c === undefined ? undefined : storage.existing(did);
    const out = new Map<string, GardenWorkTaxonomy>();
    if (!c || !store) return out;
    const rev = revokedAt(did);
    const seenKeys = new Set<string>();
    for (const { header } of store.select({ type: SITE_WORK_TYPE, to: c })) {
      if (header.by !== did || seenKeys.has(header.key)) continue;
      seenKeys.add(header.key);
      const top = resolvePath(store.atPath(SITE_WORK_TYPE, header.key), storage.lookup).current[0];
      if (!top || top.header.body === null) continue;
      const at = Number(top.header.at);
      if (rev !== undefined && at <= rev) continue;
      const b = bodyOf(store, top.header);
      const parsed = parseHeld([{ cid: top.cid, header: top.header, body: b }], SiteWorks, c)[0]?.body;
      if (!parsed) continue;
      const workRef = parsed.workRef.trim();
      if (!workRef) continue;
      out.set(workRef, {
        workRef,
        ...(parsed.slug ? { slug: parsed.slug } : {}),
        ...(parsed.prevSlugs && parsed.prevSlugs.length > 0 ? { prevSlugs: parsed.prevSlugs } : {}),
        ...(parsed.tags && parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
        ...(parsed.hidden ? { hidden: true } : {}),
      });
    }
    return out;
  };

  const readChannelOrderRefs = (channelRef: string): readonly string[] => {
    const c = city();
    if (!c || !channelRef) return [];
    let bestAt = -1;
    let bestItems: readonly string[] = [];
    for (const store of storage.holders({ type: "arc/order", to: c, key: channelRef })) {
      const top = resolvePath(store.atPath("arc/order", channelRef), storage.lookup).current[0];
      if (!top || top.header.body === null) continue;
      const at = Number(top.header.at);
      if (at <= bestAt) continue;
      const b = bodyOf(store, top.header);
      if (!b || !Array.isArray(b.items)) continue;
      bestAt = at;
      bestItems = b.items.filter((x): x is string => typeof x === "string" && x.trim() !== "");
    }
    return bestItems;
  };

  const resolveGardenSite = (did: string, hasContent?: boolean): GardenSiteRouteInfo | undefined => {
    const canonical = resolvePersonDid(did);
    if (leftAt(canonical) !== undefined) return undefined;
    const h = nameOf(canonical) ?? nameOf(did);
    const unclaimedSeat = seatOfDid(canonical) !== undefined;
    const index = siteRecord(canonical, "site");
    const card = siteRecord(canonical, "card");
    const pages = index && index.kind !== "static" ? gardenPageEntriesOf(canonical, index) : undefined;
    const curations = !unclaimedSeat ? gardenCurationEntriesOf(canonical) : undefined;
    const taxonomies = !unclaimedSeat ? gardenWorkTaxonomiesOf(canonical) : undefined;
    const workSlugs = lockedWorkSlugsByDid.get(canonical);
    return inspectGardenSiteRoutes({
      did: canonical,
      handle: h,
      hasCard: card !== undefined,
      ...(hasContent !== undefined ? { hasContent } : {}),
      unclaimedSeat,
      index,
      pages: pages?.map((p) => ({
        key: p.key,
        ...(p.explicitSlug ? { slug: p.explicitSlug } : {}),
        title: p.title,
        ...(p.home ? { home: true } : {}),
      })),
      curations: curations?.map((c) => ({
        key: c.key,
        title: c.title,
        ...(c.slug ? { slug: c.slug } : {}),
        enabled: c.enabled,
      })),
      works: taxonomies?.values(),
      ...(workSlugs && workSlugs.size > 0 ? { workSlugs } : {}),
    });
  };

  const cardAvatarHash = (card: Record<string, unknown> | undefined): string =>
    isMap(card?.avatar) && isMap(card.avatar.file) && typeof card.avatar.file.hash === "string" ? card.avatar.file.hash.trim() : "";

  const hasSubstantiveCard = (card: Record<string, unknown> | undefined): boolean => {
    if (!card) return false;
    const bio = typeof card.bio === "string" ? card.bio.trim() : "";
    if (bio !== "") return true;
    const direction = typeof card.direction === "string" ? card.direction.trim() : "";
    if (direction !== "") return true;
    if (cardAvatarHash(card) !== "") return true;
    return parseCardLinks(card.links).length > 0;
  };

  const cleanDerivedName = (raw: string | undefined): string => {
    const clean = (raw ?? "").replace(/\s+/g, " ").trim();
    if (!clean || clean.startsWith("did:") || clean.startsWith("@")) return "";
    return clean;
  };

  const initiatorCityOf = (pubIdx?: PublicIndex): EventInitiatorCity => {
    const currentCity = city();
    const cityName = ctx.cities.card()?.name.trim() || pubIdx?.cityScope?.label?.trim() || "";
    return {
      ...(currentCity ? { did: currentCity } : {}),
      ...(cityName ? { label: cityName } : {}),
      ...(pubIdx?.seatDids ? { seatDids: pubIdx.seatDids } : {}),
    };
  };

  const matchesOwnerDid = (ownerDids: ReadonlySet<string>, candidate: string | undefined): boolean => {
    if (!candidate) return false;
    return ownerDids.has(candidate) || ownerDids.has(resolvePersonDid(candidate));
  };

  const deriveDisplayNameForDids = (ownerDids: ReadonlySet<string>, pubIdx: PublicIndex | undefined): string => {
    if (!pubIdx) return "";
    for (const ev of pubIdx.visibleEvents) {
      for (const h of ev.body.srcHosts ?? []) {
        const mapped = h.id ? ev.linkedHosts?.[h.id] : undefined;
        if (matchesOwnerDid(ownerDids, mapped)) {
          const found = cleanDerivedName(h.name);
          if (found) return found;
        }
      }
      for (const part of ev.body.agenda ?? []) {
        if (matchesOwnerDid(ownerDids, part.by)) {
          const found = cleanDerivedName(part.who);
          if (found) return found;
        }
      }
    }
    for (const block of pubIdx.blocks) {
      const { item } = block;
      if (item.workKind !== "article" && item.workKind !== "recap") continue;
      for (const c of item.creator ?? []) {
        if (matchesOwnerDid(ownerDids, c.did)) {
          const found = cleanDerivedName(c.name);
          if (found) return found;
        }
      }
      for (const ed of item.article?.articles ?? []) {
        for (const c of ed.creator ?? []) {
          if (matchesOwnerDid(ownerDids, c.did)) {
            const found = cleanDerivedName(c.name);
            if (found) return found;
          }
        }
      }
    }
    return "";
  };

  const activeGardens = (providedIdx?: PublicIndex): readonly ActiveGardenSummary[] => {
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

    const pubIdx = providedIdx ?? readPublicIndex();
    const contentDids = new Set<string>();
    const addContentDid = (d: string | undefined) => {
      if (!d?.startsWith("did:")) return;
      contentDids.add(d);
      contentDids.add(resolvePersonDid(d));
    };
    if (pubIdx) {
      const initCity = initiatorCityOf(pubIdx);
      for (const ev of pubIdx.visibleEvents) {
        for (const d of eventInitiatorDids(ev, initCity)) addContentDid(d);
        for (const part of ev.body.agenda ?? []) addContentDid(part.by);
      }
      for (const block of pubIdx.blocks) {
        const { item } = block;
        if ((item.workKind !== "article" && item.workKind !== "recap") || !item.article?.articles.length) continue;
        const hasValidEdition = item.article.articles.some((ed) => {
          if (!ed.cid || !(ed.size > 0 && ed.size <= MAX_PUBLIC_ARTICLE_BYTES)) return false;
          try {
            return pubIdx.hasBlob ? pubIdx.hasBlob(Cid.parse(ed.cid)) : true;
          } catch {
            return false;
          }
        });
        if (!hasValidEdition) continue;
        for (const c of item.creator ?? []) addContentDid(c.did);
        for (const ed of item.article.articles) {
          for (const c of ed.creator ?? []) addContentDid(c.did);
        }
        if (item.workKind === "article" && !item.creator?.length && !item.creditsCleared && !item.creditText && item.authorDid) {
          addContentDid(item.authorDid);
        }
      }
    }

    const out: ActiveGardenSummary[] = [];
    for (const who of [...candidates].sort()) {
      const did = holder(who);
      if (!did) continue;
      const siteEntry = siteRecordEntry(did, "site");
      const cardEntry = siteRecordEntry(did, "card");
      const index = siteEntry?.body;
      const card = cardEntry?.body;
      if (index?.off === true) continue;
      const hasPublishedSite =
        index !== undefined && (index.kind === "static" || index.kind === "garden" || typeof index.root === "string");
      const ownerDids = equivalentDidsOf(did);
      const hasContent = [...ownerDids].some((d) => contentDids.has(d));
      if (!hasPublishedSite && !hasContent && !hasSubstantiveCard(card)) continue;
      const snap = isMap(index?.coverSnap) ? index.coverSnap : undefined;
      const cardName = typeof card?.name === "string" ? card.name.trim() : "";
      const snapHead = typeof snap?.headline === "string" ? snap.headline.trim() : "";
      const cardBio = typeof card?.bio === "string" ? card.bio.trim() : "";
      const snapSub = typeof snap?.subline === "string" ? snap.subline.trim() : "";
      const derivedName = cardName || snapHead ? "" : deriveDisplayNameForDids(ownerDids, pubIdx);
      const cached = compiledSites.get(who);
      const lastmod = cached?.lastmod ?? isoLastmodOf(Math.max(siteEntry?.at ?? 0, cardEntry?.at ?? 0) || undefined, storage.now());
      out.push({
        handle: who,
        did,
        name: cardName || snapHead || derivedName || who,
        bio: cardBio || snapSub,
        ...(lastmod ? { lastmod } : {}),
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
      activeGardens: () => activeGardens(pubIdx),
      resolveGardenSite: pubIdx?.resolveGardenSite ?? resolveGardenSite,
    };
  };

  const cidOf = (file: unknown): Cid | undefined => {
    if (!isMap(file)) return undefined;
    const ref = isMap(file.blob) ? file.blob.ref : undefined;
    if (ref instanceof Cid) return ref;
    if (typeof file.hash === "string" && file.hash.startsWith("b")) {
      try {
        return Cid.parse(file.hash);
      } catch {
        return undefined;
      }
    }
    return undefined;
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

  const readBlobPrefix = async (cid: Cid, maxBytes: number): Promise<Uint8Array | undefined> => {
    const blob = await ctx.records.openBlob(cid);
    if (!blob) return undefined;
    try {
      const len = Math.min(blob.size, maxBytes);
      if (len <= 0) return undefined;
      const buf = new Uint8Array(len);
      const { bytesRead } = await blob.file.read(buf, 0, len, 0);
      return buf.subarray(0, bytesRead);
    } finally {
      await blob.file.close();
    }
  };

  const resolveRaslImageMeta = async (cidText: string | undefined, trackedBlobs: Set<string>): Promise<GardenImageMeta | undefined> => {
    if (!cidText) return undefined;
    trackedBlobs.add(cidText);
    let cid: Cid;
    try {
      cid = Cid.parse(cidText);
    } catch {
      return undefined;
    }
    let dims = imageDimsCache.get(cidText);
    if (dims === undefined) {
      const prefix = await readBlobPrefix(cid, 4096);
      if (!prefix) return undefined;
      dims = detectImageDims(prefix) ?? null;
      boundedSet(imageDimsCache, cidText, dims, MAX_IMAGE_DIM_CACHE_ITEMS);
    }
    return {
      src: `/.well-known/rasl/${cidText}`,
      ...(dims ? { width: dims.w, height: dims.h, mime: dims.mime } : {}),
    };
  };

  const rendered = ctx.records.madeBlobs("archive-page-marks");
  const pages = new Map<string, string>();
  const deliveryLog = ctx.logger("archive-delivery");
  const delivery = createArticleDelivery(
    readBlobBytes,
    async (source, page) => {
      const cid = Cid.parse(source);
      if (cid.toString() !== source || !Number.isSafeInteger(page) || page < 1 || page > 2000) return;
      const key = `${source}/${page}.jpg`;
      const hit = pages.get(key);
      if (hit && rendered.has(Cid.parse(hit))) return hit;
      const deck = await ctx.records.openBlob(cid);
      if (!deck) return;
      await deck.file.close();
      const bytes = await readFile(join(root, "recap-pages", key));
      if (bytes.length > 8 * 1024 * 1024 || !pictureSize("image/jpeg", bytes)) return;
      const id = rendered.put(bytes, storage.now()).toString();
      boundedSet(pages, key, id, 4096);
      return id;
    },
    async (body, photo) => {
      if (Cid.parse(body).toString() !== body || !/^[a-f0-9]{64}$/.test(photo)) return;
      const file = await readFile(join(root, "recap-pages", "photos", body), "utf8").catch(() => undefined);
      if (!file) return;
      const mapping: unknown = JSON.parse(file);
      if (mapping && typeof mapping === "object" && Object.hasOwn(mapping, photo)) {
        const cid: unknown = Reflect.get(mapping, photo);
        if (typeof cid === "string") return cid;
      }
      return;
    },
    (cid) => rendered.has(cid),
    (body, stage, position) => {
      if (stage === "recovered") deliveryLog.info("Edition %s is readable again.", body);
      else deliveryLog.warn("Edition %s at position %d failed the %s check.", body, position, stage);
    },
  );
  const manuscriptCache: ManuscriptCache = new Map();
  let publicIndex: PublicIndex | undefined;
  let publicIndexChainHead: string | undefined;
  let publicIndexCache: PublicIndexIncrementalCache | undefined;
  const readPublicIndex = (): PublicIndex | undefined => {
    const c = city();
    if (c === undefined) return undefined;
    if (!publicIndexCache || publicIndexCache.city !== c) {
      publicIndexCache = createPublicIndexCache(c);
    }
    const currentHead = ctx.cities.chain(c).chain.at(-1)?.cid.toString();
    if (!publicIndex || publicIndexChainHead !== currentHead) {
      publicIndexChainHead = currentHead;
      publicIndex = buildPublicIndex(storage, c, ctx.cities.state(c), ctx.cities.terms(c), {
        resolveGardenSite,
        cache: publicIndexCache,
      });
      for (const entry of publicIndex.publicArticles?.all ?? []) {
        if (entry.article.soleAuthorDid && entry.article.gardenSlug) {
          let map = lockedWorkSlugsByDid.get(entry.article.soleAuthorDid);
          if (!map) {
            map = new Map();
            lockedWorkSlugsByDid.set(entry.article.soleAuthorDid, map);
          }
          if (!map.has(entry.article.workRef)) {
            map.set(entry.article.workRef, entry.article.gardenSlug);
          }
        }
      }
    }
    return publicIndex;
  };

  const releaseArchive = ctx.http.holdReady("archive");
  let warming = true;
  const finishWarmup = () => {
    if (!warming) return;
    warming = false;
    clearTimeout(deadline);
    releaseArchive();
  };
  const deadline = setTimeout(finishWarmup, 10_000).unref();
  ctx.effect(() => finishWarmup, "archive warmup");
  void (async () => {
    try {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (!warming) return;
      const index = readPublicIndex();
      if (index) await warmPublicRecaps(index, delivery, () => warming && index === publicIndex);
    } catch {
      deliveryLog.warn("Archive warmup stopped. Remaining editions will be checked on request.");
    } finally {
      finishWarmup();
    }
  })();

  const parseCardLinks = (raw: unknown): readonly CardLink[] => {
    if (!Array.isArray(raw)) return [];
    const out: CardLink[] = [];
    for (const entry of raw) {
      if (!isMap(entry)) continue;
      const label = typeof entry.label === "string" ? entry.label.trim() : "";
      const url = typeof entry.url === "string" ? entry.url.trim() : "";
      const kind = typeof entry.kind === "string" ? (entry.kind.trim() as CardLink["kind"]) : undefined;
      const value = typeof entry.value === "string" ? entry.value.trim() : undefined;
      if (!label && !url && !value) continue;
      out.push({
        label,
        url,
        ...(kind ? { kind } : {}),
        ...(value ? { value } : {}),
      });
    }
    return out;
  };

  const buildWorkMediaMaps = (
    item: ArchiveMaterialItem,
    allMaterials: readonly ArchiveMaterialItem[],
  ): {
    readonly photoCids: ReadonlyMap<string, string>;
    readonly slideCids: ReadonlyMap<number, string>;
    readonly coverCid?: string | undefined;
  } => {
    const photoCids = new Map<string, string>();
    const put = (k: string | undefined, cid: string | undefined, overwrite = false) => {
      if (!k || !cid) return;
      if (!overwrite && photoCids.has(k)) return;
      photoCids.set(k, cid);
    };
    const shaHex = (s: string) => toHex(sha256(utf8(s)));
    for (const p of item.article?.photos ?? []) {
      if (!p.cid) continue;
      put(p.key, p.cid);
      if (p.ref) {
        put(p.ref, p.cid);
        put(shaHex(p.ref), p.cid);
      }
      put(p.cid, p.cid);
    }
    for (const rawRef of item.from ?? item.article?.from ?? []) {
      const linked = allMaterials.find(
        (m) => m.kind === "image" && (m.ref === rawRef || (m.origin !== undefined && `${m.origin.by}~${m.origin.key}` === rawRef)),
      );
      const cid = linked ? (linked.posterCid ?? linked.fileCid ?? linked.cid) : undefined;
      if (!cid || !linked) continue;
      put(rawRef, cid, true);
      put(shaHex(rawRef), cid, true);
      put(linked.ref, cid, true);
      put(shaHex(linked.ref), cid, true);
      put(linked.manuscriptPhotoId, cid, true);
      if (linked.origin) {
        const oRef = `${linked.origin.by}~${linked.origin.key}`;
        put(oRef, cid, true);
        put(shaHex(oRef), cid, true);
      }
      put(cid, cid, true);
    }
    const slideCids = new Map<number, string>();
    for (const fig of item.publication?.figures ?? item.article?.legacyPublication?.figures ?? []) {
      if (fig.slide > 0 && fig.cid && !slideCids.has(fig.slide)) slideCids.set(fig.slide, fig.cid);
    }
    const coverCid = item.article?.cover?.cid ?? item.posterCid;
    return { photoCids, slideCids, ...(coverCid ? { coverCid } : {}) };
  };

  const compileHandleSite = async (rawWho: string): Promise<CachedCompiledHandleSite | undefined> => {
    const who = rawWho.trim().toLowerCase();
    if (!NAME.test(who)) return undefined;
    const did = holder(who);
    if (!did) {
      evictCompiledHandle(who);
      return undefined;
    }

    const prev = compiledSites.get(who);
    if (prev && !allHandlesDirty && !dirtyHandles.has(who)) {
      return prev;
    }

    const unclaimedSeat = seatOfDid(did) !== undefined;
    const canonicalDid = resolvePersonDid(did);
    const siteEntry = siteRecordEntry(did, "site");
    const cardEntry = siteRecordEntry(did, "card");
    const index = siteEntry?.body;
    const card = cardEntry?.body;

    if (index?.off === true) {
      evictCompiledHandle(who);
      return undefined;
    }

    const hasPublishedSite = index !== undefined && (index.kind === "static" || index.kind === "garden" || typeof index.root === "string");
    const hasCard = card !== undefined;
    const ownerDids = equivalentDidsOf(did);

    const trackedBlobs = new Set<string>();
    const largeStaticBlobs = new Map<string, LargeStaticBlobEntry>();
    const staticFiles = new Map<string, GardenThemeStaticAsset>();
    let homeTemplate: string | undefined;
    let postTemplate: string | undefined;
    let pageTemplate: string | undefined;
    let tagTemplate: string | undefined;
    let plainStaticSite = false;
    const evergreenPages: GardenEvergreenPageInput[] = [];

    if (index?.kind === "static" && isMap(index.files)) {
      const filesObj = index.files;
      const isFourFileTheme = isMap(filesObj["/home.html"]) || isMap(filesObj["/templates/home.html"]);
      for (const [rawPath, meta] of Object.entries(filesObj)) {
        if (!isMap(meta)) continue;
        const normPath = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
        if (/(?:^|\/)\.\.?(?:\/|$)|\\/.test(normPath)) continue;
        const cid = cidOf(meta);
        if (!cid) continue;
        trackedBlobs.add(cid.toString());
        const mime = typeof meta.mime === "string" && meta.mime.trim() !== "" ? meta.mime.trim() : "application/octet-stream";
        const declaredSize = typeof meta.size === "number" && Number.isFinite(meta.size) ? meta.size : 0;

        const templateRole = THEME_TEMPLATE.exec(normPath)?.[1]?.toLowerCase();
        if (templateRole && isFourFileTheme) {
          const preferred = normPath.toLowerCase().startsWith("/templates/");
          const bytes = await readBlobBytes(cid, MAX_INLINE_STATIC_FILE_BYTES);
          if (!bytes) continue;
          const text = new TextDecoder().decode(bytes);
          if (templateRole === "home" && (preferred || homeTemplate === undefined)) homeTemplate = text;
          else if (templateRole === "post" && (preferred || postTemplate === undefined)) postTemplate = text;
          else if (templateRole === "page" && (preferred || pageTemplate === undefined)) pageTemplate = text;
          else if (templateRole === "tag" && (preferred || tagTemplate === undefined)) tagTemplate = text;
          continue;
        }

        if (isFourFileTheme && normPath === "/index.html") {
          continue;
        }

        if (isFourFileTheme && /^\/pages\/[a-z0-9-]+\.html$/i.test(normPath)) {
          const bytes = await readBlobBytes(cid, MAX_INLINE_STATIC_FILE_BYTES);
          if (!bytes) continue;
          const htmlText = new TextDecoder().decode(bytes);
          const slug = normPath.slice("/pages/".length, -".html".length).toLowerCase();
          const titleMatch = /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(htmlText) ?? /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlText);
          const cleanTitle =
            (titleMatch?.[1] ?? slug)
              .replace(/<[^>]+>/g, "")
              .replace(/\s+/g, " ")
              .trim() || slug;
          evergreenPages.push({
            key: `page:${slug}`,
            title: cleanTitle,
            html: htmlText,
            explicitSlug: slug,
            ...(siteEntry?.at ? { at: siteEntry.at, updatedAt: siteEntry.at } : {}),
          });
          continue;
        }

        if (normPath === "/index.html") plainStaticSite = true;

        if (declaredSize > MAX_INLINE_STATIC_FILE_BYTES) {
          largeStaticBlobs.set(normPath, { cid, mime });
          continue;
        }
        const bytes = await readBlobBytes(cid, MAX_INLINE_STATIC_FILE_BYTES);
        if (bytes) {
          staticFiles.set(normPath, { bytes, mime });
        } else {
          largeStaticBlobs.set(normPath, { cid, mime });
        }
      }
    }

    if (index?.kind !== "static") {
      evergreenPages.push(...gardenPageEntriesOf(canonicalDid, index));
    }

    const snap = isMap(index?.coverSnap) ? index.coverSnap : undefined;
    const themeColors = isMap(index?.style) && isMap(index.style.colors) ? index.style.colors : undefined;
    const bg = (typeof snap?.bg === "string" && snap.bg) || (typeof themeColors?.bg === "string" && themeColors.bg) || undefined;
    const ink = (typeof snap?.ink === "string" && snap.ink) || (typeof themeColors?.ink === "string" && themeColors.ink) || undefined;
    const accent =
      (typeof snap?.accent === "string" && snap.accent) ||
      (typeof themeColors?.accent === "string" && themeColors.accent) ||
      (isMap(index?.style) && typeof index.style.accent === "string" ? index.style.accent : undefined) ||
      undefined;

    const cardName = typeof card?.name === "string" ? card.name.trim() : "";
    const snapHead = typeof snap?.headline === "string" ? snap.headline.trim() : "";
    const cardBio = typeof card?.bio === "string" ? card.bio.trim() : "";
    const cardDirection = typeof card?.direction === "string" ? card.direction.trim() : "";
    const snapSub = typeof snap?.subline === "string" ? snap.subline.trim() : "";
    const links = parseCardLinks(card?.links);

    let avatarUrl: string | undefined;
    if (isMap(card?.avatar) && isMap(card.avatar.file) && typeof card.avatar.file.hash === "string") {
      const avHash = card.avatar.file.hash.trim();
      if (avHash) {
        trackedBlobs.add(avHash);
        avatarUrl = `/.well-known/rasl/${avHash}`;
      }
    }

    let coverImage: GardenImageMeta | undefined;
    const coverCid = typeof snap?.coverCid === "string" && snap.coverCid.trim() ? snap.coverCid.trim() : undefined;
    if (coverCid) {
      coverImage = await resolveRaslImageMeta(coverCid, trackedBlobs);
    }

    const pubIdx = readPublicIndex();
    const cityCtx = seoCityContext(pubIdx);
    const siteOrigin = siteOf(ctx.cities.site()) ?? "";
    const unlistedCity = ctx.cities.card()?.listed === false;
    const ownerTaxonomies = !unclaimedSeat ? gardenWorkTaxonomiesOf(canonicalDid) : new Map<string, GardenWorkTaxonomy>();
    const lockedMap = lockedWorkSlugsByDid.get(canonicalDid) ?? new Map<string, string>();

    const events: GardenEventInput[] = [];
    const eventByRef = new Map<string, GardenEventInput>();
    if (pubIdx) {
      const initCity = initiatorCityOf(pubIdx);
      for (const ev of pubIdx.visibleEvents) {
        const initiators = eventInitiatorDids(ev, initCity);
        const involved =
          initiators.some((d) => matchesOwnerDid(ownerDids, d)) ||
          Boolean(ev.body.agenda?.some((part) => matchesOwnerDid(ownerDids, part.by)));
        if (!involved) continue;
        const slug = eventSlug(ev, pubIdx.eventCodes);
        const end = eventEndOf(ev);
        const picked = isMap(index?.events) ? index.events[ev.ref] : undefined;
        const choice = isMap(picked) ? picked : {};
        const chosen = (name: "title" | "place" | "date" | "note"): string => {
          const value = choice[name];
          return typeof value === "string" ? value.trim() : "";
        };
        const place = chosen("place") || ev.body.place;
        const evInput: GardenEventInput = {
          ref: ev.ref,
          slug,
          path: `/events/${slug}`,
          title: chosen("title") || ev.body.title,
          ...(chosen("date") ? { dateLabel: chosen("date") } : {}),
          ...(chosen("note") ? { note: chosen("note") } : {}),
          ...(ev.body.about ? { about: ev.body.about } : {}),
          start: ev.body.start,
          end,
          ...(ev.body.tz ? { tz: ev.body.tz } : {}),
          ...(place ? { place } : {}),
          ended: end < cityCtx.now,
        };
        if (choice.hidden !== true) events.push(evInput);
        eventByRef.set(ev.ref, evInput);
        addHandleIndex(handlesByEventRef, ev.ref, who);
      }
    }

    const works: GardenWorkInput[] = [];
    const workRefAliases = new Map<string, string>();
    const channelWorkRefs = new Map<string, string[]>();

    if (pubIdx) {
      const resolveOpts = pubIdx.resolveDid ? { resolveDid: pubIdx.resolveDid } : undefined;
      for (const block of pubIdx.blocks) {
        const { item } = block;
        if ((item.workKind !== "article" && item.workKind !== "recap") || !item.article?.articles.length) continue;
        let eligible = item.article.articles;
        if (!workCreditsPerson(item, ownerDids, resolveOpts)) {
          if (!isV02StandIn(canonicalDid) || !siteOrigin || item.source !== "archive" || item.workKind !== "recap" || !item.eventRef)
            continue;
          const event = pubIdx.eventByRef.get(item.eventRef);
          if (!event || event.body.state === "cancelled" || !events.some((entry) => entry.ref === item.eventRef)) continue;
          const speakers = new Set(
            event.body.agenda
              ?.filter((part) => part.by === canonicalDid)
              .map((part) => part.who.trim())
              .filter(Boolean),
          );
          if (!speakers.size) continue;
          const profileUrl = `${siteOrigin}/@${who}`;
          eligible = eligible.filter((edition) =>
            workEditionCredits(item, edition).creators?.some(
              (person) =>
                !person.did && person.type !== "Organization" && person.url === profileUrl && speakers.has(person.name?.trim() ?? ""),
            ),
          );
          if (!eligible.length) continue;
        }

        const workRef = item.origin?.blockRef ?? item.article.workKey ?? item.ref;
        const tax =
          ownerTaxonomies.get(workRef) ??
          ownerTaxonomies.get(item.ref) ??
          (item.origin ? ownerTaxonomies.get(`${item.origin.by}~${item.origin.key}`) : undefined);

        workRefAliases.set(workRef, workRef);
        workRefAliases.set(item.ref, workRef);
        addHandleIndex(handlesByWorkKey, workRef, who);
        addHandleIndex(handlesByWorkKey, item.ref, who);
        if (item.eventRef) addHandleIndex(handlesByEventRef, item.eventRef, who);
        if (item.origin) {
          workRefAliases.set(`${item.origin.by}~${item.origin.key}`, workRef);
          workRefAliases.set(item.origin.blockRef, workRef);
          addHandleIndex(handlesByWorkKey, `${item.origin.by}~${item.origin.key}`, who);
          addHandleIndex(handlesByWorkKey, item.origin.blockRef, who);
        }

        const noteChannel = (ch: string | undefined) => {
          if (!ch) return;
          const list = channelWorkRefs.get(ch);
          if (list) {
            if (!list.includes(workRef)) list.push(workRef);
          } else {
            channelWorkRefs.set(ch, [workRef]);
          }
        };
        noteChannel(item.channelRef);
        for (const tr of item.topicRefs ?? []) noteChannel(tr);

        const rawEds = eligible.filter((ed) => {
          if (!ed.cid || !(ed.size > 0 && ed.size <= MAX_PUBLIC_ARTICLE_BYTES)) return false;
          trackedBlobs.add(ed.cid);
          try {
            return pubIdx.hasBlob ? pubIdx.hasBlob(Cid.parse(ed.cid)) : true;
          } catch {
            return false;
          }
        });
        const defRef = defaultPublicEdition(item, rawEds);
        if (!defRef) continue;
        const enRef = rawEds.find((a) => normalizeArticleLang(a.lang) === "en");

        const pages = item.article.pages ?? item.deck?.pages;
        const defMs = await loadCachedManuscript(defRef.cid, pages, readBlobBytes, manuscriptCache);
        const enMs = enRef
          ? enRef.cid === defRef.cid
            ? defMs
            : await loadCachedManuscript(enRef.cid, pages, readBlobBytes, manuscriptCache)
          : undefined;
        const slugTitle = archiveSlugTitleOf({
          englishManuscriptTitle: enMs?.title,
          defaultManuscriptTitle: defMs?.title,
          englishEditionTitle: enRef?.title,
          defaultEditionTitle: defRef.title,
          itemTitle: item.title,
        });
        const archiveSlug = recordSlug(block.id, slugTitle, pubIdx.blockCodes);
        const shortCode = pubIdx.blockCodes.get(block.id) ?? block.id.slice(0, 10);

        let soleOwnerAuthor = false;
        if (item.workKind === "article" && isPublicOriginalArticleCandidate(item)) {
          const resolvedOrig = resolvePublicOriginalArticle(item, {
            city: cityCtx.cityDid ? { did: cityCtx.cityDid, label: cityCtx.cityName } : pubIdx.cityScope,
            resolveDid: pubIdx.resolveDid,
            blockCodes: pubIdx.blockCodes,
            maxBlobBytes: MAX_PUBLIC_ARTICLE_BYTES,
          });
          if (resolvedOrig?.soleAuthorDid && resolvedOrig.selfPublished && ownerDids.has(resolvedOrig.soleAuthorDid)) {
            soleOwnerAuthor = true;
          }
        }

        const { photoCids, slideCids, coverCid: workCoverCid } = buildWorkMediaMaps(item, pubIdx.materials);
        const workCover = await resolveRaslImageMeta(workCoverCid, trackedBlobs);

        const originMeta = pubIdx.workOrigins?.get(block.id);
        let earliestAt = originMeta?.initialAt && originMeta.initialAt > 0 ? originMeta.initialAt : Number.POSITIVE_INFINITY;
        let latestAt = item.at;
        const editions: GardenWorkEditionInput[] = [];
        for (const ed of rawEds) {
          const normLang = normalizeArticleLang(ed.lang);
          const lang = normLang && BCP47_LANG.test(normLang) ? normLang : enRef ? "und" : "en";
          const edAt = ed.at && ed.at > 0 ? ed.at : item.at;
          if (edAt > 0 && edAt < earliestAt) earliestAt = edAt;
          if (edAt > latestAt) latestAt = edAt;
          const activeCredits = workEditionCredits(item, ed);
          const resolvedCredits = resolveWorkCredits({ ...activeCredits, city: cityCtx });
          const actors: GardenCreditActor[] = resolvedCredits.map((c) => ({
            roleKind: c.roleKind,
            roleLabel: c.roleLabel,
            name: c.displayName,
            ...(c.did ? { did: c.did } : {}),
            ...(c.handle ? { handle: c.handle } : {}),
            ...(c.externalUrl ? { url: c.externalUrl } : {}),
            entityType: c.entityType,
          }));
          editions.push({
            lang,
            isDefault: ed === defRef,
            cid: ed.cid,
            title: ed.title?.trim() || item.title,
            ...(ed.about?.trim() ? { about: ed.about.trim() } : {}),
            publishedAt: edAt,
            updatedAt: edAt,
            credits: actors,
            ...(activeCredits.creditText ? { creditText: activeCredits.creditText } : {}),
            ...((item.article.pages ?? item.deck?.pages) ? { pages: item.article.pages ?? item.deck?.pages } : {}),
            photoCids,
            slideCids,
          });
        }
        const publishedAt = Number.isFinite(earliestAt) ? earliestAt : item.at;

        const linkedEv =
          item.eventRef !== undefined
            ? (eventByRef.get(item.eventRef) ??
              (() => {
                const pubEv = pubIdx.visibleEvents.find((e) => e.ref === item.eventRef);
                if (!pubEv) return undefined;
                const evSlug = eventSlug(pubEv, pubIdx.eventCodes);
                return {
                  ref: pubEv.ref,
                  slug: evSlug,
                  path: `/events/${evSlug}`,
                  title: pubEv.body.title,
                  start: pubEv.body.start,
                  end: eventEndOf(pubEv),
                  ...(pubEv.body.tz ? { tz: pubEv.body.tz } : {}),
                  ...(pubEv.body.place ? { place: pubEv.body.place } : {}),
                };
              })())
            : undefined;

        const lockedSlug = lockedMap.get(workRef) ?? originMeta?.initialGardenSlug;
        const prevSlugs = [...(tax?.prevSlugs ?? []), ...(lockedSlug && tax?.slug && tax.slug !== lockedSlug ? [lockedSlug] : [])];

        works.push({
          workRef,
          workKind: item.workKind,
          shortCode,
          archiveSlug,
          legacyArticleSlug: archiveSlug,
          publishedAt,
          updatedAt: Math.max(latestAt, publishedAt),
          tieBreaker: block.id,
          soleOwnerAuthor,
          ...(tax?.slug ? { explicitSlug: tax.slug } : {}),
          ...(lockedSlug ? { lockedSlug } : {}),
          ...(prevSlugs.length > 0 ? { prevSlugs } : {}),
          ...(tax?.tags ? { ownerTags: tax.tags } : {}),
          ...(tax?.hidden ? { hidden: true } : {}),
          ...(workCover ? { cover: workCover } : {}),
          ...(linkedEv
            ? {
                event: {
                  title: linkedEv.title,
                  path: linkedEv.path,
                  start: linkedEv.start,
                  end: linkedEv.end,
                  ...(linkedEv.tz ? { tz: linkedEv.tz } : {}),
                  ...(linkedEv.place ? { place: linkedEv.place } : {}),
                },
              }
            : {}),
          editions,
        });
      }
    }

    const rawCurations = !unclaimedSeat ? gardenCurationEntriesOf(canonicalDid) : [];
    const sets: GardenSetInput[] = [];
    for (const cur of rawCurations) {
      const memberRefs: string[] = [];
      const seenRefs = new Set<string>();
      const addWorkRef = (candidate: string | undefined) => {
        if (!candidate) return;
        const mapped = workRefAliases.get(candidate) ?? (works.some((w) => w.workRef === candidate) ? candidate : undefined);
        if (mapped && !seenRefs.has(mapped)) {
          seenRefs.add(mapped);
          memberRefs.push(mapped);
        }
      };

      const externalItems: { readonly title: string; readonly url?: string; readonly meta?: string }[] = [];
      for (const rawItem of cur.rawItems) {
        const refVal = typeof rawItem.ref === "string" ? rawItem.ref.trim() : "";
        const mapped = refVal ? (workRefAliases.get(refVal) ?? (works.some((w) => w.workRef === refVal) ? refVal : undefined)) : undefined;
        if (mapped) {
          addWorkRef(mapped);
          continue;
        }
        const itemTitle = typeof rawItem.title === "string" ? rawItem.title.trim() : "";
        if (!itemTitle) continue;
        const itemUrl = typeof rawItem.url === "string" && rawItem.url.trim() ? rawItem.url.trim() : undefined;
        const itemExcerpt = typeof rawItem.excerpt === "string" && rawItem.excerpt.trim() ? rawItem.excerpt.trim() : undefined;
        externalItems.push({
          title: itemTitle,
          ...(itemUrl ? { url: itemUrl } : {}),
          ...(itemExcerpt ? { meta: itemExcerpt } : {}),
        });
      }

      if (cur.channelRef && pubIdx?.topicChannels.some((tc) => tc.rawId === cur.channelRef)) {
        addHandleIndex(handlesByChannelRef, cur.channelRef, who);
        const orderRefs = readChannelOrderRefs(cur.channelRef);
        for (const ordRef of orderRefs) {
          addWorkRef(ordRef);
        }
        for (const chWorkRef of channelWorkRefs.get(cur.channelRef) ?? []) {
          addWorkRef(chWorkRef);
        }
      }

      sets.push({
        key: cur.key,
        title: cur.title,
        ...(cur.note ? { description: cur.note } : {}),
        ...(cur.slug ? { explicitSlug: cur.slug } : {}),
        ...(cur.prevSlugs ? { prevSlugs: cur.prevSlugs } : {}),
        ...(memberRefs.length > 0 ? { workRefs: memberRefs } : {}),
        ...(externalItems.length > 0 ? { externalItems } : {}),
        ...(cur.order < Number.MAX_SAFE_INTEGER ? { order: cur.order } : {}),
        at: cur.at,
        updatedAt: cur.at,
        enabled: cur.enabled,
      });
    }

    const themeInput: GardenStaticThemeInput = {
      ...(bg ? { bg } : {}),
      ...(ink ? { ink } : {}),
      ...(accent ? { accent } : {}),
      ...(homeTemplate ? { homeTemplate } : {}),
      ...(postTemplate ? { postTemplate } : {}),
      ...(pageTemplate ? { pageTemplate } : {}),
      ...(tagTemplate ? { tagTemplate } : {}),
      ...(staticFiles.size > 0 ? { staticFiles } : {}),
    };

    const accessible = hasPublishedSite || works.length > 0 || events.length > 0 || hasCard || unclaimedSeat;
    if (!accessible) {
      evictCompiledHandle(who);
      return undefined;
    }

    for (const d of ownerDids) {
      let set = handlesByDid.get(d);
      if (!set) {
        set = new Set();
        handlesByDid.set(d, set);
      }
      set.add(who);
    }

    const indexable = !unlistedCity && (hasPublishedSite || works.length > 0 || events.length > 0 || hasSubstantiveCard(card));
    const derivedName = cardName || snapHead || plainStaticSite ? "" : deriveDisplayNameForDids(ownerDids, pubIdx);

    const compileInput = {
      handle: who,
      did: canonicalDid,
      siteOrigin,
      ...(cityCtx.cityName ? { cityName: cityCtx.cityName } : {}),
      unclaimedSeat,
      noindex: !indexable,
      profile: {
        name: cardName || snapHead || (plainStaticSite ? "" : derivedName || who),
        ...(cardBio || snapSub ? { bio: cardBio || snapSub } : {}),
        ...(cardDirection ? { direction: cardDirection } : {}),
        ...(typeof snap?.kicker === "string" && snap.kicker.trim() ? { kicker: snap.kicker.trim() } : {}),
        ...(avatarUrl ? { avatarSrc: avatarUrl } : {}),
        ...(coverImage ? { cover: coverImage } : {}),
        ...(links.length > 0 ? { links } : {}),
      },
      theme: themeInput,
      ...(evergreenPages.length > 0 ? { pages: evergreenPages } : {}),
      ...(sets.length > 0 ? { sets } : {}),
      ...(works.length > 0 ? { works } : {}),
      ...(events.length > 0 ? { events } : {}),
      now: cityCtx.now,
    };

    const inputHash = computeGardenSiteInputHash([compileInput]);
    for (const blobCidStr of trackedBlobs) {
      let set = handlesByBlobCid.get(blobCidStr);
      if (!set) {
        set = new Set();
        handlesByBlobCid.set(blobCidStr, set);
      }
      set.add(who);
    }

    if (prev && prev.inputHash === inputHash && prev.unclaimedSeat === unclaimedSeat) {
      dirtyHandles.delete(who);
      return prev;
    }

    let handleWorkCache = workPageCachesByHandle.get(who);
    if (!handleWorkCache) {
      handleWorkCache = new Map();
      workPageCachesByHandle.set(who, handleWorkCache);
    }

    const lruEditionCache = {
      get: (k: string) => {
        const hit = sharedEditionCache.get(k);
        if (hit) {
          sharedEditionCache.delete(k);
          sharedEditionCache.set(k, hit);
        }
        return hit;
      },
      set: (k: string, v: CachedRenderedEdition) => boundedSet(sharedEditionCache, k, v, MAX_EDITION_CACHE_ITEMS),
    };
    const lruOgCache = {
      get: (k: string) => {
        const hit = sharedOgCardCache.get(k);
        if (hit) {
          sharedOgCardCache.delete(k);
          sharedOgCardCache.set(k, hit);
        }
        return hit;
      },
      set: (k: string, v: Uint8Array) => boundedSet(sharedOgCardCache, k, v, MAX_OG_CARD_CACHE_ITEMS),
    };

    const compileT0 = performance.now();
    const compiled = await compilePersonalStaticSite({
      ...compileInput,
      editionCache: lruEditionCache,
      workPageCache: handleWorkCache,
      ogCardCache: lruOgCache,
      loadManuscript: (cidText, pages) => loadCachedManuscript(cidText, pages, readBlobBytes, manuscriptCache),
    });
    const lastCompileMs = performance.now() - compileT0;

    const nextLocked = new Map<string, string>(lockedMap);
    for (const [workRef, slug] of compiled.allocated.workSlugs) {
      nextLocked.set(workRef, slug);
    }
    if (nextLocked.size > 0) {
      lockedWorkSlugsByDid.set(canonicalDid, nextLocked);
    }

    let maxModAt = Math.max(siteEntry?.at ?? 0, cardEntry?.at ?? 0);
    for (const w of works) if (w.updatedAt > maxModAt) maxModAt = w.updatedAt;
    for (const ev of events) {
      const eventMod = Math.min(ev.start, cityCtx.now);
      if (eventMod > maxModAt) maxModAt = eventMod;
    }
    const lastmod = isoLastmodOf(maxModAt > 0 ? maxModAt : undefined, cityCtx.now);

    const entry: CachedCompiledHandleSite = {
      inputHash,
      compiled,
      unclaimedSeat,
      largeStaticBlobs,
      lastCompileMs,
      ...(lastmod ? { lastmod } : {}),
    };
    compiledSites.set(who, entry);
    dirtyHandles.delete(who);
    return entry;
  };

  const publicPreview = async (path: string, lang?: string): Promise<Preview | undefined> => {
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        const idx = readPublicIndex();
        if (!idx) return;
        const preview = await publicRoutePreview(path, idx, readBlobBytes, {
          ...(lang ? { lang } : {}),
          city: seoCityContext(idx),
          cache: manuscriptCache,
          delivery,
        });
        if (idx === readPublicIndex()) return preview;
      }
      return undefined;
    } catch {
      return undefined;
    }
  };

  ctx.on("head/preview", async (path, options) => (path.startsWith("/@") ? undefined : (await publicPreview(path, options?.lang))?.page));

  const SITEMAP_CATALOG_TTL_MS = 60_000;
  let sitemapCatalog: SitemapCatalog | undefined;
  let sitemapCatalogAt = 0;
  let sitemapCatalogDirty = true;
  let sitemapCatalogInflight: Promise<SitemapCatalog | undefined> | undefined;

  const invalidateSitemapCatalog = () => {
    sitemapCatalogDirty = true;
  };

  ctx.on("records/kept", () => {
    invalidateSitemapCatalog();
  });

  const buildGardenSitemapCatalog = async (): Promise<SitemapCatalog | undefined> => {
    const idx = readPublicIndex();
    if (!idx) return undefined;
    const cityCtx = seoCityContext(idx);
    const parts = await buildPublicSitemapParts(idx, cityCtx, readBlobBytes, manuscriptCache);
    const gardens: GardenSitemapSource[] = [];
    for (const garden of activeGardens(idx)) {
      const compiled = await compileHandleSite(garden.handle);
      if (!compiled || compiled.compiled.noindex) continue;
      const asset = compiled.compiled.files.get("/sitemap.xml");
      if (!asset) continue;
      gardens.push({
        handle: garden.handle,
        xml: new TextDecoder().decode(asset.bytes),
        noindex: compiled.compiled.noindex,
      });
    }
    return buildSitemapCatalog({
      pages: parts.pages,
      events: parts.events,
      archive: parts.archive,
      gardens,
      ...(cityCtx.site ? { site: cityCtx.site } : {}),
      now: cityCtx.now,
    });
  };

  const readSitemapCatalog = async (): Promise<SitemapCatalog | undefined> => {
    const now = Date.now();
    if (sitemapCatalog && !sitemapCatalogDirty && now - sitemapCatalogAt < SITEMAP_CATALOG_TTL_MS) return sitemapCatalog;
    if (sitemapCatalogInflight) return sitemapCatalogInflight;
    sitemapCatalogInflight = (async () => {
      try {
        const built = await buildGardenSitemapCatalog();
        if (built) {
          sitemapCatalog = built;
          sitemapCatalogAt = Date.now();
          sitemapCatalogDirty = false;
        }
        return built ?? sitemapCatalog;
      } catch {
        return sitemapCatalog;
      } finally {
        sitemapCatalogInflight = undefined;
      }
    })();
    return sitemapCatalogInflight;
  };

  ctx.on("head/sitemap-catalog", async () => {
    try {
      return await readSitemapCatalog();
    } catch {
      return sitemapCatalog;
    }
  });
  ctx.on("head/sitemap", async () => {
    try {
      const catalog = await readSitemapCatalog();
      if (catalog) return catalogFileEntries(catalog, "sitemap-pages.xml");
      const idx = readPublicIndex();
      return idx ? await buildPublicSitemapEntries(idx, seoCityContext(idx), readBlobBytes, manuscriptCache) : undefined;
    } catch {
      return sitemapCatalog ? catalogFileEntries(sitemapCatalog, "sitemap-pages.xml") : undefined;
    }
  });
  ctx.on("head/sitemaps", async () => {
    try {
      const catalog = await readSitemapCatalog();
      return catalog ? catalogIndexEntries(catalog) : undefined;
    } catch {
      return sitemapCatalog ? catalogIndexEntries(sitemapCatalog) : undefined;
    }
  });
  ctx.on("head/sitemap-file", async (name) => {
    try {
      const catalog = await readSitemapCatalog();
      return catalog ? catalogFileEntries(catalog, name) : undefined;
    } catch {
      return sitemapCatalog ? catalogFileEntries(sitemapCatalog, name) : undefined;
    }
  });
  ctx.on("head/llms", async (options) => {
    try {
      if (options?.handle !== undefined) {
        const entry = await compileHandleSite(options.handle);
        const asset = entry?.compiled.files.get(options.full ? "/llms-full.txt" : "/llms.txt");
        return asset ? new TextDecoder().decode(asset.bytes) : undefined;
      }
      const idx = readPublicIndex();
      if (!idx) return undefined;
      const cityCtx = seoCityContext(idx);
      return options?.full
        ? await buildCityLlmsFullTxt(idx, cityCtx, readBlobBytes, manuscriptCache)
        : await buildCityLlmsTxt(idx, cityCtx, readBlobBytes, manuscriptCache);
    } catch {
      return undefined;
    }
  });
  ctx.on("head/feed", async (options) => {
    try {
      if (options?.handle !== undefined) return undefined;
      const idx = readPublicIndex();
      if (!idx) return undefined;
      const cityCtx = seoCityContext(idx);
      if (options?.scope === "feed") return buildFeedPostsDocument(idx, cityCtx);
      return await buildCityFeedDocument(idx, cityCtx, readBlobBytes, manuscriptCache);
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

  const servePersonalSite = async (req: Request, rawSiteRest: string): Promise<Response> => {
    if (allHandlesDirty) {
      for (const k of compiledSites.keys()) dirtyHandles.add(k);
      allHandlesDirty = false;
    }

    if (rawSiteRest.length > 2048 || /%(?:2e|2f|5c)|\\|(?:^|\/)\.\.?(?:\/|$)/i.test(rawSiteRest)) {
      return problem(404, "not found");
    }

    const rawSegments = rawSiteRest.split("/");
    let decodedSegments: string[];
    try {
      decodedSegments = rawSegments.map((s) => decodeURIComponent(s));
    } catch {
      return problem(404, "not found");
    }

    let first = (decodedSegments[0] ?? "").trim();
    const restParts = decodedSegments.slice(1).filter((p) => p !== "");
    if (restParts.length > 24) return problem(404, "not found");

    let want = restParts.length === 0 ? "/" : `/${restParts.join("/")}`;
    if (restParts.length === 0 && first.toLowerCase().endsWith(".md")) {
      first = first.slice(0, -3);
      want = "/index.md";
    }
    const who = first.toLowerCase();
    if (!NAME.test(who)) return problem(404, "no uploaded site here");

    const entry = await compileHandleSite(who);
    if (!entry) return problem(404, "no uploaded site here");

    const reqUrl = new URL(req.url);
    const rawArticleParam = reqUrl.searchParams.get("article") ?? reqUrl.searchParams.get("lang") ?? reqUrl.searchParams.get("garden-lang");
    const normArticleLang =
      rawArticleParam === "orig"
        ? "und"
        : rawArticleParam && BCP47_LANG.test(rawArticleParam)
          ? (normalizeArticleLang(rawArticleParam) ?? rawArticleParam)
          : undefined;
    const rawScopeParam = reqUrl.searchParams.get("scope");
    const rawTagParam = reqUrl.searchParams.get("tag")?.trim().toLowerCase();

    const commonMetaHeaders = (extra: Record<string, string> = {}): Record<string, string> => {
      const unlisted = ctx.cities.card()?.listed === false;
      return {
        "x-content-type-options": "nosniff",
        "x-garden-compile-ms": entry.lastCompileMs.toFixed(2),
        link: `</@${who}/llms.txt>; rel="llms-txt", </@${who}/llms-full.txt>; rel="llms-full-txt"`,
        "x-llms-txt": `/@${who}/llms.txt`,
        ...(unlisted || entry.compiled.noindex ? { "x-robots-tag": "noindex" } : {}),
        ...extra,
      };
    };

    const baseHeaders = (extra: Record<string, string> = {}): Record<string, string> => {
      const mime = extra["content-type"] ?? "";
      return commonMetaHeaders({
        "content-security-policy": entry.unclaimedSeat ? `${SANDBOX} allow-top-navigation` : SANDBOX,
        ...(mime !== "" && !mime.toLowerCase().startsWith("text/html") ? { "access-control-allow-origin": "*" } : {}),
        ...extra,
      });
    };

    if (want.length > 1 && want.endsWith("/")) {
      const trimmed = want.replace(/\/+$/, "") || "/";
      const path = trimmed === "/" ? `/@${who}` : `/@${who}${trimmed}`;
      const search = reqUrl.searchParams.toString();
      return new Response(null, {
        status: 301,
        headers: commonMetaHeaders({
          location: search ? `${path}?${search}` : path,
          "cache-control": "no-cache",
        }),
      });
    }

    const isMdPath = want.endsWith(".md") && want !== "/index.md";
    const redirectLookupPath = want === "/" || want === "/index.html" ? `/@${who}` : `/@${who}${isMdPath ? want.slice(0, -3) : want}`;
    const redirectTarget = entry.compiled.redirects.get(redirectLookupPath);
    if (redirectTarget) {
      const suffix = isMdPath ? ".md" : "";
      const query = normArticleLang ? `?article=${encodeURIComponent(normArticleLang)}` : "";
      return new Response(null, {
        status: 301,
        headers: commonMetaHeaders({
          location: `${redirectTarget}${suffix}${query}`,
          "cache-control": "no-cache",
        }),
      });
    }

    if (reqUrl.searchParams.has("garden-lang") || (reqUrl.searchParams.has("lang") && !reqUrl.searchParams.has("article"))) {
      const next = new URLSearchParams(reqUrl.searchParams);
      next.delete("garden-lang");
      next.delete("lang");
      if (normArticleLang && !reqUrl.searchParams.has("article")) next.set("article", normArticleLang);
      const path = want === "/" || want === "/index.html" ? `/@${who}` : `/@${who}${want}`;
      const search = next.toString();
      return new Response(null, {
        status: 301,
        headers: commonMetaHeaders({
          location: search ? `${path}?${search}` : path,
          "cache-control": "no-cache",
        }),
      });
    }

    const negotiatedMd =
      !want.endsWith(".md") &&
      !want.endsWith(".xml") &&
      !want.endsWith(".json") &&
      !want.endsWith(".txt") &&
      !want.startsWith("/_og/") &&
      prefersMarkdown(req.headers.get("accept"));

    if (want === "/feed.xml" || want === "/feed.json") {
      if (rawScopeParam !== null && rawScopeParam !== "" && rawScopeParam !== "all" && rawScopeParam !== "articles") {
        return problem(404, "not found");
      }
      let feedAsset: CompiledStaticAsset | undefined;
      if (rawTagParam) {
        feedAsset = entry.compiled.queryVariants.get(`${want}?tag=${rawTagParam}`);
      } else if (rawScopeParam === "articles") {
        feedAsset = entry.compiled.queryVariants.get(`${want}?scope=articles`);
      } else {
        feedAsset = entry.compiled.files.get(want);
      }
      if (!feedAsset) return problem(404, "not found");
      const headers = baseHeaders({
        "content-type": feedAsset.mime,
        "cache-control": "no-cache",
        etag: feedAsset.etag,
      });
      if (req.headers.get("if-none-match") === feedAsset.etag) return new Response(null, { status: 304, headers });
      return new Response(req.method === "HEAD" ? null : feedAsset.bytes.slice(), {
        status: 200,
        headers: { ...headers, "content-length": String(feedAsset.bytes.byteLength) },
      });
    }

    let lookupWant = want;
    if (negotiatedMd) {
      if (want === "/" || want === "/index.html") {
        lookupWant = "/index.md";
      } else {
        const stripped = want.replace(/\/index\.html$/i, "").replace(/\.html$/i, "");
        lookupWant = `${stripped}.md`;
      }
    }

    let asset: CompiledStaticAsset | undefined;
    let status = 200;

    if (normArticleLang) {
      const cleanBase =
        lookupWant === "/" || lookupWant === "/index.html"
          ? "/"
          : lookupWant.endsWith(".md")
            ? lookupWant
            : lookupWant.replace(/\/index\.html$/i, "").replace(/\/+$/, "") || "/";
      const wantLower = normArticleLang.toLowerCase();
      const wantPrimary = wantLower.split("-")[0] ?? wantLower;
      let prefixFallback: CompiledStaticAsset | undefined;
      for (const [qk, qAsset] of entry.compiled.queryVariants) {
        const qAt = qk.indexOf("?article=");
        if (qAt < 0) continue;
        const qPath = qk.slice(0, qAt);
        if (qPath !== cleanBase) continue;
        const qLang = qk.slice(qAt + "?article=".length).toLowerCase();
        if (qLang === wantLower) {
          asset = qAsset;
          break;
        }
        if (!prefixFallback && (qLang.split("-")[0] ?? qLang) === wantPrimary) {
          prefixFallback = qAsset;
        }
      }
      if (!asset && prefixFallback) {
        asset = prefixFallback;
      }
    }

    if (!asset && lookupWant.startsWith("/_og/")) {
      const ogSpec = entry.compiled.ogCards.get(lookupWant);
      if (ogSpec) {
        let pngBytes = sharedOgCardCache.get(ogSpec.hash16);
        if (!pngBytes) {
          pngBytes = await renderGardenOgPng(ogSpec);
          boundedSet(sharedOgCardCache, ogSpec.hash16, pngBytes, MAX_OG_CARD_CACHE_ITEMS);
        }
        asset = {
          path: lookupWant,
          bytes: pngBytes,
          mime: "image/png",
          etag: `"${ogSpec.hash16}"`,
          immutable: true,
        };
      }
    }

    if (!asset) {
      const candidates =
        lookupWant === "/"
          ? ["/index.html"]
          : lookupWant.endsWith("/")
            ? [`${lookupWant}index.html`]
            : [lookupWant, `${lookupWant}/index.html`, `${lookupWant}.html`];
      for (const cPath of candidates) {
        const hit = entry.compiled.files.get(cPath);
        if (hit) {
          asset = hit;
          break;
        }
        const largeBlob = entry.largeStaticBlobs.get(cPath);
        if (largeBlob) {
          const held = await ctx.records.openBlob(largeBlob.cid);
          if (!held) return problem(404, "no such file in this site");
          const etag = `"${largeBlob.cid.toString().slice(-16)}"`;
          const headers = baseHeaders({
            "content-type": largeBlob.mime,
            "cache-control": "no-cache",
            etag,
          });
          if (req.headers.get("if-none-match") === etag) {
            await held.file.close();
            return new Response(null, { status: 304, headers });
          }
          if (req.method === "HEAD") {
            await held.file.close();
            return new Response(null, { status: 200, headers: { ...headers, "content-length": String(held.size) } });
          }
          const stream = Readable.toWeb(held.file.createReadStream({ start: 0 })) as ReadableStream<Uint8Array>;
          return new Response(stream, {
            status: 200,
            headers: { ...headers, "content-length": String(held.size) },
          });
        }
      }
    }

    const isAssetExtension = /\.(?:css|js|mjs|cjs|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf|pdf|zip|xml|json|txt|md)$/i.test(lookupWant);
    if (!asset && !isAssetExtension) {
      const custom404 = entry.compiled.files.get("/404.html");
      if (custom404) {
        asset = custom404;
        status = 404;
      }
    }

    if (!asset) return problem(404, "no such file in this site");

    const isMarkdown = asset.mime.startsWith("text/markdown");
    const isHtml = asset.mime.startsWith("text/html");
    const headers = baseHeaders({
      "content-type": asset.mime,
      "cache-control": asset.immutable ? "public, max-age=31536000, immutable" : "no-cache",
      etag: asset.etag,
      ...(isMarkdown || isHtml ? { vary: "Accept" } : {}),
      ...(isMarkdown ? { "x-markdown-tokens": markdownTokensOf(new TextDecoder().decode(asset.bytes)) } : {}),
      ...(status === 404 ? { "x-robots-tag": "noindex" } : {}),
    });

    if (status === 200 && req.headers.get("if-none-match") === asset.etag) {
      return new Response(null, { status: 304, headers });
    }

    return new Response(req.method === "HEAD" ? null : asset.bytes.slice(), {
      status,
      headers: {
        ...headers,
        "content-length": String(asset.bytes.byteLength),
      },
    });
  };

  const archiveImage = async (req: Request, rest: string) => {
    const [, id, key, name, extra] = rest.split("/");
    if (!id || !key || !name || extra !== undefined) return;
    let cid: Cid;
    try {
      cid = Cid.parse(key);
    } catch {
      return;
    }
    if (cid.codec !== RAW || cid.toString() !== key) return;
    const index = readPublicIndex();
    if (!index) return;
    const lang = new URL(req.url).searchParams.get("lang");
    const block = await publicImageBlock(index, delivery, id, key, lang);
    if (!block) return;
    const blob = await ctx.records.openBlob(cid);
    if (!blob) return;
    let streaming = false;
    try {
      const head = new Uint8Array(64);
      const { bytesRead } = await blob.file.read(head, 0, head.length, 0);
      const mime = rasterPhotoType(head.subarray(0, bytesRead));
      if (!mime) return;
      const filename = photoFileName(block.item.kind === "image" ? block.item.title : "", key, mime);
      if (!name.endsWith(filename.slice(filename.lastIndexOf(".")))) {
        const location = archiveImageUrl(block, key, mime, lang ?? undefined);
        return new Response(null, { status: 302, headers: { location, "cache-control": "no-cache" } });
      }
      const ascii = /^[ -~]+$/.test(filename) ? filename : photoFileName("", key, mime);
      const utf8Name = encodeURIComponent(filename).replaceAll("(", "%28").replaceAll(")", "%29");
      const headers = {
        "content-type": mime,
        "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${utf8Name}`,
        "content-length": String(blob.size),
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
        etag: `"${key}"`,
      };
      const unchanged = req.headers.get("if-none-match") === headers.etag;
      if (req.method === "HEAD" || unchanged) {
        return new Response(null, { status: unchanged ? 304 : 200, headers });
      }
      const body = Readable.toWeb(blob.file.createReadStream({ start: 0 })) as ReadableStream<Uint8Array>;
      streaming = true;
      return new Response(body, { headers });
    } finally {
      if (!streaming) await blob.file.close();
    }
  };

  ctx.http.mount({
    path: "pol-garden/",
    methods: ["GET", "HEAD"],
    async handle(req, rest) {
      if (retiredHandleHost(req.headers.get("host"), siteOf(ctx.cities.site()))) {
        return new Response(null, {
          status: 410,
          headers: {
            "cache-control": "no-cache",
            "x-robots-tag": "noindex",
            ...CORS,
          },
        });
      }
      if (rest.startsWith("image/")) return (await archiveImage(req, rest)) ?? problem(404, "Picture not found");
      if (rest.startsWith("public-preview/")) {
        const data = await publicPreview(`/${rest.slice("public-preview/".length)}`);
        const image = data?.image;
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
      const slashAt = rest.indexOf("/");
      const rawWhat = slashAt === -1 ? rest : rest.slice(0, slashAt);
      let what: string;
      try {
        what = decodeURIComponent(rawWhat);
      } catch {
        return problem(404, "nothing here");
      }
      if (what === "site") {
        const siteRest = slashAt === -1 ? "" : rest.slice(slashAt + 1);
        return servePersonalSite(req, siteRest);
      }
      if (req.method !== "GET") return problem(405, "Method not allowed");
      let arg = "";
      if (slashAt !== -1) {
        try {
          arg = decodeURIComponent(rest.slice(slashAt + 1).split("/")[0] ?? "");
        } catch {
          return problem(404, "nothing here");
        }
      }
      if (what === "name") {
        const did = holder(arg.toLowerCase());
        if (!did) return problem(404, "no one holds this name");
        return new Response(did, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
      }
      if (what === "of" && (isDid(arg) || oldIdOf(arg) !== undefined)) {
        const foundName = nameOf(arg) ?? null;
        const h = foundName === null ? undefined : handle(foundName);
        const space: Space = {
          did: arg,
          name: foundName,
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
