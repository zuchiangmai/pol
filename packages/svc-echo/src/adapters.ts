import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { EchoChannelId, EchoProviderId } from "@pol/contract/svc/echo";
import { asArray, asObject, checkUrl, isPublicAddress, ProviderError, providerJson, SvcFailure, timedFetch } from "@pol/svc-kit";
import {
  accountPostsJustOne,
  inspectJustOneDetail,
  inspectTikHubDetail,
  metricPairs,
  parseEpochMs,
  searchJustOne,
  searchTikHub,
  stripHtmlTags,
  twitterTweetToCandidate,
  webRowsToCandidates,
  xAccountPostsTikHub,
  xProfileTikHub,
} from "./adapters-cn.ts";
import { type FollowerObserver, observeFollowers } from "./follower-profile.ts";
import { parseInstagramDetail } from "./instagram-detail.ts";
import { instagramHandle, instagramPosts } from "./instagram-feed.ts";
import {
  buildDeterministicEventDraft,
  type CandidateStance,
  type DraftProcessStep,
  type DraftViewpoint,
  extractXArticleAndText,
  isBareXArticleOrShortlink,
  type NormalizedCandidate,
  type ParsedTarget,
  parseExternalUrl,
  parseMetricCount,
  urlAccountHandleOf,
  verifyVerbatimQuote,
  xSnowflakeTime,
} from "./normalize.ts";
import { type AccountWindow, twitterAccountPosts, twitterApi, twitterSearchHit } from "./twitterapi.ts";

export interface ChannelMeta {
  readonly id: EchoChannelId;
  readonly group: "open" | "global" | "cn" | "web";
  readonly free: boolean;
  readonly providers: readonly EchoProviderId[];
}

export const CHANNEL_CATALOG: readonly ChannelMeta[] = [
  { id: "bsky", group: "open", free: true, providers: [] },
  { id: "hn", group: "open", free: true, providers: [] },
  { id: "github", group: "open", free: true, providers: ["github"] },
  { id: "mastodon", group: "open", free: true, providers: [] },
  { id: "reddit", group: "open", free: true, providers: [] },
  { id: "farcaster", group: "global", free: false, providers: ["neynar"] },
  { id: "ins", group: "global", free: true, providers: ["tikhub"] },
  { id: "x", group: "global", free: false, providers: ["twitterapi", "socialdata", "tikhub", "justoneapi"] },
  { id: "youtube", group: "global", free: false, providers: ["youtube"] },
  { id: "xhs", group: "cn", free: false, providers: ["justoneapi", "tikhub"] },
  { id: "wx", group: "cn", free: false, providers: ["justoneapi", "tikhub"] },
  { id: "weibo", group: "cn", free: false, providers: ["justoneapi", "tikhub"] },
  { id: "bili", group: "cn", free: false, providers: ["justoneapi", "tikhub"] },
  { id: "douyin", group: "cn", free: false, providers: ["justoneapi", "tikhub"] },
  { id: "zhihu", group: "cn", free: false, providers: ["justoneapi"] },
  { id: "sogou", group: "cn", free: false, providers: ["zhipu"] },
  { id: "bocha", group: "web", free: false, providers: ["bocha"] },
  { id: "brave", group: "web", free: false, providers: ["brave"] },
  { id: "tavily", group: "web", free: false, providers: ["tavily"] },
  { id: "exa", group: "web", free: false, providers: ["exa"] },
];

export interface SearchWindow {
  readonly twitterAccounts?: ReadonlyMap<string, string | undefined>;
  readonly query: string;
  readonly fromMs: number;
  readonly toMs: number;
}

export interface EchoAdapterEnv {
  readonly onFollowers?: FollowerObserver;
  readonly lastObserved?: (key: string) => number;
  readonly fetcher: typeof fetch;
  readonly timeoutMs: number;
  readonly aiBase: string;
  readonly aiModel: string;
  readonly keyOf: (provider: EchoProviderId) => string | undefined;
  readonly onProviderInvalid?: (provider: EchoProviderId) => void;
  readonly checkHostPublic?: (hostname: string) => Promise<boolean>;
  readonly paidFetch?: (id: EchoProviderId) => typeof fetch;
  readonly chatJson?: (system: string, user: string, maxTokens: number, purpose: "verification" | "summary") => Promise<string>;
}

function paid(env: EchoAdapterEnv, provider: EchoProviderId) {
  return env.paidFetch?.(provider) ?? env.fetcher;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export const MAX_X_ARTICLE_ENRICH_PER_BATCH = 4;

async function defaultHostPublic(hostname: string): Promise<boolean> {
  const bare = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!bare || bare === "localhost" || bare.endsWith(".localhost") || bare.endsWith(".local")) return false;
  if (isIP(bare)) return isPublicAddress(bare);
  try {
    const addrs = await lookup(bare, { all: true });
    return addrs.length > 0 && addrs.every((a) => isPublicAddress(a.address));
  } catch {
    throw new SvcFailure("unreachable", "cannot resolve host name");
  }
}

async function assertPublicUrl(rawUrl: string, env: EchoAdapterEnv): Promise<URL> {
  const parsed = checkUrl(rawUrl);
  if (!parsed) throw new SvcFailure("bad", "enter a valid http(s) URL");
  const checkFn = env.checkHostPublic ?? defaultHostPublic;
  const ok = await checkFn(parsed.hostname);
  if (!ok) throw new SvcFailure("blocked", "private or local addresses are not allowed");
  return parsed;
}

export async function fetchFxTwitterTweet(
  tweetId: string,
  handle: string | undefined,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate | undefined> {
  const cleanId = tweetId.trim();
  if (!/^\d{1,25}$/.test(cleanId)) return undefined;
  const cleanHandle = (handle ?? "").trim().replace(/^@+/, "");
  const screen = /^[A-Za-z0-9_]{1,30}$/.test(cleanHandle) && cleanHandle.toLowerCase() !== "i" ? cleanHandle : "i";
  const apiUrl = `https://api.fxtwitter.com/${encodeURIComponent(screen)}/status/${encodeURIComponent(cleanId)}`;
  try {
    const res = await timedFetch(
      "FxTwitter",
      fetcher,
      apiUrl,
      { headers: { accept: "application/json", "user-agent": "pol-echo" } },
      timeoutMs,
    );
    if (!res.ok) return undefined;
    const root = asObject(await providerJson("FxTwitter", res));
    if (root && typeof root.code === "number" && root.code !== 200) return undefined;
    const tweet = asObject(root?.tweet) ?? asObject(asObject(root?.data)?.tweet);
    const cand = twitterTweetToCandidate(tweet);
    if (!cand || cand.key !== `x:${cleanId}`) return undefined;
    return cand;
  } catch {
    return undefined;
  }
}

export function mergeEnrichedXCandidate(orig: NormalizedCandidate, fx: NormalizedCandidate): NormalizedCandidate {
  const hasRichTitle = Boolean(fx.title);
  const hasRichText = Boolean(fx.text && !isBareXArticleOrShortlink(fx.text));
  if (!hasRichTitle && !hasRichText) return orig;
  const { text: _oldText, title: _oldTitle, ...rest } = orig;
  return {
    ...rest,
    url: urlAccountHandleOf(orig.url) ? orig.url : fx.url || orig.url,
    ...(orig.at !== undefined ? { at: orig.at } : fx.at !== undefined ? { at: fx.at } : {}),
    ...(orig.author ? { author: orig.author } : fx.author ? { author: fx.author } : {}),
    ...(orig.authorId ? { authorId: orig.authorId } : fx.authorId ? { authorId: fx.authorId } : {}),
    ...(hasRichTitle && fx.title ? { title: fx.title } : {}),
    ...(hasRichText && fx.text ? { text: fx.text } : !hasRichTitle && orig.text ? { text: orig.text } : {}),
    metrics: orig.metrics && orig.metrics.length > 0 ? orig.metrics : (fx.metrics ?? []),
    ...(orig.views !== undefined ? { views: orig.views } : fx.views !== undefined ? { views: fx.views } : {}),
  };
}

async function enrichBareXCandidates(
  posts: readonly NormalizedCandidate[],
  fallbackHandle: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  let used = 0;
  const out: NormalizedCandidate[] = [];
  for (const cand of posts) {
    if (
      used < MAX_X_ARTICLE_ENRICH_PER_BATCH &&
      cand.pf === "x" &&
      /^x:\d+$/.test(cand.key) &&
      !cand.title &&
      cand.text?.trim() &&
      isBareXArticleOrShortlink(cand.text)
    ) {
      used += 1;
      const tweetId = cand.key.slice(2);
      const handle = cand.author || urlAccountHandleOf(cand.url) || fallbackHandle;
      const fx = await fetchFxTwitterTweet(tweetId, handle, fetcher, timeoutMs);
      out.push(fx ? mergeEnrichedXCandidate(cand, fx) : cand);
    } else {
      out.push(cand);
    }
  }
  return out;
}

export function activeProviderFor(channel: EchoChannelId, keyOf: (p: EchoProviderId) => string | undefined): string | undefined {
  const meta = CHANNEL_CATALOG.find((c) => c.id === channel);
  if (!meta) return undefined;
  for (const p of meta.providers) {
    if (keyOf(p)) return p;
  }
  return meta.free ? "open" : undefined;
}

export async function inspectExternalUrl(rawUrl: string, env: EchoAdapterEnv): Promise<NormalizedCandidate> {
  const checkedUrl = await assertPublicUrl(rawUrl, env);
  const target = parseExternalUrl(checkedUrl.href);
  if (!target) throw new SvcFailure("bad", "enter a valid http(s) URL");

  try {
    const rich = await inspectPlatformDetail(target, env);
    if (rich) return rich;
  } catch (err) {
    if (err instanceof ProviderError && err.status === 404) {
      return {
        key: target.key,
        url: target.url,
        pf: target.pf,
        ...(target.inferredAt !== undefined ? { at: target.inferredAt } : {}),
        gone: true,
      };
    }
    if (target.pf === "x" && target.id && env.keyOf("twitterapi")) {
      if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
        env.onProviderInvalid?.("twitterapi");
      } else {
        throw err;
      }
    }
  }
  return inspectHtmlCard(target, env);
}

async function inspectPlatformDetail(target: ParsedTarget, env: EchoAdapterEnv): Promise<NormalizedCandidate | undefined> {
  const { fetcher, timeoutMs, keyOf } = env;

  if (target.pf === "bsky" && target.id?.includes("/")) {
    const [actor = "", rkey = ""] = target.id.split("/");
    if (actor && rkey) {
      const uri = `at://${actor}/app.bsky.feed.post/${rkey}`;
      const res = await timedFetch(
        "Bluesky",
        fetcher,
        `https://public.api.bsky.app/xrpc/app.bsky.feed.getPostThread?uri=${encodeURIComponent(uri)}&depth=0`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      if (res.status === 404 || res.status === 400) throw new ProviderError("Bluesky", 404, "not found");
      const json = asObject(await providerJson("Bluesky", res));
      const post = asObject(asObject(json?.thread)?.post);
      if (post) return bskyPostToCandidate(post, target.url);
    }
  }

  if (target.pf === "hn" && target.id) {
    const res = await timedFetch("HN", fetcher, `https://hn.algolia.com/api/v1/items/${encodeURIComponent(target.id)}`, {}, timeoutMs);
    const item = asObject(await providerJson("HN", res));
    if (item) {
      const children = asArray(item.children);
      const { metrics } = metricPairs([
        ["like", item.points],
        ["reply", children?.length ?? 0],
      ]);
      const at = parseEpochMs(item.created_at_i ?? item.created_at);
      return {
        key: target.key,
        url: target.url,
        pf: "hn",
        ...(at !== undefined ? { at } : {}),
        ...(str(item.author) ? { author: str(item.author) } : {}),
        ...(str(item.title) ? { title: str(item.title) } : {}),
        ...(str(item.text) ? { text: stripHtmlTags(str(item.text)).slice(0, 360) } : {}),
        metrics,
      };
    }
  }

  if (target.pf === "github" && target.id) {
    const ghKey = keyOf("github");
    const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "pol-echo" };
    if (ghKey) headers.authorization = `Bearer ${ghKey}`;
    const [repoPath = "", issueNum] = target.id.split("#");
    const apiUrl = issueNum ? `https://api.github.com/repos/${repoPath}/issues/${issueNum}` : `https://api.github.com/repos/${repoPath}`;
    const res = await timedFetch("GitHub", fetcher, apiUrl, { headers }, timeoutMs);
    const data = asObject(await providerJson("GitHub", res));
    if (data) {
      const owner = asObject(data.owner) ?? asObject(data.user);
      const { metrics } = issueNum
        ? metricPairs([["reply", data.comments]])
        : metricPairs([
            ["star", data.stargazers_count],
            ["fork", data.forks_count],
          ]);
      const at = parseEpochMs(data.created_at);
      const title = str(data.title || data.full_name);
      const desc = str(data.body || data.description).slice(0, 360);
      return {
        key: target.key,
        url: target.url,
        pf: "github",
        ...(at !== undefined ? { at } : {}),
        ...(str(owner?.login) ? { author: str(owner?.login) } : {}),
        ...(title ? { title } : {}),
        ...(desc ? { text: desc } : {}),
        metrics,
      };
    }
  }

  const neynarKey = keyOf("neynar");
  if (target.pf === "farcaster" && neynarKey) {
    const res = await timedFetch(
      "Neynar",
      paid(env, "neynar"),
      `https://api.neynar.com/v2/farcaster/cast?identifier=${encodeURIComponent(target.url)}&type=url`,
      { headers: { accept: "application/json", "x-api-key": neynarKey } },
      timeoutMs,
    );
    const data = asObject(await providerJson("Neynar", res));
    const cast = asObject(data?.cast);
    if (cast) return neynarCastToCandidate(cast);
  }

  if (target.pf === "x" && target.id) {
    const urlHandle = urlAccountHandleOf(target.url) || undefined;
    let got: NormalizedCandidate | undefined;
    let twError: unknown;
    const twKey = keyOf("twitterapi");
    if (twKey) {
      try {
        const api = twitterApi(twKey, paid(env, "twitterapi"), timeoutMs);
        const { tweets } = await api.page("tweets", { tweet_ids: target.id });
        const match = tweets.map((t) => twitterTweetToCandidate(asObject(t))).find((t) => t?.key === target.key);
        if (!match) throw new ProviderError("TwitterAPI", 502, "tweet data unavailable");
        got = match;
      } catch (err) {
        if (err instanceof ProviderError && err.status === 404) throw err;
        if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
          env.onProviderInvalid?.("twitterapi");
        } else {
          twError = err;
        }
      }
    }
    const sdKey = keyOf("socialdata");
    if (!got && sdKey) {
      try {
        const res = await timedFetch(
          "SocialData",
          paid(env, "socialdata"),
          `https://api.socialdata.tools/twitter/tweets/${encodeURIComponent(target.id)}`,
          { headers: { accept: "application/json", authorization: `Bearer ${sdKey}` } },
          timeoutMs,
        );
        const tweet = asObject(await providerJson("SocialData", res));
        if (tweet) got = socialDataTweetToCandidate(tweet);
      } catch (err) {
        if (err instanceof ProviderError && err.status === 404) throw err;
        if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
          env.onProviderInvalid?.("socialdata");
        } else if (!(err instanceof ProviderError)) {
          throw err;
        }
      }
    }
    const thXKey = keyOf("tikhub");
    if (!got && thXKey) {
      try {
        got = await inspectTikHubDetail(target, thXKey, paid(env, "tikhub"), timeoutMs);
      } catch (err) {
        if (err instanceof ProviderError && err.status === 404) throw err;
        if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
          env.onProviderInvalid?.("tikhub");
        } else if (!(err instanceof ProviderError)) {
          throw err;
        }
      }
    }
    if (!got) {
      const fx = await fetchFxTwitterTweet(target.id, urlHandle, fetcher, timeoutMs);
      if (fx) return fx;
      if (twError) throw twError;
      return undefined;
    }
    if (!got.title && isBareXArticleOrShortlink(got.text)) {
      const fx = await fetchFxTwitterTweet(target.id, got.author || urlHandle, fetcher, timeoutMs);
      return fx ? mergeEnrichedXCandidate(got, fx) : got;
    }
    return got;
  }

  const ytKey = keyOf("youtube");
  if (target.pf === "youtube" && target.id && ytKey) {
    const res = await timedFetch(
      "YouTube",
      paid(env, "youtube"),
      `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(target.id)}&key=${encodeURIComponent(ytKey)}`,
      { headers: { accept: "application/json" } },
      timeoutMs,
    );
    const data = asObject(await providerJson("YouTube", res));
    const item = asObject(asArray(data?.items)?.[0]);
    if (!item) throw new ProviderError("YouTube", 404, "video not found");
    return youtubeVideoToCandidate(item, target.id);
  }

  const joaKey = keyOf("justoneapi");
  if (joaKey && ["xhs", "weibo", "wx", "bili", "douyin"].includes(target.pf)) {
    const got = await inspectJustOneDetail(target, joaKey, paid(env, "justoneapi"), timeoutMs);
    if (got) return got;
  }
  const thKey = keyOf("tikhub");
  if (thKey && ["xhs", "weibo", "wx", "douyin"].includes(target.pf)) {
    const got = await inspectTikHubDetail(target, thKey, paid(env, "tikhub"), timeoutMs);
    if (got) return got;
  }
  return undefined;
}

async function inspectHtmlCard(target: ParsedTarget, env: EchoAdapterEnv): Promise<NormalizedCandidate> {
  const res = await timedFetch(
    "Web",
    env.fetcher,
    target.url,
    { headers: { "user-agent": "Mozilla/5.0 (compatible; pol echo link reader)", accept: "text/html,application/xhtml+xml" } },
    env.timeoutMs,
  ).catch(() => {
    throw new SvcFailure("unreachable", "could not connect to target URL");
  });

  if (res.status === 404 || res.status === 410) {
    return {
      key: target.key,
      url: target.url,
      pf: target.pf,
      ...(target.inferredAt !== undefined ? { at: target.inferredAt } : {}),
      gone: true,
    };
  }
  if (!res.ok) {
    return { key: target.key, url: target.url, pf: target.pf, ...(target.inferredAt !== undefined ? { at: target.inferredAt } : {}) };
  }

  if (target.pf === "ins") return parseInstagramDetail(target, await res.text());
  const html = (await res.text()).slice(0, 262_144);
  const metaOf = (prop: string): string => {
    const r1 = new RegExp(`<meta[^>]+(?:property|name)=["']${prop}["'][^>]+content=["']([^"']+)["']`, "i").exec(html);
    if (r1?.[1]) return stripHtmlTags(r1[1]);
    const r2 = new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${prop}["']`, "i").exec(html);
    return r2?.[1] ? stripHtmlTags(r2[1]) : "";
  };
  const rawTitle = metaOf("og:title") || metaOf("twitter:title") || stripHtmlTags(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  const desc = metaOf("og:description") || metaOf("description") || metaOf("twitter:description");
  const author = metaOf("author") || metaOf("article:author") || metaOf("og:site_name");
  const published = parseEpochMs(metaOf("article:published_time") || metaOf("og:updated_time")) ?? target.inferredAt;

  return {
    key: target.key,
    url: target.url,
    pf: target.pf,
    ...(published !== undefined ? { at: published } : {}),
    ...(author ? { author: author.slice(0, 80) } : {}),
    ...(rawTitle ? { title: rawTitle.slice(0, 160) } : {}),
    ...(desc ? { text: desc.slice(0, 360) } : {}),
  };
}

export function accountFetchSupported(channel: EchoChannelId, keyOf: (p: EchoProviderId) => string | undefined): boolean {
  if (channel === "ins" || channel === "bsky") return true;
  if (channel === "wx") return keyOf("justoneapi") !== undefined;
  if (channel === "x") return keyOf("twitterapi") !== undefined || keyOf("tikhub") !== undefined || keyOf("justoneapi") !== undefined;
  return false;
}

export async function fetchFollowerProfile(pf: "x" | "ins", handle: string, env: EchoAdapterEnv): Promise<void> {
  if (!env.onFollowers) return;
  if (pf === "x") {
    const name = handle.trim().replace(/^@/, "").toLowerCase();
    if (!/^[a-z0-9_]{1,15}$/.test(name)) return;
    const key = env.keyOf("twitterapi");
    if (key) {
      try {
        await twitterApi(key, paid(env, "twitterapi"), env.timeoutMs, env.onFollowers).accountId(name);
        return;
      } catch (err) {
        if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
          env.onProviderInvalid?.("twitterapi");
        } else {
          throw err;
        }
      }
    }
    const thKey = env.keyOf("tikhub");
    if (thKey) {
      await xProfileTikHub(name, thKey, paid(env, "tikhub"), env.timeoutMs, env.onFollowers);
    }
    return;
  }
  const key = env.keyOf("tikhub");
  const name = instagramHandle(handle);
  if (!key || !name) return;
  const url = new URL("https://api.tikhub.io/api/v1/instagram/v3/get_user_profile");
  url.searchParams.set("username", name);
  const response = await timedFetch(
    "TikHub",
    paid(env, "tikhub"),
    url.href,
    {
      redirect: "error",
      headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    },
    env.timeoutMs,
  );
  const result = asObject(await providerJson("TikHub", response));
  if (!result || Number(result.code ?? 200) !== 200) throw new ProviderError("TikHub", 502, "Instagram profile unavailable");
  const data = asObject(result.data);
  observeFollowers("ins", name, data?.user ?? asObject(data?.data)?.user ?? data, env.onFollowers);
}

async function bskyAccountPosts(
  handle: string,
  win: AccountWindow,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  const clean = handle.trim().replace(/^@/, "");
  if (!clean) return [];
  const actor = clean.includes(".") || clean.startsWith("did:") ? clean : `${clean}.bsky.social`;
  const maxPages = Math.min(2, Math.max(1, win.maxCalls ?? 2));
  const posts = new Map<string, NormalizedCandidate>();
  let cursor = "";
  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({
      actor,
      filter: "posts_no_replies",
      limit: "50",
      ...(cursor ? { cursor } : {}),
    });
    const res = await timedFetch(
      "Bluesky",
      fetcher,
      `https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed?${params.toString()}`,
      { headers: { accept: "application/json" } },
      timeoutMs,
    );
    const data = asObject(await providerJson("Bluesky", res));
    const feed = asArray(data?.feed) ?? [];
    let newest = 0;
    for (const rawItem of feed) {
      const item = asObject(rawItem);
      if (asObject(item?.reason)?.$type === "app.bsky.feed.defs#reasonRepost") continue;
      const cand = bskyPostToCandidate(asObject(item?.post));
      if (!cand) continue;
      if (cand.at !== undefined) {
        newest = Math.max(newest, cand.at);
        if (cand.at < win.fromMs || cand.at > win.toMs) continue;
      }
      if (!posts.has(cand.key)) posts.set(cand.key, { ...cand, role: "own" });
    }
    const next = str(data?.cursor);
    if (!next || (newest > 0 && newest < win.fromMs && page > 0)) break;
    cursor = next;
  }
  return [...posts.values()];
}

export async function fetchAccountPosts(
  channel: EchoChannelId,
  handle: string,
  win: AccountWindow,
  env: EchoAdapterEnv,
): Promise<NormalizedCandidate[]> {
  if (channel === "ins") return instagramPosts(handle, win, env);
  if (channel === "bsky") return bskyAccountPosts(handle, win, env.fetcher, env.timeoutMs);
  const joaKey = env.keyOf("justoneapi");
  if (channel === "wx" && joaKey) return accountPostsJustOne("wx", handle, win, joaKey, paid(env, "justoneapi"), env.timeoutMs);
  if (channel === "x") {
    const twKey = env.keyOf("twitterapi");
    const thKey = env.keyOf("tikhub");
    if (twKey) {
      try {
        const posts = await twitterAccountPosts(handle, win, twitterApi(twKey, paid(env, "twitterapi"), env.timeoutMs, env.onFollowers));
        return enrichBareXCandidates(posts, handle, env.fetcher, env.timeoutMs);
      } catch (err) {
        if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
          env.onProviderInvalid?.("twitterapi");
          if (!thKey && !(joaKey && win.sourceId && /^\d+$/.test(win.sourceId))) throw err;
        } else {
          throw err;
        }
      }
    }
    if (thKey) {
      const posts = await xAccountPostsTikHub(handle, win, thKey, paid(env, "tikhub"), env.timeoutMs, env.onFollowers);
      return enrichBareXCandidates(posts, handle, env.fetcher, env.timeoutMs);
    }
    if (joaKey) {
      const posts = await accountPostsJustOne(
        "x",
        win.sourceId && /^\d+$/.test(win.sourceId) ? win.sourceId : handle,
        win,
        joaKey,
        paid(env, "justoneapi"),
        env.timeoutMs,
      );
      return enrichBareXCandidates(posts, handle, env.fetcher, env.timeoutMs);
    }
  }
  return [];
}

export async function fetchAccountPostReplies(
  channel: EchoChannelId,
  posts: readonly NormalizedCandidate[],
  maxPosts: number,
  env: EchoAdapterEnv,
  options: { targeted?: boolean; offset?: number; onPartial?: (error: ProviderError) => void } = {},
): Promise<{ readonly replies: NormalizedCandidate[]; readonly calls: number }> {
  if (channel !== "x" || maxPosts <= 0) return { replies: [], calls: 0 };
  const twKey = env.keyOf("twitterapi");
  if (!twKey) return { replies: [], calls: 0 };
  const eligible = posts
    .filter((p) => /^x:\d+$/.test(p.key) && (options.targeted || (p.metrics?.find((m) => m.kind === "reply")?.count ?? 0) > 0))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const replies: NormalizedCandidate[] = [];
  const api = twitterApi(twKey, paid(env, "twitterapi"), env.timeoutMs);
  if (!eligible.length) return { replies, calls: 0 };
  const offset = (options.offset ?? 0) % eligible.length;
  const queue = [...eligible.slice(offset), ...eligible.slice(0, offset)].map((post) => ({ post, cursor: "", seen: new Set<string>() }));
  let calls = 0;
  while (queue.length && calls < maxPosts) {
    const task = queue.shift();
    if (!task) break;
    const { post, cursor, seen } = task;
    const tweetId = post.key.slice(2);
    calls++;
    let page: Awaited<ReturnType<typeof api.page>>;
    try {
      page = await api.page("tweet/replies/v2", { tweetId, queryType: "Latest", ...(cursor ? { cursor } : {}) });
    } catch (error) {
      if (!(error instanceof ProviderError) || !options.onPartial || !replies.length) throw error;
      options.onPartial(error);
      break;
    }
    if (options.targeted && page.tweets.length && page.next && !seen.has(page.next)) {
      seen.add(page.next);
      queue.push({ post, cursor: page.next, seen });
    }
    const ownAuthor = (post.author ?? "").toLowerCase();
    for (const raw of page.tweets) {
      const cand = twitterTweetToCandidate(asObject(raw));
      if (!cand?.author || !cand.text?.trim() || cand.kind !== "reply" || cand.replyTo !== post.key || cand.key === post.key) continue;
      if (ownAuthor === cand.author.toLowerCase() || (post.authorId && cand.authorId === post.authorId)) continue;
      if (post.at && cand.at && cand.at < post.at) continue;
      replies.push({ ...cand, role: "person" });
    }
  }
  return { replies, calls };
}

export async function searchChannel(channel: EchoChannelId, win: SearchWindow, env: EchoAdapterEnv): Promise<NormalizedCandidate[]> {
  const { fetcher, timeoutMs, keyOf } = env;
  const q = win.query.trim();
  if (!q) return [];

  switch (channel) {
    case "ins":
      return [];
    case "bsky": {
      const params = new URLSearchParams({
        q,
        since: new Date(win.fromMs).toISOString(),
        until: new Date(win.toMs).toISOString(),
        limit: "25",
        sort: "top",
      });
      const res = await timedFetch(
        "Bluesky",
        fetcher,
        `https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts?${params.toString()}`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      const data = asObject(await providerJson("Bluesky", res));
      return (asArray(data?.posts) ?? [])
        .map((p) => bskyPostToCandidate(asObject(p), undefined, q))
        .filter((x): x is NormalizedCandidate => x !== undefined);
    }

    case "hn": {
      const params = new URLSearchParams({
        query: q,
        numericFilters: `created_at_i>${Math.floor(win.fromMs / 1000)},created_at_i<${Math.ceil(win.toMs / 1000)}`,
        hitsPerPage: "20",
      });
      const res = await timedFetch(
        "HN",
        fetcher,
        `https://hn.algolia.com/api/v1/search_by_date?${params.toString()}`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      const data = asObject(await providerJson("HN", res));
      const out: NormalizedCandidate[] = [];
      for (const raw of asArray(data?.hits) ?? []) {
        const hit = asObject(raw);
        const id = str(hit?.objectID);
        if (!id) continue;
        const at = parseEpochMs(hit?.created_at_i ?? hit?.created_at);
        const { metrics } = metricPairs([
          ["like", hit?.points],
          ["reply", hit?.num_comments],
        ]);
        const title = str(hit?.title || hit?.story_title);
        const text = stripHtmlTags(str(hit?.comment_text || hit?.story_text)).slice(0, 360);
        out.push({
          key: `hn:${id}`,
          url: `https://news.ycombinator.com/item?id=${id}`,
          pf: "hn",
          ...(at !== undefined ? { at } : {}),
          ...(str(hit?.author) ? { author: str(hit?.author) } : {}),
          ...(title ? { title } : {}),
          ...(text ? { text } : {}),
          q,
          metrics,
        });
      }
      return out;
    }

    case "github": {
      const ghKey = keyOf("github");
      const headers: Record<string, string> = { accept: "application/vnd.github+json", "user-agent": "pol-echo" };
      if (ghKey) headers.authorization = `Bearer ${ghKey}`;
      const ghQuery = `${q} created:${isoDay(win.fromMs)}..${isoDay(win.toMs)}`;
      const res = await timedFetch(
        "GitHub",
        fetcher,
        `https://api.github.com/search/repositories?q=${encodeURIComponent(ghQuery)}&sort=stars&per_page=15`,
        { headers },
        timeoutMs,
      );
      const data = asObject(await providerJson("GitHub", res));
      const out: NormalizedCandidate[] = [];
      for (const raw of asArray(data?.items) ?? []) {
        const repo = asObject(raw);
        const target = parseExternalUrl(str(repo?.html_url));
        if (!target) continue;
        const owner = asObject(repo?.owner);
        const { metrics } = metricPairs([
          ["star", repo?.stargazers_count],
          ["fork", repo?.forks_count],
        ]);
        const at = parseEpochMs(repo?.created_at);
        out.push({
          key: target.key,
          url: target.url,
          pf: "github",
          ...(at !== undefined ? { at } : {}),
          ...(str(owner?.login) ? { author: str(owner?.login) } : {}),
          ...(str(repo?.full_name) ? { title: str(repo?.full_name) } : {}),
          ...(str(repo?.description) ? { text: str(repo?.description).slice(0, 360) } : {}),
          q,
          metrics,
        });
      }
      return out;
    }

    case "mastodon": {
      const res = await timedFetch(
        "Mastodon",
        fetcher,
        `https://mastodon.social/api/v2/search?q=${encodeURIComponent(q)}&type=statuses&limit=20`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      const data = asObject(await providerJson("Mastodon", res));
      const out: NormalizedCandidate[] = [];
      for (const raw of asArray(data?.statuses) ?? []) {
        const st = asObject(raw);
        const target = parseExternalUrl(str(st?.url));
        if (!target) continue;
        const at = parseEpochMs(st?.created_at);
        if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
        const acc = asObject(st?.account);
        const { metrics } = metricPairs([
          ["repost", st?.reblogs_count],
          ["reply", st?.replies_count],
          ["like", st?.favourites_count],
        ]);
        const text = stripHtmlTags(str(st?.content)).slice(0, 360);
        out.push({
          key: target.key,
          url: target.url,
          pf: "mastodon",
          ...(at !== undefined ? { at } : {}),
          ...(str(acc?.acct || acc?.username) ? { author: str(acc?.acct || acc?.username) } : {}),
          ...(text ? { text } : {}),
          q,
          metrics,
        });
      }
      return out;
    }

    case "reddit": {
      const res = await timedFetch(
        "Reddit",
        fetcher,
        `https://www.reddit.com/search.json?q=${encodeURIComponent(q)}&sort=new&limit=20`,
        { headers: { "user-agent": "pol-echo/0.1", accept: "application/json" } },
        timeoutMs,
      );
      const root = asObject(await providerJson("Reddit", res));
      const listing = asObject(root?.data);
      const out: NormalizedCandidate[] = [];
      for (const raw of asArray(listing?.children) ?? []) {
        const d = asObject(asObject(raw)?.data);
        const id = str(d?.id);
        const permalink = str(d?.permalink);
        if (!id || !permalink) continue;
        const at = parseEpochMs(d?.created_utc);
        if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
        const { metrics } = metricPairs([
          ["like", d?.ups],
          ["reply", d?.num_comments],
        ]);
        out.push({
          key: `reddit:${id}`,
          url: `https://www.reddit.com${permalink}`,
          pf: "reddit",
          ...(at !== undefined ? { at } : {}),
          ...(str(d?.author) ? { author: str(d?.author) } : {}),
          ...(str(d?.title) ? { title: str(d?.title).slice(0, 160) } : {}),
          ...(str(d?.selftext) ? { text: str(d?.selftext).slice(0, 360) } : {}),
          q,
          metrics,
        });
      }
      return out;
    }

    case "farcaster": {
      const key = keyOf("neynar");
      if (!key) throw new SvcFailure("busy", "Neynar key is not configured");
      const res = await timedFetch(
        "Neynar",
        paid(env, "neynar"),
        `https://api.neynar.com/v2/farcaster/cast/search?q=${encodeURIComponent(q)}&limit=25`,
        { headers: { accept: "application/json", "x-api-key": key } },
        timeoutMs,
      );
      const data = asObject(await providerJson("Neynar", res));
      const casts = asArray(asObject(data?.result)?.casts) ?? asArray(data?.casts) ?? [];
      return casts
        .map((c) => neynarCastToCandidate(asObject(c), q))
        .filter((x): x is NormalizedCandidate => x !== undefined && (x.at === undefined || (x.at >= win.fromMs && x.at <= win.toMs)));
    }

    case "x": {
      const fullQuery = `${q} since:${isoDay(win.fromMs)} until:${isoDay(win.toMs + 86_400_000)}`;
      const twKey = keyOf("twitterapi");
      if (twKey) {
        try {
          const { tweets } = await twitterApi(twKey, paid(env, "twitterapi"), timeoutMs).page("tweet/advanced_search", {
            query: fullQuery,
            queryType: "Top",
          });
          return tweets
            .map((t) => twitterSearchHit(asObject(t), q, win, win.twitterAccounts, env.onFollowers))
            .filter((x): x is NormalizedCandidate => x !== undefined);
        } catch (err) {
          if (err instanceof ProviderError && [401, 403, 410].includes(err.status)) {
            env.onProviderInvalid?.("twitterapi");
            if (!keyOf("socialdata") && !keyOf("tikhub") && !keyOf("justoneapi")) throw err;
          } else {
            throw err;
          }
        }
      }
      const sdKey = keyOf("socialdata");
      if (sdKey) {
        const res = await timedFetch(
          "SocialData",
          paid(env, "socialdata"),
          `https://api.socialdata.tools/twitter/search?query=${encodeURIComponent(fullQuery)}&type=Top`,
          { headers: { accept: "application/json", authorization: `Bearer ${sdKey}` } },
          timeoutMs,
        );
        const data = asObject(await providerJson("SocialData", res));
        return (asArray(data?.tweets) ?? [])
          .map((t) => socialDataTweetToCandidate(asObject(t), q))
          .filter((x): x is NormalizedCandidate => x !== undefined);
      }
      const thKey = keyOf("tikhub");
      if (thKey) return searchTikHub("x", q, win, thKey, paid(env, "tikhub"), timeoutMs);
      const joaKey = keyOf("justoneapi");
      if (joaKey) return searchJustOne("x", q, win, joaKey, paid(env, "justoneapi"), timeoutMs);
      throw new SvcFailure("busy", "X search key is not configured");
    }

    case "youtube": {
      const key = keyOf("youtube");
      if (!key) throw new SvcFailure("busy", "YouTube API key is not configured");
      const params = new URLSearchParams({
        part: "snippet",
        type: "video",
        maxResults: "15",
        q,
        publishedAfter: new Date(win.fromMs).toISOString(),
        publishedBefore: new Date(win.toMs).toISOString(),
        key,
      });
      const res = await timedFetch(
        "YouTube",
        paid(env, "youtube"),
        `https://www.googleapis.com/youtube/v3/search?${params.toString()}`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      const data = asObject(await providerJson("YouTube", res));
      const ids = (asArray(data?.items) ?? []).map((it) => str(asObject(asObject(it)?.id)?.videoId)).filter((id) => id !== "");
      if (ids.length === 0) return [];
      const statsRes = await timedFetch(
        "YouTube",
        paid(env, "youtube"),
        `https://www.googleapis.com/youtube/v3/videos?part=snippet,statistics&id=${encodeURIComponent(ids.join(","))}&key=${encodeURIComponent(key)}`,
        { headers: { accept: "application/json" } },
        timeoutMs,
      );
      const statsData = asObject(await providerJson("YouTube", statsRes));
      return (asArray(statsData?.items) ?? [])
        .map((it) => {
          const obj = asObject(it);
          const id = str(obj?.id);
          return obj && id ? youtubeVideoToCandidate(obj, id, q) : undefined;
        })
        .filter((x): x is NormalizedCandidate => x !== undefined);
    }

    case "xhs":
    case "wx":
    case "weibo":
    case "bili":
    case "douyin":
    case "zhihu": {
      const joaKey = keyOf("justoneapi");
      if (joaKey) return searchJustOne(channel, q, win, joaKey, paid(env, "justoneapi"), timeoutMs);
      const thKey = keyOf("tikhub");
      if (thKey && channel !== "zhihu") return searchTikHub(channel, q, win, thKey, paid(env, "tikhub"), timeoutMs);
      throw new SvcFailure("busy", `Chinese social key for ${channel} is not configured`);
    }

    case "sogou": {
      const key = keyOf("zhipu");
      if (!key) throw new SvcFailure("busy", "Zhipu API key is not configured");
      const res = await timedFetch(
        "Zhipu",
        paid(env, "zhipu"),
        "https://open.bigmodel.cn/api/paas/v4/web_search",
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            search_query: q,
            search_engine: "search_pro_sogou",
            count: 20,
            search_recency_filter: win.toMs - win.fromMs <= 31 * 86_400_000 ? "oneMonth" : "oneYear",
          }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Zhipu", res));
      return webRowsToCandidates(asArray(data?.search_result) ?? [], q, "link", "content", "publish_date", "media");
    }

    case "bocha": {
      const key = keyOf("bocha");
      if (!key) throw new SvcFailure("busy", "Bocha API key is not configured");
      const res = await timedFetch(
        "Bocha",
        paid(env, "bocha"),
        "https://api.bochaai.com/v1/web-search",
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({ query: q, freshness: `${isoDay(win.fromMs)}..${isoDay(win.toMs)}`, summary: true, count: 20 }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Bocha", res));
      const inner = asObject(data?.data) ?? data;
      const webPages = asObject(inner?.webPages);
      return webRowsToCandidates(asArray(webPages?.value ?? inner?.results) ?? [], q, "url", "snippet", "datePublished", "siteName");
    }

    case "brave": {
      const key = keyOf("brave");
      if (!key) throw new SvcFailure("busy", "Brave API key is not configured");
      const params = new URLSearchParams({ q, count: "20", freshness: `${isoDay(win.fromMs)}to${isoDay(win.toMs)}` });
      const res = await timedFetch(
        "Brave",
        paid(env, "brave"),
        `https://api.search.brave.com/res/v1/web/search?${params.toString()}`,
        { headers: { accept: "application/json", "X-Subscription-Token": key } },
        timeoutMs,
      );
      const data = asObject(await providerJson("Brave", res));
      return webRowsToCandidates(asArray(asObject(data?.web)?.results) ?? [], q, "url", "description", "page_age", "profile");
    }

    case "tavily": {
      const key = keyOf("tavily");
      if (!key) throw new SvcFailure("busy", "Tavily API key is not configured");
      const res = await timedFetch(
        "Tavily",
        paid(env, "tavily"),
        "https://api.tavily.com/search",
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
          body: JSON.stringify({
            query: q,
            max_results: 15,
            start_date: isoDay(win.fromMs),
            end_date: isoDay(win.toMs),
            include_published_date: true,
          }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Tavily", res));
      return webRowsToCandidates(asArray(data?.results) ?? [], q, "url", "content", "published_date", "author");
    }

    case "exa": {
      const key = keyOf("exa");
      if (!key) throw new SvcFailure("busy", "Exa API key is not configured");
      const res = await timedFetch(
        "Exa",
        paid(env, "exa"),
        "https://api.exa.ai/search",
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": key },
          body: JSON.stringify({
            query: q,
            numResults: 15,
            startPublishedDate: new Date(win.fromMs).toISOString(),
            endPublishedDate: new Date(win.toMs).toISOString(),
            contents: { text: { maxCharacters: 400 } },
          }),
        },
        timeoutMs,
      );
      const data = asObject(await providerJson("Exa", res));
      return webRowsToCandidates(asArray(data?.results) ?? [], q, "url", "text", "publishedDate", "author");
    }
  }
}

function bskyPostToCandidate(post: Record<string, unknown> | undefined, fallbackUrl?: string, q?: string): NormalizedCandidate | undefined {
  if (!post) return undefined;
  const uri = str(post.uri);
  const authorObj = asObject(post.author);
  const handle = str(authorObj?.handle || authorObj?.did);
  const rkey = uri.split("/").pop() ?? "";
  const url = fallbackUrl ?? (handle && rkey ? `https://bsky.app/profile/${handle}/post/${rkey}` : "");
  const target = parseExternalUrl(url);
  if (!target) return undefined;
  const record = asObject(post.record);
  const text = str(record?.text).slice(0, 360);
  const at = parseEpochMs(record?.createdAt ?? post.indexedAt);
  const { metrics } = metricPairs([
    ["like", post.likeCount],
    ["repost", post.repostCount],
    ["reply", post.replyCount],
    ["quote", post.quoteCount],
  ]);
  return {
    key: target.key,
    url: target.url,
    pf: "bsky",
    ...(at !== undefined ? { at } : {}),
    ...(str(authorObj?.displayName || handle) ? { author: str(authorObj?.displayName || handle) } : {}),
    ...(text ? { text } : {}),
    ...(q ? { q } : {}),
    metrics,
  };
}

function neynarCastToCandidate(cast: Record<string, unknown> | undefined, q?: string): NormalizedCandidate | undefined {
  if (!cast) return undefined;
  const hash = str(cast.hash).toLowerCase();
  const authorObj = asObject(cast.author);
  const username = str(authorObj?.username);
  if (!hash) return undefined;
  const url = username ? `https://warpcast.com/${username}/${hash.slice(0, 10)}` : `https://warpcast.com/~/conversations/${hash}`;
  const reactions = asObject(cast.reactions);
  const replies = asObject(cast.replies);
  const { metrics } = metricPairs([
    ["like", reactions?.likes_count],
    ["repost", reactions?.recasts_count],
    ["reply", replies?.count],
  ]);
  const at = parseEpochMs(cast.timestamp);
  const text = str(cast.text).slice(0, 360);
  return {
    key: `farcaster:${hash}`,
    url,
    pf: "farcaster",
    ...(at !== undefined ? { at } : {}),
    ...(str(authorObj?.display_name || username) ? { author: str(authorObj?.display_name || username) } : {}),
    ...(text ? { text } : {}),
    ...(q ? { q } : {}),
    metrics,
  };
}

function socialDataTweetToCandidate(tweet: Record<string, unknown> | undefined, q?: string): NormalizedCandidate | undefined {
  if (!tweet) return undefined;
  const id = str(tweet.id_str || tweet.id);
  if (!id) return undefined;
  const user = asObject(tweet.user);
  const screenName = str(user?.screen_name || "i");
  const { metrics } = metricPairs([
    ["repost", tweet.retweet_count],
    ["reply", tweet.reply_count],
    ["like", tweet.favorite_count],
    ["quote", tweet.quote_count],
    ["save", tweet.bookmark_count],
  ]);
  const viewsParsed = parseMetricCount(tweet.views_count);
  const at = parseEpochMs(tweet.tweet_created_at ?? tweet.created_at) ?? xSnowflakeTime(id);
  const { title, text } = extractXArticleAndText(tweet);
  return {
    key: `x:${id}`,
    url: `https://x.com/${screenName}/status/${id}`,
    pf: "x",
    ...(at !== undefined ? { at } : {}),
    ...(str(user?.name || screenName) ? { author: str(user?.name || screenName) } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(q ? { q } : {}),
    metrics,
    ...(viewsParsed ? { views: viewsParsed.count, ...(viewsParsed.floor ? { floor: true } : {}) } : {}),
  };
}

function youtubeVideoToCandidate(item: Record<string, unknown>, id: string, q?: string): NormalizedCandidate {
  const snippet = asObject(item.snippet);
  const stats = asObject(item.statistics);
  const { metrics } = metricPairs([
    ["like", stats?.likeCount],
    ["reply", stats?.commentCount],
  ]);
  const viewsParsed = parseMetricCount(stats?.viewCount);
  const at = parseEpochMs(snippet?.publishedAt);
  const title = str(snippet?.title).slice(0, 160);
  const desc = str(snippet?.description).slice(0, 360);
  const channelTitle = str(snippet?.channelTitle);
  return {
    key: `youtube:${id}`,
    url: `https://www.youtube.com/watch?v=${id}`,
    pf: "youtube",
    ...(at !== undefined ? { at } : {}),
    ...(channelTitle ? { author: channelTitle } : {}),
    ...(title ? { title } : {}),
    ...(desc ? { text: desc } : {}),
    ...(q ? { q } : {}),
    metrics,
    ...(viewsParsed ? { views: viewsParsed.count } : {}),
  };
}

const JUDGE_SYSTEM = `You verify external mentions of a specific community event (distinguishing it from generic topics or unrelated namesakes).
Output valid JSON only: {"items": [{"key": "<exact key>", "ai": "y"|"u"|"n", "role": "own"|"org"|"person", "quote": "<verbatim excerpt from the candidate text>"}]}.
Rules:
1. quote MUST be an exact, verbatim substring copied from the candidate text (up to 80 characters); never paraphrase or fabricate.
2. Mark "y" when the post clearly refers to this specific event (name plus location, date, speaker, or organizer); "u" when plausibly related without clear time/place corroboration; "n" for generic news or unrelated namesakes.`;

export async function refineUncertainWithAi(
  uncertain: readonly NormalizedCandidate[],
  eventSummary: string,
  env: EchoAdapterEnv,
): Promise<NormalizedCandidate[]> {
  const aiKey = env.keyOf("ai");
  if ((!aiKey && !env.chatJson) || uncertain.length === 0) return [...uncertain];

  const batch = uncertain.slice(0, 20);
  const payload = batch.map((c) => ({
    key: c.key,
    pf: c.pf,
    author: c.author ?? "",
    title: c.title ?? "",
    text: (c.text ?? "").slice(0, 280),
  }));

  try {
    const userPrompt = `Event details:\n${eventSummary}\n\nCandidates JSON:\n${JSON.stringify(payload)}`;
    let content = "";
    if (env.chatJson) {
      content = await env.chatJson(JUDGE_SYSTEM, userPrompt, 1500, "verification");
    } else if (aiKey) {
      const res = await timedFetch(
        "AI",
        env.fetcher,
        `${env.aiBase.replace(/\/+$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${aiKey}` },
          body: JSON.stringify({
            model: env.aiModel,
            temperature: 0,
            max_tokens: 1500,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: JUDGE_SYSTEM },
              { role: "user", content: userPrompt },
            ],
          }),
        },
        env.timeoutMs,
      );
      const data = asObject(await providerJson("AI", res));
      const choice = asObject(asArray(data?.choices)?.[0]);
      content = str(asObject(choice?.message)?.content);
    }
    const parsed = JSON.parse(content) as { items?: unknown };
    const byKey = new Map<string, { ai: "y" | "u" | "n"; role?: "own" | "org" | "person"; quote?: string }>();
    for (const raw of asArray(parsed.items) ?? []) {
      const r = asObject(raw);
      const k = str(r?.key);
      const ai = str(r?.ai);
      const role = str(r?.role);
      if (!k || (ai !== "y" && ai !== "u" && ai !== "n")) continue;
      byKey.set(k, {
        ai,
        ...(role === "own" || role === "org" || role === "person" ? { role } : {}),
        ...(str(r?.quote) ? { quote: str(r?.quote) } : {}),
      });
    }

    return uncertain.map((orig) => {
      const got = byKey.get(orig.key);
      if (!got) return orig;
      const fullText = [orig.title ?? "", orig.text ?? ""].filter(Boolean).join(" — ");
      const verifiedQuote = verifyVerbatimQuote(fullText, got.quote);
      const finalAi: "y" | "u" | "n" = got.ai === "y" && !verifiedQuote ? "u" : got.ai;
      return {
        ...orig,
        ai: finalAi,
        ...(got.role ? { role: got.role } : {}),
        ...(verifiedQuote ? { quote: verifiedQuote } : {}),
      };
    });
  } catch {
    return [...uncertain];
  }
}

const DRAFT_SYSTEM = `You synthesize verified external posts about a community event into structured phases and viewpoints, writing titles and descriptions in the primary language of the event and posts:
1. steps (2 to 6 chronological phases): [{"id":"s1","date":"MM.DD","title":"<=24 chars phase title","desc":"<=60 chars factual summary"}]
2. viewpoints (2 to 4 distinct stances): [{"id":"vp1","stance":"support"|"extend"|"critique"|"question","title":"<=32 chars core thesis","desc":"<=80 chars supporting summary"}]
3. map (assignment for each post): [{"key":"<exact key>","step":"s1","topic":"vp1","stance":"support"|"extend"|"critique"|"question"}]
Output valid JSON only.`;

const isStance = (x: string): x is CandidateStance => x === "support" || x === "extend" || x === "critique" || x === "question";

export async function synthesizeEventDraft(
  confirmed: readonly NormalizedCandidate[],
  eventSummary: string,
  fallbackStartMs: number,
  env: EchoAdapterEnv,
): Promise<{
  readonly steps: readonly DraftProcessStep[];
  readonly viewpoints: readonly DraftViewpoint[];
  readonly items: readonly NormalizedCandidate[];
}> {
  const base = buildDeterministicEventDraft(confirmed, fallbackStartMs);
  const aiKey = env.keyOf("ai");
  if ((!aiKey && !env.chatJson) || confirmed.length < 2) return base;

  const payload = confirmed.slice(0, 30).map((c) => ({
    key: c.key,
    pf: c.pf,
    at: c.at ? new Date(c.at).toISOString().slice(5, 10).replace("-", ".") : "",
    author: c.author ?? "",
    title: c.title ?? "",
    quote: (c.quote ?? c.text ?? "").slice(0, 180),
  }));

  try {
    const userPrompt = `Event details:\n${eventSummary}\n\nVerified posts:\n${JSON.stringify(payload)}`;
    let content = "";
    if (env.chatJson) {
      content = await env.chatJson(DRAFT_SYSTEM, userPrompt, 1600, "summary");
    } else if (aiKey) {
      const res = await timedFetch(
        "AI",
        env.fetcher,
        `${env.aiBase.replace(/\/+$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${aiKey}` },
          body: JSON.stringify({
            model: env.aiModel,
            temperature: 0,
            max_tokens: 1600,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: DRAFT_SYSTEM },
              { role: "user", content: userPrompt },
            ],
          }),
        },
        env.timeoutMs,
      );
      const data = asObject(await providerJson("AI", res));
      const choice = asObject(asArray(data?.choices)?.[0]);
      content = str(asObject(choice?.message)?.content);
    }
    const parsed = JSON.parse(content) as {
      steps?: unknown;
      viewpoints?: unknown;
      map?: unknown;
    };

    const steps: DraftProcessStep[] = [];
    for (const raw of asArray(parsed.steps) ?? []) {
      const r = asObject(raw);
      const id = str(r?.id).slice(0, 32);
      const date = str(r?.date).slice(0, 24);
      const title = str(r?.title).slice(0, 80);
      const desc = str(r?.desc).slice(0, 240);
      if (id && title) steps.push({ id, date: date || "阶段", title, ...(desc ? { desc } : {}) });
    }

    const viewpoints: DraftViewpoint[] = [];
    for (const raw of asArray(parsed.viewpoints) ?? []) {
      const r = asObject(raw);
      const id = str(r?.id).slice(0, 32);
      const st = str(r?.stance);
      const title = str(r?.title).slice(0, 100);
      const desc = str(r?.desc).slice(0, 280);
      if (id && title) {
        viewpoints.push({
          id,
          stance: isStance(st) ? st : "support",
          title,
          ...(desc ? { desc } : {}),
        });
      }
    }

    if (steps.length === 0 || viewpoints.length === 0) return base;

    const validSteps = new Set(steps.map((s) => s.id));
    const validVps = new Set(viewpoints.map((v) => v.id));
    const mapped = new Map<string, { step?: string; topic?: string; stance?: CandidateStance }>();
    for (const raw of asArray(parsed.map) ?? []) {
      const r = asObject(raw);
      const k = str(r?.key);
      if (!k) continue;
      const step = str(r?.step);
      const topic = str(r?.topic);
      const st = str(r?.stance);
      mapped.set(k, {
        ...(validSteps.has(step) ? { step } : {}),
        ...(validVps.has(topic) ? { topic } : {}),
        ...(isStance(st) ? { stance: st } : {}),
      });
    }

    const items = base.items.map((it) => {
      const m = mapped.get(it.key);
      return {
        ...it,
        step: m?.step ?? steps[0]?.id ?? "s1",
        topic: m?.topic ?? viewpoints[0]?.id ?? "vp1",
        stance: m?.stance ?? it.stance ?? "support",
      };
    });
    return { steps, viewpoints, items };
  } catch {
    return base;
  }
}
