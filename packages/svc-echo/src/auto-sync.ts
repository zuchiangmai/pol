import { createHash } from "node:crypto";
import type { Storage } from "@pol/host";
import { asObject, ProviderError } from "@pol/svc-kit";
import { decode, decodeHeader } from "@pol/zu";
import { type EchoAdapterEnv, fetchAccountPosts } from "./adapters.ts";
import { instagramHistoryFailure, instagramPage, instagramWatch } from "./instagram-feed.ts";
import { deduplicateCandidates, type NormalizedCandidate } from "./normalize.ts";
import type { EchoStateStore, SyncProgress } from "./store.ts";
import { twitterAccountPosts, type twitterApi, twitterHistoryPage, twitterSearchHit } from "./twitterapi.ts";

const DAY = 86_400_000;
export interface Account {
  readonly pf?: "ins" | "wx";
  readonly target: string;
  readonly targets?: readonly string[];
  readonly handle: string;
}
type Watch = { target: string; by: string; body: Record<string, unknown> };

function isPersonalWatch(body: Record<string, unknown>): boolean {
  if (typeof body.did === "string" && body.did.trim().length > 0) return true;
  if (typeof body.roleLabel === "string") {
    const label = body.roleLabel.trim().toLowerCase();
    if (label === "person" || label === "个人") return true;
  }
  return false;
}

function accountGlobalKey(account: Pick<Account, "pf" | "handle">): string {
  return `${account.pf ?? "x"}:${account.handle.trim().replace(/^@+/, "").toLowerCase()}`;
}

export function accountTargetsOf(account: Pick<Account, "target" | "targets">): readonly string[] {
  const list = account.targets && account.targets.length > 0 ? account.targets : [account.target];
  return [...new Set(list.filter(Boolean))];
}

export function dedupeWatchedAccounts(accounts: readonly Account[]): Account[] {
  const merged = new Map<string, { pf?: "ins" | "wx"; handle: string; targets: string[] }>();
  for (const raw of accounts) {
    const handle = raw.handle.trim().replace(/^@+/, "").toLowerCase();
    if (!handle) continue;
    const key = `${raw.pf ?? "x"}:${handle}`;
    const targets = accountTargetsOf(raw);
    if (targets.length === 0) continue;
    const prev = merged.get(key);
    if (!prev) {
      merged.set(key, { ...(raw.pf ? { pf: raw.pf } : {}), handle, targets: [...targets] });
    } else {
      for (const t of targets) {
        if (!prev.targets.includes(t)) prev.targets.push(t);
      }
    }
  }
  return [...merged.values()].map((item) => ({
    ...(item.pf ? { pf: item.pf } : {}),
    target: item.targets[0] as string,
    targets: item.targets,
    handle: item.handle,
  }));
}

export function watchedAccounts(
  watches: readonly Watch[],
  coordinator: (did: string) => boolean,
  _resident?: (did: string) => boolean,
  extraAccounts: readonly Account[] = [],
): Account[] {
  const active = new Map<string, Account[]>();
  for (const { by, target, body } of watches) {
    if (!coordinator(by)) continue;
    active.delete(target);
    if (body.kind !== "creator" || body.off === true || isPersonalWatch(body) || !Array.isArray(body.handles)) continue;
    const handles = new Map<string, Account>();
    for (const item of body.handles.slice(0, 24)) {
      const h = asObject(item);
      const ig = h && instagramWatch(h);
      if (ig) {
        handles.set(`ins:${ig}`, { target, pf: "ins", handle: ig });
        continue;
      }
      if (!h || typeof h.pf !== "string" || typeof h.handle !== "string" || (h.mode !== undefined && h.mode !== "auto")) continue;
      const handle = h.handle.trim().replace(/^@/, "").toLowerCase();
      const pf = h.pf.toLowerCase();
      if (pf === "wx" && /^[\p{L}\p{N}_-]{1,64}$/u.test(handle) && !/^biz-\d+$/.test(handle))
        handles.set(`wx:${handle}`, { target, pf, handle });
      if (["x", "twitter", "x-article"].includes(pf) && /^[a-z0-9_]{1,15}$/.test(handle)) handles.set(handle, { target, handle });
    }
    active.set(target, [...handles.values()]);
  }
  return dedupeWatchedAccounts([...extraAccounts, ...[...active.values()].flat()]);
}

export function readWatches(storage: Storage, city: string): Watch[] {
  storage.releaseHeldBack();
  const watches: Watch[] = [];
  let cursor: { at: bigint; cid: Uint8Array } | undefined;
  for (;;) {
    const page = storage.catalog.recentCurrent({ to: city, type: "echo/watch" }, 256, cursor);
    for (const row of page) {
      if (!row.body) continue;
      const header = decodeHeader(row.header);
      if (typeof header === "string") continue;
      const body = asObject(decode(row.body));
      if (body) watches.push({ target: header.key, by: row.by, body });
    }
    const last = page.at(-1);
    if (!last || page.length < 256) break;
    cursor = last;
  }
  return watches.reverse();
}

type Work = Account & { progress: SyncProgress; kind: "recent" | "history"; attempted: number };

export function syncId({ pf, handle }: Account) {
  return pf ? `${pf}:${handle}` : handle;
}

export function wechatCalls(handle: string) {
  return /^gh_[a-z0-9]+$/i.test(handle) ? 2 : 3;
}

export function nextSync(
  accounts: readonly Account[],
  store: EchoStateStore,
  now: number,
  interval: number,
  instagramHistory = true,
): Work | undefined {
  let next: Work | undefined;
  for (const account of accounts) {
    const p = store.syncProgress(account.target, syncId(account));
    const recent = !p.attempted || now - p.attempted >= (account.pf === "wx" ? Math.max(interval, DAY) : interval);
    const history =
      account.pf !== "wx" &&
      (account.pf !== "ins" || (instagramHistory && Boolean(p.cursor))) &&
      p.refreshed > 0 &&
      (p.retryAt ? now >= p.retryAt : !p.historyAttempted || now - p.historyAttempted >= DAY);
    if (!recent && !history) continue;
    const attempted = recent ? p.attempted : p.historyAttempted;
    const kind = recent ? "recent" : "history";
    if (!next || (recent && next.kind === "history") || (next.kind === kind && attempted < next.attempted))
      next = { ...account, progress: p, kind, attempted };
  }
  return next;
}

export async function syncWeChat(
  job: Work,
  store: EchoStateStore,
  env: EchoAdapterEnv,
  now: number,
  limit: number,
  save: (p: NormalizedCandidate) => Promise<void>,
  active: () => boolean,
) {
  const id = syncId(job);
  const attempt = { ...job.progress, attempted: now, coverage: "partial" };
  store.saveSyncProgress(job.target, id, attempt);
  const posts = deduplicateCandidates(
    await fetchAccountPosts("wx", job.handle, { fromMs: now - 90 * DAY, toMs: now, maxCalls: limit }, env),
  );
  if (!posts.length) return;
  for (const post of posts) {
    if (!active()) return;
    await save({ ...post, author: job.handle });
  }
  if (active())
    store.saveSyncProgress(job.target, id, {
      ...attempt,
      refreshed: now,
      count: posts.length,
      coverage: posts.every((post) => post.views !== undefined) ? "recent" : "partial",
    });
}

const cursorHash = (cursor: string) => `cursor:${createHash("sha256").update(cursor).digest("hex").slice(0, 24)}`;

export async function syncInstagram(
  job: Work,
  store: EchoStateStore,
  env: EchoAdapterEnv,
  now: number,
  limit: number,
  save: (p: NormalizedCandidate) => Promise<void>,
  cancelled: () => boolean,
  allowPaidReels = true,
) {
  const { target, handle, progress, kind } = job;
  const recent = kind === "recent";
  const id = `ins:${handle}`;
  const paid = Boolean(env.keyOf("tikhub"));
  if (!paid && !recent) return;
  const visited = (progress.trail ?? []).filter((key) => key.startsWith("cursor:"));
  const publicTrail = (progress.trail ?? []).filter((key) => !key.startsWith("cursor:"));
  const record = (value: Partial<SyncProgress>) =>
    store.saveSyncProgress(target, id, {
      ...progress,
      ...(recent ? { attempted: now } : { historyAttempted: now, retryAt: 0 }),
      ...value,
      trail: [...visited.slice(-20), ...publicTrail.slice(-12)],
    });
  record({ coverage: recent ? "partial" : "retry" });
  const retry = (error: ProviderError) => {
    const reason = instagramHistoryFailure(error);
    const rejected = error.status === 400 || error.status === 422;
    const fallback = rejected ? progress.fallback : undefined;
    if (rejected && (fallback || reason !== "unknown" || progress.retryAt)) {
      visited.push(cursorHash(progress.cursor));
      record({
        coverage: fallback || reason === "expired" ? "retry" : "partial",
        cursor: fallback ?? "",
        fallback: "",
        retryAt: fallback ? now + 60 * 60_000 : 0,
        untilMs: fallback ? 0 : now + 2 * DAY,
        incomplete: true,
      });
    } else {
      record({
        coverage: "retry",
        retryAt: !progress.retryAt && (error.status === 0 || error.status === 400 || error.status >= 500) ? now + 60 * 60_000 : 0,
      });
    }
  };
  let issue: ProviderError | undefined;
  let page: Awaited<ReturnType<typeof instagramPage>>;
  try {
    page = await instagramPage(
      handle,
      {
        fromMs: now - 90 * DAY,
        toMs: now,
        maxCalls: limit,
        onPartial: (error) => {
          issue = error;
        },
      },
      env,
      recent ? "" : progress.cursor,
      publicTrail,
      allowPaidReels,
    );
  } catch (error) {
    if (!recent && error instanceof ProviderError) retry(error);
    else record({ coverage: "partial" });
    throw error;
  }
  for (const post of [...page.posts, ...page.replies]) {
    if (cancelled()) return;
    await save(post);
  }
  if (cancelled()) return;
  if (issue) {
    if (!recent) retry(issue);
    else record({ coverage: "partial" });
    throw issue;
  }
  if (recent) {
    const refreshed = { refreshed: now, count: page.posts.length };
    if (!paid) {
      record({
        ...refreshed,
        coverage: page.partial ? "partial" : progress.paidAt && now - progress.paidAt < DAY ? (progress.coverage ?? "recent") : "recent",
      });
      return;
    }
    if (progress.cursor) {
      record({
        ...refreshed,
        paidAt: now,
        coverage: progress.retryAt ? "retry" : page.partial ? "partial" : "backfilling",
        incomplete: Boolean(progress.incomplete || page.partial),
      });
      return;
    }
    const blocked = page.next && progress.untilMs > now && visited.includes(cursorHash(page.next));
    if (!blocked) visited.length = 0;
    const cursor = blocked ? (page.fallback ?? "") : page.next;
    record({
      ...refreshed,
      paidAt: now,
      cursor,
      fallback: blocked ? "" : (page.fallback ?? ""),
      retryAt: 0,
      untilMs: blocked ? progress.untilMs : 0,
      incomplete: Boolean(page.partial),
      coverage: page.partial || blocked ? "partial" : cursor ? "backfilling" : "complete",
    });
    return;
  }
  if (page.next && visited.includes(cursorHash(page.next))) {
    visited.push(cursorHash(progress.cursor));
    record({ coverage: "partial", cursor: "", fallback: "", retryAt: 0, untilMs: now + 2 * DAY, incomplete: true });
    throw new ProviderError("TikHub", 400, "repeated Instagram history cursor");
  }
  if (page.next) visited.push(cursorHash(progress.cursor));
  else visited.length = 0;
  const incomplete = Boolean(progress.incomplete || page.partial);
  record({
    cursor: page.next,
    fallback: page.fallback ?? "",
    retryAt: 0,
    untilMs: 0,
    incomplete,
    coverage: incomplete ? "partial" : page.next ? "backfilling" : "complete",
  });
}

export async function syncGroup(
  target: string,
  handles: readonly string[],
  store: EchoStateStore,
  api: ReturnType<typeof twitterApi>,
  now: number,
  limit: number,
  save: (p: NormalizedCandidate) => Promise<void>,
  cancelled: () => boolean,
) {
  const group = handles.map((handle) => ({ handle, p: store.syncProgress(target, handle), cached: store.getCursor?.(`x:${handle}`) }));
  const ids = new Map(group.map(({ handle, cached }) => [handle, cached?.sourceId]));
  const win = { fromMs: Math.max(now - 7 * DAY + 1, Math.min(...group.map(({ p }) => p.refreshed)) - DAY), toMs: now };
  for (const { handle, p } of group)
    store.saveSyncProgress(target, handle, { ...p, attempted: now, coverage: "partial", incomplete: true });
  const authors = handles.map((handle) => `from:${handle}`).join(" OR ");
  const query = `(${authors}) -filter:replies -filter:retweets since_time:${Math.floor(win.fromMs / 1000)} until_time:${Math.floor(now / 1000) + 1}`;
  const posts = new Map<string, NormalizedCandidate>();
  let cursor = "";
  let requests = 0;
  while (requests < Math.min(2, limit)) {
    requests++;
    const page = await api.page("tweet/advanced_search", { query, queryType: "Latest", ...(cursor ? { cursor } : {}) });
    for (const raw of page.tweets) {
      const item = twitterSearchHit(asObject(raw), query, win, ids, api.onFollowers);
      if (item?.role === "own" && item.at && item.author && ids.has(item.author.toLowerCase())) posts.set(item.key, item);
    }
    cursor = page.next;
    if (!cursor || cancelled()) break;
  }
  const lastCheck = Math.max(...group.map(({ p }) => p.paidAt ?? 0));
  const crossCheck =
    limit > requests && !cursor && (!lastCheck || now - lastCheck >= DAY)
      ? group.slice().sort((a, b) => (a.p.paidAt ?? 0) - (b.p.paidAt ?? 0))[0]
      : undefined;
  let issue: unknown;
  if (crossCheck && !cancelled()) {
    const { handle, cached } = crossCheck;
    try {
      for (const post of await twitterAccountPosts(
        handle,
        { ...win, maxCalls: 1, ...(cached?.sourceId ? { sourceId: cached.sourceId } : {}) },
        api,
      )) {
        if (!posts.has(post.key)) posts.set(post.key, post);
      }
    } catch (error) {
      issue = error;
    }
  }
  for (const p of posts.values()) {
    if (cancelled()) return;
    await save(p);
  }
  if (cancelled() || cursor) return;
  for (const { handle, p, cached } of group) {
    const found = [...posts.values()].filter((v) => v.author?.toLowerCase() === handle);
    const sourceId = cached?.sourceId ?? found.find((v) => v.authorId)?.authorId;
    store.putCursor?.(`x:${handle}`, {
      sinceAt: Math.max(cached?.sinceAt ?? 0, ...found.map((v) => v.at ?? 0)),
      lastFetchedAt: now,
      ...(sourceId ? { sourceId } : {}),
    });
    store.saveSyncProgress(target, handle, {
      ...p,
      attempted: now,
      refreshed: now,
      count: found.length,
      ...(crossCheck?.handle === handle ? { paidAt: now } : {}),
      incomplete: false,
      coverage: issue ? "partial" : p.coverage === "complete" ? "complete" : "backfilling",
    });
  }
  if (issue) throw issue;
}

export async function syncAccount(
  job: Work,
  store: EchoStateStore,
  api: ReturnType<typeof twitterApi>,
  now: number,
  limit: number,
  save: (p: NormalizedCandidate) => Promise<void>,
  cancelled: () => boolean,
) {
  const { target, handle, progress, kind } = job;
  const key = `x:${handle}`;
  const cached = store.getCursor?.(key);
  let sourceId = cached?.sourceId;
  const recent = kind === "recent";
  const attempt = { ...progress, ...(recent ? { attempted: now } : { historyAttempted: now }) };
  store.saveSyncProgress(target, handle, { ...attempt, coverage: recent ? "partial" : "retry" });
  if (recent) {
    let issue: ProviderError | undefined;
    let continuation = "";
    const posts = await twitterAccountPosts(
      handle,
      {
        fromMs: now - 7 * DAY + 1,
        onLatestCursor: (cursor) => {
          continuation = cursor;
        },
        toMs: now,
        maxCalls: Math.min(limit, sourceId ? 2 : 3),
        ...(sourceId ? { sourceId } : {}),
        onSourceId: (id) => {
          store.putCursor?.(followerCursor("x", handle), { sinceAt: 0, lastFetchedAt: now });
          sourceId = id;
        },
        onPartial: (e) => {
          issue = e;
        },
      },
      api,
    );
    let newest = cached?.sinceAt ?? 0;
    for (const p of posts) {
      if (cancelled()) return;
      await save(p);
      newest = Math.max(newest, p.at ?? 0);
      sourceId ??= p.authorId;
    }
    if (issue) throw issue;
    if (cancelled()) return;
    store.putCursor?.(key, { sinceAt: newest, lastFetchedAt: now, ...(sourceId ? { sourceId } : {}) });
    store.saveSyncProgress(target, handle, {
      ...attempt,
      refreshed: now,
      count: posts.length,
      incomplete: false,
      coverage: progress.coverage === "complete" && !continuation ? "complete" : "backfilling",
      ...(!progress.untilMs && continuation ? { untilMs: now, cursor: continuation } : {}),
    });
    return;
  }
  const oldest = now - 90 * DAY;
  const resume = progress.untilMs >= oldest && progress.untilMs <= now;
  const end = resume ? progress.untilMs : now - 7 * DAY;
  const cursor = resume ? progress.cursor : "";
  const start = end - 7 * DAY + 1;
  const win = { fromMs: start, toMs: end, ...(sourceId ? { sourceId } : {}) };
  let page: Awaited<ReturnType<typeof twitterHistoryPage>>;
  try {
    page = await twitterHistoryPage(handle, win, cursor, api);
    if (page.next && page.next === cursor) throw new ProviderError("TwitterAPI", 400, "repeated history cursor");
  } catch (err) {
    if (cursor && err instanceof ProviderError && err.status === 400)
      store.saveSyncProgress(target, handle, { ...attempt, untilMs: end, cursor: "" });
    throw err;
  }
  for (const p of page.posts) {
    if (cancelled()) return;
    if (p.at !== undefined && p.at >= oldest) await save(p);
  }
  if (cancelled()) return;
  const untilMs = page.next ? end : start <= oldest ? 0 : start - 1;
  store.saveSyncProgress(target, handle, { ...attempt, untilMs, cursor: page.next, coverage: untilMs ? "backfilling" : "complete" });
}

export function followerCursor(pf: string, handle: string) {
  return `account:followers:${pf.trim().toLowerCase()}:${handle.trim().replace(/^@+/, "").toLowerCase()}`;
}

export function dailySyncCalls(accounts: readonly Account[], cadence: number) {
  const byWatch = new Map<string, number>();
  let reserve = 0;
  for (const account of accounts) {
    if (account.pf === "ins") reserve += 3;
    else if (account.pf === "wx") reserve += wechatCalls(account.handle);
    else byWatch.set(account.target, (byWatch.get(account.target) ?? 0) + 1);
  }
  const runs = Math.ceil(DAY / cadence);
  for (const n of byWatch.values()) {
    reserve += n;
    for (let i = 0; i < n; i += 4) reserve += n - i === 1 ? 2 * runs : runs + 1;
  }
  return reserve;
}
