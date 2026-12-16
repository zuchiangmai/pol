import { createHash } from "node:crypto";
import type { Storage } from "@pol/host";
import { asObject, ProviderError } from "@pol/svc-kit";
import { decode, decodeHeader } from "@pol/zu";
import type { EchoAdapterEnv } from "./adapters.ts";
import { instagramPage, instagramWatch } from "./instagram-feed.ts";
import type { NormalizedCandidate } from "./normalize.ts";
import type { EchoStateStore, SyncProgress } from "./store.ts";
import { twitterAccountPosts, type twitterApi, twitterHistoryPage } from "./twitterapi.ts";

const DAY = 86_400_000;
export interface Account {
  readonly pf?: "ins";
  readonly target: string;
  readonly handle: string;
}
type Watch = { target: string; by: string; body: Record<string, unknown> };

export function watchedAccounts(
  watches: readonly Watch[],
  coordinator: (did: string) => boolean,
  resident: (did: string) => boolean,
): Account[] {
  const owners = new Map<string, { by: string; did: unknown }>();
  const active = new Map<string, Account[]>();
  for (const { by, target, body } of watches) {
    const trusted = coordinator(by);
    if (!trusted && (!resident(by) || body.kind !== "creator" || (body.did !== undefined && body.did !== by))) continue;
    const owner = owners.get(target);
    if (!owner) owners.set(target, { by, did: body.did });
    else if (!trusted && owner.by !== by && owner.did !== by) continue;
    active.delete(target);
    if (!trusted || body.kind !== "creator" || body.off === true || !Array.isArray(body.handles)) continue;
    const handles = new Map<string, Account>();
    for (const item of body.handles.slice(0, 24)) {
      const h = asObject(item);
      const ig = h && instagramWatch(h);
      if (ig) {
        handles.set(`ins:${ig}`, { target, pf: "ins", handle: ig });
        continue;
      }
      if (
        !h ||
        typeof h.pf !== "string" ||
        !["x", "twitter", "x-article"].includes(h.pf.toLowerCase()) ||
        typeof h.handle !== "string" ||
        (h.mode !== undefined && h.mode !== "auto")
      )
        continue;
      const handle = h.handle.trim().replace(/^@/, "").toLowerCase();
      if (/^[a-z0-9_]{1,15}$/.test(handle)) handles.set(handle, { target, handle });
    }
    active.set(target, [...handles.values()]);
  }
  return [...active.values()].flat();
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

export function nextSync(accounts: readonly Account[], store: EchoStateStore, now: number, interval: number): Work | undefined {
  let next: Work | undefined;
  for (const account of accounts) {
    const p = store.syncProgress(account.target, account.pf === "ins" ? `ins:${account.handle}` : account.handle);
    const recent = !p.attempted || now - p.attempted >= interval;
    const history =
      (account.pf !== "ins" || Boolean(p.cursor)) && p.refreshed > 0 && (!p.historyAttempted || now - p.historyAttempted >= DAY);
    if (!recent && !history) continue;
    const attempted = recent ? p.attempted : p.historyAttempted;
    const kind = recent ? "recent" : "history";
    if (!next || (recent && next.kind === "history") || (next.kind === kind && attempted < next.attempted))
      next = { ...account, progress: p, kind, attempted };
  }
  return next;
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
) {
  const { target, handle, progress, kind } = job;
  const recent = kind === "recent";
  const id = `ins:${handle}`;
  const paid = Boolean(env.keyOf("tikhub"));
  const trail = (progress.trail ?? []).filter((value) => value.startsWith("cursor:") === paid);
  const attempt = { ...progress, trail, ...(recent ? { attempted: now } : { historyAttempted: now }) };
  const pauseHistory = () => store.saveSyncProgress(target, id, { ...attempt, cursor: "", trail: [], untilMs: now + 7 * DAY });
  if (!paid && !recent) {
    store.saveSyncProgress(target, id, { ...attempt, cursor: "" });
    return;
  }
  store.saveSyncProgress(target, id, attempt);
  let issue: ProviderError | undefined;
  let page: Awaited<ReturnType<typeof instagramPage>>;
  try {
    page = await instagramPage(
      handle,
      {
        fromMs: now - 90 * DAY,
        toMs: now,
        maxCalls: limit,
        onPartial: (err) => {
          issue = err;
        },
      },
      env,
      recent ? "" : progress.cursor,
      trail,
    );
  } catch (err) {
    if (!paid) store.saveSyncProgress(target, id, attempt);
    if (!recent && err instanceof ProviderError && err.status === 400) pauseHistory();
    throw err;
  }
  for (const p of page.posts) {
    if (cancelled()) return;
    await save(p);
  }
  if (issue) {
    if (!paid) store.saveSyncProgress(target, id, attempt);
    throw issue;
  }
  if (cancelled()) return;
  if (!recent) {
    if (page.next && trail.includes(cursorHash(page.next))) {
      pauseHistory();
      throw new ProviderError("TikHub", 400, "repeated Instagram history cursor");
    }
    if (page.next) {
      trail.push(cursorHash(progress.cursor));
      if (trail.length > 32) trail.shift();
    } else trail.length = 0;
  }
  const cursor = paid && recent ? progress.cursor || (progress.untilMs > now ? "" : page.next) : page.next;
  store.saveSyncProgress(target, id, { ...attempt, refreshed: recent ? now : progress.refreshed, cursor });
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
  store.saveSyncProgress(target, handle, attempt);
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
  store.saveSyncProgress(target, handle, { ...attempt, untilMs, cursor: page.next });
}
