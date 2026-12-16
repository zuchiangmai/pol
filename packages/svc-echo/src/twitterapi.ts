import { asArray, asObject, ProviderError, providerJson, timedFetch } from "@pol/svc-kit";
import { twitterTweetToCandidate } from "./adapters-cn.ts";
import { type FollowerObserver, observeFollowers } from "./follower-profile.ts";
import { type NormalizedCandidate, parseExternalUrl, urlAccountHandleOf } from "./normalize.ts";

export interface AccountWindow {
  readonly fromMs: number;
  readonly toMs: number;
  readonly sourceId?: string;
  readonly maxCalls?: number;
  readonly onLatestCursor?: (cursor: string) => void;
  readonly onSourceId?: (id: string) => void;
  readonly onReply?: (item: NormalizedCandidate) => void;
  readonly onPartial?: (error: ProviderError) => void;
}

type TwitterEndpoint = "user/info" | "user/last_tweets" | "tweet/advanced_search" | "tweet/replies/v2" | "tweets";

export function twitterApi(key: string, fetcher: typeof fetch, timeoutMs: number, onFollowers?: FollowerObserver) {
  const get = async (endpoint: TwitterEndpoint, params: Record<string, string>) => {
    const url = `https://api.twitterapi.io/twitter/${endpoint}?${new URLSearchParams(params)}`;
    const response = await timedFetch("TwitterAPI", fetcher, url, { headers: { accept: "application/json", "X-API-Key": key } }, timeoutMs);
    const root = asObject(await providerJson("TwitterAPI", response));
    if (!root || (root.status !== undefined && root.status !== "success") || (typeof root.code === "number" && root.code !== 0)) {
      throw new ProviderError("TwitterAPI", 502, `${endpoint} failed`);
    }
    return root;
  };

  return {
    onFollowers,
    async accountId(userName: string) {
      const data = asObject((await get("user/info", { userName })).data);
      if (
        data?.unavailable === true ||
        typeof data?.id !== "string" ||
        !/^\d+$/.test(data.id) ||
        typeof data.userName !== "string" ||
        data.userName.toLowerCase() !== userName.toLowerCase()
      ) {
        throw new ProviderError("TwitterAPI", 502, "user/info returned no matching account");
      }
      observeFollowers("x", userName, data, onFollowers);
      return data.id;
    },
    async page(endpoint: Exclude<TwitterEndpoint, "user/info">, params: Record<string, string>) {
      const root = await get(endpoint, params);
      const data = asObject(root.data);
      const tweets = asArray(data?.tweets) ?? asArray(root.tweets);
      if (!tweets) throw new ProviderError("TwitterAPI", 502, `${endpoint} returned no tweet list`);
      const more = data?.has_next_page ?? root.has_next_page;
      const cursor = data?.next_cursor ?? root.next_cursor;
      return { tweets, next: more === true && typeof cursor === "string" ? cursor : "" };
    },
  };
}

function ownPost(
  row: Record<string, unknown> | undefined,
  candidate: NormalizedCandidate,
  handle: string,
  userId?: string,
  onFollowers?: FollowerObserver,
): NormalizedCandidate | undefined {
  if (candidate.kind === "repost" || candidate.kind === "reply") return;
  const author = asObject(row?.author) ?? asObject(row?.user_info);
  const rawHandle = author?.userName ?? author?.screen_name;
  if (typeof rawHandle !== "string" || rawHandle.toLowerCase() !== handle.toLowerCase()) return;
  if (userId && candidate.authorId && candidate.authorId !== userId) return;
  observeFollowers("x", handle, author, onFollowers);
  return { ...candidate, role: "own", ...(userId ? { authorId: userId } : {}) };
}

export function twitterSearchHit(
  row: Record<string, unknown> | undefined,
  query: string,
  win: AccountWindow,
  accounts?: ReadonlyMap<string, string | undefined>,
  onFollowers?: FollowerObserver,
): NormalizedCandidate | undefined {
  const candidate = twitterTweetToCandidate(row, query);
  if (!candidate || !accounts?.size) return candidate;
  if (candidate.at !== undefined && (candidate.at < win.fromMs || candidate.at > win.toMs)) return;
  const handle = candidate.author?.toLowerCase() ?? "";
  const match = accounts.has(handle) ? handle : urlAccountHandleOf(candidate.url);
  return accounts.has(match) ? ownPost(row, candidate, match, accounts.get(match), onFollowers) : candidate;
}

function authorQuery(userName: string, win: AccountWindow) {
  const since = Math.floor(win.fromMs / 1000);
  const until = Math.floor(win.toMs / 1000) + 1;
  return { query: `from:${userName} -filter:replies -filter:retweets since_time:${since} until_time:${until}`, queryType: "Latest" };
}

export async function twitterHistoryPage(handle: string, win: AccountWindow, cursor: string, api: ReturnType<typeof twitterApi>) {
  const page = await api.page("tweet/advanced_search", { ...authorQuery(handle, win), ...(cursor ? { cursor } : {}) });
  const posts = new Map<string, NormalizedCandidate>();
  for (const raw of page.tweets) {
    const row = asObject(raw);
    const candidate = twitterTweetToCandidate(row);
    if (!candidate || candidate.at === undefined || candidate.at < win.fromMs || candidate.at > win.toMs) continue;
    const post = ownPost(row, candidate, handle, win.sourceId, api.onFollowers);
    if (post) posts.set(post.key, post);
  }
  return { posts: [...posts.values()], next: page.next };
}

export async function twitterAccountPosts(
  handle: string,
  win: AccountWindow,
  api: ReturnType<typeof twitterApi>,
): Promise<NormalizedCandidate[]> {
  const userName = handle.replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(userName)) throw new ProviderError("TwitterAPI", 400, "invalid X handle");
  let remaining = win.maxCalls ?? 5;
  if (remaining < 1) return [];
  let userId = win.sourceId && /^\d+$/.test(win.sourceId) ? win.sourceId : undefined;
  if (!userId && remaining >= 2) {
    remaining--;
    userId = await api.accountId(userName);
    win.onSourceId?.(userId);
  }
  const posts = new Map<string, NormalizedCandidate>();
  const collect = (tweets: readonly unknown[]) => {
    let newest = 0;
    for (const item of tweets) {
      const row = asObject(item);
      const candidate = twitterTweetToCandidate(row);
      if (!candidate) continue;
      const post = ownPost(row, candidate, userName, userId, api.onFollowers);
      if (!post) continue;
      const at = post.at;
      if (at !== undefined) {
        newest = Math.max(newest, at);
        if (at < win.fromMs || at > win.toMs) continue;
      }
      if (!posts.has(post.key)) posts.set(post.key, post);
    }
    return newest;
  };

  remaining = Math.min(4, remaining);
  const readPages = async (endpoint: "user/last_tweets" | "tweet/advanced_search", params: Record<string, string>, limit: number) => {
    let cursor = "";
    const seen = new Set<string>();
    for (let page = 0; page < limit; page++) {
      remaining--;
      const { tweets, next } = await api.page(endpoint, { ...params, ...(cursor ? { cursor } : {}) });
      const newest = collect(tweets);
      if (endpoint === "tweet/advanced_search") win.onLatestCursor?.(next);
      if (!next || seen.has(next) || (newest > 0 && newest < win.fromMs && page > 0)) break;
      seen.add(next);
      cursor = next;
    }
  };

  let failure: ProviderError | undefined;
  try {
    await readPages("user/last_tweets", userId ? { userId } : { userName }, Math.max(1, remaining - 1));
  } catch (err) {
    if (!(err instanceof ProviderError)) throw err;
    failure = err;
  }
  if (remaining > 0 && (!failure || failure.status === 0 || failure.status >= 500)) {
    try {
      await readPages("tweet/advanced_search", authorQuery(userName, win), remaining);
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
      failure ??= err;
    }
  }
  if (failure) {
    if (!posts.size || !win.onPartial) throw failure;
    win.onPartial(failure);
  }
  return [...posts.values()];
}

export function twitterReplyParents(
  links: readonly string[],
  target: string,
  fromMs: number,
  read?: (key: string) => Record<string, unknown> | undefined,
): NormalizedCandidate[] {
  const posts = new Map<string, NormalizedCandidate>();
  for (const link of links) {
    const parsed = parseExternalUrl(link);
    if (parsed?.pf !== "x" || !parsed.id || posts.has(parsed.key)) continue;
    const row = read?.(parsed.key);
    if (row?.pf !== "x" || row.role !== "own" || row.ai !== "y" || row.kind === "reply" || row.kind === "repost") continue;
    if (row.of !== target && !asArray(row.targets)?.includes(target)) continue;
    if (typeof row.url !== "string" || parseExternalUrl(row.url)?.key !== parsed.key || typeof row.author !== "string" || !row.author)
      continue;
    if (!(Number(row.at) >= fromMs) || /^\s*RT\s+@[a-z0-9_]+:/i.test(String(row.quote || row.title || ""))) continue;
    posts.set(parsed.key, {
      key: parsed.key,
      pf: "x",
      url: row.url,
      at: Number(row.at),
      author: row.author,
      ...(typeof row.authorId === "string" ? { authorId: row.authorId } : {}),
    });
  }
  return [...posts.values()];
}
