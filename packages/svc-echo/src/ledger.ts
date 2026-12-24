import {
  archiveArticlesFromHeld,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archivePublicAccess,
  articleWorkGroupKey,
  BadgeDefs,
  BadgeGrants,
  type CityView,
  CohortDefs,
  CohortExprSchema,
  calendarFromHeld,
  checkedIn,
  creatorFields,
  Events,
  evalPersonCohort,
  FileMaterials,
  foldCohorts,
  type Happening,
  type HeldRecord,
  HostLists,
  hostsOf,
  type Infer,
  type Item,
  isCreditUrl,
  Joins,
  linkedSourceAccounts,
  type Material,
  Names,
  Pages,
  type PostNoteRecord,
  PostNotes as PublishedPosts,
  parseHeld,
  postNoteArchiveKey,
  record,
  ref,
  resolveCityDid,
  reviewersOf,
  Seen,
  SourceAccounts,
  s,
  Takes,
  v02FromHeld,
} from "@pol/app-kit";
import { type CardBody, citySeatMaps } from "@pol/contract/city";
import type { ResolvedSocialEntity, SocialGrant, SocialGrantRole } from "@pol/contract/svc/social";
import type { Storage } from "@pol/host";
import { Cid, type CityState, decode, decodeHeader, type OfficeTerm, type ValueMap } from "@pol/zu";
import { stripHtmlTags } from "./adapters-cn.ts";
import { type Account, dedupeWatchedAccounts } from "./auto-sync.ts";
import {
  type CityOAuthAccount,
  foldSocialEntitiesFromHeld,
  foldSocialGrantsFromHeld,
  isEntitySocialGrantee,
  readCityOAuthAccounts,
} from "./city-oauth.ts";
import {
  categoryBandOf,
  cityRipplesOf,
  creatorWorksAndDualOf,
  dayOf,
  deriveEchoFollowup,
  discoverUntrackedPostAccounts,
  type EchoAccountSummary,
  type EchoContentItem,
  type EchoCreatorHandle,
  type EchoCreatorWatchView,
  type EchoEvent,
  type EchoEventReport,
  type EchoEventWatchView,
  type EchoMentionView,
  type EchoPeriodKey,
  type EchoPeriodSummary,
  type EchoProcessStep,
  type EchoSeed,
  type EchoSentimentSummary,
  type EchoTopicSummary,
  type EchoViewerRole,
  type EchoViewpoint,
  type EchoWatchView,
  foldMentionsForTarget,
  headlineOf,
  identityKeyOf,
  isPlatformQuery,
  isPublicPlatformHost,
  type JudgeItem,
  liveSummaryOf,
  normalizePlatformId,
  normalizeStoredHandle,
  outwardSummaryOf,
  parseUrlLocally,
  periodSummaryOf,
  platformStatsOf,
  postNoteText,
  resolveEventStructure,
  sentimentSummaryOf,
  timelineAndSpikes,
  turnoutOf,
  UNLINKED_ACCOUNT_TARGET,
} from "./fold.ts";
import { instagramHandle } from "./instagram-feed.ts";
import type { EchoJobRecord, EchoStateStore, EchoStoredDraft, EchoStoredMention, EchoStoredSnap } from "./store.ts";

export interface HostCitiesFace {
  state(city: string): CityState;
  terms(city: string): readonly OfficeTerm[];
  card(): CardBody | undefined;
}

const DEFAULT_SOURCES = ["hn", "github", "mastodon"] as const;
const EMPTY_SEED: EchoSeed = {
  cat: "",
  tags: [],
  exclude: [],
  accounts: [],
  links: [],
  queries: [],
  sources: [...DEFAULT_SOURCES],
};

const words = (max: number, count: number) => s.array(s.string(max), count);
const StanceSchema = s.oneOf("support", "extend", "critique", "question");
const AccountModeSchema = s.oneOf("auto", "link_only");
const IdentityTrustSchema = s.oneOf("self", "steward", "observed");
const ProcessStepSchema = s.object({
  id: s.string(32),
  date: s.string(24),
  title: s.string(80),
  desc: s.optional(s.string(240)),
});
const ViewpointSchema = s.object({
  id: s.string(32),
  stance: StanceSchema,
  title: s.string(100),
  desc: s.optional(s.string(280)),
});
const CreatorHandleSchema = s.object({
  pf: s.string(24),
  handle: s.string(160),
  acct: s.optional(s.string(260)),
  id: s.optional(s.string(160)),
  url: s.optional(s.string(600)),
  mode: s.optional(AccountModeSchema),
  trust: s.optional(IdentityTrustSchema),
});
const WatchCommon = {
  title: s.text(120),
  about: s.optional(s.string(500)),
  terms: s.array(s.string(60), 12),
  exclude: s.optional(words(60, 16)),
  queries: s.optional(words(100, 8)),
  sources: s.optional(words(24, 30)),
  stewards: s.optional(words(256, 24)),
  stewardRoles: s.optional(words(80, 12)),
  stewardCohort: s.optional(CohortExprSchema),
  off: s.optional(s.boolean()),
};
const EventWatchSchema = s.object({
  ...WatchCommon,
  kind: s.oneOf("event"),
  start: s.int(),
  end: s.optional(s.int()),
  eventRef: s.optional(s.string(600)),
  place: s.optional(s.string(120)),
  speakers: s.optional(words(60, 12)),
  cat: s.optional(s.string(20)),
  steps: s.optional(s.array(ProcessStepSchema, 12)),
  viewpoints: s.optional(s.array(ViewpointSchema, 8)),
});
const CreatorWatchSchema = s.object({
  ...WatchCommon,
  kind: s.oneOf("creator"),
  roleLabel: s.optional(s.string(40)),
  did: s.optional(s.string(256)),
  handles: s.array(CreatorHandleSchema, 24),
  domains: s.optional(words(120, 8)),
  memberCohort: s.optional(CohortExprSchema),
});
type WatchBody = Infer<typeof EventWatchSchema> | Infer<typeof CreatorWatchSchema>;
const Watches = record<WatchBody>("echo/watch", {
  is: (x): x is WatchBody => EventWatchSchema.is(x) || CreatorWatchSchema.is(x),
});
const Seeds = record(
  "echo/seed",
  s.object({
    cat: s.optional(s.string(20)),
    tags: s.optional(words(60, 8)),
    exclude: s.optional(words(60, 16)),
    accounts: s.optional(words(120, 16)),
    links: s.optional(words(600, 8)),
    queries: s.optional(words(80, 8)),
    sources: s.optional(words(24, 30)),
    steps: s.optional(s.array(ProcessStepSchema, 12)),
    viewpoints: s.optional(s.array(ViewpointSchema, 8)),
  }),
);
const Judges = record(
  "echo/judge",
  s.object({
    v: s.oneOf("y", "n", "u"),
    role: s.optional(s.oneOf("own", "org", "person")),
    stance: s.optional(StanceSchema),
    step: s.optional(s.string(32)),
    topic: s.optional(s.string(32)),
    replyTo: s.optional(s.string(200)),
  }),
);
const Cats = record("echo/cat", s.object({ cat: s.string(20) }));
const Plans = record(
  "echo/plan",
  s.object({
    terms: words(60, 8),
    accounts: words(60, 8),
    links: words(600, 8),
    queries: words(80, 8),
    sources: words(24, 40),
    cat: s.optional(s.string(20)),
  }),
);
const LiveSays = record("live/say", s.object({ event: s.string(600), text: s.text(280) }));
const LiveLeans = record("live/lean", s.object({}));
const LiveHides = record("live/hide", s.object({}));
const ArcComments = record("arc/comment", s.object({ item: s.string(600), text: s.text(2000) }));
const ArcConnects = record("arc/connect", s.object({ chan: s.string(600), to: s.string(600), off: s.optional(s.boolean()) }));
const PostReceipt = s.object({ platform: s.string(24), url: s.string(2000), handle: s.optional(s.string(120)) });
const LegacyNote = s.object({
  ...creatorFields,
  text: s.string(20_000),
  channel: s.optional(s.string(40)),
  event: s.optional(s.string(600)),
  receipts: s.optional(s.array(PostReceipt, 16)),
});
type PostNoteBody = PostNoteRecord | Infer<typeof LegacyNote>;
const PostNotes = record<PostNoteBody>("post/note", {
  is: (body): body is PostNoteBody => PublishedPosts.fits(body) || (LegacyNote.is(body) && !("segments" in body)),
});

const IdentitySchema = s.object({
  pf: s.string(24),
  handle: s.string(160),
  acct: s.string(260),
  id: s.optional(s.string(160)),
  url: s.optional(s.string(600)),
  actorDid: s.optional(s.string(256)),
  actorName: s.optional(s.string(120)),
  mode: s.optional(AccountModeSchema),
  trust: s.optional(IdentityTrustSchema),
  off: s.optional(s.boolean()),
});
const Identities = record("echo/identity", IdentitySchema);

const LEDGER_TYPES = [
  "ev/*",
  "sola/account",
  "arc/*",
  "live/*",
  "id/*",
  "tape/take",
  "post/note",
  "site/page",
  "garden/name",
  "echo/identity",
  "echo/watch",
  "echo/seed",
  "echo/judge",
  "echo/cat",
  "echo/plan",
  "social/entity",
  "social/grant",
  "sola/auto",
  "v02/link",
  "v02-ev/*",
  "v02-arc/*",
] as const;

function scanCurrentType(storage: Storage, city: string, type: string): HeldRecord[] {
  const out: HeldRecord[] = [];
  let cursor: { at: bigint; cid: Uint8Array } | undefined;
  for (;;) {
    const page = storage.catalog.recentCurrent({ to: city, type }, 256, cursor);
    for (const row of page) {
      const header = decodeHeader(row.header);
      if (typeof header === "string") continue;
      let body: ValueMap | undefined;
      if (row.body) {
        const decoded = decode(row.body);
        if (decoded !== null && typeof decoded === "object" && !Array.isArray(decoded) && !(decoded instanceof Uint8Array)) {
          body = decoded as ValueMap;
        }
      }
      out.push({ cid: Cid.fromBytes(row.cid), header, body });
    }
    const last = page.at(-1);
    if (!last || page.length < 256) break;
    cursor = last;
  }
  return out;
}

interface CachedTypeSlice {
  readonly version: number;
  readonly hasMissing: boolean;
  readonly records: readonly HeldRecord[];
}

interface CachedCityHeld {
  readonly frontierSeq: number;
  readonly lastAdded: number;
  readonly hasMissingBody: boolean;
  readonly byType: ReadonlyMap<string, CachedTypeSlice>;
  readonly records: readonly HeldRecord[];
}

const cityLedgerCache = new WeakMap<Storage, Map<string, CachedCityHeld>>();

function readCityHeldRecords(storage: Storage, city: string): readonly HeldRecord[] {
  storage.releaseHeldBack();
  const frontierSeq = storage.catalog.lastFrontierSeq();
  const lastAdded = storage.catalog.lastAdded();
  let perCity = cityLedgerCache.get(storage);
  if (!perCity) {
    perCity = new Map();
    cityLedgerCache.set(storage, perCity);
  }
  const cached = perCity.get(city);
  if (cached && cached.frontierSeq === frontierSeq && cached.lastAdded === lastAdded && !cached.hasMissingBody) {
    return cached.records;
  }

  const canDiffFrontier =
    cached !== undefined && frontierSeq > cached.frontierSeq && cached.frontierSeq >= storage.catalog.minFrontierSeq();
  const frontierChanges = canDiffFrontier ? storage.catalog.frontierChangesAfter(cached.frontierSeq) : undefined;
  const byType = new Map<string, CachedTypeSlice>();
  const seen = new Set<string>();
  const out: HeldRecord[] = [];
  let hasMissingBody = false;

  for (const type of LEDGER_TYPES) {
    const prev = cached?.byType.get(type);
    let slice: CachedTypeSlice;
    if (type.endsWith("/*")) {
      const prefix = type.slice(0, -1);
      const reuse =
        prev !== undefined &&
        !prev.hasMissing &&
        cached !== undefined &&
        (frontierSeq === cached.frontierSeq ||
          (frontierChanges !== undefined && !frontierChanges.some((c) => c.to === city && c.type.startsWith(prefix))));
      if (reuse) {
        slice = prev;
      } else {
        const rows = scanCurrentType(storage, city, type);
        const hasMissing = rows.some((r) => r.body === undefined && r.header.body !== null);
        slice = { version: 0, hasMissing, records: rows };
      }
    } else {
      const ver = storage.catalog.version(city, type);
      if (prev !== undefined && !prev.hasMissing && prev.version === ver) {
        slice = prev;
      } else {
        const rows = scanCurrentType(storage, city, type);
        const hasMissing = rows.some((r) => r.body === undefined && r.header.body !== null);
        slice = { version: ver, hasMissing, records: rows };
      }
    }
    byType.set(type, slice);
    if (slice.hasMissing) hasMissingBody = true;
    for (const rec of slice.records) {
      const id = rec.cid.toString();
      if (seen.has(id)) continue;
      seen.add(id);
      out.push(rec);
    }
  }

  perCity.set(city, { frontierSeq, lastAdded, hasMissingBody, byType, records: out });
  return out;
}

export function cityLedgerCacheStamp(storage: Storage, city: string): string {
  storage.releaseHeldBack();
  const cached = cityLedgerCache.get(storage)?.get(city);
  return `${storage.catalog.lastFrontierSeq()}:${storage.catalog.lastAdded()}:${cached?.hasMissingBody ? 1 : 0}`;
}

function parseLegacySnaps(raw: unknown): EchoStoredSnap[] {
  if (!Array.isArray(raw)) return [];
  const out: EchoStoredSnap[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const obj = x as Record<string, unknown>;
    const at = typeof obj.at === "number" ? obj.at : typeof obj.at === "bigint" ? Number(obj.at) : 0;
    if (at <= 0) continue;
    const pairs: [string, number][] = [];
    if (Array.isArray(obj.n)) {
      for (const p of obj.n) {
        if (Array.isArray(p) && typeof p[0] === "string" && (typeof p[1] === "number" || typeof p[1] === "bigint")) {
          pairs.push([p[0], Number(p[1])]);
        }
      }
    }
    const views = typeof obj.views === "number" ? obj.views : typeof obj.views === "bigint" ? Number(obj.views) : undefined;
    out.push({
      at,
      ...(pairs.length > 0 ? { n: pairs } : {}),
      ...(views !== undefined ? { views } : {}),
      ...(obj.floor === true ? { floor: true } : {}),
      ...(obj.gone === true ? { gone: true } : {}),
    });
  }
  return out;
}

export function importLegacyEchoRecords(storage: Storage, city: string, stateStore: EchoStateStore): void {
  if (stateStore.getMeta("legacy_records_imported") === "1") return;
  storage.releaseHeldBack();
  for (const rec of scanCurrentType(storage, city, "echo/mention")) {
    const b = rec.body as Record<string, unknown> | undefined;
    if (!b || typeof b.of !== "string" || typeof b.url !== "string" || typeof b.pf !== "string") continue;
    const targetList = [
      b.of,
      ...(Array.isArray(b.targets) ? b.targets.filter((t): t is string => typeof t === "string" && t.length > 0) : []),
    ];
    const uniqueTargets = [...new Set(targetList.filter(Boolean))];
    const via = b.via === "hand" || b.via === "post" || b.via === "backlink" ? b.via : "search";
    const kind = b.kind === "post" || b.kind === "quote" || b.kind === "reply" || b.kind === "repost" ? b.kind : undefined;
    const role = b.role === "own" || b.role === "org" || b.role === "person" ? b.role : undefined;
    const ai = b.ai === "y" || b.ai === "u" || b.ai === "n" ? b.ai : undefined;
    const stance =
      b.stance === "support" || b.stance === "extend" || b.stance === "critique" || b.stance === "question" ? b.stance : undefined;
    const snaps = parseLegacySnaps(b.snaps);
    const updatedAt = Number(rec.header.at);
    const at = typeof b.at === "number" ? b.at : typeof b.at === "bigint" ? Number(b.at) : undefined;
    for (const target of uniqueTargets) {
      stateStore.upsertMention({
        target,
        targets: uniqueTargets,
        key: rec.header.key,
        url: b.url,
        pf: b.pf,
        via,
        by: rec.header.by,
        updatedAt,
        ...(kind ? { kind } : {}),
        ...(at !== undefined ? { at } : {}),
        ...(typeof b.author === "string" && b.author ? { author: b.author } : {}),
        ...(typeof b.authorId === "string" && b.authorId ? { authorId: b.authorId } : {}),
        ...(role ? { role } : {}),
        ...(typeof b.title === "string" && b.title ? { title: b.title } : {}),
        ...(typeof b.quote === "string" && b.quote ? { quote: b.quote } : {}),
        ...(typeof b.q === "string" && b.q ? { q: b.q } : {}),
        ...(ai ? { ai } : {}),
        ...(stance ? { stance } : {}),
        ...(typeof b.step === "string" && b.step ? { step: b.step } : {}),
        ...(typeof b.topic === "string" && b.topic ? { topic: b.topic } : {}),
        ...(typeof b.replyTo === "string" && b.replyTo ? { replyTo: b.replyTo } : {}),
        ...(typeof b.workRef === "string" && b.workRef ? { workRef: b.workRef } : {}),
        ...(typeof b.event === "string" && b.event ? { event: b.event } : {}),
        ...(Array.isArray(b.from) ? { from: b.from.filter((x): x is string => typeof x === "string") } : {}),
        ...(snaps.length > 0 ? { snaps } : {}),
      });
    }
  }
  for (const rec of scanCurrentType(storage, city, "echo/draft")) {
    const b = rec.body as Record<string, unknown> | undefined;
    if (!b) continue;
    const steps = Array.isArray(b.steps)
      ? b.steps
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
          .map((x) => ({
            id: String(x.id ?? ""),
            date: String(x.date ?? ""),
            title: String(x.title ?? ""),
            ...(typeof x.desc === "string" && x.desc ? { desc: x.desc } : {}),
          }))
          .filter((x) => x.id && x.title)
      : undefined;
    const viewpoints = Array.isArray(b.viewpoints)
      ? b.viewpoints
          .filter((x): x is Record<string, unknown> => Boolean(x && typeof x === "object"))
          .map((x) => ({
            id: String(x.id ?? ""),
            stance: (x.stance === "support" || x.stance === "extend" || x.stance === "critique" || x.stance === "question"
              ? x.stance
              : "extend") as "support" | "extend" | "critique" | "question",
            title: String(x.title ?? ""),
            ...(typeof x.desc === "string" && x.desc ? { desc: x.desc } : {}),
          }))
          .filter((x) => x.id && x.title)
      : undefined;
    if ((steps && steps.length > 0) || (viewpoints && viewpoints.length > 0)) {
      stateStore.putDraft({
        target: rec.header.key,
        updatedAt: Number(rec.header.at),
        ...(steps && steps.length > 0 ? { steps } : {}),
        ...(viewpoints && viewpoints.length > 0 ? { viewpoints } : {}),
      });
    }
  }
  stateStore.setMeta("legacy_records_imported", "1");
}

function buildHostCityView(cities: HostCitiesFace, city: string, asker: string | undefined): CityView {
  const st = cities.state(city);
  const card = cities.card();
  const seats = citySeatMaps(st);
  const coordinators: string[] = [];
  const curators: string[] = [];
  const inviters: string[] = [];
  for (const [did, roleSet] of st.roles) {
    if (roleSet.has("coordinator")) coordinators.push(did);
    if (roleSet.has("curator")) curators.push(did);
    if (roleSet.has("inviter")) inviters.push(did);
  }
  const holders = {
    coordinator: coordinators,
    curator: curators,
    inviter: inviters,
  };
  const roles = asker !== undefined ? [...(st.roles.get(asker) ?? [])] : [];
  return {
    did: city,
    label: card?.name ?? "",
    me: asker,
    resident: Boolean(asker && (asker === city || st.residents.has(asker))),
    roles,
    residents: [...st.residents],
    holders,
    terms: cities.terms(city),
    ...seats,
    loaded: true,
    ...(card?.closed !== undefined ? { closed: card.closed } : {}),
  };
}

function isPersonalRoleLabel(label: string | undefined): boolean {
  if (!label) return false;
  return /^(?:person|个人|个体|resident|居民)$/i.test(label.trim());
}

interface UnifiedOrgEntity {
  readonly id: string;
  readonly aliasIds: readonly string[];
  readonly title: string;
  readonly about: string;
  readonly roleLabel: string;
  readonly ownerDid: string;
  readonly sortAt: number;
  readonly entityKey?: string;
  readonly entitySince?: number;
  readonly entityAccounts?: readonly { readonly platform: string; readonly account: string }[];
  readonly socialEntity?: ResolvedSocialEntity;
  readonly handles: readonly EchoCreatorHandle[];
  readonly domains: readonly string[];
  readonly stewards: readonly string[];
  readonly stewardRoles: readonly string[];
  readonly stewardCohort?: Infer<typeof CohortExprSchema>;
  readonly terms: readonly string[];
  readonly exclude: readonly string[];
  readonly queries: readonly string[];
  readonly sources: readonly string[];
}

function oauthAccountToHandle(meta: CityOAuthAccount): EchoCreatorHandle {
  return normalizeStoredHandle({
    pf: meta.platform,
    handle: meta.handle,
    id: meta.id,
    mode:
      meta.platform === "x" || meta.platform === "ins" || meta.platform === "bsky" || meta.platform === "farcaster" ? "auto" : "link_only",
    trust: "steward",
    sourceKind: "post",
  });
}

function autoSyncAccountFromHandle(target: string, h: EchoCreatorHandle): Account | undefined {
  if (h.mode !== undefined && h.mode !== "auto" && h.sourceKind !== "post") return undefined;
  const pf = normalizePlatformId(h.pf);
  const handle = h.handle.trim().replace(/^@+/, "").toLowerCase();
  if (!handle) return undefined;
  if (pf === "ins" && instagramHandle(handle)) return { target, pf: "ins", handle };
  if (pf === "wx" && /^[\p{L}\p{N}_-]{1,64}$/u.test(handle) && !/^biz-\d+$/.test(handle)) return { target, pf: "wx", handle };
  if (pf === "x" && /^[a-z0-9_]{1,15}$/.test(handle)) return { target, handle };
  return undefined;
}

function resolveOrgEntities(
  held: readonly HeldRecord[],
  view: CityView,
  root: string,
  city: string,
): {
  readonly entities: readonly UnifiedOrgEntity[];
  readonly autoAccounts: readonly Account[];
  readonly unassignedOAuthAccounts: readonly EchoCreatorHandle[];
  readonly unassignedAccounts: readonly EchoCreatorHandle[];
  readonly socialGrants: readonly SocialGrant[];
  readonly eventWatches: readonly {
    readonly key: string;
    readonly latest: Item<Extract<WatchBody, { kind: "event" }>>;
    readonly ownerDid: string;
  }[];
} {
  const coordinators = new Set(view.holders.coordinator);
  const isCoord = (did: string) => did === city || coordinators.has(resolveCityDid(view, did));
  const oauthList = readCityOAuthAccounts(root, city);
  const oauthByKey = new Map(oauthList.map((a) => [`${a.platform}\u0000${a.id}`, a]));
  const socialEntities = foldSocialEntitiesFromHeld(held, city, isCoord);
  const socialGrants = foldSocialGrantsFromHeld(held, city, isCoord);
  const grantByAccount = new Map(socialGrants.map((g) => [`${g.platform}\u0000${g.account}`, g]));

  const hasRole = (did: string) => (role: SocialGrantRole) =>
    role === "coordinator" ? coordinators.has(did) : view.holders.curator.includes(did);

  const watches = parseHeld(held, Watches, city);
  const watchesByKey = new Map<string, Item<WatchBody>[]>();
  for (const w of watches) {
    const list = watchesByKey.get(w.key) ?? [];
    list.push(w);
    watchesByKey.set(w.key, list);
  }

  const orgWatches = new Map<
    string,
    { readonly key: string; readonly latest: Item<Extract<WatchBody, { kind: "creator" }>>; readonly ownerDid: string }
  >();
  const eventWatches: { readonly key: string; readonly latest: Item<Extract<WatchBody, { kind: "event" }>>; readonly ownerDid: string }[] =
    [];

  const socialEntityByKey = new Map(socialEntities.map((e) => [e.key, e]));
  const socialEntityByName = new Map(socialEntities.map((e) => [e.name.trim().toLowerCase(), e]));

  for (const [watchKey, records] of watchesByKey) {
    const sorted = [...records].sort((a, b) => a.at - b.at);
    const first = sorted[0];
    if (!first) continue;
    if (first.body.kind === "event") {
      const valid = sorted.filter((it) => it.body.kind === "event" && (isCoord(it.by) || it.by === first.by));
      const latest = valid.at(-1);
      if (!latest || latest.body.kind !== "event" || latest.body.off === true) continue;
      eventWatches.push({
        key: watchKey,
        latest: latest as Item<Extract<WatchBody, { kind: "event" }>>,
        ownerDid: resolveCityDid(view, first.by),
      });
      continue;
    }

    const matchedSocial = socialEntityByKey.get(watchKey) ?? socialEntityByName.get(first.body.title.trim().toLowerCase());
    const canSignWatch = (it: Item<WatchBody>): boolean => {
      if (it.body.kind !== "creator") return false;
      const by = resolveCityDid(view, it.by);
      if (isCoord(by)) return true;
      if (matchedSocial && isEntitySocialGrantee(matchedSocial, socialGrants, by, hasRole(by))) return true;
      return false;
    };
    const valid = sorted.filter(canSignWatch);
    const latest = valid.at(-1);
    if (!latest || latest.body.kind !== "creator" || latest.body.off === true) continue;
    if (latest.body.did || isPersonalRoleLabel(latest.body.roleLabel)) continue;
    const ownerDid = resolveCityDid(view, valid[0]?.by ?? latest.by);
    orgWatches.set(watchKey, {
      key: watchKey,
      latest: latest as Item<Extract<WatchBody, { kind: "creator" }>>,
      ownerDid,
    });
  }

  const consumedWatches = new Set<string>();
  const assignedOAuthKeys = new Set<string>();
  const entities: UnifiedOrgEntity[] = [];

  for (const se of socialEntities) {
    let matched = orgWatches.get(se.key);
    if (!matched) {
      const lowerName = se.name.trim().toLowerCase();
      for (const w of orgWatches.values()) {
        if (!consumedWatches.has(w.key) && w.latest.body.title.trim().toLowerCase() === lowerName) {
          matched = w;
          break;
        }
      }
    }
    if (matched) consumedWatches.add(matched.key);

    const handles: EchoCreatorHandle[] = [];
    const seenKeys = new Set<string>();
    const pushHandle = (h: EchoCreatorHandle) => {
      if (handles.length >= 24) return;
      const std = normalizeStoredHandle(h);
      if (!std.pf || !std.handle) return;
      const hk = identityKeyOf(std.pf, std.handle);
      if (seenKeys.has(hk)) return;
      seenKeys.add(hk);
      handles.push(std);
    };

    for (const acc of se.accounts) {
      const k = `${acc.platform}\u0000${acc.account}`;
      assignedOAuthKeys.add(k);
      const meta = oauthByKey.get(k);
      if (meta) {
        pushHandle(oauthAccountToHandle(meta));
      } else {
        const grant = grantByAccount.get(k);
        if (grant?.handle) {
          pushHandle(
            normalizeStoredHandle({
              pf: acc.platform,
              handle: grant.handle,
              id: acc.account,
              mode: acc.platform === "x" || acc.platform === "ins" ? "auto" : "link_only",
              trust: "steward",
              sourceKind: "post",
            }),
          );
        }
      }
    }

    const wb = matched?.latest.body;
    for (const h of wb?.handles ?? []) {
      const pf = normalizePlatformId(h.pf);
      const sourceKind = pf === "substack" || pf === "web" || pf === "xyz" ? "feed" : "public";
      pushHandle({ ...h, sourceKind });
    }

    const aliasIds = matched && matched.key !== se.key ? [se.key, matched.key] : [se.key];
    entities.push({
      id: se.key,
      aliasIds,
      title: se.name,
      about: wb?.about ?? "",
      roleLabel: "Organization",
      ownerDid: resolveCityDid(view, se.by),
      sortAt: Math.max(se.at, matched?.latest.at ?? 0),
      entityKey: se.key,
      entitySince: se.since,
      entityAccounts: se.accounts,
      socialEntity: se,
      handles,
      domains: (wb?.domains ?? []).filter((d) => !isPublicPlatformHost(d)),
      stewards: (wb?.stewards ?? []).map((d) => resolveCityDid(view, d)),
      stewardRoles: wb?.stewardRoles ?? [],
      ...(wb?.stewardCohort ? { stewardCohort: wb.stewardCohort } : {}),
      terms: (wb?.terms ?? [se.name]).filter((t) => !isPlatformQuery(t)),
      exclude: wb?.exclude ?? [],
      queries: (wb?.queries ?? []).filter((q) => !isPlatformQuery(q)),
      sources: wb?.sources && wb.sources.length > 0 ? wb.sources : [...DEFAULT_SOURCES],
    });
  }

  for (const w of orgWatches.values()) {
    if (consumedWatches.has(w.key)) continue;
    const wb = w.latest.body;
    const handles: EchoCreatorHandle[] = [];
    const seenKeys = new Set<string>();
    for (const h of wb.handles) {
      if (handles.length >= 24) break;
      const pf = normalizePlatformId(h.pf);
      const sourceKind = pf === "substack" || pf === "web" || pf === "xyz" ? "feed" : "public";
      const std = normalizeStoredHandle({ ...h, sourceKind });
      if (!std.pf || !std.handle) continue;
      const hk = identityKeyOf(std.pf, std.handle);
      if (seenKeys.has(hk)) continue;
      seenKeys.add(hk);
      handles.push(std);
    }
    entities.push({
      id: w.key,
      aliasIds: [w.key],
      title: wb.title,
      about: wb.about ?? "",
      roleLabel: "Organization",
      ownerDid: w.ownerDid,
      sortAt: w.latest.at,
      handles,
      domains: (wb.domains ?? []).filter((d) => !isPublicPlatformHost(d)),
      stewards: (wb.stewards ?? []).map((d) => resolveCityDid(view, d)),
      stewardRoles: wb.stewardRoles ?? [],
      ...(wb.stewardCohort ? { stewardCohort: wb.stewardCohort } : {}),
      terms: wb.terms.filter((t) => !isPlatformQuery(t)),
      exclude: wb.exclude ?? [],
      queries: (wb.queries ?? []).filter((q) => !isPlatformQuery(q)),
      sources: wb.sources && wb.sources.length > 0 ? wb.sources : [...DEFAULT_SOURCES],
    });
  }

  const unassignedOAuthAccounts: EchoCreatorHandle[] = [];
  const unassignedAccounts: EchoCreatorHandle[] = [];
  const entityAccountKeys = new Set<string>();
  for (const entity of entities) {
    for (const h of entity.handles) entityAccountKeys.add(identityKeyOf(h.pf, h.handle));
  }
  const seenUnassigned = new Set<string>();
  for (const meta of oauthList) {
    if (assignedOAuthKeys.has(`${meta.platform}\u0000${meta.id}`)) continue;
    const h = oauthAccountToHandle(meta);
    unassignedOAuthAccounts.push(h);
    const key = identityKeyOf(h.pf, h.handle);
    if (!seenUnassigned.has(key)) {
      seenUnassigned.add(key);
      unassignedAccounts.push(h);
    }
  }

  const cityIdentities = parseHeld(held, Identities, city)
    .filter((it) => isCoord(it.by) && !it.body.actorDid)
    .sort((a, b) => a.at - b.at);
  const latestIdentityByKey = new Map<string, Item<Infer<typeof IdentitySchema>>>();
  for (const it of cityIdentities) {
    const std = normalizeStoredHandle(it.body);
    if (!std.pf || !std.handle) continue;
    latestIdentityByKey.set(identityKeyOf(std.pf, std.handle), it);
  }
  for (const [key, it] of latestIdentityByKey) {
    if (it.body.off === true || entityAccountKeys.has(key) || seenUnassigned.has(key)) continue;
    const pf = normalizePlatformId(it.body.pf);
    const sourceKind = pf === "substack" || pf === "web" || pf === "xyz" ? "feed" : "public";
    const std = normalizeStoredHandle({ ...it.body, sourceKind });
    if (!std.pf || !std.handle) continue;
    seenUnassigned.add(key);
    unassignedAccounts.push(std);
  }

  const rawAuto: Account[] = [];
  for (const entity of entities) {
    for (const h of entity.handles) {
      const a = autoSyncAccountFromHandle(entity.id, h);
      if (a) rawAuto.push(a);
    }
  }
  for (const h of unassignedAccounts) {
    const a = autoSyncAccountFromHandle(UNLINKED_ACCOUNT_TARGET, h);
    if (a) rawAuto.push(a);
  }
  return {
    entities,
    autoAccounts: dedupeWatchedAccounts(rawAuto),
    unassignedOAuthAccounts,
    unassignedAccounts,
    socialGrants,
    eventWatches,
  };
}

export function readOrgAutoAccounts(storage: Storage, cities: HostCitiesFace, root: string, city: string): Account[] {
  const held = readCityHeldRecords(storage, city);
  const view = buildHostCityView(cities, city, undefined);
  return [...resolveOrgEntities(held, view, root, city).autoAccounts];
}

export function isTargetAuthorized(
  storage: Storage,
  cities: HostCitiesFace,
  root: string,
  city: string,
  asker: string | undefined,
  targetId: string,
  now: number,
): boolean {
  if (!asker) return false;
  const view = buildHostCityView(cities, city, asker);
  const resolvedAsker = resolveCityDid(view, asker);
  const coordinators = new Set(view.holders.coordinator);
  if (resolvedAsker === city || coordinators.has(resolvedAsker)) return true;

  const held = readCityHeldRecords(storage, city);
  const v02 = v02FromHeld(held, city);
  const allCalendar = calendarFromHeld(held, view, v02);
  const realEvents = v02.with(Events, parseHeld(held, Events, city));
  const realHosts = v02.with(HostLists, parseHeld(held, HostLists, city));
  const reviewers = reviewersOf(view);
  const linkedAccounts = linkedSourceAccounts(view, parseHeld(held, SourceAccounts, city), v02.links);
  const eventItemsByRef = new Map(realEvents.map((x) => [ref(x.by, x.key), x]));

  const isEventHost = (eventRef: string): boolean => {
    const h = allCalendar.find((ev) => ev.ref === eventRef);
    if (!h) return false;
    const evItem = eventItemsByRef.get(h.ref);
    const hostTurns = evItem ? hostsOf(evItem, realHosts, reviewers, linkedAccounts, city, view.seatDids) : undefined;
    const fallbackHosts = h.hosts ?? (h.host === city ? [] : [h.host]);
    const evHosts = (hostTurns ? (hostTurns.at(-1)?.hosts ?? []) : fallbackHosts).map((d) => resolveCityDid(view, d));
    return evHosts.includes(resolvedAsker);
  };

  if (isEventHost(targetId)) return true;

  const { entities, socialGrants, eventWatches } = resolveOrgEntities(held, view, root, city);
  for (const ew of eventWatches) {
    if (ew.key === targetId && ew.latest.body.eventRef && isEventHost(ew.latest.body.eventRef)) return true;
  }

  const cohortsFolded = foldCohorts(view, {
    badges: parseHeld(held, BadgeDefs, city),
    grants: parseHeld(held, BadgeGrants, city),
    cohorts: parseHeld(held, CohortDefs, city),
    events: allCalendar,
    now,
  });
  const curators = new Set(view.holders.curator);
  const inviters = new Set(view.holders.inviter);
  const residents = new Set(view.residents);
  const personMatchesRole = (did: string, roleToken: string): boolean => {
    const trimmed = roleToken.trim();
    if (!trimmed) return false;
    const clean = trimmed.replace(/^city:/, "");
    if (clean === "coordinator") return coordinators.has(did);
    if (clean === "curator") return curators.has(did);
    if (clean === "inviter") return inviters.has(did);
    if (clean === "builder") return coordinators.has(did) || curators.has(did) || inviters.has(did);
    if (clean === "resident") return residents.has(did);
    if (trimmed.startsWith("badge:")) return evalPersonCohort({ op: "atom", id: `badge:${trimmed.slice(6)}` }, cohortsFolded, did);
    if (trimmed.startsWith("cohort:")) return evalPersonCohort({ op: "ref", cohort: trimmed.slice(7) }, cohortsFolded, did);
    return false;
  };
  const hasGrantRole = (role: SocialGrantRole) => (role === "coordinator" ? coordinators.has(resolvedAsker) : curators.has(resolvedAsker));

  for (const entity of entities) {
    if (entity.id !== targetId && !entity.aliasIds.includes(targetId)) continue;
    if (entity.socialEntity && isEntitySocialGrantee(entity.socialEntity, socialGrants, resolvedAsker, hasGrantRole)) return true;
    if (entity.stewards.includes(resolvedAsker)) return true;
    if (entity.stewardRoles.some((rt) => personMatchesRole(resolvedAsker, rt))) return true;
    if (entity.stewardCohort && evalPersonCohort(entity.stewardCohort, cohortsFolded, resolvedAsker)) return true;
  }
  return false;
}

export interface HostEchoSnapshotPayload {
  readonly echo: {
    readonly loaded: true;
    readonly city: { readonly id: string; readonly name: string };
    readonly me: string | undefined;
    readonly viewerRole: EchoViewerRole;
    readonly steward: boolean;
    readonly events: readonly EchoEvent[];
    readonly myEvents: readonly EchoEvent[];
    readonly untrackedEvents: readonly {
      readonly id: string;
      readonly title: string;
      readonly start: number;
      readonly end: number | null;
      readonly tz: string | undefined;
      readonly place: string;
      readonly about: string;
      readonly scope: "" | "link";
      readonly speakers: readonly string[];
      readonly canManage: boolean;
      readonly came: number;
      readonly registered: number;
    }[];
    readonly residents: readonly { readonly did: string; readonly name?: string; readonly handle?: string }[];
    readonly badgeOptions: readonly { readonly id: string; readonly title: string }[];
    readonly reports: readonly (readonly [string, EchoEventReport])[];
    readonly watches: readonly {
      readonly id: string;
      readonly kind: "event" | "creator";
      readonly title: string;
      readonly sub: string;
      readonly count: number;
      readonly unsure: number;
      readonly spark: readonly number[];
      readonly sortAt: number;
      readonly eventRef?: string;
    }[];
    readonly watchReports: readonly (readonly [string, EchoWatchView])[];
    readonly periods: Readonly<Record<EchoPeriodKey, EchoPeriodSummary>>;
    readonly categories: readonly string[];
    readonly covers: readonly (readonly [string, { readonly cid: string; readonly type: string }])[];
    readonly service: unknown;
    readonly jobs: readonly (readonly [string, unknown])[];
    readonly accounts: readonly EchoAccountSummary[];
    readonly contents: readonly EchoContentItem[];
    readonly topics: readonly EchoTopicSummary[];
    readonly people: readonly [];
    readonly sentiment: EchoSentimentSummary;
    readonly discoveredAccounts: readonly EchoCreatorHandle[];
  };
  readonly recap: {
    readonly loaded: true;
    readonly rows: readonly (readonly [
      string,
      { readonly event: string; readonly inCity: number; readonly outside: number; readonly pending: number },
    ])[];
  };
  readonly domainGraph: {
    readonly accountsByDid: Readonly<Record<string, readonly EchoCreatorHandle[]>>;
    readonly people: readonly [];
    readonly eventEchoes: Readonly<
      Record<string, { readonly mentions: number; readonly authors: number; readonly eng: number; readonly views: number }>
    >;
    readonly workEchoes: Readonly<Record<string, { readonly replies: number; readonly eng: number; readonly views: number }>>;
  };
}

function coverOf(h: Happening, pictures: ReadonlyMap<string, { readonly cid: string; readonly type: string }>) {
  const file = (h.body as { coverFile?: unknown }).coverFile;
  if (file !== null && typeof file === "object") {
    const blob = file as { $type?: unknown; ref?: unknown; mime?: unknown };
    if (blob.$type === "blob" && blob.ref !== null && blob.ref !== undefined && typeof blob.mime === "string") {
      return { cid: String(blob.ref), type: blob.mime };
    }
  }
  return h.body.cover ? pictures.get(h.body.cover) : undefined;
}

function eventOf(
  h: Happening,
  city: string,
  hosts: readonly string[],
  coordinators: ReadonlySet<string>,
  now: number,
  cover = "",
): EchoEvent {
  const speakers = [...new Set((h.body.agenda ?? []).map((a) => a.who.trim().slice(0, 40)).filter((x) => x !== ""))].slice(0, 8);
  return {
    id: h.ref,
    polis: city,
    host: h.host,
    hosts,
    selfHosted: !coordinators.has(h.host),
    title: h.body.title,
    start: h.body.start,
    end: h.body.end > h.body.start ? h.body.end : null,
    tz: h.body.tz,
    place: h.body.place,
    about: h.body.about,
    scope: h.body.scope === "link" ? "link" : "",
    cover,
    state:
      h.body.cancelled || h.body.state === "cancelled"
        ? "cancelled"
        : h.body.state === "live" || h.body.state === "ended"
          ? h.body.state
          : "",
    started: h.body.start <= now,
    speakers,
  };
}

function cleanSummaryText(raw: string): string {
  return (stripHtmlTags(raw).replace(/\s+/g, " ").trim() || "failed").slice(0, 120);
}

function jobRecordToSummary(job: EchoJobRecord) {
  return {
    event: job.event,
    state: job.state,
    at: Math.round(job.at),
    ...(job.finishedAt !== undefined ? { done: Math.round(job.finishedAt) } : {}),
    calls: Math.round(job.calls),
    max: Math.round(job.maxCalls),
    found: Math.round(job.found),
    kept: Math.round(job.kept),
    unsure: Math.round(job.unsure),
    excluded: Math.round(job.excluded),
    ...(job.error ? { error: cleanSummaryText(job.error) } : {}),
    channels: job.channels.map((c) => ({
      id: c.id,
      status: c.status,
      found: Math.round(c.found),
      ...(c.why ? { why: cleanSummaryText(c.why) } : {}),
    })),
  };
}

export function computeEchoSnapshot(params: {
  readonly storage: Storage;
  readonly cities: HostCitiesFace;
  readonly root: string;
  readonly city: string;
  readonly stateStore: EchoStateStore;
  readonly asker: string | undefined;
  readonly zone: number;
  readonly now: number;
  readonly buildServiceState: (accounts: readonly Account[]) => unknown;
}): HostEchoSnapshotPayload {
  const { storage, cities, root, city, stateStore, asker, zone, now, buildServiceState } = params;
  importLegacyEchoRecords(storage, city, stateStore);
  const held = readCityHeldRecords(storage, city);
  const view = buildHostCityView(cities, city, asker);
  const v02 = v02FromHeld(held, city);
  const allCalendar = calendarFromHeld(held, view, v02);
  const standingOn = allCalendar.filter((h) => h.standing === "on").sort((a, b) => b.body.start - a.body.start);

  const me = view.me;
  const residents = new Set(view.residents);
  const coordinators = new Set(view.holders.coordinator);
  const curators = new Set(view.holders.curator);
  const inviters = new Set(view.holders.inviter);
  const reviewers = reviewersOf(view);
  const isSteward = me !== undefined && (me === city || coordinators.has(me));

  const gardenHandleByDid = new Map<string, string>();
  for (const gn of [...parseHeld(held, Names, city)].sort((a, b) => a.at - b.at)) {
    const by = resolveCityDid(view, gn.by);
    if (residents.has(by)) gardenHandleByDid.set(by, gn.key);
  }

  const allPostNotes = parseHeld(held, PostNotes, city);
  const visible = archivePublicAccess(held, view, allCalendar, v02.here);
  const publicEvents = new Set(
    allCalendar
      .filter((ev) => ev.standing === "on" && !ev.binned && ev.body.scope !== "link" && (ev.body.scope !== "polis" || view.resident))
      .map((ev) => ev.ref),
  );
  const postNotes = allPostNotes.filter(
    ({ by, key, body, pending }) =>
      !pending &&
      body.receipts?.some((r) => isCreditUrl(r.url)) &&
      (!body.event || publicEvents.has(v02.here(body.event))) &&
      visible(by, [ref(by, postNoteArchiveKey(key)), ref(by, key)], body.event, "post/note"),
  );

  const archiveItems = archiveFromHeld(held, view, v02);
  const archiveFiles = archiveFilesFromHeld(held, view, v02);
  const archiveDecks = archiveDecksFromHeld(held, view, v02);
  const archiveArticles = archiveArticlesFromHeld(held, view, v02);
  const byEventArchiveNotes = new Map<string, { ref: string; kind: Material["kind"]; url?: string; at: number }[]>();
  const allCityArchivedUrls = new Set<string>();
  for (const item of archiveItems) {
    if (item.body.kind === "link" && item.body.url) {
      const p = parseUrlLocally(item.body.url);
      allCityArchivedUrls.add(p ? p.url : item.body.url.trim());
    }
    if (!item.body.event) continue;
    const arr = byEventArchiveNotes.get(item.body.event) ?? [];
    arr.push({ ref: ref(item.by, item.key), kind: item.body.kind, ...(item.body.url ? { url: item.body.url } : {}), at: item.at });
    byEventArchiveNotes.set(item.body.event, arr);
  }
  const byEventArchiveFiles = new Map<string, { ref: string; at: number }[]>();
  for (const f of archiveFiles) {
    if (!f.body.event) continue;
    const arr = byEventArchiveFiles.get(f.body.event) ?? [];
    arr.push({ ref: ref(f.by, f.key), at: f.at });
    byEventArchiveFiles.set(f.body.event, arr);
  }
  const deckEventByRef = new Map<string, string>();
  const byEventArchiveExtras = new Map<string, { ref: string; at: number }[]>();
  for (const d of archiveDecks) {
    if (!d.body.event) continue;
    const dRef = ref(d.by, d.key);
    deckEventByRef.set(dRef, d.body.event);
    const arr = byEventArchiveFiles.get(d.body.event) ?? [];
    arr.push({ ref: dRef, at: d.at });
    byEventArchiveFiles.set(d.body.event, arr);
  }
  const seenArticleWorkKeys = new Set<string>();
  for (const a of archiveArticles) {
    if (a.by === city && a.body.lang === "" && !a.body.title && !a.body.kind && !a.body.work && a.key.endsWith("-orig")) continue;
    const evRef = a.body.event || (a.body.deck ? deckEventByRef.get(a.body.deck) : undefined);
    if (!evRef) continue;
    const workKey = `${evRef}|${articleWorkGroupKey(a)}`;
    if (seenArticleWorkKeys.has(workKey)) continue;
    seenArticleWorkKeys.add(workKey);
    const arr = byEventArchiveExtras.get(evRef) ?? [];
    arr.push({ ref: ref(a.by, a.key), at: a.at });
    byEventArchiveExtras.set(evRef, arr);
  }

  const allFiles = parseHeld(held, FileMaterials, city);
  const pictures = new Map(
    allFiles.filter((f) => f.body.kind === "image").map((f) => [ref(f.by, f.key), { cid: f.body.file.cid, type: f.body.file.type }]),
  );
  const realEvents = v02.with(Events, parseHeld(held, Events, city));
  const realJoins = v02.with(Joins, parseHeld(held, Joins, city));
  const seen = parseHeld(held, Seen, city);
  const realHosts = v02.with(HostLists, parseHeld(held, HostLists, city));
  const liveSays = parseHeld(held, LiveSays, city);
  const liveLeans = parseHeld(held, LiveLeans, city);
  const liveHides = parseHeld(held, LiveHides, city);
  const takes = parseHeld(held, Takes, city);
  const arcComments = parseHeld(held, ArcComments, city);
  const arcConnects = parseHeld(held, ArcConnects, city);
  const sitePages = parseHeld(held, Pages, city);
  const seeds = parseHeld(held, Seeds, city);
  const judges: JudgeItem[] = parseHeld(held, Judges, city);
  const cats = parseHeld(held, Cats, city);
  const plans = parseHeld(held, Plans, city);

  const storedMentions = stateStore.listMentions();
  const draftsByTarget = new Map<string, EchoStoredDraft>(stateStore.listDrafts().map((d) => [d.target, d]));
  const storedJobs = stateStore.read().jobs;
  const jobsMap = new Map<string, unknown>(Object.entries(storedJobs).map(([k, v]) => [k, jobRecordToSummary(v)]));

  const eventItemsByRef = new Map(realEvents.map((x) => [ref(x.by, x.key), x]));
  const evHostsByRef = new Map<string, readonly string[]>();
  const covers = new Map<string, { readonly cid: string; readonly type: string }>();
  const triggeredEventIds = new Set<string>();
  const prelimReports: {
    h: Happening;
    event: EchoEvent;
    canManage: boolean;
    seed: EchoSeed;
    turnout: EchoEventReport["turnout"];
    city: EchoEventReport["city"];
    steps: readonly EchoProcessStep[];
    viewpoints: readonly EchoViewpoint[];
    platformStats: EchoEventReport["platformStats"];
    mentions: EchoEventReport["mentions"];
    confirmed: EchoEventReport["confirmed"];
    pending: EchoEventReport["pending"];
    excluded: readonly EchoMentionView[];
    excludedCount: number;
    outward: EchoEventReport["outward"];
    timeline: EchoEventReport["timeline"];
    before7Count: number;
    after30Count: number;
    spikes: EchoEventReport["spikes"];
    ageDays: number;
  }[] = [];

  const linkedAccounts = linkedSourceAccounts(view, parseHeld(held, SourceAccounts, city), v02.links);
  let hostsAnyEvent = false;
  for (const h of standingOn) {
    const cover = coverOf(h, pictures);
    if (cover) covers.set(h.ref, cover);
    const evItem = eventItemsByRef.get(h.ref);
    const hostTurns = evItem ? hostsOf(evItem, realHosts, reviewers, linkedAccounts, city, view.seatDids) : undefined;
    const fallbackHosts = h.hosts ?? (h.host === city ? [] : [h.host]);
    const evHosts = [...new Set((hostTurns ? (hostTurns.at(-1)?.hosts ?? []) : fallbackHosts).map((d) => resolveCityDid(view, d)))];
    evHostsByRef.set(h.ref, evHosts);
    const managers = new Set([...evHosts, ...coordinators]);
    const canManage = me !== undefined && (isSteward || managers.has(me));
    if (me !== undefined && evHosts.includes(me)) hostsAnyEvent = true;

    const ev = eventOf(h, city, evHosts, coordinators, now, cover?.cid ?? "");
    const validSeeds = seeds.filter((sItem) => sItem.key === h.ref && managers.has(sItem.by)).sort((a, b) => a.at - b.at);
    const latestSeed = validSeeds.at(-1)?.body;
    const legacyPlan = plans
      .filter((p) => p.key === h.ref && coordinators.has(p.by))
      .sort((a, b) => a.at - b.at)
      .at(-1)?.body;
    const legacyCat = cats
      .filter((c) => c.key === h.ref && coordinators.has(c.by))
      .sort((a, b) => a.at - b.at)
      .at(-1)?.body;
    const seed: EchoSeed = {
      cat: latestSeed?.cat ?? legacyCat?.cat ?? legacyPlan?.cat ?? "",
      tags: latestSeed?.tags ?? legacyPlan?.terms ?? EMPTY_SEED.tags,
      exclude: latestSeed?.exclude ?? [],
      accounts: latestSeed?.accounts ?? legacyPlan?.accounts ?? EMPTY_SEED.accounts,
      links: latestSeed?.links ?? legacyPlan?.links ?? EMPTY_SEED.links,
      queries: latestSeed?.queries ?? legacyPlan?.queries ?? EMPTY_SEED.queries,
      sources: latestSeed?.sources ?? legacyPlan?.sources ?? EMPTY_SEED.sources,
      ...(latestSeed?.steps ? { steps: latestSeed.steps } : {}),
      ...(latestSeed?.viewpoints ? { viewpoints: latestSeed.viewpoints } : {}),
    };

    const evJoins = realJoins.filter((j) => j.key === h.ref);
    const evChecks =
      evItem && hostTurns
        ? [...checkedIn(evItem, seen, hostTurns, view).values()].map((x) => ({ who: x.body.who, how: x.body.how }))
        : h.seen.map((who) => ({ who }));
    const turnout = turnoutOf(ev.start, evJoins, evChecks, zone);
    const moderators = new Set([...evHosts, ...(h.body.mods ?? []).map((m) => resolveCityDid(view, m)), ...reviewers]);
    const computedCity = cityRipplesOf(ev, {
      residents,
      moderators,
      gardenHandleByDid,
      liveSays,
      liveLeans,
      liveHides,
      takes,
      archiveNotes: byEventArchiveNotes.get(h.ref) ?? [],
      archiveFiles: byEventArchiveFiles.get(h.ref) ?? [],
      archiveExtras: byEventArchiveExtras.get(h.ref) ?? [],
      arcComments,
      arcConnects,
      sitePages,
      postNotes,
    });
    const rawMentions = foldMentionsForTarget({
      cityDid: city,
      targetId: h.ref,
      start: ev.start,
      zone,
      ownAccounts: seed.accounts,
      hostDids: ev.hosts,
      managers,
      mentions: storedMentions,
      judges,
      archivedUrls: computedCity.archivedUrls,
      postReceipts: computedCity.postReceipts,
    });
    const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
    const pending = rawMentions.filter((m) => m.verdict === "u");
    const excluded = rawMentions.filter((m) => m.verdict === "n");
    const hostDraft = draftsByTarget.get(h.ref);
    const structured = resolveEventStructure(rawConfirmed, seed.steps, seed.viewpoints, hostDraft, ev.start, zone);
    const confirmedByKey = new Map(structured.confirmed.map((m) => [m.key, m]));
    const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
    if (latestSeed || legacyPlan || legacyCat || hostDraft || mentions.length > 0 || jobsMap.has(h.ref)) {
      triggeredEventIds.add(h.ref);
    }
    const outward = outwardSummaryOf(mentions);
    const ageDays = dayOf(now, ev.start, zone);
    const { timeline, before7Count, after30Count, spikes } = timelineAndSpikes(
      ev.start,
      ageDays,
      zone,
      structured.confirmed,
      computedCity.timestamps,
    );
    const platformStats = platformStatsOf(structured.confirmed, false);
    prelimReports.push({
      h,
      event: ev,
      canManage,
      seed,
      turnout,
      city: computedCity.ripples,
      steps: structured.steps,
      viewpoints: structured.viewpoints,
      platformStats,
      mentions,
      confirmed: structured.confirmed,
      pending,
      excluded,
      excludedCount: excluded.length,
      outward,
      timeline,
      before7Count,
      after30Count,
      spikes,
      ageDays,
    });
  }

  const maturePeers = prelimReports
    .filter((p) => p.event.started && p.ageDays >= 7)
    .map((p) => ({ id: p.event.id, cat: p.seed.cat, came: p.turnout.came, cityTotal: p.city.total, mentions7d: p.outward.mentions7d }));

  const reports = new Map<string, EchoEventReport>();
  const categoriesSet = new Set<string>();
  for (const p of prelimReports) {
    if (p.seed.cat) categoriesSet.add(p.seed.cat);
    const band = categoryBandOf({ id: p.event.id, cat: p.seed.cat }, maturePeers);
    const headline = headlineOf(p.event.started, p.turnout, p.city, p.outward);
    reports.set(p.event.id, {
      event: p.event,
      canManage: p.canManage,
      seed: p.seed,
      turnout: p.turnout,
      city: p.city,
      steps: p.steps,
      viewpoints: p.viewpoints,
      ...(p.platformStats ? { platformStats: p.platformStats } : {}),
      mentions: p.mentions,
      confirmed: p.confirmed,
      pending: p.pending,
      excluded: p.excluded,
      excludedCount: p.excludedCount,
      outward: p.outward,
      timeline: p.timeline,
      before7Count: p.before7Count,
      after30Count: p.after30Count,
      spikes: p.spikes,
      band,
      headline,
      note: "",
      ageDays: p.ageDays,
      sentiment: sentimentSummaryOf(p.confirmed.filter((m) => m.role !== "own")),
      liveSummary: liveSummaryOf(p.confirmed, p.viewpoints),
    });
  }

  const cohortsFolded = foldCohorts(view, {
    badges: parseHeld(held, BadgeDefs, city),
    grants: parseHeld(held, BadgeGrants, city),
    cohorts: parseHeld(held, CohortDefs, city),
    events: allCalendar,
    now,
  });
  const badgeOptions = cohortsFolded.badges.map((b) => ({ id: `badge:${b.slug}`, title: b.title }));
  const allKnownPeopleDids = new Set([...residents, ...coordinators, ...curators, ...inviters]);
  const personMatchesRole = (did: string, roleToken: string): boolean => {
    const trimmed = roleToken.trim();
    if (!trimmed) return false;
    const clean = trimmed.replace(/^city:/, "");
    if (clean === "coordinator") return coordinators.has(did);
    if (clean === "curator") return curators.has(did);
    if (clean === "inviter") return inviters.has(did);
    if (clean === "builder") return coordinators.has(did) || curators.has(did) || inviters.has(did);
    if (clean === "resident") return residents.has(did);
    if (trimmed.startsWith("badge:")) return evalPersonCohort({ op: "atom", id: `badge:${trimmed.slice(6)}` }, cohortsFolded, did);
    if (trimmed.startsWith("cohort:")) return evalPersonCohort({ op: "ref", cohort: trimmed.slice(7) }, cohortsFolded, did);
    return false;
  };
  const hasGrantRoleFor = (did: string) => (role: SocialGrantRole) => (role === "coordinator" ? coordinators.has(did) : curators.has(did));

  const { entities, autoAccounts, unassignedOAuthAccounts, unassignedAccounts, socialGrants, eventWatches } = resolveOrgEntities(
    held,
    view,
    root,
    city,
  );
  const watchReports = new Map<string, EchoWatchView>();
  const watchSummaries: {
    readonly id: string;
    readonly kind: "event" | "creator";
    readonly title: string;
    readonly sub: string;
    readonly count: number;
    readonly unsure: number;
    readonly spark: readonly number[];
    readonly sortAt: number;
    readonly eventRef?: string;
  }[] = [];
  const coveredEventRefs = new Set<string>();

  for (const ew of eventWatches) {
    const body = ew.latest.body;
    const linkedRep = body.eventRef ? reports.get(body.eventRef) : undefined;
    if (body.eventRef) coveredEventRefs.add(body.eventRef);
    const evHosts = body.eventRef ? (evHostsByRef.get(body.eventRef) ?? []) : [];
    const managers = new Set([...coordinators, ...evHosts]);
    const canManage = me !== undefined && (isSteward || managers.has(me));
    const rawMentions = foldMentionsForTarget({
      cityDid: city,
      targetId: ew.key,
      start: body.start,
      zone,
      ownAccounts: linkedRep?.seed.accounts ?? [],
      hostDids: evHosts,
      managers,
      mentions: storedMentions,
      judges,
      archivedUrls: allCityArchivedUrls,
    });
    const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
    const pending = rawMentions.filter((m) => m.verdict === "u");
    const excluded = rawMentions.filter((m) => m.verdict === "n");
    const hostDraft = draftsByTarget.get(ew.key);
    const structured = resolveEventStructure(rawConfirmed, body.steps, body.viewpoints, hostDraft, body.start, zone);
    const confirmedByKey = new Map(structured.confirmed.map((m) => [m.key, m]));
    const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
    const outward = outwardSummaryOf(mentions);
    const ageDays = dayOf(now, body.start, zone);
    const { timeline, spikes } = timelineAndSpikes(body.start, ageDays, zone, structured.confirmed, []);
    const platformStats = platformStatsOf(structured.confirmed, false);
    const headline = linkedRep
      ? linkedRep.headline
      : structured.confirmed.length > 0
        ? `已收录 ${structured.confirmed.length} 篇帖子，覆盖 ${platformStats.length} 个平台、${structured.viewpoints.length} 派不同观点。`
        : "已建立事件追踪单，可在下方单子内直接贴入链接或发起多渠道扫描。";

    const viewObj: EchoEventWatchView = {
      kind: "event",
      id: ew.key,
      polis: city,
      title: body.title,
      about: body.about ?? linkedRep?.event.about ?? "",
      start: body.start,
      end: body.end ?? linkedRep?.event.end ?? null,
      tz: linkedRep?.event.tz,
      place: body.place ?? linkedRep?.event.place ?? "",
      speakers: body.speakers ?? linkedRep?.event.speakers ?? [],
      cat: body.cat ?? linkedRep?.seed.cat ?? "",
      ...(body.eventRef ? { eventRef: body.eventRef } : {}),
      canManage,
      canAddLink: canManage,
      terms: body.terms,
      exclude: body.exclude ?? [],
      accounts: linkedRep?.seed.accounts ?? [],
      links: linkedRep?.seed.links ?? [],
      queries: body.queries ?? [],
      sources: body.sources && body.sources.length > 0 ? body.sources : [...DEFAULT_SOURCES],
      steps: structured.steps,
      viewpoints: structured.viewpoints,
      platformStats,
      mentions,
      confirmed: structured.confirmed,
      pending,
      excluded,
      excludedCount: excluded.length,
      outward,
      timeline,
      spikes,
      ...(linkedRep ? { turnout: linkedRep.turnout, city: linkedRep.city, band: linkedRep.band } : {}),
      headline,
      note: "",
      ageDays,
      sentiment: sentimentSummaryOf(structured.confirmed.filter((m) => m.role !== "own")),
      liveSummary: liveSummaryOf(structured.confirmed, structured.viewpoints),
    };
    watchReports.set(ew.key, viewObj);
    watchSummaries.push({
      id: ew.key,
      kind: "event",
      title: body.title,
      sub: body.place || "事件追踪",
      count: structured.confirmed.length,
      unsure: pending.length,
      spark: outward.spark7d,
      sortAt: Math.max(body.start, ew.latest.at),
      ...(body.eventRef ? { eventRef: body.eventRef } : {}),
    });
  }

  for (const entity of entities) {
    const stewardDids = entity.stewards.filter((d) => allKnownPeopleDids.has(d));
    const roleHolders: string[] = [];
    const socialGrantees: string[] = [];
    for (const candDid of allKnownPeopleDids) {
      if (
        entity.stewardRoles.some((rt) => personMatchesRole(candDid, rt)) ||
        (entity.stewardCohort !== undefined && evalPersonCohort(entity.stewardCohort, cohortsFolded, candDid))
      ) {
        roleHolders.push(candDid);
      }
      if (entity.socialEntity && isEntitySocialGrantee(entity.socialEntity, socialGrants, candDid, hasGrantRoleFor(candDid))) {
        socialGrantees.push(candDid);
      }
    }
    const managers = new Set([...coordinators, ...stewardDids, ...roleHolders, ...socialGrantees]);
    const canManage = me !== undefined && (isSteward || managers.has(me));
    const canEditProfile = canManage;
    const canAddLink = canManage;

    const entityPostReceipts = postNotes.flatMap((n) =>
      (n.body.receipts ?? []).flatMap((r) => {
        if (!isCreditUrl(r.url)) return [];
        const handle = r.handle?.toLowerCase().replace(/^@/, "");
        if (!handle) return [];
        const matched = entity.handles.some(
          (h) => normalizePlatformId(h.pf) === normalizePlatformId(r.platform) && h.handle.toLowerCase().replace(/^@/, "") === handle,
        );
        if (!matched) return [];
        return [
          {
            post: { ref: ref(n.by, n.key) },
            by: n.by,
            at: n.at,
            text: postNoteText(n.body).slice(0, 180),
            platform: r.platform,
            url: r.url,
            ...(r.handle ? { handle: r.handle } : {}),
          },
        ];
      }),
    );

    const rawMentions = foldMentionsForTarget({
      cityDid: city,
      targetId: entity.id,
      targetAliases: entity.aliasIds,
      start: null,
      zone,
      ownAccounts: [],
      creatorAccounts: entity.handles,
      ownDomains: entity.domains,
      managers,
      mentions: storedMentions,
      judges,
      archivedUrls: allCityArchivedUrls,
      postReceipts: entityPostReceipts,
    });
    const rawConfirmed = rawMentions.filter((m) => m.verdict === "y");
    const pending = rawMentions.filter((m) => m.verdict === "u");
    const excluded = rawMentions.filter((m) => m.verdict === "n");
    const creatorDraft = draftsByTarget.get(entity.id) ?? entity.aliasIds.map((id) => draftsByTarget.get(id)).find(Boolean);
    const creatorFold = creatorWorksAndDualOf(rawConfirmed, zone);
    const confirmedByKey = new Map(creatorFold.confirmed.map((m) => [m.key, m]));
    const mentions = rawMentions.map((m) => confirmedByKey.get(m.key) ?? m);
    const outward = outwardSummaryOf([...creatorFold.ownPosts, ...creatorFold.externalPosts, ...pending]);
    const platformStats = platformStatsOf(creatorFold.externalPosts, true);
    const ownCount = creatorFold.ownPosts.length;
    const externalCount = creatorFold.externalPosts.length;
    const ampRatio = ownCount > 0 ? Math.round((externalCount / ownCount) * 10) / 10 : null;
    const latestPostAt = creatorFold.confirmed.reduce((mx, p) => Math.max(mx, p.at ?? 0), 0);

    const viewObj: EchoCreatorWatchView = {
      kind: "creator",
      id: entity.id,
      polis: city,
      ownerDid: entity.ownerDid,
      title: entity.title,
      about: entity.about,
      roleLabel: "Organization",
      handles: entity.handles,
      domains: entity.domains,
      ...(stewardDids.length > 0 ? { stewards: stewardDids } : {}),
      ...(entity.stewardRoles.length > 0 ? { stewardRoles: entity.stewardRoles } : {}),
      ...(entity.stewardCohort ? { stewardCohort: entity.stewardCohort } : {}),
      canManage,
      canEditProfile,
      canAddLink,
      terms: entity.terms,
      exclude: entity.exclude,
      queries: entity.queries,
      sources: entity.sources,
      ownPosts: creatorFold.ownPosts,
      externalPosts: creatorFold.externalPosts,
      ownCount,
      externalCount,
      ampRatio,
      works: creatorFold.works,
      dailyDual: creatorFold.dailyDual,
      platformStats,
      mentions,
      confirmed: creatorFold.confirmed,
      pending,
      excluded,
      excludedCount: excluded.length,
      outward,
      note: "",
      sentiment: sentimentSummaryOf(creatorFold.externalPosts),
      liveSummary: liveSummaryOf(creatorFold.externalPosts, creatorDraft?.viewpoints),
      ...(entity.entityKey ? { entityKey: entity.entityKey } : {}),
      ...(entity.entitySince !== undefined ? { entitySince: entity.entitySince } : {}),
      ...(entity.entityAccounts ? { entityAccounts: entity.entityAccounts } : {}),
    };
    watchReports.set(entity.id, viewObj);
    watchSummaries.push({
      id: entity.id,
      kind: "creator",
      title: entity.title,
      sub: `${ownCount} 原发 · ${externalCount} 回声`,
      count: creatorFold.confirmed.length,
      unsure: pending.length,
      spark: creatorFold.spark,
      sortAt: Math.max(entity.sortAt, latestPostAt),
    });
  }

  const untrackedEvents: HostEchoSnapshotPayload["echo"]["untrackedEvents"][number][] = [];
  for (const rep of reports.values()) {
    if (coveredEventRefs.has(rep.event.id) || watchReports.has(rep.event.id)) continue;
    const evView: EchoEventWatchView = {
      kind: "event",
      id: rep.event.id,
      polis: rep.event.polis,
      title: rep.event.title,
      about: rep.event.about,
      start: rep.event.start,
      end: rep.event.end,
      tz: rep.event.tz,
      place: rep.event.place,
      speakers: rep.event.speakers,
      cat: rep.seed.cat,
      eventRef: rep.event.id,
      canManage: rep.canManage,
      canAddLink: rep.canManage,
      terms: rep.seed.tags.length > 0 ? rep.seed.tags : [rep.event.title],
      exclude: rep.seed.exclude ?? [],
      accounts: rep.seed.accounts,
      links: rep.seed.links,
      queries: rep.seed.queries,
      sources: rep.seed.sources,
      steps: rep.steps ?? [],
      viewpoints: rep.viewpoints ?? [],
      platformStats: rep.platformStats ?? [],
      mentions: rep.mentions,
      confirmed: rep.confirmed,
      pending: rep.pending,
      excluded: rep.excluded ?? [],
      excludedCount: rep.excludedCount,
      outward: rep.outward,
      timeline: rep.timeline,
      spikes: rep.spikes,
      turnout: rep.turnout,
      city: rep.city,
      band: rep.band,
      headline: rep.headline,
      note: "",
      ageDays: rep.ageDays,
      ...(rep.sentiment ? { sentiment: rep.sentiment } : {}),
      ...(rep.liveSummary ? { liveSummary: rep.liveSummary } : {}),
    };
    watchReports.set(rep.event.id, evView);
    if (triggeredEventIds.has(rep.event.id)) {
      watchSummaries.push({
        id: rep.event.id,
        kind: "event",
        title: rep.event.title,
        sub: rep.event.place || rep.seed.cat || "本城活动",
        count: rep.confirmed.length,
        unsure: rep.pending.length,
        spark: rep.outward.spark7d,
        sortAt: rep.event.start,
        eventRef: rep.event.id,
      });
    } else if (rep.event.state !== "cancelled") {
      untrackedEvents.push({
        id: rep.event.id,
        title: rep.event.title,
        start: rep.event.start,
        end: rep.event.end,
        tz: rep.event.tz,
        place: rep.event.place,
        about: rep.event.about.slice(0, 160),
        scope: rep.event.scope,
        speakers: rep.event.speakers.slice(0, 8),
        canManage: rep.canManage,
        came: rep.turnout.came,
        registered: rep.turnout.registered,
      });
    }
  }

  untrackedEvents.sort((a, b) => b.start - a.start || a.id.localeCompare(b.id));
  const wireUntrackedEvents = untrackedEvents.length <= 60 ? untrackedEvents : untrackedEvents.filter((u, idx) => idx < 60 || u.canManage);
  watchSummaries.sort((a, b) => b.sortAt - a.sortAt || a.id.localeCompare(b.id));

  const isActiveEvent = (id: string): boolean => triggeredEventIds.has(id) || coveredEventRefs.has(id);
  const startedReports = prelimReports
    .filter((p) => p.event.started && isActiveEvent(p.event.id))
    .map((p) => reports.get(p.event.id))
    .filter((r): r is EchoEventReport => r !== undefined);
  const startedEvents = startedReports.map((r) => r.event);
  const myEvents = prelimReports
    .filter(
      (p) =>
        isActiveEvent(p.event.id) && me !== undefined && (p.event.hosts.includes(me) || p.h.joined.includes(me) || p.h.seen.includes(me)),
    )
    .map((p) => p.event);

  const viewerRole: EchoViewerRole = isSteward
    ? "coordinator"
    : hostsAnyEvent
      ? "host"
      : me !== undefined && residents.has(me)
        ? "resident"
        : "visitor";

  const unlinkedMentions =
    unassignedAccounts.length > 0
      ? foldMentionsForTarget({
          cityDid: city,
          targetId: UNLINKED_ACCOUNT_TARGET,
          start: null,
          zone,
          ownAccounts: [],
          creatorAccounts: unassignedAccounts,
          managers: coordinators,
          mentions: storedMentions,
          judges,
          archivedUrls: allCityArchivedUrls,
        })
      : [];
  const followup = deriveEchoFollowup(watchReports, reports, unassignedAccounts, unlinkedMentions);
  const visiblePostReceipts = postNotes
    .filter((n) => isSteward || (me !== undefined && resolveCityDid(view, n.by) === me))
    .flatMap((n) => (n.body.receipts ?? []).filter((r) => isCreditUrl(r.url)));
  const discoveredAccounts = discoverUntrackedPostAccounts(visiblePostReceipts, followup.accounts, unassignedOAuthAccounts);

  const perTargetAccounts: Account[] = [];
  for (const acct of autoAccounts) {
    for (const target of acct.targets && acct.targets.length > 0 ? acct.targets : [acct.target]) {
      perTargetAccounts.push({ ...(acct.pf ? { pf: acct.pf } : {}), target, handle: acct.handle });
    }
  }

  const recapRows: [string, { readonly event: string; readonly inCity: number; readonly outside: number; readonly pending: number }][] = [];
  for (const h of allCalendar) {
    const rep = reports.get(h.ref);
    if (rep) recapRows.push([h.ref, { event: h.ref, inCity: rep.city.total, outside: rep.outward.mentions, pending: rep.pending.length }]);
  }

  const eventEchoes: Record<string, { readonly mentions: number; readonly authors: number; readonly eng: number; readonly views: number }> =
    {};
  for (const [id, r] of reports) {
    if (r.outward.mentions > 0 || isActiveEvent(id)) {
      eventEchoes[id] = { mentions: r.outward.mentions, authors: r.outward.authors, eng: r.outward.eng, views: r.outward.views };
    }
  }
  const workEchoes: Record<string, { readonly replies: number; readonly eng: number; readonly views: number }> = {};
  for (const c of followup.contents) {
    workEchoes[c.url] = { replies: c.replyCount, eng: c.eng + c.replyEng, views: c.views ?? 0 };
  }

  const residentOptions: readonly { readonly did: string; readonly name?: string; readonly handle?: string }[] =
    me !== undefined
      ? [...residents]
          .sort((a, b) => {
            const ha = gardenHandleByDid.get(a);
            const hb = gardenHandleByDid.get(b);
            if (ha && !hb) return -1;
            if (!ha && hb) return 1;
            return (ha ?? a).localeCompare(hb ?? b);
          })
          .map((did) => {
            const handle = gardenHandleByDid.get(did);
            const name = view.openSeats?.[did];
            return { did, ...(handle ? { handle } : {}), ...(name ? { name } : {}) };
          })
      : [];

  const explicitEventWatchIds = new Set(eventWatches.map((ew) => ew.key));
  const wireReports: [string, EchoEventReport][] = [...reports.entries()]
    .filter(([id]) => isActiveEvent(id) || explicitEventWatchIds.has(id))
    .map(([id, rep]) => [id, { ...rep, mentions: [] }]);
  const wireWatchReports: [string, EchoWatchView][] = [...watchReports.entries()]
    .filter(([id, w]) => w.kind === "creator" || triggeredEventIds.has(id) || explicitEventWatchIds.has(id))
    .map(([id, w]) => [id, w.kind === "creator" ? { ...w, mentions: [], ownPosts: [], externalPosts: [] } : { ...w, mentions: [] }]);

  return {
    echo: {
      loaded: true,
      city: { id: city, name: view.label },
      me,
      viewerRole,
      steward: isSteward,
      events: startedEvents,
      myEvents,
      untrackedEvents: wireUntrackedEvents,
      residents: residentOptions,
      badgeOptions,
      reports: wireReports,
      watches: watchSummaries,
      watchReports: wireWatchReports,
      periods: {
        "30d": periodSummaryOf("30d", now, startedReports),
        "90d": periodSummaryOf("90d", now, startedReports),
        all: periodSummaryOf("all", now, startedReports),
      },
      categories: [...categoriesSet].sort(),
      covers: [...covers.entries()],
      service: buildServiceState(perTargetAccounts),
      jobs: [...jobsMap.entries()],
      accounts: followup.accounts,
      contents: followup.contents,
      topics: followup.topics,
      people: [],
      sentiment: followup.sentiment,
      discoveredAccounts,
    },
    recap: {
      loaded: true,
      rows: recapRows,
    },
    domainGraph: {
      accountsByDid: {},
      people: [],
      eventEchoes,
      workEchoes,
    },
  };
}
