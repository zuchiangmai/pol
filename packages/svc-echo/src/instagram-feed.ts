import { asArray, asObject, ProviderError, providerJson, timedFetch } from "@pol/svc-kit";
import type { EchoAdapterEnv } from "./adapters.ts";
import { instagramMediaCandidate, instagramObjects } from "./instagram-detail.ts";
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
  next: string;
}
function mediaOf(edges: unknown): Row[] {
  if (!Array.isArray(edges)) throw new ProviderError("Instagram", 502, "missing Instagram feed");
  const nodes = edges.flatMap((e) => {
    const n = asObject(asObject(e)?.node);
    return n ? [n] : [];
  });
  if (nodes.length !== edges.length) throw new ProviderError("Instagram", 502, "incomplete Instagram feed");
  return nodes;
}

function ownPost(handle: string, row: Row, win: AccountWindow) {
  const post = instagramMediaCandidate(row);
  if (!post?.author || !post.at) throw new ProviderError("Instagram", 502, "missing post identity or date");
  if (post.at < win.fromMs || post.at > win.toMs) return;
  const primary = post.author.toLowerCase() === handle;

  const collaborators = new Set<string>();
  for (const entry of asArray(row.coauthor_producers) ?? []) {
    const actor = asObject(entry);
    if (actor?.is_private === true || typeof actor?.username !== "string") continue;
    const name = instagramHandle(actor.username);
    if (name && name !== post.author.toLowerCase()) collaborators.add(name);
  }
  if (!primary && !collaborators.has(handle)) return;
  let q = primary ? "" : `ins:@${handle}`;
  for (const name of collaborators) {
    if (name === handle) continue;
    const list = (q ? `${q},@` : "ins:@") + name;
    if (list.length <= 120) q = list;
  }
  return { ...post, role: "own" as const, ...(q ? { q } : {}) };
}

async function publicPage(handle: string, win: AccountWindow, env: EchoAdapterEnv, trail: string[]): Promise<Page> {
  const read = async (path: string) => {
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
  };
  const users: Row[] = [];
  for (const obj of await read(handle)) {
    const u = asObject(obj.xig_user_by_username);
    if (u) users.push(u);
  }
  const owner = users.find((u) => String(u.username ?? "").toLowerCase() === handle);
  if (!owner || owner.is_private === true || owner.is_unpublished === true || !owner.pk)
    throw new ProviderError("Instagram", 502, "public Instagram profile unavailable");
  const timeline = users.find((u) => u.pk === owner.pk && u.polaris_ordered_timeline_connection);
  const feed = asObject(timeline?.polaris_ordered_timeline_connection);
  const nodes = mediaOf(feed?.edges);
  const posts: NormalizedCandidate[] = [];
  const seen = new Set<string>();
  const max = Math.min(12, (win.maxCalls ?? 13) - 1);
  let error: ProviderError | undefined;
  const candidates = nodes.slice(0, 12).flatMap((n) => {
    const post = instagramMediaCandidate(n);
    return post?.id ? [{ id: post.id, clips: n.product_type === "clips", last: env.lastObserved?.(post.key) ?? 0 }] : [];
  });
  if (candidates.length !== Math.min(nodes.length, 12)) throw new ProviderError("Instagram", 502, "missing Instagram post identity");
  for (const { id, clips } of candidates.sort((a, b) => trail.indexOf(a.id) - trail.indexOf(b.id) || a.last - b.last)) {
    if (seen.size >= max) break;
    if (seen.has(id)) continue;
    seen.add(id);
    const pos = trail.indexOf(id);
    if (pos >= 0) trail.splice(pos, 1);
    trail.push(id);
    if (trail.length > 12) trail.shift();
    try {
      let detail: Row | undefined;
      for (const obj of await read((clips ? "reel/" : "p/") + id)) {
        if (obj.code === id && obj.user && obj.taken_at) {
          detail = obj;
          break;
        }
      }
      if (!detail) throw new ProviderError("Instagram", 502, "public Instagram post unavailable");
      const p = ownPost(handle, detail, win);
      if (p) posts.push(p);
    } catch (e) {
      if (!(e instanceof ProviderError)) throw e;
      error = e;
      if ([401, 403, 429].includes(e.status)) break;
    }
  }
  if (error) {
    if (!posts.length || !win.onPartial) throw error;
    win.onPartial(error);
  }
  return { posts, next: "" };
}

async function providerPage(handle: string, win: AccountWindow, env: EchoAdapterEnv, token: string, cursor: string): Promise<Page> {
  const query = new URLSearchParams({ username: handle, first: "12", ...(cursor ? { after: cursor } : { count: "12" }) });
  const res = await timedFetch(
    "TikHub",
    env.paidFetch?.("tikhub") ?? env.fetcher,
    `https://api.tikhub.io/api/v1/instagram/v3/get_user_posts?${query}`,
    { redirect: "error", headers: { authorization: `Bearer ${token}`, accept: "application/json" } },
    env.timeoutMs,
  );
  const result = asObject(await providerJson("TikHub", res));
  if (!result || (result.code !== undefined && Number(result.code) !== 200))
    throw new ProviderError("TikHub", 502, "Instagram provider rejected the page");
  const data = asObject(result.data);
  const feed = asObject(data?.data) ?? data;
  const info = asObject(feed?.page_info);
  if (typeof info?.has_next_page !== "boolean") throw new ProviderError("TikHub", 502, "missing Instagram page information");
  const next = info.has_next_page && typeof info.end_cursor === "string" ? info.end_cursor : "";
  if (info.has_next_page && (!next || next === cursor || next.length > 4096))
    throw new ProviderError("TikHub", 400, "invalid Instagram history cursor");
  const nodes = mediaOf(feed?.edges);
  const posts: NormalizedCandidate[] = [];
  for (const n of nodes) {
    const item = ownPost(handle, n, win);
    if (item) posts.push(item);
  }
  const exhausted = nodes.length > 0 && nodes.every((n) => (instagramMediaCandidate(n)?.at ?? Infinity) < win.fromMs);
  return { posts, next: exhausted ? "" : next };
}

export async function instagramPage(
  raw: string,
  win: AccountWindow,
  env: EchoAdapterEnv,
  cursor = "",
  trail: string[] = [],
): Promise<Page> {
  const handle = instagramHandle(raw);
  if (!handle) throw new ProviderError("Instagram", 400, "invalid Instagram username");
  const key = env.keyOf("tikhub");
  if (key) return providerPage(handle, win, env, key, cursor);
  if (cursor) throw new ProviderError("Instagram", 400, "Instagram history needs a paging provider");
  if ((win.maxCalls ?? 13) < 2) throw new ProviderError("Instagram", 429, "public Instagram needs a profile and a post request");
  return publicPage(handle, win, env, trail);
}

export async function instagramPosts(handle: string, win: AccountWindow, env: EchoAdapterEnv) {
  const posts = new Map<string, NormalizedCandidate>();
  const seen = new Set<string>();
  let cursor = "";
  for (let i = 0; i < Math.min(win.maxCalls ?? 1, 8); i++) {
    let page: Page;
    try {
      page = await instagramPage(handle, win, env, cursor);
    } catch (err) {
      if (!posts.size || !win.onPartial || !(err instanceof ProviderError)) throw err;
      win.onPartial(err);
      break;
    }
    for (const row of page.posts) posts.set(row.key, row);
    if (!page.next) break;
    if (seen.has(page.next)) throw new ProviderError("TikHub", 400, "repeated Instagram history cursor");
    seen.add(page.next);
    cursor = page.next;
  }
  return [...posts.values()];
}
