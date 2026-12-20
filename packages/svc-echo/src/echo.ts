import { randomUUID } from "node:crypto";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { ConfigIssue, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description, ECHO_CHANNELS, ECHO_PROVIDERS, type EchoChannelId, type EchoProviderId } from "@pol/contract/svc/echo";
import type { Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import {
  type AiBilling,
  type AiBudget,
  Allowance,
  CityServiceHub,
  callOpenAiCompatible,
  cityKeys,
  DEEPSEEK_FLASH,
  isWho,
  type KeyStore,
  operatedCity,
  type Provider,
  ProviderError,
  provider,
  type RoutedChatRequest,
  readKey,
  SvcFailure,
  searchFetcher,
  type Who,
  ward,
  whoField,
} from "@pol/svc-kit";
import type { ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import {
  accountFetchSupported,
  activeProviderFor,
  CHANNEL_CATALOG,
  type EchoAdapterEnv,
  fetchAccountPostReplies,
  fetchAccountPosts,
  fetchFollowerProfile,
  fetchFxTwitterTweet,
  inspectExternalUrl,
  MAX_X_ARTICLE_ENRICH_PER_BATCH,
  mergeEnrichedXCandidate,
  refineUncertainWithAi,
  searchChannel,
  synthesizeEventDraft,
} from "./adapters.ts";
import { stripHtmlTags, xAccountPostsTikHub } from "./adapters-cn.ts";
import {
  type Account,
  accountTargetsOf,
  dailySyncCalls,
  dedupeWatchedAccounts,
  followerCursor,
  nextSync,
  syncAccount,
  syncGroup,
  syncId,
  syncInstagram,
  syncWeChat,
  wechatCalls,
} from "./auto-sync.ts";
import { EMPTY_SENTIMENT } from "./fold.ts";
import { instagramFetcher, instagramHandle } from "./instagram-feed.ts";
import {
  cityLedgerCacheStamp,
  computeEchoSnapshot,
  type HostCitiesFace,
  type HostEchoSnapshotPayload,
  importLegacyEchoRecords,
  isTargetAuthorized,
  readOrgAutoAccounts,
} from "./ledger.ts";
import {
  assignCreatorReplies,
  deduplicateCandidates,
  evaluateCandidateEvidence,
  isBareXArticleOrShortlink,
  isPublicPlatformDomain,
  type NormalizedCandidate,
  parseExternalUrl,
  urlAccountHandleOf,
} from "./normalize.ts";
import {
  type EchoAccountCursor,
  type EchoJobChannelState,
  type EchoJobRecord,
  type EchoStateStore,
  type EchoStoredMention,
  type EchoStoredSnap,
  fileEchoStateStore,
} from "./store.ts";
import { twitterApi, twitterReplyParents } from "./twitterapi.ts";

export const name = "echo";
export const inject = ["svc", "cities", "records", "quota"];

export interface Config {
  readonly who: Volatile<Who>;
  readonly timeoutMs: Volatile<number>;
  readonly inspectPerMinute: Volatile<number>;
  readonly perEvent: Volatile<number>;
  readonly autoSyncMs: Volatile<number>;
  readonly perMonth: Volatile<number>;
  readonly aiBase: string;
  readonly aiModel: Volatile<string>;
  readonly searchMicros: Volatile<Partial<Record<EchoProviderId, number>>>;
  readonly twitterApiKeyEnv: string;
  readonly socialDataKeyEnv: string;
  readonly neynarKeyEnv: string;
  readonly youtubeKeyEnv: string;
  readonly githubKeyEnv: string;
  readonly justOneKeyEnv: string;
  readonly tikhubKeyEnv: string;
  readonly zhipuKeyEnv: string;
  readonly bochaKeyEnv: string;
  readonly braveKeyEnv: string;
  readonly tavilyKeyEnv: string;
  readonly exaKeyEnv: string;
  readonly aiKeyEnv: string;
}

export const Config = fields<Config>({
  who: field.volatile(whoField("resident")),
  timeoutMs: field.volatile(field.integer(1_000, 120_000, 20_000)),
  inspectPerMinute: field.volatile(field.integer(1, 10_000, 30)),
  autoSyncMs: field.volatile(field.integer(0, 604800000, 21_600_000)),
  perEvent: field.volatile(field.integer(1, 500, 40)),
  perMonth: field.volatile(field.integer(1, 50_000, 400)),
  searchMicros: field.volatile((value) => {
    if (value === undefined) return {};
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new ConfigIssue("Use an object of prices per request in microdollars.");
    const prices: Partial<Record<EchoProviderId, number>> = {};
    for (const [providerId, cost] of Object.entries(value)) {
      if (!isProvider(providerId) || providerId === "ai") throw new ConfigIssue("Unknown discovery provider.");
      prices[providerId] = field.integer(0, 1_000_000_000)(cost);
    }
    return prices;
  }),
  aiBase: field.string("https://api.deepseek.com"),
  aiModel: field.volatile(field.string(DEEPSEEK_FLASH)),
  twitterApiKeyEnv: field.string("TWITTERAPI_KEY"),
  socialDataKeyEnv: field.string("SOCIALDATA_API_KEY"),
  neynarKeyEnv: field.string("NEYNAR_API_KEY"),
  youtubeKeyEnv: field.string("YOUTUBE_API_KEY"),
  githubKeyEnv: field.string("GITHUB_TOKEN"),
  justOneKeyEnv: field.string("JUSTONEAPI_KEY"),
  tikhubKeyEnv: field.string("TIKHUB_API_KEY"),
  zhipuKeyEnv: field.string("ZHIPU_API_KEY"),
  bochaKeyEnv: field.string("BOCHA_API_KEY"),
  braveKeyEnv: field.string("BRAVE_API_KEY"),
  tavilyKeyEnv: field.string("TAVILY_API_KEY"),
  exaKeyEnv: field.string("EXA_API_KEY"),
  aiKeyEnv: field.string("DEEPSEEK_API_KEY"),
});

const DAY = 86_400_000;
const MINUTE = 60_000;
const MAX_SNAPS = 8;
const MAX_SNAPSHOT_CACHE = 24;
const SNAPSHOT_TIME_BUCKET_MS = 30_000;

function socialOAuthStamp(root: string, city: string): string {
  const dir = join(root, "social", city.replace(/[^a-zA-Z0-9_-]/g, "_"));
  const rootStat = statSync(dir, { throwIfNoEntry: false });
  if (!rootStat?.isDirectory()) return "0";
  let count = 0;
  let maxMtime = Math.trunc(rootStat.mtimeMs);
  for (const pf of readdirSync(dir)) {
    const pfPath = join(dir, pf);
    const pfStat = statSync(pfPath, { throwIfNoEntry: false });
    if (!pfStat?.isDirectory()) continue;
    if (pfStat.mtimeMs > maxMtime) maxMtime = Math.trunc(pfStat.mtimeMs);
    for (const holder of readdirSync(pfPath)) {
      const hPath = join(pfPath, holder);
      const hStat = statSync(hPath, { throwIfNoEntry: false });
      if (!hStat?.isDirectory()) continue;
      if (hStat.mtimeMs > maxMtime) maxMtime = Math.trunc(hStat.mtimeMs);
      for (const file of readdirSync(hPath)) {
        if (!file.endsWith(".json")) continue;
        const fStat = statSync(join(hPath, file), { throwIfNoEntry: false });
        if (!fStat?.isFile()) continue;
        count += 1;
        if (fStat.mtimeMs > maxMtime) maxMtime = Math.trunc(fStat.mtimeMs);
      }
    }
  }
  return `${count}:${maxMtime}`;
}

function cityRolesStamp(cities: HostCitiesFace, city: string): string {
  const st = cities.state(city);
  const card = cities.card();
  const roles = [...st.roles.entries()]
    .map(([did, set]) => `${did}:${[...set].sort().join(",")}`)
    .sort()
    .join(";");
  return `${card?.closed ?? ""}|${st.residents.size}|${roles}|${st.openSeats.size}|${st.seatDids.size}|${card?.name ?? ""}`;
}

const isChannel = (x: string): x is EchoChannelId => (ECHO_CHANNELS as readonly string[]).includes(x);
const isProvider = (x: string): x is EchoProviderId => (ECHO_PROVIDERS as readonly string[]).includes(x);

interface AccountRef {
  readonly pf?: EchoChannelId;
  readonly handle: string;
  readonly linkOnly?: boolean;
}

function parseAccountRef(raw: string): AccountRef {
  const trimmed = raw.trim();
  if (/^acct:/i.test(trimmed)) {
    const body = trimmed.slice(5);
    const at = body.lastIndexOf("@");
    if (at > 0 && at < body.length - 1) {
      const user = body.slice(0, at);
      const host = body
        .slice(at + 1)
        .toLowerCase()
        .replace(/^www\./, "");
      if (host === "x.com" || host === "twitter.com") return { pf: "x", handle: user };
      if (host === "instagram.com" && instagramHandle(user)) return { pf: "ins", handle: user };
      if (host === "github.com") return { pf: "github", handle: user };
      if (host === "mp.weixin.qq.com" || host === "weixin.qq.com") return { pf: "wx", handle: user };
      if (host === "bsky.social" || host === "bsky.app") {
        return { pf: "bsky", handle: user.includes(".") ? user : `${user}.bsky.social` };
      }
      if (host === "xiaohongshu.com") return { pf: "xhs", handle: user };
      if (host === "bilibili.com" || host === "space.bilibili.com") return { pf: "bili", handle: user };
      if (host === "douyin.com") return { pf: "douyin", handle: user };
      if (host === "zhihu.com") return { pf: "zhihu", handle: user };
      if (host === "weibo.com") return { pf: "weibo", handle: user };
      if (host === "youtube.com") return { pf: "youtube", handle: user };
      if (host === "farcaster.xyz" || host === "warpcast.com") return { pf: "farcaster", handle: user };
      if (host === "reddit.com") return { pf: "reddit", handle: user };
      if (host === "news.ycombinator.com") return { pf: "hn", handle: user };
      if (host === "t.me" || host === "telegram.me" || host === "substack.com" || host.endsWith(".substack.com")) {
        return { handle: user, linkOnly: true };
      }
      return { pf: "mastodon", handle: `${user}@${host}` };
    }
  }
  const m = /^([a-z]{1,12}):(.+)$/i.exec(trimmed);
  const pf = m?.[1]?.toLowerCase();
  if (m && pf) {
    const cleanHandle = (m[2] as string).replace(/^@/, "");
    if (pf === "instagram") return { pf: "ins", handle: cleanHandle };
    if (isChannel(pf)) return { pf, handle: cleanHandle };
    return { handle: cleanHandle, linkOnly: true };
  }
  return { handle: trimmed.replace(/^@/, "") };
}

function cleanJobText(raw: string): string {
  return (stripHtmlTags(raw).replace(/\s+/g, " ").trim() || "failed").slice(0, 120);
}

function cleanErrorWhy(err: unknown): string {
  return cleanJobText(err instanceof Error ? err.message : "failed");
}

function monthKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

function envNameOf(config: LiveFields<Config>, p: EchoProviderId): string {
  switch (p) {
    case "twitterapi":
      return config.twitterApiKeyEnv;
    case "socialdata":
      return config.socialDataKeyEnv;
    case "neynar":
      return config.neynarKeyEnv;
    case "youtube":
      return config.youtubeKeyEnv;
    case "github":
      return config.githubKeyEnv;
    case "justoneapi":
      return config.justOneKeyEnv;
    case "tikhub":
      return config.tikhubKeyEnv;
    case "zhipu":
      return config.zhipuKeyEnv;
    case "bocha":
      return config.bochaKeyEnv;
    case "brave":
      return config.braveKeyEnv;
    case "tavily":
      return config.tavilyKeyEnv;
    case "exa":
      return config.exaKeyEnv;
    case "ai":
      return config.aiKeyEnv;
  }
}

function candidateToValue(c: NormalizedCandidate) {
  return {
    key: c.key,
    url: c.url,
    pf: c.pf,
    ...(c.at !== undefined ? { at: Math.round(c.at) } : {}),
    ...(c.author ? { author: c.author } : {}),
    ...(c.role ? { role: c.role } : {}),
    ...(c.title ? { title: c.title } : {}),
    ...(c.text ? { text: c.text } : {}),
    ...(c.quote ? { quote: c.quote } : {}),
    ...(c.q ? { q: c.q } : {}),
    ...(c.ai ? { ai: c.ai } : {}),
    ...(c.stance ? { stance: c.stance } : {}),
    ...(c.step ? { step: c.step } : {}),
    ...(c.topic ? { topic: c.topic } : {}),
    ...(c.replyTo ? { replyTo: c.replyTo } : {}),
    ...(c.metrics && c.metrics.length > 0 ? { metrics: c.metrics.map((m) => ({ kind: m.kind, count: Math.round(m.count) })) } : {}),
    ...(c.views !== undefined ? { views: Math.round(c.views) } : {}),
    ...(c.floor ? { floor: true } : {}),
    ...(c.gone ? { gone: true } : {}),
  };
}

function jobToValue(job: EchoJobRecord) {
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
    ...(job.error ? { error: cleanJobText(job.error) } : {}),
    channels: job.channels.map((ch) => ({
      id: ch.id,
      status: ch.status,
      found: Math.round(ch.found),
      ...(ch.why ? { why: cleanJobText(ch.why) } : {}),
    })),
    items: job.items.map(candidateToValue),
  };
}

export function mergeSnapshots(existing: readonly EchoStoredSnap[], fresh: EchoStoredSnap): ValueMap[] {
  const MIN_GAP = 10 * MINUTE;
  const list = [...existing];
  const last = list.at(-1);
  if (last && Math.abs(fresh.at - last.at) < MIN_GAP && Boolean(last.gone) === Boolean(fresh.gone)) {
    const n = new Map(last.n);
    for (const [kind, count] of fresh.n ?? []) n.set(kind, count);
    list[list.length - 1] = {
      ...fresh,
      ...(n.size ? { n: [...n] } : {}),
      ...(fresh.views === undefined && last.views !== undefined ? { views: last.views } : {}),
      ...(last.floor && ((fresh.views === undefined && last.views !== undefined) || n.size > (fresh.n?.length ?? 0))
        ? { floor: true }
        : {}),
    };
  } else {
    list.push(fresh);
  }
  const sorted = list.sort((a, b) => a.at - b.at);
  const trimmed = sorted.length <= MAX_SNAPS ? sorted : [sorted[0] as EchoStoredSnap, ...sorted.slice(-(MAX_SNAPS - 1))];
  return trimmed.map((s) => ({
    at: Math.round(s.at),
    ...(s.n && s.n.length > 0 ? { n: s.n.map(([k, v]) => [k, Math.round(v)]) } : {}),
    ...(s.views !== undefined ? { views: Math.round(s.views) } : {}),
    ...(s.floor ? { floor: true } : {}),
    ...(s.gone ? { gone: true } : {}),
  }));
}

function storedMentionToMap(m: EchoStoredMention | undefined): Record<string, unknown> | undefined {
  if (!m) return undefined;
  return {
    of: m.target,
    ...(m.targets ? { targets: m.targets } : {}),
    pf: m.pf,
    url: m.url,
    ...(m.kind ? { kind: m.kind } : {}),
    ...(m.at !== undefined ? { at: m.at } : {}),
    ...(m.author ? { author: m.author } : {}),
    ...(m.authorId ? { authorId: m.authorId } : {}),
    ...(m.role ? { role: m.role } : {}),
    ...(m.title ? { title: m.title } : {}),
    ...(m.quote ? { quote: m.quote } : {}),
    ...(m.ai ? { ai: m.ai } : {}),
    ...(m.snaps ? { snaps: m.snaps } : {}),
  };
}

function emptyPeriod(key: "30d" | "90d" | "all") {
  return {
    key,
    eventsCount: 0,
    selfHostedCount: 0,
    selfHostedRate: null,
    totalRegistered: 0,
    totalCame: 0,
    retainedCount: 0,
    retainedRate: null,
    externalMentions: 0,
    externalAuthors: 0,
    pendingTotal: 0,
  };
}

function fallbackSnapshot(city: string, asker: string | undefined, steward: boolean, service: unknown): HostEchoSnapshotPayload {
  return {
    echo: {
      loaded: true,
      city: { id: city, name: "" },
      me: asker,
      viewerRole: steward ? "coordinator" : asker ? "resident" : "visitor",
      steward,
      events: [],
      myEvents: [],
      untrackedEvents: [],
      residents: [],
      badgeOptions: [],
      reports: [],
      watches: [],
      watchReports: [],
      periods: {
        "30d": emptyPeriod("30d"),
        "90d": emptyPeriod("90d"),
        all: emptyPeriod("all"),
      },
      categories: [],
      covers: [],
      service,
      jobs: [],
      accounts: [],
      contents: [],
      topics: [],
      people: [],
      sentiment: EMPTY_SENTIMENT,
      discoveredAccounts: [],
    },
    recap: { loaded: true, rows: [] },
    domainGraph: { accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} },
  };
}

export interface EchoProviderOptions {
  readonly city: string;
  readonly config: LiveFields<Config>;
  readonly keyStore: KeyStore;
  readonly stateStore: EchoStateStore;
  readonly storage?: Storage;
  readonly cities?: HostCitiesFace;
  readonly root?: string;
  readonly autoAccounts?: () => readonly Account[];
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly canManageTarget?: (asker: string | undefined, targetId: string) => boolean;
  readonly fetcher?: typeof fetch;
  readonly checkHostPublic?: (hostname: string) => Promise<boolean>;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly hub?: CityServiceHub;
  readonly ledger?: AiBudget | undefined;
  readonly onKeyChanged?: (keyName: string) => void;
}

export function echoProvider(opts: EchoProviderOptions): Provider & {
  syncDue(): Promise<void>;
  repairBareXMentions(): Promise<number>;
  stopAll(): void;
} {
  const { config, keyStore, stateStore, is } = opts;
  const fetcher = opts.fetcher ?? fetch;
  const procEnv = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const inspectAllowance = new Allowance(MINUTE, now);
  const activeStops = new Map<string, { cancelled: boolean }>();
  const snapshotCache = new Map<string, string>();
  let providerConfigRev = 1;

  const resolveProviderKey = (p: EchoProviderId): { key: string | undefined; from: "city" | "host" | "" } => {
    const cityKey =
      keyStore.read(`echo.${p}`)?.trim() ||
      (p === "ai" ? keyStore.read("ai")?.trim() || keyStore.read("openrouter")?.trim() : undefined) ||
      (p === "neynar" ? keyStore.read("farcaster.apiKey")?.trim() || keyStore.read("neynar")?.trim() : undefined) ||
      keyStore.read(p)?.trim();
    if (cityKey) return { key: cityKey, from: "city" };
    const hostKey = readKey(envNameOf(config, p), procEnv) ?? (p === "ai" ? readKey("OPENROUTER_API_KEY", procEnv) : undefined);
    if (hostKey) return { key: hostKey, from: "host" };
    return { key: undefined, from: "" };
  };

  const keyOf = (p: EchoProviderId) => (stateStore.isProviderInvalid(p) ? undefined : resolveProviderKey(p).key);
  const markInvalid = (p: EchoProviderId, invalid: boolean): void => {
    stateStore.markProviderInvalid(p, invalid);
    providerConfigRev += 1;
  };

  const listProviders = () =>
    ECHO_PROVIDERS.map((id) => {
      const { key, from } = resolveProviderKey(id);
      const status = !key ? "missing" : stateStore.isProviderInvalid(id) ? "invalid" : "ok";
      return { id, status, from };
    });

  const listChannels = () =>
    CHANNEL_CATALOG.map((meta) => {
      const prov = activeProviderFor(meta.id, keyOf);
      return {
        id: meta.id,
        group: meta.group,
        free: meta.free,
        on: prov !== undefined,
        ...(prov && prov !== "open" ? { provider: prov } : {}),
      };
    });

  const automaticLimit = (monthly: number) => Math.floor(monthly * 0.8);

  function wechatReady(handle: string, limit: number) {
    return limit >= wechatCalls(handle) - 1 && Boolean(keyOf("justoneapi")) && !stateStore.isProviderInvalid("justoneapi");
  }

  function buildServiceState(accounts: readonly Account[]) {
    const cur = stateStore.read();
    const at = now();
    const m = monthKey(at);
    const expanded: { readonly pf: "ins" | "x" | "wx"; readonly target: string; readonly handle: string }[] = [];
    for (const acct of accounts) {
      const pf = acct.pf ?? "x";
      for (const target of accountTargetsOf(acct)) {
        expanded.push({ pf, target, handle: acct.handle });
      }
    }
    return {
      channels: listChannels(),
      providers: listProviders(),
      caps: { run: cur.settings.perEvent, month: cur.settings.perMonth },
      usage: { month: m, calls: cur.usage[m] ?? 0 },
      audiences: expanded.flatMap(({ pf, target, handle }) => {
        if (pf === "wx") return [];
        const history = stateStore.followerHistory(target, pf, handle, at);
        const latest = history.at(-1);
        const previous = history.at(-2);
        return latest
          ? [
              {
                target,
                pf,
                handle,
                history,
                at: latest.at,
                followers: latest.count,
                ...(previous ? { change: latest.count - previous.count } : {}),
              },
            ]
          : [];
      }),
      sync: expanded.map(({ pf, target, handle }) => {
        const progress = stateStore.syncProgress(target, pf === "x" ? handle : `${pf}:${handle}`);
        const remaining = automaticLimit(cur.settings.perMonth) - (cur.usage[m] ?? 0);
        const blocked =
          !readLive(config.autoSyncMs) ||
          (pf === "wx" && !wechatReady(handle, Math.min(cur.settings.perEvent, remaining))) ||
          (pf === "x" && ((!keyOf("twitterapi") && !keyOf("tikhub")) || remaining <= 0));
        return {
          target,
          pf,
          handle,
          lastSuccess: progress.count === undefined ? 0 : progress.refreshed,
          count: progress.count ?? 0,
          coverage: blocked ? "paused" : (progress.coverage ?? "pending"),
        };
      }),
    };
  }

  function adapters(asker: string | undefined, task: string, onDispatch?: (id: EchoProviderId) => void): EchoAdapterEnv {
    const ledger = opts.ledger;
    const billing = (purpose: string): AiBilling | undefined =>
      ledger ? { ledger, payer: ledger.servicePayer(asker ?? ""), service: name, purpose, task } : undefined;
    const paidFetch = (id: EchoProviderId) =>
      searchFetcher(id === "tikhub" ? instagramFetcher(fetcher) : fetcher, id, billing("search"), readLive(config.searchMicros)[id], () =>
        onDispatch?.(id),
      );
    const chatJson: EchoAdapterEnv["chatJson"] =
      ledger || opts.hub || keyOf("ai")
        ? async (system, user, maxTokens, purpose) => {
            const bill = billing(purpose);
            const req: RoutedChatRequest = {
              slot: "fast",
              json: true,
              temperature: 0,
              maxTokens,
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              ...(bill ? { billing: bill } : {}),
            };
            if (opts.hub) return (await opts.hub.chat(req)).text;
            const key = keyOf("ai");
            if (!key) throw new SvcFailure("busy", "AI is unavailable.");
            return (
              await callOpenAiCompatible({
                req,
                providerLabel: "DeepSeek",
                baseUrl: config.aiBase,
                model: readLive(config.aiModel),
                key,
                timeoutMs: readLive(config.timeoutMs),
                fetcher,
              })
            ).text;
          }
        : undefined;
    return {
      fetcher,
      get timeoutMs() {
        return readLive(config.timeoutMs);
      },
      aiBase: config.aiBase,
      get aiModel() {
        return readLive(config.aiModel);
      },
      keyOf,
      onProviderInvalid: (p) => markInvalid(p, true),
      paidFetch,
      lastObserved: (key) => stateStore.findMentionByKey(key)?.snaps?.at(-1)?.at ?? 0,
      ...(opts.checkHostPublic ? { checkHostPublic: opts.checkHostPublic } : {}),
      ...(chatJson ? { chatJson } : {}),
    };
  }

  const persistMention = (
    targetIds: readonly string[],
    item: NormalizedCandidate,
    capturedAt: number,
    via: "search" | "hand" = "search",
    by = opts.city,
  ): void => {
    if (via === "search" && item.ai !== "y" && item.ai !== "u") return;
    const targets = [...new Set(targetIds.filter(Boolean))];
    if (targets.length === 0) return;
    const snap: EchoStoredSnap = {
      at: capturedAt,
      ...(item.metrics && item.metrics.length > 0 ? { n: item.metrics.map((m) => [m.kind, m.count] as const) } : {}),
      ...(item.views !== undefined ? { views: item.views } : {}),
      ...(item.floor ? { floor: true } : {}),
      ...(item.gone ? { gone: true } : {}),
    };
    const hasSnapData = Object.keys(snap).length > 1;
    for (const target of targets) {
      stateStore.upsertMention({
        target,
        targets,
        key: item.key,
        url: item.url,
        pf: item.pf,
        via,
        by,
        updatedAt: capturedAt,
        ...(item.kind ? { kind: item.kind } : {}),
        ...(item.at !== undefined ? { at: Math.round(item.at) } : {}),
        ...(item.author ? { author: item.author.slice(0, 80) } : {}),
        ...(item.authorId ? { authorId: item.authorId.slice(0, 120) } : {}),
        ...(item.role ? { role: item.role } : {}),
        ...(item.title ? { title: item.title.slice(0, 160) } : {}),
        ...(item.quote ? { quote: item.quote.slice(0, 200) } : item.text ? { quote: item.text.slice(0, 200) } : {}),
        ...(item.q ? { q: item.q.slice(0, item.pf === "ins" ? 120 : 80) } : {}),
        ...(item.ai ? { ai: item.ai } : {}),
        ...(item.stance ? { stance: item.stance } : {}),
        ...(item.step ? { step: item.step.slice(0, 32) } : {}),
        ...(item.topic ? { topic: item.topic.slice(0, 32) } : {}),
        ...(item.replyTo ? { replyTo: item.replyTo.slice(0, 200) } : {}),
        ...(hasSnapData ? { snaps: [snap] } : {}),
      });
    }
  };

  function chargeDiscovery(background: boolean): void {
    const month = monthKey(now());
    const { settings, usage } = stateStore.read();
    const limit = background ? automaticLimit(settings.perMonth) : settings.perMonth;
    if ((usage[month] ?? 0) >= limit) throw new ProviderError("Echo", 429, "monthly discovery call quota reached");
    stateStore.addUsage(month, 1);
  }

  function observe(target: string, allowed: (pf: string, handle: string) => boolean): NonNullable<EchoAdapterEnv["onFollowers"]> {
    const seen = new Set<string>();
    return (pf, handle, count, sourceId) => {
      const key = `${pf}:${handle}`;
      if (stopped || seen.has(key) || !allowed(pf, handle)) return;
      const liveAccounts = dedupeWatchedAccounts(opts.autoAccounts?.() ?? []);
      if (!liveAccounts.some((a) => (a.pf ?? "x") === pf && a.handle === handle)) return;
      const expected = stateStore.getCursor?.(key)?.sourceId;
      if (expected && expected !== sourceId) return;
      stateStore.recordFollowers(target, pf, handle, { at: now(), count, ...(sourceId ? { sourceId } : {}) });
      seen.add(key);
    };
  }

  async function refreshMissingAudience(accounts: readonly Account[], at: number) {
    for (const acct of accounts) {
      const { target, pf = "x", handle } = acct;
      if (pf === "wx" || activeStops.has(target)) continue;
      const progress = stateStore.syncProgress(target, pf === "ins" ? `ins:${handle}` : handle);
      if (!progress.attempted || (progress.retryAt ?? 0) > at || at - Math.max(progress.attempted, progress.historyAttempted) < 15 * MINUTE)
        continue;
      const key = followerCursor(pf, handle);
      const attempted = stateStore.getCursor?.(key)?.lastFetchedAt;
      if (attempted && at - attempted < DAY) continue;
      const last = stateStore.followerHistory(target, pf, handle, at).at(-1);
      if (last && at - last.at < DAY) continue;
      const token = { cancelled: false };
      activeStops.set(target, token);
      try {
        const active = () => !stopped && !token.cancelled && Boolean(readLive(config.autoSyncMs));
        const env = adapters(opts.city, randomUUID(), () => {
          if (!active()) throw new ProviderError("Echo", 429, "automatic sync paused");
          chargeDiscovery(true);
          stateStore.putCursor?.(key, { sinceAt: 0, lastFetchedAt: at });
        });
        await fetchFollowerProfile(pf, handle, {
          ...env,
          onFollowers: observe(target, (platform, acctName) => active() && pf === platform && handle === acctName),
        });
      } finally {
        activeStops.delete(target);
      }
      return;
    }
  }

  let stopped = false;
  let syncing = false;
  const attemptedBareXKeys = new Set<string>();
  let repairInFlight: Promise<number> | undefined;

  async function runRepairBareXMentionsPass(): Promise<number> {
    if (stopped) return 0;
    const byKey = new Map<string, EchoStoredMention[]>();
    for (const m of stateStore.listMentions()) {
      if (!/^x:\d+$/.test(m.key)) continue;
      if (m.title?.trim()) continue;
      if (!m.quote?.trim() || !isBareXArticleOrShortlink(m.quote)) continue;
      if (attemptedBareXKeys.has(m.key)) continue;
      const existing = byKey.get(m.key);
      if (existing) {
        existing.push(m);
      } else if (byKey.size < MAX_X_ARTICLE_ENRICH_PER_BATCH) {
        byKey.set(m.key, [m]);
      }
    }
    if (byKey.size === 0) return 0;
    for (const key of byKey.keys()) attemptedBareXKeys.add(key);

    const timeoutMs = readLive(config.timeoutMs);
    let repaired = 0;
    for (const [key, rows] of byKey) {
      if (stopped) break;
      const tweetId = key.slice(2);
      const handle = rows.map((r) => urlAccountHandleOf(r.url) || r.author || "").find(Boolean);
      const fx = await fetchFxTwitterTweet(tweetId, handle, fetcher, timeoutMs);
      if (!fx) continue;
      const nextTitle = fx.title?.trim().slice(0, 160);
      const richText = fx.text && !isBareXArticleOrShortlink(fx.text) ? fx.text.trim() : "";
      const nextQuote = (richText || nextTitle || "").slice(0, 200);
      if (!nextTitle && !nextQuote) continue;
      const capturedAt = now();
      for (const row of rows) {
        if (stopped) break;
        stateStore.upsertMention({
          ...row,
          target: row.target,
          updatedAt: Math.max(row.updatedAt, capturedAt),
          ...(nextTitle ? { title: nextTitle } : {}),
          ...(nextQuote ? { quote: nextQuote } : {}),
          ...(row.author ? {} : fx.author ? { author: fx.author.slice(0, 80) } : {}),
          ...(row.authorId ? {} : fx.authorId ? { authorId: fx.authorId.slice(0, 120) } : {}),
        });
      }
      repaired += 1;
    }
    return repaired;
  }

  function repairBareXMentions(): Promise<number> {
    if (repairInFlight) return repairInFlight;
    const p = runRepairBareXMentionsPass().finally(() => {
      if (repairInFlight === p) repairInFlight = undefined;
    });
    repairInFlight = p;
    return p;
  }

  async function syncDue() {
    const interval = readLive(config.autoSyncMs);
    if (stopped || syncing || !interval) return;
    syncing = true;
    try {
      await repairBareXMentions();
      if (stopped || !opts.autoAccounts) return;
      const key = keyOf("twitterapi");
      const igAvailable = Boolean(keyOf("tikhub"));
      const xAvailable = Boolean(key || igAvailable);
      const at = now();
      const { settings, usage } = stateStore.read();
      const remaining = automaticLimit(settings.perMonth) - (usage[monthKey(at)] ?? 0);
      const paidLimit = Math.min(remaining, settings.perEvent);
      const igAvailableNow = igAvailable && paidLimit > 0;
      const deduped = dedupeWatchedAccounts(opts.autoAccounts());
      const accounts = deduped.filter(({ pf, handle }) => {
        if (pf === "wx") return wechatReady(handle, paidLimit);
        if (pf === "ins") return igAvailableNow || settings.perEvent >= 2;
        return xAvailable && paidLimit > 0;
      });
      const cadence = Math.max(interval, 60 * MINUTE);
      const date = new Date(at);
      const days = Math.ceil((Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - at) / DAY);
      const projected =
        days *
        accounts.reduce((calls, a) => {
          if (a.pf === "wx") return calls + wechatCalls(a.handle);
          if (a.pf === "ins" && !igAvailableNow) return calls;
          return calls + 2 * Math.ceil(DAY / cadence) + 1;
        }, 0);
      const economize = remaining < projected;
      const job = nextSync(
        accounts.filter((a) => !activeStops.has(a.target)),
        stateStore,
        at,
        cadence,
        igAvailableNow,
      );
      if (!job) {
        if (paidLimit > 0 && remaining > days * dailySyncCalls(accounts, cadence))
          await refreshMissingAudience(
            accounts.filter((a) => a.pf !== "ins" || igAvailableNow).sort((a, b) => Number(b.pf === "ins") - Number(a.pf === "ins")),
            at,
          );
        return;
      }
      const igPaid =
        igAvailableNow &&
        (job.kind === "history" || !economize || !job.progress.paidAt || at - job.progress.paidAt >= DAY || settings.perEvent < 2);
      const groupAccounts: Account[] = [job];
      if (economize && job.kind === "recent" && !job.pf && !job.progress.incomplete) {
        const xAccounts = accounts.filter((a) => !a.pf && a.target === job.target);
        const handles = xAccounts.map((a) => a.handle);
        const start = Math.floor(handles.indexOf(job.handle) / 4) * 4;
        for (const acct of xAccounts.slice(start, start + 4)) {
          if (acct.handle !== job.handle && !stateStore.syncProgress(acct.target, acct.handle).incomplete) groupAccounts.push(acct);
        }
      }
      const group = groupAccounts.map((a) => a.handle);
      const targetsByHandle = new Map(groupAccounts.map((a) => [a.handle.toLowerCase(), accountTargetsOf(a)]));
      const limit =
        job.pf === "wx"
          ? Math.min(paidLimit, wechatCalls(job.handle))
          : job.pf === "ins" && (!igPaid || paidLimit >= 2)
            ? settings.perEvent
            : paidLimit;
      const token = { cancelled: false };
      activeStops.set(job.target, token);
      try {
        let count = 0;
        let enrichedXInSync = 0;
        const cancelled = () => stopped || token.cancelled || !readLive(config.autoSyncMs);
        const active = () => {
          const live = cancelled() ? [] : dedupeWatchedAccounts(opts.autoAccounts?.() ?? []);
          if (group.every((handle) => live.some((a) => a.handle === handle && a.pf === job.pf))) return true;
          token.cancelled = true;
          return false;
        };
        const env: EchoAdapterEnv = {
          ...(job.kind === "recent"
            ? { onFollowers: observe(job.target, (pf, h) => pf === (job.pf ?? "x") && group.includes(h) && !cancelled()) }
            : {}),
          ...adapters(opts.city, randomUUID(), () => {
            if (!active() || count >= limit) throw new ProviderError("Echo", 429, "automatic sync paused");
            chargeDiscovery(true);
            count++;
          }),
        };
        const threads: NormalizedCandidate[] = [];
        const save = async (rawItem: NormalizedCandidate) => {
          if (!active()) return;
          let item = rawItem;
          if (
            item.pf === "x" &&
            /^x:\d+$/.test(item.key) &&
            item.kind !== "reply" &&
            !item.title &&
            item.text?.trim() &&
            isBareXArticleOrShortlink(item.text) &&
            enrichedXInSync < MAX_X_ARTICLE_ENRICH_PER_BATCH &&
            !attemptedBareXKeys.has(item.key)
          ) {
            enrichedXInSync += 1;
            attemptedBareXKeys.add(item.key);
            const fx = await fetchFxTwitterTweet(
              item.key.slice(2),
              item.author || urlAccountHandleOf(item.url) || job.handle,
              fetcher,
              env.timeoutMs,
            );
            if (fx) item = mergeEnrichedXCandidate(item, fx);
          }
          const matchedTargets: readonly string[] =
            (item.author ? targetsByHandle.get(item.author.trim().replace(/^@+/, "").toLowerCase()) : undefined) ?? accountTargetsOf(job);
          if (item.kind === "reply") {
            if (item.role === "person" && item.replyTo) persistMention(matchedTargets, { ...item, ai: "y" }, at);
            return;
          }
          if (item.pf === "x") threads.push(item);
          if (job.kind === "history" && !job.pf) {
            const allPresent = matchedTargets.every((t) => {
              const prev = stateStore.getMention(t, item.key);
              return prev?.role === "own" && prev.ai === "y";
            });
            if (allPresent) return;
          }
          persistMention(matchedTargets, { ...item, ai: "y", role: "own" }, at);
        };
        if (job.pf === "wx") {
          await syncWeChat(job, stateStore, env, at, limit, save, active);
        } else if (job.pf === "ins") {
          const instagramEnv: EchoAdapterEnv = {
            ...env,
            keyOf: (p) => (p === "tikhub" && !igPaid ? undefined : env.keyOf(p)),
            fetcher: async (input, init) => {
              if (!active() || count >= limit) throw new ProviderError("Echo", 429, "automatic sync paused");
              count++;
              return env.fetcher(input, init);
            },
          };
          const spare = remaining - days * dailySyncCalls(accounts, cadence);
          await syncInstagram(job, stateStore, instagramEnv, at, limit, save, cancelled, spare > 2);
        } else if (key) {
          const api = twitterApi(key, env.paidFetch?.("twitterapi") ?? env.fetcher, env.timeoutMs, env.onFollowers);
          if (group.length > 1) await syncGroup(job.target, group, stateStore, api, at, limit, save, cancelled);
          else await syncAccount(job, stateStore, api, at, limit, save, cancelled);
          const reserve = economize ? days * dailySyncCalls(accounts, cadence) : projected;
          if (count < limit && remaining - count > reserve && active()) {
            const { replies } = await fetchAccountPostReplies("x", threads, 1, env, {
              offset: Math.floor(at / (job.kind === "recent" ? cadence : DAY)),
            });
            for (const reply of replies) await save(reply);
          }
        } else {
          const thXKey = keyOf("tikhub");
          if (thXKey) {
            const posts = await xAccountPostsTikHub(
              job.handle,
              { fromMs: at - 90 * DAY, toMs: at, maxCalls: Math.max(1, Math.min(2, limit)) },
              thXKey,
              env.paidFetch?.("tikhub") ?? env.fetcher,
              env.timeoutMs,
              env.onFollowers,
            );
            for (const post of posts) await save(post);
            stateStore.saveSyncProgress(job.target, job.handle, {
              ...job.progress,
              attempted: at,
              refreshed: at,
              count: posts.length,
              coverage: "recent",
              retryAt: 0,
              paidAt: at,
              incomplete: false,
            });
          }
        }
        const syncedCh = job.pf ?? "x";
        const prevJob = stateStore.getJob(job.target);
        if (prevJob && (prevJob.state === "done" || prevJob.state === "failed")) {
          const hadFailedCh = prevJob.channels.some((c) => c.id === syncedCh && c.status === "failed");
          if (hadFailedCh) {
            const nextChannels = prevJob.channels.map((c) =>
              c.id === syncedCh && c.status === "failed" ? { id: c.id, status: "done" as const, found: c.found } : c,
            );
            const anyStillFailed = nextChannels.some((c) => c.status === "failed");
            const { error: prevErr, ...restJob } = prevJob;
            stateStore.putJob({
              ...restJob,
              state: anyStillFailed ? prevJob.state : "done",
              ...(anyStillFailed && prevErr ? { error: prevErr } : {}),
              channels: nextChannels,
            });
          }
        }
      } catch (err) {
        if (!stopped && !token.cancelled) {
          if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
            if (!job.pf && err.provider.toLowerCase() === "twitterapi") markInvalid("twitterapi", true);
            if (!job.pf && err.provider.toLowerCase() === "tikhub") markInvalid("tikhub", true);
            if (job.pf === "wx" && err.provider.toLowerCase() === "justoneapi") markInvalid("justoneapi", true);
            if (job.pf === "ins" && igPaid && err.provider.toLowerCase() === "tikhub") markInvalid("tikhub", true);
          }
          if (job.pf === "wx" && err instanceof ProviderError) throw new ProviderError(err.provider, err.status);
          throw err;
        }
      } finally {
        activeStops.delete(job.target);
      }
    } finally {
      syncing = false;
    }
  }

  const authWard = ward(is, [config.who, "resident", "coordinator"]);
  const coordWard = ward(is, ["coordinator"]);

  const checkTargetAllowed = (asker: string | undefined, target: string): void => {
    if (!is(asker, "coordinator") && !opts.canManageTarget?.(asker, target)) {
      throw new SvcFailure("deny", "not authorized to manage this target");
    }
  };

  const built = provider(
    description,
    {
      async state() {
        return buildServiceState(opts.autoAccounts?.() ?? []);
      },

      async snapshot(input, callCtx) {
        const rawZone = input.zone !== undefined ? Number(input.zone) : 0;
        const zone = Number.isFinite(rawZone) ? Math.trunc(rawZone) : 0;
        if (opts.storage && opts.cities && opts.root) {
          const at = now();
          const stateRev = stateStore.revision?.();
          let cacheKey: string | undefined;
          if (stateRev !== undefined) {
            const ledgerStamp = cityLedgerCacheStamp(opts.storage, opts.city);
            if (!ledgerStamp.endsWith(":1")) {
              cacheKey = [
                ledgerStamp,
                stateRev,
                providerConfigRev,
                readLive(config.autoSyncMs),
                cityRolesStamp(opts.cities, opts.city),
                socialOAuthStamp(opts.root, opts.city),
                zone,
                callCtx.asker ?? "",
                Math.floor(at / SNAPSHOT_TIME_BUCKET_MS),
              ].join("|");
              const hit = snapshotCache.get(cacheKey);
              if (hit !== undefined) return { snapshot: hit };
            }
          }
          const payload = computeEchoSnapshot({
            storage: opts.storage,
            cities: opts.cities,
            root: opts.root,
            city: opts.city,
            stateStore,
            asker: callCtx.asker,
            zone,
            now: at,
            buildServiceState,
          });
          const serialized = JSON.stringify(payload);
          if (cacheKey && !cityLedgerCacheStamp(opts.storage, opts.city).endsWith(":1")) {
            if (snapshotCache.size >= MAX_SNAPSHOT_CACHE) {
              const oldest = snapshotCache.keys().next().value;
              if (oldest !== undefined) snapshotCache.delete(oldest);
            }
            snapshotCache.set(cacheKey, serialized);
          }
          return { snapshot: serialized };
        }
        const service = buildServiceState(opts.autoAccounts?.() ?? []);
        return {
          snapshot: JSON.stringify(fallbackSnapshot(opts.city, callCtx.asker, is(callCtx.asker, "coordinator"), service)),
        };
      },

      async putlink(input, callCtx) {
        const target = String(input.target).trim();
        const rawUrl = String(input.url).trim();
        if (!target || !rawUrl) throw new SvcFailure("bad", "target and url are required");
        checkTargetAllowed(callCtx.asker, target);
        const parsed = parseExternalUrl(rawUrl);
        if (!parsed) throw new SvcFailure("blocked", "Enter a link that starts with http:// or https://.");
        const asker = callCtx.asker ?? "anon";
        inspectAllowance.take([asker, config.inspectPerMinute]);
        let item: NormalizedCandidate = {
          key: parsed.key,
          url: parsed.url,
          pf: parsed.pf,
          ...(parsed.inferredAt !== undefined ? { at: parsed.inferredAt } : {}),
        };
        try {
          item = await inspectExternalUrl(parsed.url, adapters(callCtx.asker, randomUUID()));
        } catch (err) {
          if (err instanceof SvcFailure && err.word === "blocked") throw err;
        }
        const rawAccountKey = typeof input.accountKey === "string" ? input.accountKey.trim() : "";
        const accountHandle = rawAccountKey.includes(":") ? rawAccountKey.slice(rawAccountKey.indexOf(":") + 1).trim() : "";
        const explicitRole =
          input.role === "own" || input.role === "org" || input.role === "person" ? input.role : rawAccountKey ? "own" : item.role;
        const explicitStance =
          input.stance === "support" || input.stance === "extend" || input.stance === "critique" || input.stance === "question"
            ? input.stance
            : item.stance;
        const enriched: NormalizedCandidate = {
          ...item,
          key: parsed.key,
          url: parsed.url,
          pf: parsed.pf,
          ...(!item.author && accountHandle ? { author: accountHandle } : {}),
          ...(explicitRole ? { role: explicitRole } : {}),
          ...(explicitStance ? { stance: explicitStance } : {}),
          ...(typeof input.step === "string" && input.step.trim() ? { step: input.step.trim() } : {}),
          ...(typeof input.topic === "string" && input.topic.trim() ? { topic: input.topic.trim() } : {}),
          ...(typeof input.replyTo === "string" && input.replyTo.trim() ? { replyTo: input.replyTo.trim() } : {}),
          ai: "y",
        };
        persistMention([target], enriched, now(), "hand", callCtx.asker ?? opts.city);
        return { key: enriched.key, item: candidateToValue(enriched) };
      },

      async importreels(input, callCtx) {
        const target = String(input.target).trim();
        if (!target) throw new SvcFailure("bad", "target is required");
        checkTargetAllowed(callCtx.asker, target);
        if (!Array.isArray(input.items) || input.items.length === 0) throw new SvcFailure("bad", "items are required");
        if (input.items.length > 100) throw new SvcFailure("big", "at most 100 reel items per import");
        let updated = 0;
        const capturedAt = now();
        for (const row of input.items) {
          const key = String(row.key).trim();
          const plays = Number(row.plays);
          const at = Number(row.at);
          if (!key || !Number.isSafeInteger(plays) || plays < 0 || !Number.isSafeInteger(at) || at <= 0) continue;
          const prev = stateStore.getMention(target, key);
          if (!prev || prev.pf !== "ins") throw new SvcFailure("bad", "Choose confirmed Instagram Reels and use current play counts.");
          const knownViews = (prev.snaps ?? []).filter((s) => s.views !== undefined);
          if (knownViews.some((s) => s.at === at && s.views === plays)) continue;
          if (knownViews.some((s) => s.at >= at)) {
            throw new SvcFailure("bad", "Choose confirmed Instagram Reels and use current play counts.");
          }
          stateStore.upsertMention({
            ...prev,
            target,
            updatedAt: Math.max(capturedAt, at),
            snaps: [{ at, views: plays }],
          });
          updated++;
        }
        return { updated };
      },

      async key(input) {
        const p = String(input.provider).trim();
        if (!isProvider(p)) throw new SvcFailure("bad", `unknown provider ${p}`);
        const clean = String(input.key).trim();
        if (clean.length > 400) throw new SvcFailure("big", "key is too long");
        keyStore.write(`echo.${p}`, clean || undefined);
        if (p === "neynar") keyStore.write("farcaster.apiKey", clean || undefined);
        stateStore.markProviderInvalid(p, false);
        providerConfigRev += 1;
        opts.onKeyChanged?.(`echo.${p}`);
        if (p === "neynar") opts.onKeyChanged?.("farcaster.apiKey");
        return {
          channels: listChannels(),
          providers: listProviders(),
        };
      },

      async caps(input) {
        const perEvent = Number(input.run);
        const perMonth = Number(input.month);
        if (!Number.isFinite(perEvent) || perEvent < 1 || perEvent > 500) {
          throw new SvcFailure("bad", "run cap must be between 1 and 500");
        }
        if (!Number.isFinite(perMonth) || perMonth < 1 || perMonth > 50_000) {
          throw new SvcFailure("bad", "month cap must be between 1 and 50000");
        }
        const settings = stateStore.writeSettings({ perEvent, perMonth });
        providerConfigRev += 1;
        return { caps: { run: settings.perEvent, month: settings.perMonth } };
      },

      async inspect(input, callCtx) {
        const asker = callCtx.asker ?? "anon";
        inspectAllowance.take([asker, config.inspectPerMinute]);
        const item = await inspectExternalUrl(String(input.url), adapters(callCtx.asker, randomUUID()));
        return { item: candidateToValue(item) };
      },

      async revisit(input, callCtx) {
        const asker = callCtx.asker ?? "anon";
        const target = typeof input.target === "string" ? input.target.trim() : "";
        if (target) checkTargetAllowed(callCtx.asker, target);
        if (input.items.length === 0) return { items: [], ...(target ? { updated: 0 } : {}) };
        if (input.items.length > 20) throw new SvcFailure("big", "revisit takes at most 20 items at once");
        inspectAllowance.take([asker, config.inspectPerMinute]);
        const out: ReturnType<typeof candidateToValue>[] = [];
        const adapterEnv = adapters(callCtx.asker, randomUUID());
        const capturedAt = now();
        let updated = 0;
        for (const reqItem of input.items) {
          try {
            const refreshed = await inspectExternalUrl(String(reqItem.url), adapterEnv);
            const normalized: NormalizedCandidate = { ...refreshed, key: String(reqItem.key), pf: String(reqItem.pf) };
            out.push(candidateToValue(normalized));
            if (target) {
              const prev = stateStore.getMention(target, normalized.key);
              const snap: EchoStoredSnap = {
                at: capturedAt,
                ...(normalized.metrics && normalized.metrics.length > 0
                  ? { n: normalized.metrics.map((m) => [m.kind, m.count] as const) }
                  : {}),
                ...(normalized.views !== undefined ? { views: normalized.views } : {}),
                ...(normalized.floor ? { floor: true } : {}),
                ...(normalized.gone ? { gone: true } : {}),
              };
              const hasSnap = Object.keys(snap).length > 1;
              const authorChanged = Boolean(normalized.author && normalized.author !== prev?.author);
              const titleChanged = Boolean(normalized.title && normalized.title !== prev?.title);
              const quoteChanged = Boolean(normalized.text && normalized.text !== prev?.quote);
              const atChanged = normalized.at !== undefined && Math.round(normalized.at) !== prev?.at;
              if (!hasSnap && !authorChanged && !titleChanged && !quoteChanged && !atChanged) continue;
              stateStore.upsertMention({
                ...(prev ?? {
                  target,
                  key: normalized.key,
                  url: normalized.url,
                  pf: normalized.pf,
                  via: "search",
                  by: callCtx.asker ?? opts.city,
                  updatedAt: capturedAt,
                }),
                target,
                url: normalized.url || prev?.url || String(reqItem.url),
                pf: normalized.pf || prev?.pf || String(reqItem.pf),
                updatedAt: capturedAt,
                ...(normalized.at !== undefined ? { at: Math.round(normalized.at) } : {}),
                ...(normalized.author ? { author: normalized.author.slice(0, 80) } : {}),
                ...(normalized.title ? { title: normalized.title.slice(0, 160) } : {}),
                ...(normalized.text ? { quote: normalized.text.slice(0, 200) } : {}),
                ...(hasSnap ? { snaps: [snap] } : {}),
              });
              updated++;
            }
          } catch {}
        }
        return { items: out, ...(target ? { updated } : {}) };
      },

      async start(input, callCtx) {
        let callsUsed = 0;
        const eventRef = String(input.event).trim();
        const title = String(input.title).trim();
        if (!eventRef || !title) throw new SvcFailure("bad", "event and title are required");
        checkTargetAllowed(callCtx.asker, eventRef);
        if (activeStops.has(eventRef)) throw new SvcFailure("busy", "a discovery run for this event is already in progress");

        const cur = stateStore.read();
        const m = monthKey(now());
        const usedMonth = cur.usage[m] ?? 0;
        const remainingMonth = cur.settings.perMonth - usedMonth;
        const requestedMax = Math.max(1, Math.min(cur.settings.perEvent, Number(input.max) || cur.settings.perEvent));
        const requested = [...new Set(input.channels.map(String))].filter(isChannel);
        const publicInstagram = requested.includes("ins") && !keyOf("tikhub");
        if (remainingMonth <= 0 && !publicInstagram) {
          throw new SvcFailure("full", "monthly discovery call quota reached");
        }
        const hardCap = publicInstagram ? requestedMax : Math.min(requestedMax, remainingMonth);
        let readingMeteredTikHub = false;
        const adapterEnv: EchoAdapterEnv = {
          onFollowers: observe(
            eventRef,
            (pf, h) =>
              !token.cancelled && watchKind === "creator" && searchableRefs.some((r) => r.pf === pf && r.handle.toLowerCase() === h),
          ),
          ...adapters(callCtx.asker, randomUUID(), (id) => {
            if (token.cancelled) throw new ProviderError("Echo", 429, "stopped");
            chargeDiscovery(false);
            if (id === "twitterapi" || (id === "tikhub" && readingMeteredTikHub)) callsUsed++;
          }),
        };

        if (requested.length === 0) throw new SvcFailure("bad", "select at least one channel");
        const searchEngines = CHANNEL_CATALOG.filter(
          (c) => c.group === "web" && !requested.includes(c.id) && activeProviderFor(c.id, adapterEnv.keyOf),
        ).map((c) => c.id);
        const singleCreator = input.kind === "creator" && requested.length === 1;
        const linkedX =
          singleCreator &&
          requested[0] === "x" &&
          input.links.length > 0 &&
          !input.accounts.length &&
          !input.queries.length &&
          !input.terms.length;
        const chosen = linkedX || (singleCreator && requested[0] === "ins") ? requested : [...requested, ...searchEngines];

        const watchKind: "event" | "creator" = input.kind === "creator" ? "creator" : "event";
        const startMs = Number(input.start);
        const endMs = input.end !== undefined ? Number(input.end) : startMs;
        const fromMs = watchKind === "creator" ? now() - 90 * DAY : startMs - 7 * DAY;
        const toMs = watchKind === "creator" ? now() + DAY : Math.max(endMs, startMs) + 30 * DAY;

        const terms = input.terms
          .map((t) => String(t).trim())
          .filter((t) => Boolean(t) && (watchKind !== "creator" || !isPublicPlatformDomain(t)))
          .slice(0, 12);
        const exclude = (input.exclude ?? [])
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 16);
        const accountRefs = input.accounts
          .map((a) => String(a).trim())
          .filter(Boolean)
          .slice(0, 24)
          .map(parseAccountRef);
        const searchableRefs = accountRefs.filter((r) => !r.linkOnly);
        const accounts = accountRefs.map((r) => (r.pf ? `${r.pf}:${r.handle}` : r.handle));
        const domains = (input.domains ?? [])
          .map((d) => String(d).trim())
          .filter((d) => Boolean(d) && !isPublicPlatformDomain(d))
          .slice(0, 8);
        const links = input.links
          .map((l) => String(l).trim())
          .filter(Boolean)
          .slice(0, 8);
        const queries = input.queries
          .map((q) => String(q).trim())
          .filter((q) => Boolean(q) && (watchKind !== "creator" || !isPublicPlatformDomain(q)))
          .slice(0, 8);
        const speakers = (input.speakers ?? [])
          .map((s) => String(s).trim())
          .filter(Boolean)
          .slice(0, 8);
        const place = input.place ? String(input.place).trim() : "";
        const about = input.about ? String(input.about).trim().slice(0, 500) : "";

        const channelStates: EchoJobChannelState[] = chosen.map((id) => ({ id, status: "queued", found: 0 }));
        let jobRecord: EchoJobRecord = {
          event: eventRef,
          state: "running",
          at: now(),
          calls: 0,
          maxCalls: hardCap,
          found: 0,
          kept: 0,
          unsure: 0,
          excluded: 0,
          channels: channelStates,
          items: [],
        };
        stateStore.putJob(jobRecord);

        const token = { cancelled: false };
        activeStops.set(eventRef, token);

        const runAsync = async (): Promise<void> => {
          const collected: NormalizedCandidate[] = [];
          const accountKeys = new Set<string>();
          const pendingCursors = new Map<string, EchoAccountCursor & { channel: EchoChannelId }>();
          const accountRefreshes = new Map<string, { channel: EchoChannelId; count: number }>();

          const updateJob = (patch: Partial<EchoJobRecord>): void => {
            jobRecord = { ...jobRecord, ...patch };
            stateStore.putJob(jobRecord);
          };

          const searchAccounts = searchableRefs.map((r) => r.handle).filter((h) => !h.startsWith("biz-") && !isPublicPlatformDomain(h));
          const searchTerms =
            queries.length > 0
              ? queries
              : watchKind === "creator"
                ? [...terms, ...domains, ...searchAccounts.map((a) => `@${a}`)].filter(Boolean)
                : terms.length > 0
                  ? terms
                  : [title];
          const evCtx = { kind: watchKind, title, start: startMs, end: endMs, place, speakers, terms, exclude, accounts, domains, links };

          try {
            for (let idx = 0; idx < chosen.length; idx++) {
              const ch = chosen[idx] as EchoChannelId;
              if (token.cancelled || callsUsed >= hardCap) {
                channelStates[idx] = { id: ch, status: "skipped", found: 0, why: token.cancelled ? "stopped" : "quota cap reached" };
                updateJob({ channels: [...channelStates] });
                continue;
              }
              const prov = activeProviderFor(ch, adapterEnv.keyOf);
              if (!prov) {
                channelStates[idx] = { id: ch, status: "skipped", found: 0, why: "no key configured" };
                updateJob({ channels: [...channelStates] });
                continue;
              }
              channelStates[idx] = { id: ch, status: "running", found: 0 };
              updateJob({ channels: [...channelStates] });

              let chFound = 0;
              try {
                const chAccounts = searchableRefs
                  .filter((r) => (r.pf === undefined || r.pf === ch) && !r.handle.startsWith("biz-"))
                  .map((r) => r.handle);
                const chQueries =
                  ch === "bocha" || ch === "brave" || ch === "tavily" || ch === "exa" || ch === "sogou"
                    ? searchTerms.slice(0, 3)
                    : watchKind === "creator"
                      ? [...new Set([...chAccounts.slice(0, 4), ...terms.slice(0, 2)])].filter(Boolean)
                      : [...terms.slice(0, 2), ...searchAccounts.slice(0, 1)].filter(Boolean);
                const effectiveQueries = ch === "ins" ? [] : chQueries.length > 0 ? chQueries : [title];
                readingMeteredTikHub = ch === "ins" || (ch === "x" && prov === "tikhub");

                if (ch === "ins" && (watchKind !== "creator" || !searchableRefs.some((ref) => ref.pf === "ins"))) {
                  channelStates[idx] = { id: ch, status: "skipped", found: 0, why: "no Instagram account" };
                  updateJob({ channels: [...channelStates] });
                  continue;
                }
                if (linkedX) {
                  if (prov !== "twitterapi") throw new Error("TwitterAPI required for X replies");
                  const parents = twitterReplyParents(links, eventRef, fromMs, (k) =>
                    storedMentionToMap(stateStore.getMention(eventRef, k) ?? stateStore.findMentionByKey(k)),
                  );
                  if (!parents.length) throw new Error("No confirmed X posts for this watch in the past 90 days");
                  for (const parent of parents) accountKeys.add(parent.key);
                  let issue: ProviderError | undefined;
                  const { replies } = await fetchAccountPostReplies("x", parents, hardCap - callsUsed, adapterEnv, {
                    targeted: true,
                    onPartial: (error) => {
                      issue = error;
                    },
                  });
                  collected.push(...replies);
                  chFound = replies.length;
                  if (issue) throw issue;
                  channelStates[idx] = { id: ch, status: "done", found: replies.length };
                  updateJob({ calls: callsUsed, found: collected.length, channels: [...channelStates] });
                  continue;
                }
                const twitterAccounts = new Map<string, string | undefined>();
                let hadAccountSync = false;
                if (watchKind === "creator" && accountFetchSupported(ch, adapterEnv.keyOf)) {
                  const refs = searchableRefs.filter((r) => r.pf === ch);
                  hadAccountSync = refs.length > 0;
                  const twitter = ch === "x" && (prov === "twitterapi" || prov === "tikhub");
                  const batches: NormalizedCandidate[][] = [];
                  let accountError: ProviderError | undefined;
                  for (const [i, refItem] of refs.entries()) {
                    if (token.cancelled) break;
                    const remaining = hardCap - callsUsed;
                    if (twitter && remaining < 1) throw accountError ?? new Error("quota cap reached before all X accounts were read");
                    if (ch === "ins" && remaining < (prov === "open" ? 2 : 1))
                      throw new Error("quota cap reached before all Instagram accounts were read");
                    if (!twitter && ch !== "ins" && remaining < 2) break;
                    if (!twitter && ch !== "ins") callsUsed += 2;

                    const cursorKey = `${ch}:${refItem.handle.toLowerCase()}`;
                    const cursor = stateStore.getCursor?.(cursorKey);
                    const overlap = twitter ? 7 * DAY : DAY;
                    const accountFromMs = cursor && ch !== "ins" ? Math.max(fromMs, cursor.sinceAt - overlap) : fromMs;
                    const fetchHandle = ch === "wx" && cursor?.sourceId ? cursor.sourceId : refItem.handle;
                    let own: NormalizedCandidate[];
                    let discoveredSourceId = cursor?.sourceId;
                    try {
                      own = await fetchAccountPosts(
                        ch,
                        fetchHandle,
                        {
                          onReply: (item) => {
                            collected.push(item);
                          },
                          fromMs: accountFromMs,
                          toMs: twitter || ch === "ins" ? now() : toMs,
                          maxCalls: Math.ceil(remaining / (refs.length - i)),
                          ...(twitter && cursor?.sourceId ? { sourceId: cursor.sourceId } : {}),
                          onSourceId: (id) => {
                            discoveredSourceId = id;
                          },
                          onPartial: (err) => {
                            accountError ??= err;
                          },
                        },
                        ch === "ins"
                          ? {
                              ...adapterEnv,
                              fetcher: async (inputUrl, init) => {
                                if (token.cancelled || callsUsed >= hardCap) throw new ProviderError("Echo", 429, "discovery stopped");
                                callsUsed++;
                                return adapterEnv.fetcher(inputUrl, init);
                              },
                            }
                          : adapterEnv,
                      );
                    } catch (err) {
                      if (!twitter || !(err instanceof ProviderError) || [401, 403, 429].includes(err.status)) throw err;
                      accountError ??= err;
                      continue;
                    }
                    let newestAt = cursor?.sinceAt ?? 0;
                    for (const post of own) {
                      accountKeys.add(post.key);
                      if (post.at !== undefined && post.at > newestAt) newestAt = post.at;
                      if (post.authorId && ch !== "ins") discoveredSourceId = post.authorId;
                    }
                    if (twitter) twitterAccounts.set(refItem.handle.toLowerCase(), discoveredSourceId);
                    if (ch === "ins" || twitter)
                      accountRefreshes.set(ch === "ins" ? cursorKey : refItem.handle.toLowerCase(), {
                        channel: ch,
                        count: new Set(own.map((p) => p.key)).size,
                      });
                    if (newestAt > 0 || own.length > 0) {
                      pendingCursors.set(cursorKey, {
                        channel: ch,
                        sinceAt: newestAt > 0 ? newestAt : now(),
                        lastFetchedAt: now(),
                        ...(discoveredSourceId ? { sourceId: discoveredSourceId } : {}),
                      });
                    }
                    chFound += own.length;
                    collected.push(...own);
                    if (twitter && own.length > 0) batches.push(own);
                    updateJob({ calls: callsUsed, found: collected.length });
                  }
                  if (accountError) throw accountError;
                  for (const posts of batches) {
                    if (token.cancelled || callsUsed >= hardCap) break;
                    const fetched = await fetchAccountPostReplies(ch, posts, Math.min(3, hardCap - callsUsed), adapterEnv);
                    chFound += fetched.replies.length;
                    collected.push(...fetched.replies);
                    updateJob({ calls: callsUsed, found: collected.length });
                  }
                }

                for (let qi = 0; qi < effectiveQueries.length; qi++) {
                  if (token.cancelled || callsUsed >= hardCap) break;
                  const q = effectiveQueries[qi] as string;
                  if (prov !== "twitterapi" && !(ch === "x" && prov === "tikhub")) callsUsed += 1;
                  let hits: NormalizedCandidate[];
                  try {
                    hits = await searchChannel(
                      ch,
                      { query: q, fromMs, toMs: twitterAccounts.size ? now() : toMs, twitterAccounts },
                      adapterEnv,
                    );
                  } catch (searchErr) {
                    if (hadAccountSync && searchErr instanceof ProviderError) break;
                    throw searchErr;
                  }
                  chFound += hits.length;
                  collected.push(...hits);
                  updateJob({ calls: callsUsed, found: collected.length });
                  if (qi === 0 && hits.length >= 10) {
                    const prelimHits = hits.filter((h) => evaluateCandidateEvidence(h, evCtx).ai !== "n").length;
                    if (prelimHits / hits.length < 0.1) break;
                  }
                }
                if (prov !== "open" && isProvider(prov) && !stateStore.isProviderInvalid(prov)) {
                  markInvalid(prov, false);
                }
                channelStates[idx] = {
                  id: ch,
                  status: "done",
                  found: chFound,
                  ...(ch === "ins" && prov === "open" ? { why: "public profile only" } : {}),
                };
              } catch (err) {
                if (err instanceof ProviderError && [401, 403, 410].includes(err.status) && prov !== "open" && isProvider(prov)) {
                  markInvalid(prov, true);
                }
                const why = cleanErrorWhy(err);
                channelStates[idx] = { id: ch, status: "failed", found: chFound, why };
              }
              updateJob({ calls: callsUsed, found: collected.length, channels: [...channelStates] });
            }

            updateJob({ state: "judging" });
            const deduped = deduplicateCandidates(collected);
            const preJudged = deduped.map((c) =>
              accountKeys.has(c.key)
                ? { ...c, role: "own" as const, ai: "y" as const }
                : c.replyTo && accountKeys.has(c.replyTo)
                  ? {
                      ...c,
                      role: c.role ?? ("person" as const),
                      ai: "y" as const,
                      ...((c.quote ?? c.text) ? { quote: (c.quote ?? c.text ?? "").slice(0, 160) } : {}),
                    }
                  : evaluateCandidateEvidence(c, evCtx),
            );

            const yes = preJudged.filter((c) => c.ai === "y");
            const no = preJudged.filter((c) => c.ai === "n");
            const rawUnsure = preJudged.filter((c) => c.ai === "u");

            const summaryText = `Title: ${title}\nLocation: ${place}\nSpeakers: ${speakers.join(", ")}\nKeywords: ${terms.join(", ")}\nAbout: ${about}`;
            const refinedUnsure = token.cancelled ? rawUnsure : await refineUncertainWithAi(rawUnsure, summaryText, adapterEnv);

            const rawFinalYes = [...yes, ...refinedUnsure.filter((c) => c.ai === "y")];
            const finalUnsure = refinedUnsure.filter((c) => c.ai === "u");
            const finalExcludedCount = no.length + refinedUnsure.filter((c) => c.ai === "n").length;

            const capturedAt = now();
            let finalYes: readonly NormalizedCandidate[] = rawFinalYes;
            if (watchKind === "event" && rawFinalYes.length > 0) {
              const drafted = await synthesizeEventDraft(rawFinalYes, summaryText, startMs > 0 ? startMs : capturedAt, adapterEnv);
              finalYes = drafted.items;
              if (drafted.steps.length > 0 || drafted.viewpoints.length > 0) {
                stateStore.putDraft({
                  target: eventRef,
                  updatedAt: capturedAt,
                  steps: drafted.steps.map((s) => ({ id: s.id, date: s.date, title: s.title, ...(s.desc ? { desc: s.desc } : {}) })),
                  viewpoints: drafted.viewpoints.map((v) => ({
                    id: v.id,
                    stance: v.stance,
                    title: v.title,
                    ...(v.desc ? { desc: v.desc } : {}),
                  })),
                });
              }
            } else if (watchKind === "creator" && !linkedX && rawFinalYes.length > 0) {
              const linked = assignCreatorReplies(rawFinalYes);
              const externalOnly = linked.filter((c) => c.role !== "own");
              if (externalOnly.length > 0) {
                const drafted = await synthesizeEventDraft(externalOnly, summaryText, capturedAt, adapterEnv);
                const byKey = new Map(drafted.items.map((it) => [it.key, it]));
                finalYes = linked.map((it) => {
                  const hit = byKey.get(it.key);
                  return hit ? { ...it, ...(hit.stance ? { stance: hit.stance } : {}), ...(hit.topic ? { topic: hit.topic } : {}) } : it;
                });
                if (drafted.viewpoints.length > 0) {
                  stateStore.putDraft({
                    target: eventRef,
                    updatedAt: capturedAt,
                    viewpoints: drafted.viewpoints.map((v) => ({
                      id: v.id,
                      stance: v.stance,
                      title: v.title,
                      ...(v.desc ? { desc: v.desc } : {}),
                    })),
                  });
                }
              } else {
                finalYes = linked;
              }
            }

            const survivors = [...finalYes, ...finalUnsure];
            if (finalUnsure.length > 0) {
              stateStore.putStaging?.(eventRef, finalUnsure, capturedAt);
            }
            let written = 0;
            for (const item of survivors) {
              if (token.cancelled) break;
              persistMention([eventRef], item, capturedAt);
              written++;
            }
            const successful = new Set(channelStates.filter((c) => c.status === "done").map((c) => c.id));
            if (!token.cancelled) {
              for (const [id, refresh] of accountRefreshes) {
                if (!successful.has(refresh.channel)) continue;
                const previous = stateStore.syncProgress(eventRef, id);
                stateStore.saveSyncProgress(eventRef, id, {
                  ...previous,
                  refreshed: capturedAt,
                  count: refresh.count,
                  coverage: previous.coverage ?? "recent",
                });
              }
              for (const [cursorKey, { channel, ...cursor }] of pendingCursors) {
                if (successful.has(channel)) stateStore.putCursor?.(cursorKey, cursor);
              }
            }
            const failed =
              !token.cancelled && !requested.some((ch) => successful.has(ch))
                ? channelStates.find((c) => c.status === "failed")
                : undefined;
            const kept = Math.min(written, finalYes.length);
            updateJob({
              state: token.cancelled ? "stopped" : failed ? "failed" : "done",
              ...(failed ? { error: failed.why ?? "discovery run failed" } : {}),
              finishedAt: capturedAt,
              calls: callsUsed,
              found: deduped.length,
              kept,
              unsure: written - kept,
              excluded: finalExcludedCount,
              items: survivors.slice(0, written),
            });
          } catch (err) {
            updateJob({
              state: "failed",
              finishedAt: now(),
              error: err instanceof Error ? err.message.slice(0, 200) : "discovery run failed",
            });
          } finally {
            activeStops.delete(eventRef);
          }
        };

        void runAsync();
        return { job: jobToValue(jobRecord) };
      },

      async job(input) {
        const eventRef = String(input.event).trim();
        const found = stateStore.getJob(eventRef);
        return found ? { job: jobToValue(found) } : {};
      },

      async stop(input, callCtx) {
        const eventRef = String(input.event).trim();
        checkTargetAllowed(callCtx.asker, eventRef);
        const active = activeStops.get(eventRef);
        if (active) active.cancelled = true;
        const found = stateStore.getJob(eventRef);
        return found ? { job: jobToValue(found) } : {};
      },
    },
    undefined,
    {
      inspect: authWard,
      revisit: authWard,
      putlink: authWard,
      importreels: authWard,
      key: coordWard,
      caps: coordWard,
      start: authWard,
      stop: authWard,
    },
  );

  return {
    ...built,
    syncDue,
    repairBareXMentions,
    stopAll() {
      stopped = true;
      for (const tok of activeStops.values()) tok.cancelled = true;
      activeStops.clear();
    },
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const keyStore = cityKeys(root, city);
  const logger = ctx.logger(name);
  const stateStore = fileEchoStateStore(root, city, { perEvent: config.perEvent, perMonth: config.perMonth }, (m) => logger.warn(m));
  importLegacyEchoRecords(ctx.records.storage, city, stateStore);
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs, warn: (m) => logger.warn(m) });
  hub.bindContext(ctx);
  const ledger = ctx.quota.city.ai;
  if (ledger)
    ctx.effect(
      () => ledger.bindPrice("search", (id) => (isProvider(id) ? readLive(config.searchMicros)[id] : undefined)),
      "discovery unit prices",
    );
  const svc = echoProvider({
    city,
    config,
    keyStore,
    stateStore,
    storage: ctx.records.storage,
    cities: ctx.cities,
    root,
    hub,
    ledger,
    autoAccounts: () => readOrgAutoAccounts(ctx.records.storage, ctx.cities, root, city),
    onKeyChanged: (keyName) => ctx.emit("svc/key", keyName),
    is: (asker, who) => isWho(ctx, city, asker, who),
    canManageTarget: (asker, targetId) => isTargetAuthorized(ctx.records.storage, ctx.cities, root, city, asker, targetId, Date.now()),
  });
  ctx.svc.provide(city, svc);
  ctx.effect(() => {
    const warmTimer = setTimeout(() => {
      void svc
        .repairBareXMentions()
        .catch(() => undefined)
        .then(() => svc.call("snapshot", { zone: "480" }, { to: city }))
        .catch(() => undefined);
    }, 50);
    warmTimer.unref?.();
    const timer = setInterval(
      () => void svc.syncDue().catch((err) => logger.warn(err instanceof Error ? err.message : "Echo sync failed")),
      MINUTE,
    );
    timer.unref?.();
    return () => {
      clearTimeout(warmTimer);
      clearInterval(timer);
      svc.stopAll();
    };
  }, "echo jobs");
}
