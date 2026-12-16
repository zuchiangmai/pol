import { asArray, asObject, ProviderError, providerJson, timedFetch } from "@pol/svc-kit";
import type { EchoAdapterEnv } from "./adapters.ts";
import { observeFollowers } from "./follower-profile.ts";
import { instagramCode, instagramMediaCandidate, instagramObjects } from "./instagram-detail.ts";
import { publicReplies } from "./instagram-replies.ts";
import type { NormalizedCandidate } from "./normalize.ts";
import type { AccountWindow } from "./twitterapi.ts";

const profileName = /^(?!.*\.\.)(?!\.)[a-z0-9._]{1,30}(?<!\.)$/;
const reserved = new Set(["p", "reel", "reels", "tv", "stories", "explore", "direct", "accounts", "share", "about"]);

export function instagramHandle(value: string): string | undefined {
  const handle = value.trim().replace(/^@/, "").toLowerCase();
  return profileName.test(handle) && !reserved.has(handle) ? handle : undefined;
}

export function instagramWatch(h: Record<string, unknown>): string | undefined {
  if ((h.pf === "ins" || h.pf === "instagram") && typeof h.handle === "string") return instagramHandle(h.handle);
  if (h.pf !== "web" || typeof h.url !== "string") return;
  let u: URL;
  try {
    u = new URL(h.url);
  } catch {
    return;
  }
  if (!/^https?:$/.test(u.protocol) || !/^(?:www\.|m\.)?instagram\.com$/.test(u.hostname) || u.username || u.password) return;
  const name = /^\/([^/]+)(?:\/reels)?\/?$/.exec(u.pathname)?.[1];
  return name ? instagramHandle(name) : undefined;
}

type Row = Record<string, unknown>;
interface Page {
  posts: NormalizedCandidate[];
  replies: NormalizedCandidate[];
  next: string;
  calls: number;
  fallback?: string;
  partial: boolean;
}

const providerURL = "https://api.tikhub.io/api/v1/instagram/v3/get_user_posts";

function classifyHistoryError(status: number, text: string): "expired" | "parameters" | "unknown" {
  if (status !== 400 && status !== 422) return "unknown";
  const cursor = /(?:cursor|next_max_id|\bafter\b|游标)/i.test(text);
  if (text === "expired" || (cursor && /(?:expired|stale|repeated|non-advancing|失效|过期)/i.test(text))) return "expired";
  if (/(?:parameters?|arguments?|\bfirst\b|\bcount\b|username|参数)/i.test(text)) return "parameters";
  if (cursor && /(?:invalid|无效)/i.test(text)) return "expired";
  return status === 422 ? "parameters" : "unknown";
}

export function instagramHistoryFailure(error: ProviderError) {
  return classifyHistoryError(error.status, error.said);
}

function providerError(status: number, body: unknown) {
  const obj = asObject(body);
  const message = obj ? JSON.stringify([obj.message, obj.message_zh, obj.error, obj.detail]) : String(body);
  return new ProviderError("TikHub", status, classifyHistoryError(status, message.slice(0, 1024)));
}

export function instagramFetcher(fetcher: typeof fetch): typeof fetch {
  return async (input, init) => {
    const res = await fetcher(input, init);
    if (res.status !== 400 && res.status !== 422) return res;
    const url = input instanceof Request ? input.url : String(input);
    if (url.split("?")[0] !== providerURL) return res;
    const text = await res.text().catch(() => "");
    let body: unknown = text;
    try {
      body = JSON.parse(text);
    } catch {}
    throw providerError(res.status, body);
  };
}

function mediaOf(edges: unknown): Row[] {
  if (!Array.isArray(edges)) throw new ProviderError("Instagram", 502, "missing Instagram feed");
  return edges.map((edge) => asObject(asObject(edge)?.node) ?? {});
}

async function readPublic(path: string, env: EchoAdapterEnv) {
  const response = await timedFetch(
    "Instagram",
    env.fetcher,
    `https://www.instagram.com/${path}/`,
    {
      redirect: "error",
      headers: { "user-agent": "Mozilla/5.0 (compatible; pol echo link reader)", accept: "text/html,application/xhtml+xml" },
    },
    env.timeoutMs,
  );
  if (!response.ok) throw new ProviderError("Instagram", response.status);
  return instagramObjects(await response.text());
}

async function publicGrid(handle: string, env: EchoAdapterEnv, reels = false) {
  const users: Row[] = [];
  for (const obj of await readPublic(reels ? `${handle}/reels` : handle, env)) {
    const u = asObject(obj.xig_user_by_username);
    if (u) users.push(u);
  }
  const owner = users.find((u) => String(u.username ?? "").toLowerCase() === handle);
  if (!owner || owner.is_private === true || owner.is_unpublished === true || !owner.pk)
    throw new ProviderError("Instagram", 502, "public Instagram profile unavailable");
  users.some((u) => u.pk === owner.pk && observeFollowers("ins", handle, u, env.onFollowers));
  const field = reels ? "polaris_clips_connection" : "polaris_ordered_timeline_connection";
  const timeline = users.find((u) => u.pk === owner.pk && u[field]);
  return mediaOf(asObject(timeline?.[field])?.edges).slice(0, 12);
}

async function publicDetail(id: string, video: boolean, env: EchoAdapterEnv) {
  const rows = [...(await readPublic(`${video ? "reel" : "p"}/${id}`, env))].filter((row) => row.code === id);
  const media = rows.find((row) => row.user && row.taken_at);
  if (!media) throw new ProviderError("Instagram", 502, "public Instagram post unavailable");
  return { media, rows };
}

function observeFeedFollowers(handle: string, env: EchoAdapterEnv, data: Row | undefined, rows: readonly Row[]) {
  if (!env.onFollowers) return;
  if (
    observeFollowers("ins", handle, data?.user, env.onFollowers) ||
    observeFollowers("ins", handle, asObject(data?.data)?.user, env.onFollowers)
  )
    return;
  for (const row of rows) if (observeFollowers("ins", handle, row.user ?? row.owner, env.onFollowers)) return;
}

async function reelFeed(handle: string, env: EchoAdapterEnv, token: string) {
  const url = new URL("https://api.tikhub.io/api/v1/instagram/v3/get_user_reels");
  url.searchParams.set("username", handle);
  url.searchParams.set("first", "12");
  const res = await timedFetch(
    "TikHub",
    env.paidFetch?.("tikhub") ?? env.fetcher,
    url.href,
    { redirect: "error", headers: { authorization: `Bearer ${token}`, accept: "application/json" } },
    env.timeoutMs,
  );
  const root = asObject(await providerJson("TikHub", res));
  if (!root || Number(root.code ?? 200) !== 200) throw new ProviderError("TikHub", 502, "missing Reels");
  const data = asObject(root.data);
  const rows = Array.isArray(data?.edges) ? mediaOf(data.edges) : (asArray(data?.items) ?? []);
  const media = rows.map((row) => asObject(asObject(row)?.media) ?? asObject(row)).filter((row): row is Row => !!row);
  observeFeedFollowers(handle, env, data, media);
  return media;
}

const widePrefix = "ig-wide:";

async function providerFeed(handle: string, env: EchoAdapterEnv, token: string, cursor: string, wide: boolean) {
  const size = wide ? "50" : "12";
  const after = wide ? cursor.slice(widePrefix.length) : cursor;
  const query = new URLSearchParams({ username: handle, first: size, ...(after ? { after } : { count: size }) });
  const res = await timedFetch(
    "TikHub",
    env.paidFetch?.("tikhub") ?? instagramFetcher(env.fetcher),
    `${providerURL}?${query}`,
    { redirect: "error", headers: { authorization: `Bearer ${token}`, accept: "application/json" } },
    env.timeoutMs,
  );
  const result = asObject(await providerJson("TikHub", res));
  if (!result || (result.code !== undefined && Number(result.code) !== 200)) {
    const status = Number(result?.code);
    throw providerError(status >= 400 && status <= 599 ? status : 502, result);
  }
  const data = asObject(result.data);
  const nested = asObject(data?.data);
  const feed = Array.isArray(data?.edges) ? data : nested;
  const info = asObject(feed?.page_info);
  const items = asArray(data?.items);
  const rows: Row[] = [];
  let malformed = false;
  let more: boolean;
  let raw: unknown;
  if (typeof info?.has_next_page === "boolean") {
    rows.push(...mediaOf(feed?.edges));
    more = info.has_next_page;
    raw = info.end_cursor;
  } else if (items && data) {
    malformed = typeof data.more_available !== "boolean" && !("next_max_id" in data);
    more = typeof data.more_available === "boolean" ? data.more_available : Boolean(data.next_max_id);
    raw = data.next_max_id;
    const grid = asObject(asObject(nested?.user)?.edge_owner_to_timeline_media);
    if (Array.isArray(grid?.edges)) rows.push(...mediaOf(grid.edges));
  } else throw new ProviderError("TikHub", 502, "missing Instagram page information");
  for (const item of items ?? []) rows.push(asObject(item) ?? {});
  if (typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 0) raw = String(raw);
  const next = more && typeof raw === "string" && raw ? (wide ? widePrefix : "") + raw : "";
  if (more && (!next || next === cursor || next.length > 4096)) malformed = true;
  if (malformed && !rows.length) throw new ProviderError("TikHub", 400, "invalid Instagram history cursor");
  observeFeedFollowers(handle, env, data, rows);
  return { rows, next: malformed ? "" : next, partial: malformed };
}

interface Entry {
  video: boolean;
  hidden: boolean;
  coauthors: Set<string>;
  identified: boolean;
  post?: NormalizedCandidate;
  reel?: Row;
}

function mergeMedia(entry: Entry, row: Row) {
  const item = instagramMediaCandidate(row);
  if (!item) return;
  const prev = entry.post;
  if (
    prev &&
    (item.author?.toLowerCase() !== prev.author?.toLowerCase() || (item.authorId && prev.authorId && item.authorId !== prev.authorId))
  )
    return;
  const actors = asArray(row.coauthor_producers);
  entry.identified ||= !!actors;
  for (const actor of actors ?? []) {
    const u = asObject(actor);
    if (typeof u?.username !== "string" || u.is_private === true || u.is_unpublished === true) continue;
    const name = instagramHandle(u.username);
    if (name && name !== item.author?.toLowerCase()) entry.coauthors.add(name);
  }
  entry.hidden ||= row.like_and_view_counts_disabled === true;
  const { metrics, views, ...fields } = { ...item, ...prev };
  const counts = new Map([...(item.metrics ?? []), ...(prev?.metrics ?? [])].map((m) => [m.kind, m]));
  if (entry.hidden) counts.delete("like");
  entry.post = {
    ...fields,
    ...(!entry.hidden && views !== undefined ? { views } : {}),
    ...(counts.size ? { metrics: [...counts.values()] } : {}),
  };
}

function owned(handle: string, entry: Entry) {
  const post = entry.post;
  if (!post?.author || !post.at) return;
  const primary = post.author.toLowerCase() === handle;
  if (!primary && !entry.coauthors.has(handle)) return;
  let q = primary ? "" : `ins:@${handle}`;
  for (const name of entry.coauthors) {
    if (name === handle) continue;
    const list = (q ? `${q},@` : "ins:@") + name;
    if (list.length <= 120) q = list;
  }
  return { ...post, role: "own" as const, ...(q ? { q } : {}) };
}

export async function instagramPage(
  raw: string,
  win: AccountWindow,
  env: EchoAdapterEnv,
  cursor = "",
  trail: string[] = [],
  allowPaidReels = true,
): Promise<Page> {
  const handle = instagramHandle(raw);
  if (!handle) throw new ProviderError("Instagram", 400, "invalid Instagram username");
  const key = env.keyOf("tikhub");
  if (!key && cursor) throw new ProviderError("Instagram", 400, "Instagram history needs a paging provider");
  const limit = win.maxCalls ?? (key ? 1 : 13);
  if (limit < (key ? 1 : 2)) throw new ProviderError("Instagram", 429, "Instagram request limit reached");
  const result: Page = { posts: [], replies: [], next: "", calls: 0, partial: false };
  const entries = new Map<string, Entry>();
  const add = (row: Row, grid = false) => {
    const id = instagramCode(row);
    if (!id) {
      result.partial = true;
      return;
    }
    const entry: Entry = entries.get(id) ?? { video: false, hidden: false, coauthors: new Set(), identified: false };
    entry.video ||= row.product_type === "clips" || Number(row.media_type) === 2 || row.is_video === true;
    if (!grid) mergeMedia(entry, row);
    entries.set(id, entry);
  };
  let providerIssue: ProviderError | undefined;
  let publicIssue: ProviderError | undefined;
  let paid = false;
  if (key) {
    const sizes = cursor ? [cursor.startsWith(widePrefix)] : [false, true];
    for (const wide of sizes) {
      if (result.calls >= limit) break;
      try {
        result.calls++;
        const page = await providerFeed(handle, env, key, cursor, wide);
        paid = true;
        result.partial ||= page.partial;
        if (cursor && page.partial) win.onPartial?.(new ProviderError("TikHub", 400, "invalid Instagram history cursor"));
        for (const row of page.rows) add(row);
        if (!result.next) result.next = page.next;
        else if (page.next && page.next.slice(widePrefix.length) !== result.next) result.fallback = page.next;
      } catch (error) {
        if (cursor || !(error instanceof ProviderError)) throw error;
        result.partial = true;
        providerIssue = error;
        if ([401, 402, 403, 429].includes(error.status)) break;
      }
    }
  }
  if (!cursor && result.calls < limit) {
    try {
      result.calls++;
      for (const row of await publicGrid(handle, env)) add(row, true);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
      result.partial = true;
      publicIssue = error;
    }
  }
  if (
    !cursor &&
    result.calls + 2 < limit &&
    ![401, 403, 429].includes(publicIssue?.status ?? 0) &&
    [...entries.values()].some((e) => e.video && !e.hidden && (e.post || !key) && e.post?.views === undefined)
  ) {
    try {
      result.calls++;
      for (const row of await publicGrid(handle, env, true)) {
        const id = instagramCode(row);
        if (!id) continue;
        const entry = entries.get(id) ?? { video: true, hidden: false, identified: false, coauthors: new Set<string>() };
        entry.reel = row;
        entry.video = true;
        entries.set(id, entry);
      }
    } catch (err) {
      if (!(err instanceof ProviderError)) throw err;
    }
  }
  if (
    !cursor &&
    paid &&
    allowPaidReels &&
    key &&
    result.calls + 3 < limit &&
    ![401, 402, 403, 429].includes(providerIssue?.status ?? 0) &&
    [...entries.values()].some((e) => e.video && !e.hidden && !e.reel && e.post && e.post.views === undefined)
  ) {
    try {
      result.calls++;
      for (const row of await reelFeed(handle, env, key)) add(row);
    } catch (error) {
      if (!(error instanceof ProviderError)) throw error;
    }
  }
  const last = (id: string) => env.lastObserved?.(`ins:${id}`) ?? 0;
  const ordered = [...entries].sort(([a], [b]) => trail.indexOf(a) - trail.indexOf(b) || last(a) - last(b));
  let mayRead = ![401, 403, 429].includes(publicIssue?.status ?? 0);
  let oldest = true;
  for (const [id, entry] of ordered) {
    const p = entry.post;
    const unidentified = p?.author?.toLowerCase() !== handle && !entry.identified;
    const needsDetail = !p?.at || unidentified || (!entry.hidden && (p.metrics?.length ?? 0) < 2);
    const comments = p?.metrics?.find((m) => m.kind === "reply")?.count ?? 0;
    let detail: Row[] = [];
    if (needsDetail || (comments > 0 && p?.at && p.at >= win.fromMs && owned(handle, entry))) {
      if (mayRead && result.calls < limit) {
        if (!key) {
          const pos = trail.indexOf(id);
          if (pos >= 0) trail.splice(pos, 1);
          trail.push(id);
          if (trail.length > 12) trail.shift();
        }
        try {
          result.calls++;
          const data = await publicDetail(id, entry.video, env);
          const exact = instagramMediaCandidate(data.media);
          if (
            exact &&
            (!p ||
              (p.author?.toLowerCase() === exact.author?.toLowerCase() &&
                (!p.authorId || !exact.authorId || p.authorId === exact.authorId)))
          )
            detail = data.rows;
          mergeMedia(entry, data.media);
        } catch (error) {
          if (!(error instanceof ProviderError)) throw error;
          if (needsDetail) {
            publicIssue = error;
            result.partial = true;
          }
          if ([401, 403, 429].includes(error.status)) mayRead = false;
        }
      } else if (needsDetail) result.partial = true;
    }
    const at = entry.post?.at;
    if (!at) {
      result.partial = true;
      oldest = false;
      continue;
    }
    if (at < win.fromMs) continue;
    oldest = false;
    const post = owned(handle, entry);
    if (post && at <= win.toMs) {
      const reel = entry.reel;
      const user = asObject(reel?.user);
      const plays = reel?.play_count;
      const matched =
        reel && user && post.authorId && String(user.pk) === post.authorId && user.is_private !== true && user.is_unpublished !== true;
      const available =
        matched &&
        !entry.hidden &&
        reel.like_and_view_counts_disabled !== true &&
        typeof plays === "number" &&
        Number.isSafeInteger(plays) &&
        plays >= 0;
      result.posts.push(available ? { ...post, views: plays } : post);
      if (detail.length) result.replies.push(...publicReplies(post, handle, detail, win.toMs));
    }
  }
  if (oldest && entries.size > 0) {
    result.next = "";
    delete result.fallback;
  }
  const error = paid ? undefined : (providerIssue ?? publicIssue);
  if (error) {
    if (!result.posts.length) throw error;
    win.onPartial?.(error);
  }
  return result;
}

export async function instagramPosts(handle: string, win: AccountWindow, env: EchoAdapterEnv) {
  const posts = new Map<string, NormalizedCandidate>();
  const seen = new Set<string>();
  let cursor = "";
  let fallback = "";
  let remaining = win.maxCalls ?? (env.keyOf("tikhub") ? 1 : 13);
  for (let i = 0; i < 8 && remaining > 0; i++) {
    let page: Page;
    try {
      page = await instagramPage(handle, { ...win, maxCalls: remaining }, env, cursor);
    } catch (err) {
      if (cursor && fallback && remaining >= 2 && err instanceof ProviderError && [400, 422].includes(err.status)) {
        remaining--;
        cursor = fallback;
        fallback = "";
        seen.add(cursor);
        continue;
      }
      if (!posts.size || !win.onPartial || !(err instanceof ProviderError)) throw err;
      win.onPartial(err);
      break;
    }
    remaining -= page.calls;
    for (const reply of page.replies) win.onReply?.(reply);
    for (const row of page.posts) if (!posts.has(row.key)) posts.set(row.key, row);
    if (!page.next) break;
    if (seen.has(page.next)) {
      const issue = new ProviderError("TikHub", 400, "repeated Instagram history cursor");
      if (!posts.size || !win.onPartial) throw issue;
      win.onPartial(issue);
      break;
    }
    seen.add(page.next);
    cursor = page.next;
    fallback = page.fallback ?? "";
  }
  return [...posts.values()];
}
