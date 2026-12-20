import { asArray, asObject, ProviderError, providerJson, timedFetch } from "@pol/svc-kit";
import { type FollowerObserver, observeFollowers } from "./follower-profile.ts";
import {
  extractXArticleAndText,
  isBlockedDomain,
  type MetricEntry,
  type NormalizedCandidate,
  type ParsedTarget,
  parseExternalUrl,
  parseMetricCount,
  xhsTimeFromId,
  xSnowflakeTime,
} from "./normalize.ts";
import type { AccountWindow } from "./twitterapi.ts";

interface SearchWin {
  readonly query: string;
  readonly fromMs: number;
  readonly toMs: number;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");
const isoDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

export function stripHtmlTags(s: string): string {
  return s
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/<[a-zA-Z!/][^>]*$/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function metricPairs(pairs: readonly (readonly [string, unknown])[]): { metrics: MetricEntry[]; floor: boolean } {
  const metrics: MetricEntry[] = [];
  let floor = false;
  for (const [kind, raw] of pairs) {
    const parsed = parseMetricCount(raw);
    if (parsed && parsed.count >= 0) {
      metrics.push({ kind, count: parsed.count });
      if (parsed.floor) floor = true;
    }
  }
  return { metrics, floor };
}

export function parseEpochMs(raw: unknown): number | undefined {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return raw < 10_000_000_000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string" && raw.trim() !== "") {
    const num = Number(raw.trim());
    if (Number.isFinite(num) && num > 0) return num < 10_000_000_000 ? Math.round(num * 1000) : Math.round(num);
    const parsed = Date.parse(raw.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

export function webRowsToCandidates(
  rows: readonly unknown[],
  q: string,
  urlField: string,
  textField: string,
  dateField: string,
  authorField: string,
): NormalizedCandidate[] {
  const out: NormalizedCandidate[] = [];
  for (const raw of rows) {
    const r = asObject(raw);
    const rawUrl = str(r?.[urlField]);
    if (!rawUrl || isBlockedDomain(rawUrl)) continue;
    const target = parseExternalUrl(rawUrl);
    if (!target) continue;
    const title = str(r?.title).slice(0, 160);
    const text = stripHtmlTags(str(r?.[textField] || r?.summary)).slice(0, 360);
    const at = parseEpochMs(r?.[dateField]);
    const authorObj = asObject(r?.[authorField]);
    const author = str(authorObj?.name ?? r?.[authorField]).slice(0, 80);
    out.push({
      key: target.key,
      url: target.url,
      pf: target.pf,
      ...(at !== undefined ? { at } : {}),
      ...(author ? { author } : {}),
      ...(title ? { title } : {}),
      ...(text ? { text } : {}),
      q,
    });
  }
  return out;
}

export function twitterTweetToCandidate(tweet: Record<string, unknown> | undefined, q?: string): NormalizedCandidate | undefined {
  if (!tweet) return undefined;
  const id = str(tweet.id || tweet.tweet_id || tweet.rest_id);
  if (!id) return undefined;
  const authorObj = asObject(tweet.author) ?? asObject(tweet.user_info);
  const rawHandle = str(authorObj?.userName || authorObj?.screen_name);
  const authorId = str(authorObj?.id || authorObj?.rest_id);
  const screenName = rawHandle || "i";
  const authorLabel = rawHandle || str(authorObj?.name);
  const rawUrl = str(tweet.url);
  const parsedUrl = rawUrl ? parseExternalUrl(rawUrl) : undefined;
  const url = (parsedUrl?.pf === "x" ? parsedUrl.url : rawUrl) || `https://x.com/${screenName}/status/${id}`;
  const { metrics } = metricPairs([
    ["repost", tweet.retweetCount ?? tweet.retweets],
    ["reply", tweet.replyCount ?? tweet.replies],
    ["like", tweet.likeCount ?? tweet.favorites ?? tweet.likes],
    ["quote", tweet.quoteCount ?? tweet.quotes],
    ["save", tweet.bookmarkCount ?? tweet.bookmarks],
  ]);
  const viewsParsed = parseMetricCount(tweet.viewCount ?? tweet.views);
  const at = parseEpochMs(tweet.createdAt ?? tweet.created_at ?? tweet.created_timestamp) ?? xSnowflakeTime(id);
  const rawText = str(tweet.text);
  const { title, text } = extractXArticleAndText(tweet);
  const isRetweet =
    tweet.isRetweet === true ||
    asObject(tweet.retweeted_tweet) !== undefined ||
    asObject(tweet.retweeted_status) !== undefined ||
    /^RT\s+@[A-Za-z0-9_]+:/i.test(rawText || text || "");
  const parentId = str(tweet.inReplyToId || tweet.in_reply_to_status_id_str || tweet.in_reply_to_status_id);
  const isQuote = Boolean(tweet.quoted_tweet || tweet.quoted_status || tweet.isQuote === true);
  const kind = isRetweet
    ? ("repost" as const)
    : parentId || tweet.isReply === true
      ? ("reply" as const)
      : isQuote
        ? ("quote" as const)
        : ("post" as const);
  return {
    key: `x:${id}`,
    url,
    pf: "x",
    kind,
    ...(at !== undefined ? { at } : {}),
    ...(authorLabel ? { author: authorLabel } : {}),
    ...(authorId ? { authorId } : {}),
    ...(parentId ? { replyTo: `x:${parentId}` } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(q ? { q } : {}),
    metrics,
    ...(viewsParsed ? { views: viewsParsed.count, ...(viewsParsed.floor ? { floor: true } : {}) } : {}),
  };
}

export async function inspectJustOneDetail(
  target: ParsedTarget,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate | undefined> {
  const base = "https://api.justoneapi.com";
  const getJson = async (path: string) => {
    const sep = path.includes("?") ? "&" : "?";
    const res = await timedFetch("JustOneAPI", fetcher, `${base}${path}${sep}token=${encodeURIComponent(key)}`, {}, timeoutMs);
    return asObject(await providerJson("JustOneAPI", res));
  };

  if (target.pf === "xhs" && target.id) {
    const root = await getJson(`/api/xiaohongshu/get-note-detail/v1?noteId=${encodeURIComponent(target.id)}`);
    const firstGroup = asObject(asArray(root?.data)?.[0]);
    const note = asObject(asArray(firstGroup?.note_list)?.[0]) ?? asObject(root?.data);
    if (!note) return undefined;
    const { metrics, floor } = metricPairs([
      ["like", note.liked_count],
      ["save", note.collected_count],
      ["reply", note.comments_count],
      ["repost", note.shared_count],
    ]);
    const user = asObject(note.user);
    const at = parseEpochMs(note.time ?? note.timestamp) ?? target.inferredAt;
    return {
      key: target.key,
      url: target.url,
      pf: "xhs",
      ...(at !== undefined ? { at } : {}),
      ...(str(user?.nickname) ? { author: str(user?.nickname) } : {}),
      ...(str(note.title) ? { title: str(note.title).slice(0, 160) } : {}),
      ...(str(note.desc) ? { text: str(note.desc).slice(0, 360) } : {}),
      metrics,
      ...(floor ? { floor: true } : {}),
    };
  }

  if (target.pf === "weibo" && target.id) {
    const root = await getJson(`/api/weibo/get-weibo-detail/v1?id=${encodeURIComponent(target.id)}`);
    const st = asObject(asObject(root?.data)?.status);
    if (!st) return undefined;
    const user = asObject(st.user);
    const { metrics, floor } = metricPairs([
      ["repost", st.reposts_count],
      ["reply", st.comments_count],
      ["like", st.attitudes_count],
    ]);
    const at = parseEpochMs(st.created_at);
    return {
      key: target.key,
      url: target.url,
      pf: "weibo",
      ...(at !== undefined ? { at } : {}),
      ...(str(user?.screen_name) ? { author: str(user?.screen_name) } : {}),
      ...(user?.verified_type && Number(user.verified_type) > 0 ? { role: "org" as const } : {}),
      ...(str(st.text) ? { text: stripHtmlTags(str(st.text)).slice(0, 360) } : {}),
      metrics,
      ...(floor ? { floor: true } : {}),
    };
  }

  if (target.pf === "wx") {
    const root = await getJson(`/api/weixin/get-article-detail/v5?articleUrl=${encodeURIComponent(target.url)}`);
    const art = asObject(asArray(asObject(root?.data)?.data ?? root?.data)?.[0]);
    if (!art) return undefined;
    const { metrics } = metricPairs([
      ["like", art.praise],
      ["repost", art.look],
    ]);
    const viewsParsed = parseMetricCount(art.read);
    const at = parseEpochMs(art.public_time);
    return {
      key: target.key,
      url: target.url,
      pf: "wx",
      ...(at !== undefined ? { at } : {}),
      ...(str(art.wx_name) ? { author: str(art.wx_name), role: "org" as const } : {}),
      ...(str(art.title) ? { title: str(art.title).slice(0, 160) } : {}),
      metrics,
      ...(viewsParsed ? { views: viewsParsed.count, ...(viewsParsed.floor ? { floor: true } : {}) } : {}),
    };
  }

  if (target.pf === "bili" && target.id) {
    const root = await getJson(`/api/bilibili/get-video-detail/v2?bvid=${encodeURIComponent(target.id)}`);
    const vd = asObject(asObject(root?.data)?.videoData);
    if (!vd) return undefined;
    const stat = asObject(vd.stat);
    const owner = asObject(vd.owner);
    const { metrics } = metricPairs([
      ["like", stat?.like],
      ["reply", stat?.reply],
      ["save", stat?.favorite],
      ["repost", stat?.share],
    ]);
    const viewsParsed = parseMetricCount(stat?.view);
    const at = parseEpochMs(vd.pubdate);
    return {
      key: target.key,
      url: target.url,
      pf: "bili",
      ...(at !== undefined ? { at } : {}),
      ...(str(owner?.name) ? { author: str(owner?.name) } : {}),
      ...(str(vd.title) ? { title: str(vd.title).slice(0, 160) } : {}),
      ...(str(vd.desc) ? { text: str(vd.desc).slice(0, 360) } : {}),
      metrics,
      ...(viewsParsed ? { views: viewsParsed.count } : {}),
    };
  }

  if (target.pf === "douyin" && target.id) {
    const root = await getJson(`/api/douyin/get-video-detail/v2?videoId=${encodeURIComponent(target.id)}`);
    const detail = asObject(asObject(root?.data)?.aweme_detail ?? root?.data);
    if (!detail) return undefined;
    const stat = asObject(detail.statistics);
    const author = asObject(detail.author);
    const { metrics } = metricPairs([
      ["like", stat?.digg_count],
      ["reply", stat?.comment_count],
      ["save", stat?.collect_count],
      ["repost", stat?.share_count],
    ]);
    const at = parseEpochMs(detail.create_time);
    return {
      key: target.key,
      url: target.url,
      pf: "douyin",
      ...(at !== undefined ? { at } : {}),
      ...(str(author?.nickname) ? { author: str(author?.nickname) } : {}),
      ...(str(detail.desc) ? { text: str(detail.desc).slice(0, 360) } : {}),
      metrics,
    };
  }

  return undefined;
}

export async function inspectTikHubDetail(
  target: ParsedTarget,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate | undefined> {
  const headers = { accept: "application/json", authorization: `Bearer ${key}` };
  if (target.pf === "xhs" && target.id) {
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/xiaohongshu/web/get_note_info?note_id=${encodeURIComponent(target.id)}`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    const data = asObject(asObject(root?.data)?.data ?? root?.data);
    const firstItem = asObject(asArray(data?.items)?.[0]);
    const note = asObject(firstItem?.note_card ?? data?.note_card ?? data);
    if (!note) return undefined;
    const interact = asObject(note.interact_info);
    const user = asObject(note.user);
    const { metrics, floor } = metricPairs([
      ["like", interact?.liked_count],
      ["save", interact?.collected_count],
      ["reply", interact?.comment_count],
      ["repost", interact?.share_count],
    ]);
    const at = parseEpochMs(note.time) ?? target.inferredAt;
    return {
      key: target.key,
      url: target.url,
      pf: "xhs",
      ...(at !== undefined ? { at } : {}),
      ...(str(user?.nickname) ? { author: str(user?.nickname) } : {}),
      ...(str(note.title) ? { title: str(note.title).slice(0, 160) } : {}),
      ...(str(note.desc) ? { text: str(note.desc).slice(0, 360) } : {}),
      metrics,
      ...(floor ? { floor: true } : {}),
    };
  }
  if (target.pf === "x" && target.id) {
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/twitter/web/fetch_tweet_detail?tweet_id=${encodeURIComponent(target.id)}`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    const data = asObject(root?.data);
    const tweet = asObject(data?.tweet) ?? data;
    const cand = twitterTweetToCandidate(tweet);
    if (cand && cand.key === target.key) return cand;
  }
  return undefined;
}

export async function xProfileTikHub(
  handle: string,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  onFollowers?: FollowerObserver,
): Promise<string | undefined> {
  const name = handle.trim().replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(name)) return undefined;
  const res = await timedFetch(
    "TikHub",
    fetcher,
    `https://api.tikhub.io/api/v1/twitter/web/fetch_user_profile?screen_name=${encodeURIComponent(name)}`,
    { headers: { accept: "application/json", authorization: `Bearer ${key}` } },
    timeoutMs,
  );
  const root = asObject(await providerJson("TikHub", res));
  if (root && typeof root.code === "number" && root.code !== 200) {
    throw new ProviderError("TikHub", 502, "X profile unavailable");
  }
  const data = asObject(root?.data);
  observeFollowers("x", name, data, onFollowers);
  const restId = str(data?.rest_id || data?.id);
  return /^\d+$/.test(restId) ? restId : undefined;
}

export async function xAccountPostsTikHub(
  handle: string,
  win: AccountWindow,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
  onFollowers?: FollowerObserver,
): Promise<NormalizedCandidate[]> {
  const userName = handle.trim().replace(/^@/, "");
  if (!/^[a-zA-Z0-9_]{1,15}$/.test(userName)) throw new ProviderError("TikHub", 400, "invalid X handle");
  const maxPages = Math.min(3, Math.max(1, win.maxCalls ?? 2));
  const headers = { accept: "application/json", authorization: `Bearer ${key}` };
  const posts = new Map<string, NormalizedCandidate>();
  const seenCursors = new Set<string>();
  let cursor = "";
  let knownId = win.sourceId && /^\d+$/.test(win.sourceId) ? win.sourceId : undefined;

  for (let page = 0; page < maxPages; page++) {
    const params = new URLSearchParams({ screen_name: userName, ...(cursor ? { cursor } : {}) });
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/twitter/web/fetch_user_post_tweet?${params.toString()}`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    if (root && typeof root.code === "number" && root.code !== 200) {
      throw new ProviderError("TikHub", 502, "X timeline unavailable");
    }
    const data = asObject(root?.data);
    const topUser = asObject(data?.user);
    if (topUser) {
      observeFollowers("x", userName, topUser, onFollowers);
      const topId = str(topUser.rest_id || topUser.id);
      if (/^\d+$/.test(topId) && !knownId) {
        knownId = topId;
        win.onSourceId?.(topId);
      }
    }
    const timeline = asArray(data?.timeline) ?? [];
    let newest = 0;
    for (const raw of timeline) {
      const row = asObject(raw);
      const cand = twitterTweetToCandidate(row);
      if (!cand || cand.kind === "repost" || cand.kind === "reply") continue;
      const author = asObject(row?.author) ?? asObject(row?.user_info) ?? topUser;
      const authorName = str(author?.screen_name || author?.userName || author?.profile);
      if (authorName && authorName.toLowerCase() !== userName.toLowerCase()) continue;
      if (knownId && cand.authorId && cand.authorId !== knownId) continue;
      observeFollowers("x", userName, author, onFollowers);
      if (cand.authorId && /^\d+$/.test(cand.authorId) && !knownId) {
        knownId = cand.authorId;
        win.onSourceId?.(cand.authorId);
      }
      if (cand.at !== undefined) {
        newest = Math.max(newest, cand.at);
        if (cand.at < win.fromMs || cand.at > win.toMs) continue;
      }
      if (!posts.has(cand.key)) {
        posts.set(cand.key, {
          ...cand,
          role: "own",
          ...(cand.author ? {} : { author: userName }),
          ...(knownId ? { authorId: knownId } : {}),
        });
      }
    }
    const next = str(data?.next_cursor);
    if (!next || seenCursors.has(next) || (newest > 0 && newest < win.fromMs && page > 0)) break;
    seenCursors.add(next);
    cursor = next;
  }
  return [...posts.values()];
}

const JUSTONE_BASE = "https://api.justoneapi.com";
const JUSTONE_RETRIES = 2;
const JUSTONE_RETRY_MS = 300;

async function justOneRoot(res: Response): Promise<Record<string, unknown> | undefined> {
  const root = asObject(await providerJson("JustOneAPI", res));
  const code = root?.code;
  if (code !== undefined && code !== 0) {
    throw new ProviderError("JustOneAPI", typeof code === "number" ? code : 502, str(root?.message).slice(0, 120));
  }
  return root;
}

async function justOneForm(
  fetcher: typeof fetch,
  timeoutMs: number,
  key: string,
  path: string,
  form: Readonly<Record<string, string>>,
): Promise<Record<string, unknown> | undefined> {
  const res = await timedFetch(
    "JustOneAPI",
    fetcher,
    `${JUSTONE_BASE}${path}`,
    {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: key, ...form }).toString(),
    },
    timeoutMs,
  );
  return justOneRoot(res);
}

async function retryTransient<T>(run: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await run();
    } catch (err) {
      if (!(err instanceof ProviderError) || err.status !== 301 || attempt >= JUSTONE_RETRIES) throw err;
      await new Promise((resolve) => setTimeout(resolve, JUSTONE_RETRY_MS));
    }
  }
}

const stripHighlight = (text: string): string => stripHtmlTags(text.replace(/<\/?em[^>]*>/gi, ""));

function wxCountsOf(detail: Record<string, unknown> | undefined) {
  const stat = asObject(detail?.statInfo);
  const desc = str(detail?.showDesc);
  const reads = /Reads:\s*([\d.,]+[万wk+]*)/i.exec(desc)?.[1];
  const likes = /Likes:\s*([\d.,]+[万wk+]*)/i.exec(desc)?.[1];
  const views = parseMetricCount(reads ?? stat?.readNum);
  const { metrics, floor } = metricPairs([["like", likes ?? stat?.likeNum]]);
  return {
    ...(views ? { views: views.count } : {}),
    ...(metrics.length ? { metrics } : {}),
    ...(views?.floor || floor ? { floor: true } : {}),
  };
}

async function xAccountPostsJustOne(
  restId: string,
  win: Omit<SearchWin, "query">,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  if (!/^\d+$/.test(restId)) {
    throw new ProviderError("JustOneAPI", 400, "X accounts are read by numeric id; use a TwitterAPI.io key to read by username");
  }
  const query = new URLSearchParams({ restId, token: key });
  const res = await timedFetch("JustOneAPI", fetcher, `${JUSTONE_BASE}/api/twitter/get-user-posts/v1?${query.toString()}`, {}, timeoutMs);
  const root = await justOneRoot(res);
  const out: NormalizedCandidate[] = [];
  for (const raw of asArray(asObject(root?.data)?.timeline) ?? []) {
    const t = asObject(raw);
    if (!t) continue;
    const author = asObject(t.author);
    const id = str(t.tweet_id);
    if (!id || str(author?.rest_id) !== restId) continue;
    const at = parseEpochMs(t.created_at);
    if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
    const screen = str(author?.screen_name);
    const { metrics } = metricPairs([
      ["like", t.favorites],
      ["reply", t.replies],
      ["repost", t.retweets],
      ["quote", t.quotes],
      ["save", t.bookmarks],
    ]);
    const views = parseMetricCount(t.views);
    const { title, text } = extractXArticleAndText(t);
    out.push({
      key: `x:${id}`,
      url: `https://x.com/${screen || "i"}/status/${id}`,
      pf: "x",
      ...(at !== undefined ? { at } : {}),
      ...(screen ? { author: screen } : {}),
      role: "own",
      ...(title ? { title } : {}),
      ...(text ? { text } : {}),
      metrics,
      ...(views ? { views: views.count } : {}),
    });
  }
  return out;
}

export function accountPostsJustOne(
  pf: string,
  handle: string,
  win: AccountWindow,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  return retryTransient(() => accountPostsJustOneOnce(pf, handle, win, key, fetcher, timeoutMs));
}

async function accountPostsJustOneOnce(
  pf: string,
  handle: string,
  win: AccountWindow,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  const wanted = handle.trim().replace(/^@/, "");
  if (!wanted) return [];
  if (pf === "x") return xAccountPostsJustOne(wanted, win, key, fetcher, timeoutMs);
  if (pf !== "wx") return [];
  let wxUser = /^gh_[0-9a-z]+$/i.test(wanted) ? wanted : "";
  const pages = Math.min(2, (win.maxCalls ?? 3) - (wxUser ? 0 : 1));
  if (pages < 1) return [];
  let accountName = wanted;
  if (!wxUser) {
    const found = await justOneForm(fetcher, timeoutMs, key, "/api/weixin/search-account/v3", { keyword: wanted, page: "1" });
    const list = (asArray(found?.data) ?? []).map(asObject).filter((x): x is Record<string, unknown> => x !== undefined);
    const lower = wanted.toLowerCase();
    const ids = list.filter((a) => str(a.wx_id).toLowerCase() === lower || str(a.wx_user).toLowerCase() === lower);
    const matches = ids.length ? ids : list.filter((a) => str(a.wx_name).toLowerCase() === lower);
    const pick = matches.length === 1 ? matches[0] : undefined;
    wxUser = str(pick?.wx_user);
    accountName = str(pick?.wx_name) || wanted;
  }
  if (!/^gh_[0-9a-z]+$/i.test(wxUser)) return [];

  const out: NormalizedCandidate[] = [];
  let offset = "";
  for (let page = 0; page < pages; page++) {
    const root = await justOneForm(fetcher, timeoutMs, key, "/api/weixin/get-account-history-articles/v1", {
      username: wxUser,
      itemShowType: "ARTICLE",
      offset,
    });
    const data = asObject(root?.data);
    for (const rawArticle of asArray(data?.articles) ?? []) {
      const msg = asObject(asObject(rawArticle)?.appMsg);
      for (const rawDetail of asArray(msg?.detailInfo) ?? []) {
        const d = asObject(rawDetail);
        const target = parseExternalUrl(str(d?.contentUrl));
        if (target?.pf !== "wx") continue;
        const at = parseEpochMs(d?.sendTime ?? asObject(msg?.baseInfo)?.updateTime);
        if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
        const title = stripHtmlTags(str(d?.title)).slice(0, 160);
        const digest = stripHtmlTags(str(d?.digest)).slice(0, 360);
        out.push({
          key: target.key,
          url: target.url,
          pf: "wx",
          ...(at !== undefined ? { at } : {}),
          author: accountName,
          role: "own",
          ...(title ? { title } : {}),
          ...(digest ? { text: digest } : {}),
          ...wxCountsOf(d),
        });
      }
    }
    const next = str(data?.next_offset);
    if (data?.is_end === 1 || !next) break;
    offset = next;
  }
  return out;
}

export function searchJustOne(
  channel: "xhs" | "wx" | "weibo" | "bili" | "douyin" | "zhihu" | "x",
  q: string,
  win: SearchWin,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  return retryTransient(() => searchJustOneOnce(channel, q, win, key, fetcher, timeoutMs));
}

async function searchJustOneOnce(
  channel: "xhs" | "wx" | "weibo" | "bili" | "douyin" | "zhihu" | "x",
  q: string,
  win: SearchWin,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  const base = "https://api.justoneapi.com";
  const token = encodeURIComponent(key);

  if (channel === "xhs") {
    const res = await timedFetch(
      "JustOneAPI",
      fetcher,
      `${base}/api/xiaohongshu/search-note/v4?keyword=${encodeURIComponent(q)}&page=1&sortType=general&noteType=ALL&timeFilter=HALF_YEAR&token=${token}`,
      {},
      timeoutMs,
    );
    const root = await justOneRoot(res);
    const notes = asArray(asObject(root?.data)?.notes ?? asObject(root?.data)?.items) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of notes) {
      const n = asObject(raw);
      const id = str(n?.id || n?.note_id).toLowerCase();
      if (!id) continue;
      const at = parseEpochMs(n?.timestamp ?? n?.time) ?? xhsTimeFromId(id);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const user = asObject(n?.user);
      const { metrics, floor } = metricPairs([
        ["like", n?.liked_count],
        ["save", n?.collected_count],
        ["reply", n?.comments_count],
        ["repost", n?.shared_count],
      ]);
      out.push({
        key: `xhs:${id}`,
        url: `https://www.xiaohongshu.com/explore/${id}`,
        pf: "xhs",
        ...(at !== undefined ? { at } : {}),
        ...(str(user?.nickname) ? { author: str(user?.nickname) } : {}),
        ...(str(n?.title) ? { title: str(n?.title).slice(0, 160) } : {}),
        ...(str(n?.desc) ? { text: str(n?.desc).slice(0, 360) } : {}),
        q,
        metrics,
        ...(floor ? { floor: true } : {}),
      });
    }
    return out;
  }

  if (channel === "weibo") {
    const params = new URLSearchParams({
      q,
      startDay: isoDay(win.fromMs),
      startHour: "0",
      endDay: isoDay(win.toMs),
      endHour: "23",
      page: "1",
      token: key,
    });
    const res = await timedFetch("JustOneAPI", fetcher, `${base}/api/weibo/search-all/v2?${params.toString()}`, {}, timeoutMs);
    const root = await justOneRoot(res);
    const list = asArray(asObject(root?.data)?.weibo_list) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of list) {
      const w = asObject(raw);
      const id = str(w?.bid || w?.id);
      const uid = str(w?.user_id || "u");
      if (!id) continue;
      const { metrics, floor } = metricPairs([
        ["repost", w?.reposts_count],
        ["reply", w?.comments_count],
        ["like", w?.attitudes_count],
      ]);
      const at = parseEpochMs(w?.created_at);
      out.push({
        key: `weibo:${id}`,
        url: `https://weibo.com/${uid}/${id}`,
        pf: "weibo",
        ...(at !== undefined ? { at } : {}),
        ...(str(w?.screen_name) ? { author: str(w?.screen_name) } : {}),
        ...(str(w?.text) ? { text: stripHtmlTags(str(w?.text)).slice(0, 360) } : {}),
        q,
        metrics,
        ...(floor ? { floor: true } : {}),
      });
    }
    return out;
  }

  if (channel === "wx") {
    const root = await justOneForm(fetcher, timeoutMs, key, "/api/weixin/search-article/v1", {
      keyword: q,
      currentPage: "1",
      offset: "0",
      publishTimeType: "HALF_YEAR",
      sortType: "COMPREHENSIVE",
    });
    const data = asObject(root?.data);
    const groups = asArray(data?.data) ?? [];
    const items = groups.length > 0 ? groups.flatMap((g) => asArray(asObject(g)?.items) ?? []) : (asArray(data?.items) ?? []);
    const out: NormalizedCandidate[] = [];
    for (const raw of items) {
      const it = asObject(raw);
      const docUrl = str(it?.doc_url || it?.url);
      const target = parseExternalUrl(docUrl);
      if (!target) continue;
      const at = parseEpochMs(it?.timestamp ?? it?.date);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const src = asObject(it?.source);
      out.push({
        key: target.key,
        url: target.url,
        pf: "wx",
        ...(at !== undefined ? { at } : {}),
        ...(str(src?.title) ? { author: str(src?.title), role: "org" as const } : {}),
        ...(str(it?.title) ? { title: stripHighlight(str(it?.title)).slice(0, 160) } : {}),
        ...(str(it?.content || it?.desc) ? { text: stripHighlight(str(it?.content || it?.desc)).slice(0, 360) } : {}),
        q,
      });
    }
    return out;
  }

  if (channel === "bili") {
    const res = await timedFetch(
      "JustOneAPI",
      fetcher,
      `${base}/api/bilibili/search-video/v2?keyword=${encodeURIComponent(q)}&page=1&order=pubdate&token=${token}`,
      {},
      timeoutMs,
    );
    const root = await justOneRoot(res);
    const result = asArray(asObject(asObject(root?.data)?.data)?.result) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of result) {
      const v = asObject(raw);
      const bvid = str(v?.bvid);
      if (!bvid) continue;
      const at = parseEpochMs(v?.pubdate);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const { metrics } = metricPairs([
        ["like", v?.like],
        ["save", v?.favorites],
        ["reply", v?.review],
      ]);
      const viewsParsed = parseMetricCount(v?.play);
      out.push({
        key: `bili:${bvid}`,
        url: `https://www.bilibili.com/video/${bvid}`,
        pf: "bili",
        ...(at !== undefined ? { at } : {}),
        ...(str(v?.author) ? { author: str(v?.author) } : {}),
        ...(str(v?.title) ? { title: stripHtmlTags(str(v?.title)).slice(0, 160) } : {}),
        ...(str(v?.description) ? { text: stripHtmlTags(str(v?.description)).slice(0, 360) } : {}),
        q,
        metrics,
        ...(viewsParsed ? { views: viewsParsed.count } : {}),
      });
    }
    return out;
  }

  if (channel === "douyin") {
    const res = await timedFetch(
      "JustOneAPI",
      fetcher,
      `${base}/api/douyin/search-video/v4?keyword=${encodeURIComponent(q)}&sortType=_2&publishTime=_180&page=1&token=${token}`,
      {},
      timeoutMs,
    );
    const root = await justOneRoot(res);
    const list = asArray(asObject(root?.data)?.business_data ?? asObject(root?.data)?.data) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of list) {
      const wrap = asObject(raw);
      const aweme = asObject(wrap?.aweme_info ?? wrap?.data ?? wrap);
      const id = str(aweme?.aweme_id);
      if (!id) continue;
      const at = parseEpochMs(aweme?.create_time);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const stat = asObject(aweme?.statistics);
      const author = asObject(aweme?.author);
      const { metrics } = metricPairs([
        ["like", stat?.digg_count],
        ["reply", stat?.comment_count],
        ["save", stat?.collect_count],
        ["repost", stat?.share_count],
      ]);
      out.push({
        key: `douyin:${id}`,
        url: `https://www.douyin.com/video/${id}`,
        pf: "douyin",
        ...(at !== undefined ? { at } : {}),
        ...(str(author?.nickname) ? { author: str(author?.nickname) } : {}),
        ...(str(aweme?.desc) ? { text: str(aweme?.desc).slice(0, 360) } : {}),
        q,
        metrics,
      });
    }
    return out;
  }

  if (channel === "zhihu") {
    const res = await timedFetch(
      "JustOneAPI",
      fetcher,
      `${base}/api/zhihu/search/v1?keyword=${encodeURIComponent(q)}&sort=created_time&timeInterval=half_a_year&offset=0&token=${token}`,
      {},
      timeoutMs,
    );
    const root = await justOneRoot(res);
    const list = asArray(asObject(root?.data)?.data) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of list) {
      const obj = asObject(asObject(raw)?.object);
      const id = str(obj?.id);
      if (!id) continue;
      const at = parseEpochMs(obj?.created_time);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const author = asObject(obj?.author);
      const question = asObject(obj?.question);
      const title = stripHtmlTags(str(obj?.title || question?.name)).slice(0, 160);
      const text = stripHtmlTags(str(obj?.excerpt || obj?.content)).slice(0, 360);
      const { metrics } = metricPairs([
        ["like", obj?.voteup_count],
        ["reply", obj?.comment_count],
      ]);
      const url = question ? `https://www.zhihu.com/question/${str(question.id)}/answer/${id}` : `https://zhuanlan.zhihu.com/p/${id}`;
      out.push({
        key: `zhihu:${id}`,
        url,
        pf: "zhihu",
        ...(at !== undefined ? { at } : {}),
        ...(str(author?.name) ? { author: stripHtmlTags(str(author?.name)) } : {}),
        ...(title ? { title } : {}),
        ...(text ? { text } : {}),
        q,
        metrics,
      });
    }
    return out;
  }

  const res = await timedFetch(
    "JustOneAPI",
    fetcher,
    `${base}/api/twitter/search/v1?keyword=${encodeURIComponent(q)}&searchType=LATEST&token=${token}`,
    {},
    timeoutMs,
  );
  const root = await justOneRoot(res);
  const timeline = asArray(asObject(root?.data)?.timeline) ?? [];
  return timeline
    .map((t) => twitterTweetToCandidate(asObject(t), q))
    .filter((x): x is NormalizedCandidate => x !== undefined && (x.at === undefined || (x.at >= win.fromMs && x.at <= win.toMs)));
}

export async function searchTikHub(
  channel: "xhs" | "wx" | "weibo" | "bili" | "douyin" | "x",
  q: string,
  win: SearchWin,
  key: string,
  fetcher: typeof fetch,
  timeoutMs: number,
): Promise<NormalizedCandidate[]> {
  const headers = { accept: "application/json", authorization: `Bearer ${key}` };
  if (channel === "wx") {
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/wechat/search/fetch_wechat_search_v2?keyword=${encodeURIComponent(q)}&page=1`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    const list = asArray(asObject(root?.data)?.items ?? root?.data) ?? [];
    return webRowsToCandidates(list, q, "url", "desc", "publish_time", "nickname").filter(
      (x) => x.at === undefined || (x.at >= win.fromMs && x.at <= win.toMs),
    );
  }
  if (channel === "xhs") {
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/xiaohongshu/web/search_notes?keyword=${encodeURIComponent(q)}&page=1&sort=general`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    const items = asArray(asObject(asObject(root?.data)?.data)?.items ?? asObject(root?.data)?.items) ?? [];
    const out: NormalizedCandidate[] = [];
    for (const raw of items) {
      const it = asObject(raw);
      const id = str(it?.id).toLowerCase();
      const card = asObject(it?.note_card ?? it);
      if (!id || !card) continue;
      const at = xhsTimeFromId(id);
      if (at !== undefined && (at < win.fromMs || at > win.toMs)) continue;
      const user = asObject(card.user);
      const interact = asObject(card.interact_info);
      const { metrics, floor } = metricPairs([["like", interact?.liked_count]]);
      out.push({
        key: `xhs:${id}`,
        url: `https://www.xiaohongshu.com/explore/${id}`,
        pf: "xhs",
        ...(at !== undefined ? { at } : {}),
        ...(str(user?.nickname) ? { author: str(user?.nickname) } : {}),
        ...(str(card.display_title || card.title) ? { title: str(card.display_title || card.title).slice(0, 160) } : {}),
        q,
        metrics,
        ...(floor ? { floor: true } : {}),
      });
    }
    return out;
  }
  if (channel === "x") {
    const fullQuery = `${q} since:${isoDay(win.fromMs)} until:${isoDay(win.toMs + 86_400_000)}`;
    const res = await timedFetch(
      "TikHub",
      fetcher,
      `https://api.tikhub.io/api/v1/twitter/web/fetch_search_timeline?keyword=${encodeURIComponent(fullQuery)}&search_type=Latest`,
      { headers },
      timeoutMs,
    );
    const root = asObject(await providerJson("TikHub", res));
    const list = asArray(asObject(root?.data)?.timeline ?? root?.data) ?? [];
    return list.map((t) => twitterTweetToCandidate(asObject(t), q)).filter((x): x is NormalizedCandidate => x !== undefined);
  }
  return [];
}
