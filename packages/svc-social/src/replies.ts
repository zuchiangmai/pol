import type { SocialPlatform } from "@pol/contract/svc/social";
import { ProviderError, SvcFailure } from "@pol/svc-kit";
import { PartialPublish, type SocialAdapter, SocialRateLimitError } from "./adapters.ts";
import {
  type AccountCredStore,
  type CachedReply,
  markBroken,
  type ReplyInboxEntry,
  type ReplyInboxStore,
  type SocialCred,
} from "./store.ts";

/** Per-platform polling intervals in milliseconds for idle and post-publish hot windows. */
export const REPLY_POLL_INTERVALS_MS: Readonly<Record<SocialPlatform, { readonly idle: number; readonly hot: number }>> = {
  bsky: { idle: 30_000, hot: 15_000 },
  ins: { idle: 60_000, hot: 30_000 },
  fb: { idle: 60_000, hot: 30_000 },
  threads: { idle: 60_000, hot: 30_000 },
  farcaster: { idle: 60_000, hot: 30_000 },
  x: { idle: 300_000, hot: 90_000 },
};

/** Duration after publishing during which an account polls at its hot interval. */
export const REPLY_HOT_WINDOW_MS = 2 * 3_600_000;

/** Duration after last read during which an account remains eligible for background polling. */
export const REPLY_ACTIVE_WINDOW_MS = 24 * 3_600_000;

/** Minimum wait between forced upstream refreshes for the same account. */
export const REPLY_FORCE_COOLDOWN_MS = 15_000;

const MIN_BACKOFF_MS = 15_000;
const MAX_BACKOFF_MS = 20 * 60_000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const TRANSIENT_BACKOFF_MS = 60_000;
const DEFAULT_SYNC_LIMIT = 25;
const POLL_CONCURRENCY = 4;

/** Query accepted when reading replies from the host inbox cache. */
export interface ReadRepliesQuery {
  readonly postId?: string;
  readonly limit?: number;
  readonly since?: number;
  readonly force?: boolean;
}

/** Result returned to a caller reading replies for one account. */
export interface ReadRepliesResult {
  readonly items: readonly CachedReply[];
  readonly syncedAt?: number;
  readonly error?: string;
}

/** Host-side reply sync coordinator shared by RPC handlers and the background poller. */
export interface ReplySyncer {
  read(platform: SocialPlatform, holder: string, cred: SocialCred, query: ReadRepliesQuery): Promise<ReadRepliesResult>;
  syncAccount(
    platform: SocialPlatform,
    holder: string,
    cred: SocialCred,
    opts?: { readonly force?: boolean; readonly limit?: number },
  ): Promise<ReplyInboxEntry>;
  pollDue(): Promise<void>;
  markHot(platform: SocialPlatform, holder: string, account: string): void;
  markReplied(platform: SocialPlatform, holder: string, account: string, replyId: string, text: string): void;
  touchRead(platform: SocialPlatform, holder: string, account: string): void;
  remove(platform: SocialPlatform, holder: string, account: string): void;
}

/** Configuration for constructing a `ReplySyncer`. */
export interface ReplySyncOptions {
  readonly inbox: ReplyInboxStore;
  readonly creds: AccountCredStore;
  readonly adapters: Readonly<Record<SocialPlatform, SocialAdapter>>;
  readonly now?: () => number;
  readonly intervals?: Readonly<Record<SocialPlatform, { readonly idle: number; readonly hot: number }>>;
  readonly hotWindowMs?: number;
  readonly activeWindowMs?: number;
  readonly forceCooldownMs?: number;
  readonly log?: (message: string) => void;
}

function clamp(ms: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, ms));
}

function isSnowflake(id: string): boolean {
  return /^\d{1,30}$/.test(id);
}

function maxSnowflake(ids: readonly string[]): string | undefined {
  let best: bigint | undefined;
  let bestStr: string | undefined;
  for (const id of ids) {
    if (!isSnowflake(id)) continue;
    const n = BigInt(id);
    if (best === undefined || n > best) {
      best = n;
      bestStr = id;
    }
  }
  return bestStr;
}

function failureMessage(platform: SocialPlatform, err: unknown): string {
  if (err instanceof SvcFailure) return err.message;
  if (err instanceof PartialPublish) return failureMessage(platform, err.cause);
  if (!(err instanceof ProviderError)) return `${platform} failed`;
  if (err.status === 401) return `${platform} sign-in expired or was revoked; reconnect in Settings`;
  if (err.status === 429) return `${platform} rate limit reached (429); try again shortly`;
  if (err.status === 0) return `cannot reach ${platform}`;
  return `${platform} failed (${err.status})${err.said ? `: ${err.said}` : ""}`;
}

function isAuthGone(err: unknown): boolean {
  const root = err instanceof PartialPublish ? err.cause : err;
  return root instanceof ProviderError && root.status === 401;
}

/** Creates a reply syncer that caches per-account replies on disk, coalesces concurrent refreshes, and backs off on 429. */
export function createReplySyncer(opts: ReplySyncOptions): ReplySyncer {
  const now = opts.now ?? Date.now;
  const intervals = opts.intervals ?? REPLY_POLL_INTERVALS_MS;
  const hotWindowMs = opts.hotWindowMs ?? REPLY_HOT_WINDOW_MS;
  const activeWindowMs = opts.activeWindowMs ?? REPLY_ACTIVE_WINDOW_MS;
  const forceCooldownMs = opts.forceCooldownMs ?? REPLY_FORCE_COOLDOWN_MS;
  const inflight = new Map<string, Promise<ReplyInboxEntry>>();

  const keyOf = (platform: SocialPlatform, holder: string, account: string): string => `${platform}\0${holder}\0${account}`;

  const intervalFor = (platform: SocialPlatform, entry: ReplyInboxEntry | undefined, t: number): number => {
    const cfg = intervals[platform];
    return entry?.hotUntil !== undefined && entry.hotUntil > t ? cfg.hot : cfg.idle;
  };

  const isDue = (platform: SocialPlatform, entry: ReplyInboxEntry | undefined, t: number): boolean => {
    if (entry?.backoffUntil !== undefined && t < entry.backoffUntil) return false;
    if (entry?.syncedAt === undefined) return true;
    return t - entry.syncedAt >= intervalFor(platform, entry, t);
  };

  const isActive = (entry: ReplyInboxEntry | undefined, cred: SocialCred, t: number): boolean => {
    if (entry?.hotUntil !== undefined && entry.hotUntil > t) return true;
    if (entry?.lastReadAt !== undefined && t - entry.lastReadAt <= activeWindowMs) return true;
    return entry === undefined && t - cred.at <= activeWindowMs;
  };

  const syncAccount = async (
    platform: SocialPlatform,
    holder: string,
    cred: SocialCred,
    syncOpts?: { readonly force?: boolean; readonly limit?: number },
  ): Promise<ReplyInboxEntry> => {
    const accountId = cred.account.id;
    const key = keyOf(platform, holder, accountId);
    const existing = inflight.get(key);
    if (existing) return existing;

    const cached = opts.inbox.read(platform, holder, accountId);
    const t = now();
    if (cached?.backoffUntil !== undefined && t < cached.backoffUntil) {
      return cached;
    }
    if (syncOpts?.force && cached?.syncedAt !== undefined && t - cached.syncedAt < forceCooldownMs) {
      return cached;
    }

    const work = (async (): Promise<ReplyInboxEntry> => {
      const adapter = opts.adapters[platform];
      const sinceId = platform === "x" && cached?.cursor && isSnowflake(cached.cursor) ? cached.cursor : undefined;
      const limit = Math.max(syncOpts?.limit ?? DEFAULT_SYNC_LIMIT, DEFAULT_SYNC_LIMIT);
      try {
        const fetched = await adapter.replies(cred, { limit, ...(sinceId ? { sinceId } : {}) }, (next) =>
          opts.creds.write(platform, holder, next),
        );
        const syncedAt = now();
        const cursor =
          platform === "x" ? maxSnowflake([...fetched.map((r) => r.id), ...(cached?.cursor ? [cached.cursor] : [])]) : cached?.cursor;
        return opts.inbox.merge(
          platform,
          holder,
          accountId,
          fetched.map((r) => ({
            id: r.id,
            postId: r.postId,
            authorName: r.authorName,
            authorHandle: r.authorHandle,
            text: r.text,
            at: Math.round(r.at),
            ...(r.url ? { url: r.url } : {}),
          })),
          { syncedAt, ...(cursor !== undefined ? { cursor } : {}) },
        );
      } catch (err) {
        if (isAuthGone(err)) {
          markBroken(opts.creds, platform, holder, cred);
        }
        const failAt = now();
        let backoffUntil: number | undefined;
        if (err instanceof SocialRateLimitError) {
          backoffUntil = failAt + clamp(err.retryAfterMs ?? DEFAULT_RATE_LIMIT_BACKOFF_MS, MIN_BACKOFF_MS, MAX_BACKOFF_MS);
        } else if (err instanceof ProviderError && (err.status === 0 || err.status >= 500)) {
          backoffUntil = failAt + TRANSIENT_BACKOFF_MS;
        }
        const msg = failureMessage(platform, err);
        const recorded = opts.inbox.recordFailure(platform, holder, accountId, msg, backoffUntil);
        if (cached?.syncedAt !== undefined) {
          opts.log?.(`reply sync for ${platform} ${cred.account.handle} kept cache: ${msg}`);
          return recorded;
        }
        throw err;
      }
    })().finally(() => {
      inflight.delete(key);
    });

    inflight.set(key, work);
    return work;
  };

  return {
    async read(platform, holder, cred, query) {
      const accountId = cred.account.id;
      const t = now();
      opts.inbox.touchRead(platform, holder, accountId, t);
      const cached = opts.inbox.read(platform, holder, accountId);
      const limit = query.limit === undefined ? DEFAULT_SYNC_LIMIT : Math.max(1, Math.min(100, Number(query.limit)));
      let entry: ReplyInboxEntry;
      if (query.force === true || cached?.syncedAt === undefined) {
        entry = await syncAccount(platform, holder, cred, { force: query.force === true, limit });
      } else {
        entry = cached;
        if (isDue(platform, cached, t)) {
          void syncAccount(platform, holder, cred, { limit }).catch(() => {});
        }
      }
      let items = entry.items;
      if (query.postId) items = items.filter((r) => r.postId === query.postId);
      const since = query.since;
      if (since !== undefined) items = items.filter((r) => r.at >= since);
      return {
        items: items.slice(0, limit),
        ...(entry.syncedAt !== undefined ? { syncedAt: entry.syncedAt } : {}),
        ...(entry.lastError ? { error: entry.lastError } : {}),
      };
    },
    syncAccount,
    async pollDue() {
      const t = now();
      const due = opts.creds.listAll().filter(({ platform, holder, cred }) => {
        if (cred.broken) return false;
        const entry = opts.inbox.read(platform, holder, cred.account.id);
        return isActive(entry, cred, t) && isDue(platform, entry, t);
      });
      for (let i = 0; i < due.length; i += POLL_CONCURRENCY) {
        const batch = due.slice(i, i + POLL_CONCURRENCY);
        await Promise.allSettled(batch.map(({ platform, holder, cred }) => syncAccount(platform, holder, cred)));
      }
    },
    markHot(platform, holder, account) {
      opts.inbox.markHot(platform, holder, account, now() + hotWindowMs);
    },
    markReplied(platform, holder, account, replyId, text) {
      opts.inbox.markReplied(platform, holder, account, replyId, text, now());
    },
    touchRead(platform, holder, account) {
      opts.inbox.touchRead(platform, holder, account, now());
    },
    remove(platform, holder, account) {
      opts.inbox.remove(platform, holder, account);
    },
  };
}

/** Background poller that periodically invokes `syncer.pollDue()` without overlapping runs. */
export function startReplyPoller(opts: {
  readonly syncer: ReplySyncer;
  readonly tickMs: number;
  readonly log?: (message: string) => void;
}): { stop: () => void; soon: () => Promise<void> } {
  let stopped = false;
  let busy = false;
  let rerun = false;

  const sweep = async (): Promise<void> => {
    if (stopped) return;
    if (busy) {
      rerun = true;
      return;
    }
    busy = true;
    try {
      do {
        rerun = false;
        await opts.syncer.pollDue();
      } while (rerun && !stopped);
    } catch (err) {
      opts.log?.(err instanceof Error ? err.message : String(err));
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(() => void sweep(), opts.tickMs);
  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    soon: sweep,
  };
}
