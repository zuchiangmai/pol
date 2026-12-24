import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import {
  type BlobRef,
  type GovernanceRecord,
  heldAt,
  INVITE_TYPE,
  type Invitation,
  isValueMap,
  officeTerms,
  orderChain,
  parseInvitation,
  parseRoleBody,
  ROLE_TYPE,
  type SeatStep,
} from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { blobSchema } from "./archive.ts";
import { normalizeExplicitGardenSlug, transliterateGardenSlug } from "./garden-slug.ts";
import { recapBlockId } from "./recap.ts";
import { assignable, isSeatDid, SEAT_STEP_TYPES, type SeatOffice, type Seats, seatDid, seatsOf } from "./seat.ts";
import { isStandIn, parseHeld, readV02, standIn, type V02Held, v02FromHeld } from "./v02.ts";

/** Supported structured contact channel identifiers on `site/card`. */
export const CONTACT_KINDS = ["wechat", "telegram", "whatsapp", "x", "email", "discord", "signal", "github", "website", "other"] as const;

/** Union of structured contact channel identifiers on `site/card`. */
export type ContactKind = (typeof CONTACT_KINDS)[number];

/** Avatar stored on `site/card`: either a DiceBear seed or a content-addressed image file. */
export type CardAvatar =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number; readonly blob?: BlobRef } };

/** Runtime schema validating `CardAvatar` payloads on `site/card`. */
export const cardAvatarSchema: Schema<CardAvatar> = {
  is: (x): x is CardAvatar => {
    if (!isValueMap(x)) return false;
    if (typeof x.style === "string" && typeof x.seed === "string") {
      return /^[A-Za-z0-9]{1,32}$/.test(x.seed);
    }
    const f = x.file;
    return (
      isValueMap(f) &&
      typeof f.hash === "string" &&
      f.hash.length > 0 &&
      f.hash.length <= 200 &&
      typeof f.mime === "string" &&
      f.mime.length > 0 &&
      f.mime.length <= 100 &&
      typeof f.size === "number" &&
      Number.isSafeInteger(f.size) &&
      f.size >= 0 &&
      (f.blob === undefined || blobSchema.is(f.blob))
    );
  },
};

/** Schema for a single link or contact entry in `site/card.links`. */
export const CardLinkSchema = s.object({
  label: s.text(40),
  url: s.string(2000),
  kind: s.optional(s.oneOf(...CONTACT_KINDS)),
  value: s.optional(s.string(160)),
});

/** Single link or contact item stored inside `site/card.links`. */
export type CardLink = Infer<typeof CardLinkSchema>;

const CardBody = s.object({
  name: s.string(40),
  bio: s.string(400),
  links: s.array(CardLinkSchema, 8),
  avatar: s.optional(cardAvatarSchema),
  direction: s.optional(s.string(200)),
});

const PageBody = s.object({ title: s.text(120), text: s.string(20_000), order: s.optional(s.int()) });

const IndexSummaryBody = s.object({
  kind: s.optional(s.oneOf("garden", "static")),
  root: s.optional(s.string(16)),
  off: s.optional(s.boolean()),
});

export type Card = Infer<typeof CardBody>;
export type SitePage = Infer<typeof PageBody>;

export const Cards = record("site/card", CardBody);
export const Pages = record("site/page", PageBody);
export const Names = record("garden/name", s.object({}));

/** Record type name for owner-curated Garden work taxonomy (`tags`, `slug`, `prevSlugs`, `hidden`). */
export const SITE_WORK_TYPE = "site/work";

const SiteWorkBody = s.object({
  workRef: s.string(600),
  slug: s.optional(s.string(80)),
  prevSlugs: s.optional(s.array(s.string(80), 32)),
  tags: s.optional(s.array(s.string(64), 32)),
  hidden: s.optional(s.boolean()),
});

/** Owner-signed per-work Garden taxonomy & flat slug configuration stored on `site/work`. */
export type SiteWork = Infer<typeof SiteWorkBody>;

/** Record definition for `site/work`. */
export const SiteWorks = record(SITE_WORK_TYPE, SiteWorkBody);

/** Deterministic Zu-safe 64-hex record key for a `site/work` entry addressing `workRef`. */
export function siteWorkRecordKey(workRef: string): string {
  return recapBlockId(workRef.trim());
}

/** A coordinator revokes a non-resident visitor's Garden page and releases their handle. Key: visitor DID. */
export const GARDEN_REVOKE_TYPE = "garden/revoke";

export const GardenRevokes = record(GARDEN_REVOKE_TYPE, s.object({ reason: s.optional(s.string(160)) }));

const V02_STAND_IN = /^did:v02:[0-9a-f]{64}$/;
const revocable = (did: string): boolean => assignable(did) || V02_STAND_IN.test(did);

/** Latest valid coordinator revocation timestamp (ms) per visitor or unclaimed V0.2 DID in `city`. */
export function revokedAtOf(held: readonly HeldRecord[], city: string, office?: SeatOffice): Map<string, number> {
  const out = new Map<string, number>();
  if (!office) return out;
  for (const r of held) {
    const { header } = r;
    if (header.type !== GARDEN_REVOKE_TYPE || header.to !== city || header.body === null) continue;
    const at = Number(header.at);
    if (!revocable(header.key) || !office(header.by, at)) continue;
    const prev = out.get(header.key);
    if (prev === undefined || at > prev) out.set(header.key, at);
  }
  return out;
}

/**
 * Each person's handle in a city, by DID (pure): the newest garden/name each signed, those the city keeps from V0.2
 * under their old identity or the DID that continues it, and a reserved visa's name for its stand-in, or for the
 * person it went to, while no one else is called by it.
 */
export function handlesOf(held: readonly HeldRecord[], city: string, seats: Seats, office?: SeatOffice): Map<string, string> {
  const v02 = v02FromHeld(held, city);
  const revoked = revokedAtOf(held, city, office);
  const names = new Map<string, string>();
  const namedAt = new Map<string, number>();
  for (const n of v02.with(Names, parseHeld(held, Names, city))) {
    const did = v02.links.did(n.by);
    const rev = Math.max(revoked.get(did) ?? -1, revoked.get(n.by) ?? -1);
    if (rev >= 0 && n.at <= rev) continue;
    const had = namedAt.get(did);
    if (had !== undefined && had >= n.at) continue;
    namedAt.set(did, n.at);
    names.set(did, n.key);
  }
  for (const seat of seats.list) {
    if (seat.released) continue;
    const did = seats.did(seatDid(seat.cid));
    if (!names.has(did) && ![...names.values()].includes(seat.name)) names.set(did, seat.name);
  }
  return names;
}
const SiteSummaries = record("site/index", IndexSummaryBody);

/** A name as the city's host takes it (`garden/name`; the site's address `/@name`): 2 to 32 of `a-z`, `0-9` and `-`, not at either end. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;

/** Owner taxonomy metadata attached to one synced work on a personal Garden site. */
export interface GardenWorkTaxonomy {
  readonly workRef: string;
  readonly slug?: string | undefined;
  readonly prevSlugs?: readonly string[] | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly hidden?: boolean | undefined;
}

/** Mustache pages of a Garden website. The city renders them again whenever the owner's events or works change. */
export const SITE_THEME_PAGES = ["/home.html", "/post.html", "/page.html", "/tag.html"] as const;

const SITE_ASSET = /\.(?:avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|otf|css|m?js|mp4|webm|mp3|ogg|wav)$/i;

/** The page visitors open first. A live `/home.html` wins over a plain `/index.html`, the same way the city reads them. */
export function siteEntryPath(paths: Iterable<string>): "/home.html" | "/index.html" | undefined {
  const all = new Set(paths);
  return all.has("/home.html") ? "/home.html" : all.has("/index.html") ? "/index.html" : undefined;
}

/** Root-relative paths of a delivered website, or `undefined` when a file is private, misplaced or not part of a website. */
export function siteBundlePaths(paths: readonly string[]): readonly string[] | undefined {
  if (paths.some((path) => path.length > 512 || /[\\?#%:\p{Cc}]/u.test(path))) return undefined;
  const list = paths.map((path) => path.replace(/^\//, ""));
  const prefix = list.map((path) => /^(.*\/)?(?:home|index)\.html$/.exec(path)).find((hit) => hit !== null)?.[1] ?? "";
  if (list.some((path) => !path.startsWith(prefix) || path.split("/").some((part) => !part || part.startsWith(".")))) return undefined;
  const bundle = list.map((path) => `/${path.slice(prefix.length)}`);
  const pages: readonly string[] = siteEntryPath(bundle) === "/home.html" ? ["/index.html", ...SITE_THEME_PAGES] : ["/index.html"];
  if (siteEntryPath(bundle) === undefined || new Set(bundle).size !== bundle.length) return undefined;
  return bundle.every((path) => pages.includes(path) || SITE_ASSET.test(path)) ? bundle : undefined;
}

/** Routing and flat slug reservation snapshot for one person's Garden site (`/@handle`). */
export interface GardenSiteRouteInfo {
  readonly did: string;
  readonly handle: string;
  readonly active: boolean;
  readonly staticPaths?: ReadonlySet<string> | undefined;
  readonly nativePageIds?: ReadonlySet<string> | undefined;
  readonly reservedSlugs?: ReadonlySet<string> | undefined;
  readonly workSlugs?: ReadonlyMap<string, string> | undefined;
  readonly hiddenWorks?: ReadonlySet<string> | undefined;
  readonly workTaxonomy?: ReadonlyMap<string, GardenWorkTaxonomy> | undefined;
}

function topLevelHtmlSlugOfPath(normalizedPath: string): string | undefined {
  const clean = normalizedPath.replace(/^\/+|\/+$/g, "");
  if (!clean) return undefined;
  const lower = clean.toLowerCase();
  if (lower === "index.html" || lower === "index.htm" || lower === "404.html" || lower === "404") return undefined;
  const parts = clean.split("/").filter(Boolean);
  if (parts.length === 1) {
    const single = parts[0] ?? "";
    if (/\.(?:html?)$/i.test(single)) {
      return single.replace(/\.(?:html?)$/i, "").toLowerCase() || undefined;
    }
    if (!single.includes(".")) return single.toLowerCase();
    return undefined;
  }
  if (parts.length === 2 && /^index\.html?$/i.test(parts[1] ?? "")) {
    const dir = (parts[0] ?? "").toLowerCase();
    return dir && !dir.includes(".") ? dir : undefined;
  }
  return undefined;
}

/** Extracts active state, reserved flat slugs, and owner work taxonomy from a person's `site/*` records. */
export function inspectGardenSiteRoutes(options: {
  readonly did: string;
  readonly handle?: string | undefined;
  readonly hasCard?: boolean | undefined;
  readonly hasContent?: boolean | undefined;
  readonly unclaimedSeat?: boolean | undefined;
  readonly index?: Readonly<Record<string, unknown>> | undefined;
  readonly pages?:
    | Iterable<{
        readonly key: string;
        readonly slug?: string | undefined;
        readonly title?: string | undefined;
        readonly home?: boolean | undefined;
      }>
    | undefined;
  readonly curations?:
    | Iterable<{
        readonly key: string;
        readonly title?: string | undefined;
        readonly slug?: string | undefined;
        readonly enabled?: boolean | undefined;
      }>
    | undefined;
  readonly works?: Iterable<GardenWorkTaxonomy> | undefined;
  readonly workSlugs?: ReadonlyMap<string, string> | undefined;
}): GardenSiteRouteInfo {
  const handle = options.handle?.trim().toLowerCase() ?? "";
  const validHandle = SITE_NAME.test(handle);
  const idx = options.index;
  const active =
    validHandle &&
    idx?.off !== true &&
    (idx !== undefined
      ? idx.kind === "static" ||
        idx.kind === "garden" ||
        typeof idx.root === "string" ||
        options.unclaimedSeat === true ||
        options.hasContent === true
      : options.hasCard === true || options.unclaimedSeat === true || options.hasContent === true);

  const reservedSlugs = new Set<string>();
  const hiddenWorks = new Set<string>();
  const workTaxonomy = new Map<string, GardenWorkTaxonomy>();

  if (options.works) {
    for (const w of options.works) {
      const ref = w.workRef.trim();
      if (!ref) continue;
      workTaxonomy.set(ref, w);
      if (w.hidden === true) hiddenWorks.add(ref);
    }
  }

  if (options.curations) {
    for (const cur of options.curations) {
      if (cur.enabled === false) continue;
      const setSlug = normalizeExplicitGardenSlug(cur.slug) ?? (cur.title ? transliterateGardenSlug(cur.title) : "");
      if (setSlug) reservedSlugs.add(setSlug);
    }
  }

  if (!idx && !options.hasCard && !options.unclaimedSeat && !options.hasContent) {
    return {
      did: options.did,
      handle,
      active: false,
      ...(hiddenWorks.size > 0 ? { hiddenWorks } : {}),
      ...(workTaxonomy.size > 0 ? { workTaxonomy } : {}),
      ...(options.workSlugs ? { workSlugs: options.workSlugs } : {}),
    };
  }

  if (idx?.kind === "static") {
    const staticPaths = new Set<string>();
    const filesMap = isValueMap(idx.files) ? idx.files : undefined;
    const isThemeBundle = Boolean(filesMap && isValueMap(filesMap["/home.html"]) && isValueMap(filesMap["/post.html"]));
    if (filesMap) {
      for (const [rawPath, entry] of Object.entries(filesMap)) {
        if (!isValueMap(entry)) continue;
        const normalized = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
        staticPaths.add(normalized);
        if (isThemeBundle && /^\/(?:home|post|page|tag)\.html$/i.test(normalized)) continue;
        const topSlug = topLevelHtmlSlugOfPath(normalized);
        if (topSlug) reservedSlugs.add(topSlug);
      }
    }
    return {
      did: options.did,
      handle,
      active,
      ...(staticPaths.size > 0 ? { staticPaths } : {}),
      ...(reservedSlugs.size > 0 ? { reservedSlugs } : {}),
      ...(hiddenWorks.size > 0 ? { hiddenWorks } : {}),
      ...(workTaxonomy.size > 0 ? { workTaxonomy } : {}),
      ...(options.workSlugs ? { workSlugs: options.workSlugs } : {}),
    };
  }

  const nativePageIds = new Set<string>();
  const rootKey = typeof idx?.root === "string" && idx.root.trim() !== "" ? idx.root.trim() : undefined;
  if (idx && Array.isArray(idx.pages)) {
    const activeKeys = new Set<string>();
    for (const entry of idx.pages) {
      if (typeof entry === "string" && entry.trim() !== "") {
        const trimmed = entry.trim();
        activeKeys.add(trimmed);
        nativePageIds.add(trimmed.toLowerCase());
        if (trimmed !== rootKey && trimmed.toLowerCase() !== "home") {
          const kSlug = normalizeExplicitGardenSlug(trimmed);
          if (kSlug) reservedSlugs.add(kSlug);
        }
      }
    }
    if (rootKey) {
      activeKeys.add(rootKey);
      nativePageIds.add(rootKey.toLowerCase());
    }
    if (options.pages) {
      for (const p of options.pages) {
        if (!activeKeys.has(p.key)) continue;
        const slug = p.slug?.trim().toLowerCase();
        if (slug) nativePageIds.add(slug);
        if (p.home === true || p.key === rootKey || p.key.toLowerCase() === "home") continue;
        const pageSlug =
          normalizeExplicitGardenSlug(p.slug) ??
          ((p.title ? transliterateGardenSlug(p.title) : "") || undefined) ??
          normalizeExplicitGardenSlug(p.key);
        if (pageSlug) reservedSlugs.add(pageSlug);
      }
    }
  } else {
    if (rootKey) {
      nativePageIds.add(rootKey.toLowerCase());
    }
    if (options.pages) {
      for (const p of options.pages) {
        const k = p.key.trim().toLowerCase();
        if (k) nativePageIds.add(k);
        const slug = p.slug?.trim().toLowerCase();
        if (slug) nativePageIds.add(slug);
        if (p.home === true || p.key === rootKey || k === "home") continue;
        const pageSlug =
          normalizeExplicitGardenSlug(p.slug) ??
          ((p.title ? transliterateGardenSlug(p.title) : "") || undefined) ??
          normalizeExplicitGardenSlug(p.key);
        if (pageSlug) reservedSlugs.add(pageSlug);
      }
    }
  }
  return {
    did: options.did,
    handle,
    active,
    ...(nativePageIds.size > 0 ? { nativePageIds } : {}),
    ...(reservedSlugs.size > 0 ? { reservedSlugs } : {}),
    ...(hiddenWorks.size > 0 ? { hiddenWorks } : {}),
    ...(workTaxonomy.size > 0 ? { workTaxonomy } : {}),
    ...(options.workSlugs ? { workSlugs: options.workSlugs } : {}),
  };
}

/** Type guard returning true when `site` is active, has a valid handle, and has not hidden `workRef`. */
export function canServeGardenWork(site: GardenSiteRouteInfo | undefined, workRef?: string): site is GardenSiteRouteInfo {
  return Boolean(site && site.active && SITE_NAME.test(site.handle) && (!workRef || !site.hiddenWorks?.has(workRef)));
}

const HANDLE_TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_HTTP_URL = /^https?:\/\/[^\s<>"]+$/i;
const SAFE_MAILTO_URL = /^mailto:([^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+)$/i;
const EMAIL_VALUE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;
const BARE_DOMAIN = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/[^\s<>"]*)?$/i;

const DEFAULT_CONTACT_LABELS: Readonly<Record<ContactKind, string>> = {
  wechat: "微信",
  telegram: "Telegram",
  whatsapp: "WhatsApp",
  x: "X",
  email: "邮箱",
  discord: "Discord",
  signal: "Signal",
  github: "GitHub",
  website: "个人网站",
  other: "链接",
};

/** Validated, UI-ready contact action resolved from a `CardLink`. */
export type ResolvedContact =
  | {
      readonly mode: "open";
      readonly kind: ContactKind;
      readonly label: string;
      readonly display: string;
      readonly href: string;
    }
  | {
      readonly mode: "copy";
      readonly kind: ContactKind;
      readonly label: string;
      readonly value: string;
    }
  | {
      readonly mode: "email";
      readonly kind: "email";
      readonly label: string;
      readonly email: string;
      readonly href: string;
    };

function parseSafeHttpUrl(raw: string): URL | undefined {
  if (!SAFE_HTTP_URL.test(raw) || raw.length > 2000) return undefined;
  try {
    const parsed = new URL(raw);
    if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.hostname === "") return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

function inferKindFromUrl(u: URL): ContactKind {
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "t.me" || host === "telegram.me" || host.endsWith(".t.me")) return "telegram";
  if (host === "x.com" || host === "twitter.com") return "x";
  if (host === "wa.me" || host === "whatsapp.com" || host === "chat.whatsapp.com") return "whatsapp";
  if (host === "github.com") return "github";
  if (host === "discord.gg" || host === "discord.com") return "discord";
  if (host === "signal.me") return "signal";
  if (host === "mp.weixin.qq.com") return "wechat";
  return "website";
}

function firstPathSegment(u: URL): string {
  const seg = u.pathname.split("/").filter(Boolean)[0] ?? "";
  try {
    return decodeURIComponent(seg);
  } catch {
    return seg;
  }
}

function inferDisplayFromUrl(kind: ContactKind, u: URL): string {
  const seg = firstPathSegment(u).replace(/^@/, "");
  if ((kind === "telegram" || kind === "x" || kind === "github") && HANDLE_TOKEN.test(seg)) {
    return `@${seg}`;
  }
  const host = u.hostname.replace(/^www\./, "");
  const tail = u.pathname.length > 1 ? u.pathname.replace(/\/$/, "") : "";
  return `${host}${tail}`.slice(0, 80);
}

/** Resolve a stored `CardLink` into a safe `ResolvedContact` discriminated union, or `undefined` when unsafe or empty. */
export function resolveContact(link: CardLink): ResolvedContact | undefined {
  const label = link.label.trim().slice(0, 40);
  if (label === "") return undefined;
  const rawUrl = link.url.trim();
  const rawValue = (link.value ?? "").trim().slice(0, 160);

  if (link.kind === "email" || /^mailto:/i.test(rawUrl)) {
    const match = SAFE_MAILTO_URL.exec(rawUrl);
    const email = (match?.[1] ?? rawValue).trim();
    if (!EMAIL_VALUE.test(email) || email.length > 160) return undefined;
    return { mode: "email", kind: "email", label, email, href: `mailto:${email}` };
  }

  if (rawUrl !== "") {
    const parsed = parseSafeHttpUrl(rawUrl);
    if (!parsed) return undefined;
    const kind = link.kind ?? inferKindFromUrl(parsed);
    const display = rawValue !== "" ? rawValue : inferDisplayFromUrl(kind, parsed);
    return { mode: "open", kind, label, display, href: parsed.href === `${parsed.origin}/` && !rawUrl.endsWith("/") ? rawUrl : rawUrl };
  }

  if (rawValue !== "") {
    return { mode: "copy", kind: link.kind ?? "other", label, value: rawValue };
  }

  return undefined;
}

/** Resolve all valid contacts on a `site/card` record in order. */
export function resolveCardContacts(links: readonly CardLink[] | undefined): ResolvedContact[] {
  if (!links || links.length === 0) return [];
  const out: ResolvedContact[] = [];
  for (const link of links) {
    const got = resolveContact(link);
    if (got) out.push(got);
  }
  return out;
}

function extractHandleFromInput(raw: string, hosts: readonly string[]): { readonly handle: string; readonly url?: string } | undefined {
  if (/^https?:\/\//i.test(raw)) {
    const u = parseSafeHttpUrl(raw);
    if (!u) return undefined;
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const seg = firstPathSegment(u).replace(/^@/, "");
    if (hosts.includes(host) && HANDLE_TOKEN.test(seg)) {
      return { handle: seg, url: raw };
    }
    return { handle: "", url: raw };
  }
  const clean = raw.replace(/^@+/, "").trim();
  if (!HANDLE_TOKEN.test(clean)) return undefined;
  return { handle: clean };
}

/** Normalize user input for a chosen `ContactKind` into a schema-valid `CardLink`, or `undefined` when invalid. */
export function buildCardLink(kind: ContactKind, rawInput: string, customLabel?: string): CardLink | undefined {
  const trimmed = rawInput.trim();
  if (trimmed === "") return undefined;
  const label = (customLabel?.trim() || DEFAULT_CONTACT_LABELS[kind]).slice(0, 40);
  if (label === "") return undefined;

  if (kind === "wechat") {
    if (trimmed.length > 120) return undefined;
    return { kind: "wechat", label, value: trimmed, url: "" };
  }

  if (kind === "email") {
    const addr = trimmed.replace(/^mailto:/i, "").trim();
    if (!EMAIL_VALUE.test(addr) || addr.length > 160) return undefined;
    return { kind: "email", label, value: addr, url: `mailto:${addr}` };
  }

  if (kind === "telegram") {
    const got = extractHandleFromInput(trimmed, ["t.me", "telegram.me"]);
    if (!got) return undefined;
    if (got.handle !== "") {
      return { kind: "telegram", label, value: `@${got.handle}`, url: got.url ?? `https://t.me/${got.handle}` };
    }
    return got.url ? { kind: "telegram", label, value: trimmed.slice(0, 160), url: got.url } : undefined;
  }

  if (kind === "x") {
    const got = extractHandleFromInput(trimmed, ["x.com", "twitter.com"]);
    if (!got) return undefined;
    if (got.handle !== "") {
      const url = got.url ?? `https://x.com/${got.handle}`;
      return { kind: "x", label, value: `@${got.handle}`, url };
    }
    return got.url ? { kind: "x", label, value: trimmed.slice(0, 160), url: got.url } : undefined;
  }

  if (kind === "github") {
    const got = extractHandleFromInput(trimmed, ["github.com"]);
    if (!got) return undefined;
    if (got.handle !== "") {
      return { kind: "github", label, value: `@${got.handle}`, url: got.url ?? `https://github.com/${got.handle}` };
    }
    return got.url ? { kind: "github", label, value: trimmed.slice(0, 160), url: got.url } : undefined;
  }

  if (kind === "whatsapp") {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = parseSafeHttpUrl(trimmed);
      return u ? { kind: "whatsapp", label, value: trimmed.slice(0, 160), url: trimmed } : undefined;
    }
    const digits = trimmed.replace(/[^\d]/g, "");
    if (!/^\d{5,20}$/.test(digits) || trimmed.length > 60) return undefined;
    return { kind: "whatsapp", label, value: trimmed, url: `https://wa.me/${digits}` };
  }

  if (kind === "discord" || kind === "signal") {
    if (/^https?:\/\//i.test(trimmed)) {
      const u = parseSafeHttpUrl(trimmed);
      return u ? { kind, label, value: trimmed.slice(0, 160), url: trimmed } : undefined;
    }
    if (trimmed.length > 120) return undefined;
    return { kind, label, value: trimmed, url: "" };
  }

  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : BARE_DOMAIN.test(trimmed) ? `https://${trimmed}` : "";
  const parsed = candidate === "" ? undefined : parseSafeHttpUrl(candidate);
  if (!parsed) return undefined;
  const siteLabel = customLabel?.trim() ? label : parsed.hostname.replace(/^www\./, "").slice(0, 40) || label;
  return { kind, label: siteLabel, value: trimmed.slice(0, 160), url: candidate };
}

/** Projected public namecard state for one person in a city. */
export interface PersonCardView {
  readonly did: string;
  readonly name: string;
  readonly cardName: string;
  readonly handle: string;
  readonly bio: string;
  readonly avatar: CardAvatar | undefined;
  readonly links: readonly CardLink[];
  readonly contacts: readonly ResolvedContact[];
  readonly hasGarden: boolean;
  readonly pending: boolean;
}

/** Snapshot emitted by `cardsUnit(city)`. */
export interface CityCardsSnapshot {
  readonly people: ReadonlyMap<string, PersonCardView>;
  readonly handles: ReadonlyMap<string, string>;
  readonly avatarBlobs: readonly (readonly [string, BlobRef])[];
  readonly avatarTypes: readonly (readonly [string, string])[];
}

/** Slot owner props passed to `"events.person"` when rendering an account host, speaker, or guest. */
export interface EventPersonOwner {
  readonly did: string;
  readonly variant: "host" | "speaker" | "guest";
  readonly subtitle?: string;
}

/** Slot owner props passed to `"card.sections"` inside a person's Namecard sheet. */
export interface CardSectionOwner {
  readonly did: string;
}

const SEAT_STEP_SET: ReadonlySet<string> = new Set(SEAT_STEP_TYPES);
const V02_CARD_TYPES: ReadonlySet<string> = new Set(["v02/link", "v02/record", "v02-site/card", "v02-site/index", "v02-garden/name"]);
const CARD_UNIT_TYPES: ReadonlySet<string> = new Set([
  "site/card",
  "site/index",
  "garden/name",
  INVITE_TYPE,
  ROLE_TYPE,
  ...SEAT_STEP_TYPES,
  ...V02_CARD_TYPES,
]);

function isCardUnitRecord(city: string, record: HeldRecord): boolean {
  const { to, type, by } = record.header;
  if (to !== city || !CARD_UNIT_TYPES.has(type)) return false;
  if (V02_CARD_TYPES.has(type)) return by === city;
  return true;
}

/** Pure order-invariant fold unit over a city's `site/card`, `garden/name`, and `site/index` records. */
export function cardsUnit(city: string): Unit<Paths<HeldRecord>, CityCardsSnapshot> {
  return {
    key: `cards.city:${city}`,
    reads: [
      { to: city, type: "site/card" },
      { to: city, type: "site/index" },
      { to: city, type: "garden/name" },
      { to: city, type: INVITE_TYPE },
      { to: city, type: ROLE_TYPE },
      ...SEAT_STEP_TYPES.map((type) => ({ to: city, type })),
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "v02-site/card" },
      { to: city, by: city, type: "v02-site/index" },
      { to: city, by: city, type: "v02-garden/name" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (!isCardUnitRecord(city, record)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract(state, path, draft) {
      if (!CARD_UNIT_TYPES.has(path.type)) return state;
      return retractPath(state, path, draft);
    },
    view(state): CityCardsSnapshot {
      if (city === "") {
        return { people: new Map(), handles: new Map(), avatarBlobs: [], avatarTypes: [] };
      }
      const held = entriesOf(state)
        .map((e) => e.value)
        .sort((a, b) => Number(a.header.at) - Number(b.header.at) || a.cid.compare(b.cid));
      const v02 = v02FromHeld(held, city);
      const governance: GovernanceRecord[] = [];
      const invitations: Invitation[] = [];
      const seatSteps: SeatStep[] = [];
      for (const r of held) {
        if (r.header.to !== city) continue;
        if (r.header.type === ROLE_TYPE) {
          governance.push({ cid: r.cid, header: r.header, body: r.body && parseRoleBody(r.body) });
        } else if (r.header.type === INVITE_TYPE) {
          const inv = parseInvitation(r.cid, r.header, r.body);
          if (inv) invitations.push(inv);
        } else if (SEAT_STEP_SET.has(r.header.type)) {
          seatSteps.push({ cid: r.cid, header: r.header, body: r.body });
        }
      }
      const terms = officeTerms(city, orderChain(governance).chain, invitations, seatSteps);
      const office: SeatOffice = (did, at) => heldAt(terms, did, "coordinator", at) || did === city;
      const seats = seatsOf(held as readonly V02Held[], city, office);

      const cards = v02
        .with(
          Cards,
          seats.with(parseHeld(held, Cards, city)).filter((c) => c.key === "card"),
        )
        .filter((c) => c.key === "card")
        .sort((a, b) => Number(isSeatDid(a.by)) - Number(isSeatDid(b.by)) || b.at - a.at || compareCid(b.cid, a.cid));

      const indexes = v02
        .with(
          SiteSummaries,
          seats.with(parseHeld(held, SiteSummaries, city)).filter((i) => i.key === "site"),
        )
        .filter((i) => i.key === "site")
        .sort((a, b) => Number(isSeatDid(a.by)) - Number(isSeatDid(b.by)) || b.at - a.at || compareCid(b.cid, a.cid));

      const handles = handlesOf(held, city, seats, office);
      const taken = new Set(handles.values());
      for (const seat of seats.list) {
        if (seat.released) continue;
        const holder = seats.did(v02.links.did(seatDid(seat.cid)));
        const key = seat.name.trim().toLowerCase();
        if (key !== "" && !handles.has(holder) && !taken.has(key)) {
          taken.add(key);
          handles.set(holder, key);
        }
      }

      const cardByDid = new Map<string, Item<Card>>();
      for (const c of cards) {
        const did = seats.did(v02.links.did(c.by));
        const existing = cardByDid.get(did);
        if (!existing || (existing.archived === true && c.archived !== true) || (isSeatDid(existing.by) && !isSeatDid(c.by))) {
          cardByDid.set(did, c);
        }
      }

      const gardenByDid = new Map<string, boolean>();
      for (const idx of indexes) {
        const did = seats.did(v02.links.did(idx.by));
        if (gardenByDid.has(did)) continue;
        const active = idx.body.off !== true && (idx.body.kind === "static" || idx.body.kind === "garden" || idx.body.root !== undefined);
        gardenByDid.set(did, active);
      }

      const dids = new Set<string>([...cardByDid.keys(), ...handles.keys(), ...gardenByDid.keys()]);
      const people = new Map<string, PersonCardView>();
      const avatarBlobs: [string, BlobRef][] = [];
      const avatarTypes: [string, string][] = [];

      for (const did of [...dids].sort()) {
        const card = cardByDid.get(did);
        const handle = handles.get(did) ?? (/^did:v02:[0-9a-f]{64}$/.test(did) ? did.slice(8, 24) : "");
        const cardName = card?.body.name.trim() ?? "";
        const name = cardName || handle;
        const bio = card?.body.bio.trim() ?? "";
        const avatar = card?.body.avatar;
        if (avatar && "file" in avatar) {
          avatarTypes.push([avatar.file.hash, avatar.file.mime]);
          if (avatar.file.blob) avatarBlobs.push([avatar.file.hash, avatar.file.blob]);
        }
        const links = card?.body.links ?? [];
        const contacts = resolveCardContacts(links);
        const hasGarden = Boolean(gardenByDid.get(did)) && handle !== "";
        people.set(did, {
          did,
          name,
          cardName,
          handle,
          bio,
          avatar,
          links,
          contacts,
          hasGarden,
          pending: card?.pending === true && card.archived !== true,
        });
      }

      return { people, handles, avatarBlobs, avatarTypes };
    },
  };
}

export interface Site {
  /** Their own card; until they sign one, the card the city keeps from their V0.2 identity (`archived`, kinds/v02.ts). */
  readonly card: Item<Card> | undefined;
  /** In the order their owner gave, then newest first. */
  readonly pages: Item<SitePage>[];
}

const LAST = Number.MAX_SAFE_INTEGER;

/** What one person signed for their site in a city. */
export async function readSite(store: AppServices["store"], city: string, did: string): Promise<Site> {
  const [cards, pages, v02] = await Promise.all([
    Cards.list(store, { to: city, by: did, key: "card" }),
    Pages.list(store, { to: city, by: did }),
    readV02(store, city, ["site/card", "site/page"]),
  ]);
  const oldId = v02.links.old(did);
  const old = isStandIn(did) ? did : oldId === undefined ? undefined : standIn(oldId);
  const own = cards.find((c) => c.by === did);
  const card = own ?? (old === undefined ? undefined : v02.of(Cards).find((c) => c.by === old));
  const mine = pages.filter((p) => p.by === did);
  const kept = mine.length > 0 || old === undefined ? [] : v02.of(Pages).filter((p) => p.by === old);
  return {
    card,
    pages: [...mine, ...kept].sort((a, b) => (a.body.order ?? LAST) - (b.body.order ?? LAST) || b.at - a.at),
  };
}
