// social: host service plugin providing `bsky`, `farcaster`, `x`, and `ins`
// for the city's residents. An account has a holder, a resident or the city, and a
// holder may keep several on one platform (stored under
// `<root>/social/<city>/<platform>/<holder>/<account>.json`, mode 0600, never in
// records or responses). A resident uses their own; the city's are connected and
// disconnected by coordinators and posted from by whoever `cityWho` names. Quotas (`Allowance`) cap daily usage per
// resident and per city (strictest on X where API writes are billed per post);
// a background scheduler executes queued posts on time even when devices are
// offline; and `/.well-known/pol-social/` serves verified JPEG blobs for
// Instagram's container pull plus OAuth 2.0 browser callbacks. The platforms'
// application credentials are the city's, set by coordinators (app-keys.ts),
// with the host's environment variables as the fallback.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { field, fields } from "@pol/boot/config";
import { descriptions, SOCIAL_PLATFORMS, type SocialDescription, type SocialPlatform } from "@pol/contract/svc/social";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/http";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import {
  Allowance,
  cityKeys,
  followKey,
  isWho,
  keyOf,
  operatedCity,
  type Provider,
  ProviderError,
  provider,
  Running,
  readKey,
  StateBroken,
  SvcFailure,
  usageBook,
  type Who,
  ward,
  whoField,
} from "@pol/svc-kit";
import { Cid, RAW, toHex } from "@pol/zu";
import type { Context } from "cordis";
import { bskyAdapter, farcasterAdapter, insAdapter, PartialPublish, type SaveCredFn, type SocialAdapter, xAdapter } from "./adapters.ts";
import { APP_KEY_NAMES, appKeyEntry, isAppKeyName, liveAdapterEnv, SocialAppKeys } from "./app-keys.ts";
import { oauthReturn } from "./oauth-return.ts";
import { createReplySyncer, type ReplySyncer, startReplyPoller } from "./replies.ts";
import {
  type AccountCredStore,
  fileAccountCreds,
  fileQueueStore,
  fileReplyInbox,
  fileSocialMedia,
  holderOf,
  PendingAuthTable,
  pendingFile,
  QUEUED_PER_ASKER,
  type QueueStore,
  type ScheduledJob,
  type SocialCred,
  type SocialMediaStore,
  type SocialPostIn,
} from "./store.ts";

export * from "./adapters.ts";
export * from "./app-keys.ts";
export * from "./oauth-return.ts";
export * from "./replies.ts";
export * from "./store.ts";
export { descriptions, SOCIAL_PLATFORMS, type SocialPlatform };

export const name = "social";
export const inject = ["svc", "cities", "records", "http"];

export interface Config {
  readonly who: Who;
  /** Who may post from the accounts the city holds. Connecting and disconnecting them is always the coordinators'. */
  readonly cityWho: Who;
  readonly timeoutMs: number;
  readonly tickMs: number;
  /**
   * How long after a job came due the host may still send it when the service starts: a restart is not the service
   * being off. A job older than that when the service starts came due while it was off, and is marked failed.
   */
  readonly lateMs: number;
  readonly perDay: number;
  readonly cityPerDay: number;
  readonly xPerDay: number;
  readonly xCityPerDay: number;
  readonly running: number;
  readonly bskyPds: string;
  readonly farcasterHub: string;
  readonly xClientIdEnv: string;
  readonly xClientSecretEnv: string;
  readonly insAppIdEnv: string;
  readonly insAppSecretEnv: string;
  readonly neynarKeyEnv: string;
}

export const Config = fields<Config>({
  who: whoField("resident"),
  cityWho: whoField("coordinator"),
  timeoutMs: field.integer(1_000, 120_000, 25_000),
  tickMs: field.integer(1_000, 300_000, 15_000),
  lateMs: field.integer(0, 3_600_000, 120_000),
  perDay: field.integer(1, 100_000, 60),
  cityPerDay: field.integer(1, 1_000_000, 2_000),
  xPerDay: field.integer(1, 10_000, 10),
  xCityPerDay: field.integer(1, 100_000, 300),
  running: field.integer(1, 200, 8),
  bskyPds: field.string("https://bsky.social"),
  farcasterHub: field.string("https://api.neynar.com"),
  xClientIdEnv: field.string("X_CLIENT_ID"),
  xClientSecretEnv: field.string("X_CLIENT_SECRET"),
  insAppIdEnv: field.string("INS_APP_ID"),
  insAppSecretEnv: field.string("INS_APP_SECRET"),
  neynarKeyEnv: field.string("NEYNAR_API_KEY"),
});

const DAY_MS = 86_400_000;

function socialFailure(platform: string, err: unknown): SvcFailure {
  if (err instanceof SvcFailure) return err;
  if (err instanceof PartialPublish) return socialFailure(platform, err.cause);
  if (!(err instanceof ProviderError)) return new SvcFailure("busy", `${platform} failed`);
  if (err.status === 401) {
    return new SvcFailure("refused", `${platform} sign-in expired or was revoked; reconnect in Settings`);
  }
  if ([400, 403, 404, 422].includes(err.status)) {
    return new SvcFailure("refused", `${platform} refused the request: ${err.said}`.trim());
  }
  if (err.status === 429) return new SvcFailure("busy", `${platform} rate limit reached (429); try again shortly`);
  if (err.status === 0) return new SvcFailure("busy", `cannot reach ${platform}`);
  return new SvcFailure("busy", `${platform} failed (${err.status})`);
}

/** True when the platform said the account's sign-in no longer holds. */
function signInGone(err: unknown): boolean {
  const root = err instanceof PartialPublish ? err.cause : err;
  return root instanceof ProviderError && root.status === 401;
}

function normalizePosts(
  raw: readonly {
    readonly text: string;
    readonly media?: readonly { readonly cid: string; readonly mime: string; readonly alt?: string }[];
  }[],
): SocialPostIn[] {
  if (raw.length === 0 || raw.length > 25) throw new SvcFailure("bad", "a thread has 1 to 25 posts");
  return raw.map((p) => {
    const text = p.text.trim();
    const media = (p.media ?? []).map((m) => ({
      cid: m.cid.trim(),
      mime: m.mime.trim(),
      ...(m.alt ? { alt: m.alt.slice(0, 1000) } : {}),
    }));
    if (!text && media.length === 0) throw new SvcFailure("bad", "each post needs text or media");
    if (text.length > 5000) throw new SvcFailure("big", "post text exceeds 5000 characters");
    return { text, ...(media.length > 0 ? { media } : {}) };
  });
}

const accountOut = (c: SocialCred) => ({
  id: c.account.id,
  handle: c.account.handle,
  name: c.account.name,
  ...(c.account.avatar ? { avatar: c.account.avatar } : {}),
});

/** The account a call or a job means among a holder's: the one named, or the only one. */
function accountOf(all: readonly SocialCred[], account: string | undefined): SocialCred | undefined {
  const id = account?.trim();
  if (id) return all.find((c) => c.account.id === id);
  return all.length === 1 ? all[0] : undefined;
}

export interface SocialProviderOptions<S extends SocialDescription = SocialDescription> {
  readonly city: string;
  readonly description: S;
  readonly adapter: SocialAdapter;
  readonly creds: AccountCredStore;
  readonly queue: QueueStore;
  readonly media?: SocialMediaStore;
  readonly allowance: Allowance;
  readonly perDay: number;
  readonly cityPerDay: number;
  readonly running: Running;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly who: Who;
  /** Who may post from the city's accounts; coordinators when left out. */
  readonly cityWho?: Who;
  readonly onScheduled?: () => void;
  readonly now?: () => number;
  /** Optional host-side reply syncer backed by disk cache and background polling. */
  readonly replySync?: ReplySyncer;
  /** The city's application credentials (app-keys.ts); without them `key` says the host keeps none. */
  readonly appKeys?: SocialAppKeys;
  /** Says who changed the platform's credentials, and whether the city has any of its own now, for the city's log. */
  readonly noted?: (by: string, on: boolean) => void;
}

/** Builds a Zu service provider for one of the four social platforms. */
export function socialPlatformProvider<S extends SocialDescription>(opts: SocialProviderOptions<S>): Provider {
  const { city, adapter, creds, queue, allowance, perDay, cityPerDay, running, is, who } = opts;
  const cityWho = opts.cityWho ?? "coordinator";
  const now = opts.now ?? Date.now;
  const platform = adapter.platform;

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "sign in to your city identity first");
    return asker;
  };

  // The refusal is here, in the call that acts: the page hiding the city's accounts from a resident is not a guard.
  const holderFor = (by: string, owner: string | undefined, act: "post" | "manage"): string => {
    if (owner === undefined || owner === "" || owner === "me") return by;
    if (owner !== "city") throw new SvcFailure("bad", "owner is me or city");
    if (act === "manage" && !is(by, "coordinator")) {
      throw new SvcFailure("deny", "only coordinators connect or disconnect the city's accounts");
    }
    if (act === "post" && !is(by, cityWho)) throw new SvcFailure("deny", "you may not post from the city's accounts");
    return city;
  };

  const requireCred = (holder: string, account: string | undefined): SocialCred => {
    const all = creds.list(platform, holder);
    const c = accountOf(all, account);
    if (!c) {
      if (!account?.trim() && all.length > 1) throw new SvcFailure("bad", `name the ${platform} account to use`);
      throw new SvcFailure("refused", `not connected to ${platform}; connect in Settings → Services`);
    }
    if (c.broken) throw new SvcFailure("refused", `${platform} authorization expired; reconnect in Settings → Services`);
    return c;
  };

  /** Runs `work` with an account's credentials, keeping a renewed token and marking the account when its sign-in is gone. */
  const using = async <T>(holder: string, cred: SocialCred, work: (save: SaveCredFn) => Promise<T>): Promise<T> => {
    try {
      return await work((next) => creds.write(platform, holder, next));
    } catch (err) {
      if (signInGone(err)) {
        const held = creds.read(platform, holder, cred.account.id) ?? cred;
        creds.write(platform, holder, { ...held, broken: true });
      }
      throw err;
    }
  };

  const jobOut = (j: ScheduledJob) => ({
    id: j.id,
    runAt: j.runAt,
    preview: j.preview,
    status: j.status,
    ...(j.url ? { url: j.url } : {}),
    ...(j.error ? { error: j.error } : {}),
    ...(j.account ? { account: j.account } : {}),
    owner: holderOf(j) === city ? "city" : "me",
    ...(j.handle ? { handle: j.handle } : {}),
    ...(j.items ? { items: j.items.map((x) => ({ id: x.id, url: x.url })) } : {}),
    // What was scheduled goes back with a job that went out, so a device that never held the draft can write its receipt.
    ...(j.status === "sent" || j.status === "partial"
      ? { posts: j.posts.map((p) => ({ text: p.text, ...(p.media ? { media: p.media.map((m) => ({ ...m })) } : {}) })) }
      : {}),
    ...(j.attempts ? { attempts: j.attempts } : {}),
  });

  const callWard = ward(is, [who, "coordinator"]);
  const appKeyWard = ward(is, ["coordinator"], "only coordinators see or set the city's application credentials");
  // The refusal is in the handler too, not only in the ward: the call that acts is where it is decided.
  const requireCoordinator = (asker: string | undefined): string => {
    if (asker === undefined || !is(asker, "coordinator")) {
      throw new SvcFailure("deny", "only coordinators see or set the city's application credentials");
    }
    return asker;
  };
  const appKeysOut = () => ({ keys: opts.appKeys?.report(platform) ?? [] });

  const built = provider(
    descriptions.bsky,
    {
      async state(_input, ctx) {
        const by = requireAsker(ctx.asker);
        const mine = creds.list(platform, by);
        const cityOnes = is(by, cityWho) ? creds.list(platform, city) : [];
        const queued = queue.countQueued(platform, by);
        const first = mine[0];
        return {
          on: first !== undefined,
          broken: first?.broken ?? false,
          authKind: adapter.authKind,
          queued,
          ...(first ? { account: accountOut(first) } : {}),
          accounts: [
            ...mine.map((c) => ({ ...accountOut(c), owner: "me", broken: c.broken })),
            ...cityOnes.map((c) => ({ ...accountOut(c), owner: "city", broken: c.broken })),
          ],
        };
      },
      async auth(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "manage");
        const res = await adapter.startAuth(holder, input.redirectUri, input.returnTo);
        return {
          kind: res.kind,
          ...(res.url ? { url: res.url } : {}),
          ...(res.state ? { state: res.state } : {}),
          ...(res.publicKey ? { publicKey: res.publicKey } : {}),
        };
      },
      async login(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "manage");
        const saved = await running.run(by, () => adapter.completeLogin(holder, input));
        creds.write(platform, holder, saved);
        opts.replySync?.touchRead(platform, holder, saved.account.id);
        return { account: accountOut(saved) };
      },
      async logout(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "manage");
        const all = creds.list(platform, holder);
        const id = input.account?.trim();
        if (!id && all.length > 1) throw new SvcFailure("bad", `name the ${platform} account to disconnect`);
        for (const c of id ? all.filter((x) => x.account.id === id) : all) {
          creds.remove(platform, holder, c.account.id);
          queue.cancelAccount(platform, holder, c.account.id);
          opts.replySync?.remove(platform, holder, c.account.id);
        }
        return {};
      },
      async upload(input, ctx) {
        requireAsker(ctx.asker);
        if (!opts.media) throw new SvcFailure("busy", "media staging is not enabled on this host");
        return { cid: opts.media.put(input.bytes, input.mime, now()) };
      },
      async publish(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "post");
        const cred = requireCred(holder, input.account);
        const posts = normalizePosts(input.posts);
        const replyToId = input.replyToId?.trim() || undefined;
        const takers = [
          [by, perDay],
          [`city:${city}`, cityPerDay],
        ] as const;
        allowance.takeMany(posts.length, ...takers);
        try {
          const items = await running.run(by, () =>
            using(holder, cred, (save) =>
              adapter.publish(
                cred,
                {
                  posts,
                  ...(input.channel ? { channel: input.channel } : {}),
                  ...(input.caption ? { caption: input.caption } : {}),
                  ...(replyToId ? { replyToId } : {}),
                },
                save,
              ),
            ),
          );
          opts.replySync?.markHot(platform, holder, cred.account.id);
          return { items: items.map((x) => ({ id: x.id, url: x.url })) };
        } catch (err) {
          if (!(err instanceof PartialPublish)) {
            allowance.giveBack(posts.length, ...takers);
            throw err;
          }
          allowance.giveBack(posts.length - err.items.length, ...takers);
          opts.replySync?.markHot(platform, holder, cred.account.id);
          return { items: err.items.map((x) => ({ id: x.id, url: x.url })), error: socialFailure(platform, err).message };
        }
      },
      async remove(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "post");
        const cred = requireCred(holder, input.account);
        if (!input.id.trim()) throw new SvcFailure("bad", "missing post id");
        await running.run(by, () => using(holder, cred, (save) => adapter.remove(cred, input.id.trim(), save)));
        return {};
      },
      async schedule(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "post");
        const cred = requireCred(holder, input.account);
        const id = input.id.trim();
        if (!id || id.length > 80) throw new SvcFailure("bad", "invalid schedule id");
        const runAt = Number(input.runAt);
        if (!Number.isSafeInteger(runAt) || runAt < now() - 60_000) {
          throw new SvcFailure("bad", "scheduled time must be in the future");
        }
        const posts = normalizePosts(input.posts);
        if (queue.countQueued(platform, by) >= QUEUED_PER_ASKER) throw new SvcFailure("full", "too many scheduled posts queued");
        const preview = (posts[0]?.text ?? input.caption ?? "").slice(0, 140);
        queue.upsert({
          id,
          platform,
          by,
          holder,
          account: cred.account.id,
          handle: cred.account.handle,
          runAt,
          posts,
          ...(input.channel ? { channel: input.channel } : {}),
          ...(input.caption ? { caption: input.caption } : {}),
          preview,
          status: "queued",
          createdAt: now(),
        });
        opts.onScheduled?.();
        return { id, runAt };
      },
      async unschedule(input, ctx) {
        const by = requireAsker(ctx.asker);
        queue.cancel(platform, by, input.id.trim(), input.account?.trim() || undefined);
        return {};
      },
      async queue(_input, ctx) {
        const by = requireAsker(ctx.asker);
        return { jobs: queue.list(platform, by).map(jobOut) };
      },
      async replies(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "post");
        const cred = requireCred(holder, input.account);
        const limit = input.limit === undefined ? 25 : Number(input.limit);
        const since = input.since === undefined ? undefined : Number(input.since);
        if (opts.replySync) {
          const out = await opts.replySync.read(platform, holder, cred, {
            ...(input.postId ? { postId: input.postId } : {}),
            limit,
            ...(since !== undefined ? { since } : {}),
            ...(input.force ? { force: true } : {}),
          });
          return {
            items: out.items.map((r) => ({
              id: r.id,
              postId: r.postId,
              authorName: r.authorName,
              authorHandle: r.authorHandle,
              text: r.text,
              at: Math.round(r.at),
              ...(r.url ? { url: r.url } : {}),
              ...(r.repliedText !== undefined ? { repliedText: r.repliedText } : {}),
              ...(r.repliedAt !== undefined ? { repliedAt: Math.round(r.repliedAt) } : {}),
            })),
            ...(out.syncedAt !== undefined ? { syncedAt: Math.round(out.syncedAt) } : {}),
            ...(out.error ? { error: out.error } : {}),
          };
        }
        const items = await using(holder, cred, (save) =>
          adapter.replies(cred, { ...(input.postId ? { postId: input.postId } : {}), limit }, save),
        );
        const filtered = since === undefined ? items : items.filter((r) => r.at >= since);
        return {
          items: filtered.map((r) => ({
            id: r.id,
            postId: r.postId,
            authorName: r.authorName,
            authorHandle: r.authorHandle,
            text: r.text,
            at: Math.round(r.at),
            ...(r.url ? { url: r.url } : {}),
          })),
          syncedAt: Math.round(now()),
        };
      },
      async reply(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = holderFor(by, input.owner, "post");
        const cred = requireCred(holder, input.account);
        const text = input.text.trim();
        if (!text || text.length > 2000) throw new SvcFailure("bad", "reply text must be 1 to 2000 characters");
        const takers = [
          [by, perDay],
          [`city:${city}`, cityPerDay],
        ] as const;
        allowance.take(...takers);
        try {
          const sent = await running.run(by, () =>
            using(holder, cred, (save) =>
              adapter.reply(cred, { replyToId: input.replyToId, ...(input.postId ? { postId: input.postId } : {}), text }, save),
            ),
          );
          opts.replySync?.markReplied(platform, holder, cred.account.id, input.replyToId, text);
          opts.replySync?.markHot(platform, holder, cred.account.id);
          return { id: sent.id, url: sent.url };
        } catch (err) {
          allowance.giveBack(1, ...takers);
          throw err;
        }
      },
      async keys(_input, ctx) {
        requireCoordinator(ctx.asker);
        return appKeysOut();
      },
      async key(input, ctx) {
        const by = requireCoordinator(ctx.asker);
        const name = input.name.trim();
        if (!isAppKeyName(platform, name)) {
          const names = APP_KEY_NAMES[platform];
          throw new SvcFailure("bad", names.length ? `${platform} takes ${names.join(" and ")}` : `${platform} needs no credentials`);
        }
        const keys = opts.appKeys;
        if (!keys?.store) throw new SvcFailure("busy", "this host keeps no keys for the city");
        keys.set(platform, name, keyOf({ key: input.key }));
        opts.noted?.(by, keys.cityHas(platform));
        return appKeysOut();
      },
    },
    (asker) => is(asker, who) || is(asker, "coordinator"),
    {
      state: callWard,
      auth: callWard,
      login: callWard,
      logout: callWard,
      upload: callWard,
      publish: callWard,
      remove: callWard,
      schedule: callWard,
      unschedule: callWard,
      queue: callWard,
      replies: callWard,
      reply: callWard,
      keys: appKeyWard,
      key: appKeyWard,
    },
  );

  return {
    ...built,
    description: opts.description,
    call: (call, input, ctx) =>
      built.call(call, input, ctx).catch((err: unknown) => {
        throw socialFailure(platform, err);
      }),
  };
}

/**
 * How long the scheduler waits before it tries a failed job again, in milliseconds, or undefined to give up and mark
 * the job failed. `err` is what the attempt threw: a ProviderError carries the platform's HTTP status (0 when the
 * platform could not be reached), a SvcFailure a word such as `full` (the day's allowance is used up) or `bad`.
 * `attempts` counts the tries so far, this one included. A thread that stopped midway never comes here.
 */
export function retryDelayMs(err: unknown, attempts: number): number | undefined {
  // Worth another try: the platform could not be reached, or it failed on its side. A refusal, a rate limit and a
  // used-up allowance are not: the same request gets the same answer, and a post sent hours late is worse than one
  // the person sees as failed and sends again themselves.
  if (!(err instanceof ProviderError)) return undefined;
  if (err.status !== 0 && err.status < 500) return undefined;
  return RETRY_WAITS_MS[attempts - 1];
}

/** The waits before the second, third and fourth try: a job is given up on 21 minutes after it came due. */
const RETRY_WAITS_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];

/** What a job that came due while the service was off says, instead of going out late. */
export const MISSED_WHILE_OFF = "the city's social service was off when this post came due; it was not sent";

/**
 * Marks failed every waiting job whose time (or time to try again) passed more than `lateMs` before `now`, the moment
 * the service starts (zumind 0182): it came due while the service was off, and a post sent hours late is worse than one
 * the person sees as failed and sends again. Answers how many it marked.
 */
export function failMissed(queue: QueueStore, now: number, lateMs: number): number {
  const missed = queue.due(now - lateMs);
  for (const job of missed) {
    const { retryAt: _retryAt, ...rest } = job;
    queue.upsert({ ...rest, status: "failed", error: MISSED_WHILE_OFF });
  }
  return missed.length;
}

/** Background runner that dispatches due scheduled posts across all four platforms. */
export function startSocialScheduler(opts: {
  readonly city: string;
  readonly queue: QueueStore;
  readonly creds: AccountCredStore;
  readonly media?: SocialMediaStore;
  readonly adapters: Readonly<Record<SocialPlatform, SocialAdapter>>;
  readonly allowances: Readonly<
    Record<SocialPlatform, { readonly allowance: Allowance; readonly perDay: number; readonly cityPerDay: number }>
  >;
  /** Whether `by` may still post from `holder`'s accounts when the job comes due; anyone when left out. */
  readonly mayPost?: (by: string, holder: string) => boolean;
  readonly retryDelayMs?: (err: unknown, attempts: number) => number | undefined;
  readonly onPublished?: (platform: SocialPlatform, holder: string, account: string) => void;
  readonly tickMs: number;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}): { stop: () => void; soon: () => Promise<void> } {
  const now = opts.now ?? Date.now;
  const retryIn = opts.retryDelayMs ?? retryDelayMs;
  let stopped = false;
  let busy = false;
  let rerun = false;
  let told = false;

  const run = async (job: ScheduledJob): Promise<void> => {
    const holder = holderOf(job);
    const { retryAt: _retryAt, error: _error, ...rest } = job;
    const cred = accountOf(opts.creds.list(job.platform, holder), job.account);
    if (!cred || cred.broken) {
      opts.queue.upsert({ ...rest, status: "failed", error: "account disconnected" });
      return;
    }
    if (opts.mayPost && !opts.mayPost(job.by, holder)) {
      opts.queue.upsert({ ...rest, status: "failed", error: "no longer allowed to post from this account" });
      return;
    }
    const attempts = (job.attempts ?? 0) + 1;
    const gate = opts.allowances[job.platform];
    const takers = [
      [job.by, gate.perDay],
      [`city:${opts.city}`, gate.cityPerDay],
    ] as const;
    let reserved = false;
    try {
      gate.allowance.takeMany(job.posts.length, ...takers);
      reserved = true;
      const sent = await opts.adapters[job.platform].publish(
        cred,
        {
          posts: job.posts,
          ...(job.channel ? { channel: job.channel } : {}),
          ...(job.caption ? { caption: job.caption } : {}),
        },
        (next) => opts.creds.write(job.platform, holder, next),
      );
      const firstUrl = sent[0]?.url;
      opts.queue.upsert({
        ...rest,
        status: "sent",
        attempts,
        items: sent.map((x) => ({ id: x.id, url: x.url })),
        ...(firstUrl ? { url: firstUrl } : {}),
      });
      opts.onPublished?.(job.platform, holder, cred.account.id);
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 180) : "publish failed";
      if (signInGone(err)) opts.creds.write(job.platform, holder, { ...cred, broken: true });
      if (err instanceof PartialPublish) {
        if (reserved) gate.allowance.giveBack(job.posts.length - err.items.length, ...takers);
        const firstUrl = err.items[0]?.url;
        opts.queue.upsert({
          ...rest,
          status: "partial",
          attempts,
          items: err.items.map((x) => ({ id: x.id, url: x.url })),
          ...(firstUrl ? { url: firstUrl } : {}),
          error: msg,
        });
        opts.onPublished?.(job.platform, holder, cred.account.id);
        opts.log?.(`scheduled ${job.platform} job ${job.id} stopped after ${err.items.length} of ${job.posts.length}: ${msg}`);
        return;
      }
      if (reserved) gate.allowance.giveBack(job.posts.length, ...takers);
      const wait = retryIn(err, attempts);
      if (wait !== undefined) {
        opts.queue.upsert({ ...rest, status: "queued", attempts, retryAt: now() + wait, error: msg });
        return;
      }
      opts.queue.upsert({ ...rest, status: "failed", attempts, error: msg });
      opts.log?.(`scheduled ${job.platform} job ${job.id} failed: ${msg}`);
    }
  };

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
        for (const job of opts.queue.due(now())) {
          if (stopped) return;
          await run(job);
        }
      } while (rerun && !stopped);
      opts.media?.sweep(opts.queue.referencedMedia(), now() - 3_600_000);
      told = false;
    } catch (err) {
      if (!(err instanceof StateBroken)) throw err;
      if (!told) opts.log?.(err.message);
      told = true;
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

function readRawBlob(root: string, cidText: string): Uint8Array | undefined {
  let cid: Cid;
  try {
    cid = Cid.parse(cidText);
  } catch {
    return undefined;
  }
  if (cid.codec !== RAW) return undefined;
  const file = join(root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
  if (!existsSync(file)) return undefined;
  try {
    return new Uint8Array(readFileSync(file));
  } catch {
    return undefined;
  }
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
}

function isSocialPlatform(x: string): x is SocialPlatform {
  return (SOCIAL_PLATFORMS as readonly string[]).includes(x);
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const publicOrigin = ctx.http.origins[0] ?? `http://${ctx.http.port ? `127.0.0.1:${ctx.http.port}` : "127.0.0.1:4100"}`;
  const creds = fileAccountCreds(root, city);
  const logger = ctx.logger("social");
  const queue = fileQueueStore(root, city, (m) => logger.warn(m));
  const media = fileSocialMedia(root, city);
  let missed = 0;
  try {
    missed = failMissed(queue, Date.now(), config.lateMs);
  } catch (err) {
    if (!(err instanceof StateBroken)) throw err;
  }
  const pending = new PendingAuthTable(Date.now, pendingFile(root, city));
  const running = new Running(config.running);
  if (missed > 0) logger.warn("%d scheduled post(s) came due while the service was off: marked failed, not sent", missed);

  // The city's application credentials; the environment variables stay the host's fallback.
  const envNames: Readonly<Record<string, string>> = {
    [appKeyEntry("x", "clientId")]: config.xClientIdEnv,
    [appKeyEntry("x", "clientSecret")]: config.xClientSecretEnv,
    [appKeyEntry("ins", "appId")]: config.insAppIdEnv,
    [appKeyEntry("ins", "appSecret")]: config.insAppSecretEnv,
    [appKeyEntry("farcaster", "apiKey")]: config.neynarKeyEnv,
  };
  const keyStore = cityKeys(root, city);
  const appKeys = new SocialAppKeys(keyStore, (platform, key) => {
    const env = envNames[appKeyEntry(platform, key)];
    return env ? readKey(env) : undefined;
  });
  for (const platform of SOCIAL_PLATFORMS) {
    for (const key of APP_KEY_NAMES[platform]) {
      const entry = appKeyEntry(platform, key);
      const state = appKeys.stateOf(entry);
      if (state) followKey(ctx, entry, state, keyStore);
    }
  }

  const env = liveAdapterEnv(
    {
      fetcher: fetch,
      timeoutMs: config.timeoutMs,
      publicOrigin,
      readBlob: (cid) => media.read(cid) ?? readRawBlob(root, cid),
      pending,
      now: Date.now,
      bskyDefaultPds: config.bskyPds,
      farcasterHub: config.farcasterHub,
    },
    appKeys,
  );

  const adapters: Record<SocialPlatform, SocialAdapter> = {
    bsky: bskyAdapter(env),
    farcaster: farcasterAdapter(env),
    x: xAdapter(env),
    ins: insAdapter(env),
  };

  const usage = usageBook(root, city, name);
  ctx.effect(() => () => usage.close(), "social usage");
  const day = (platform: SocialPlatform): Allowance => new Allowance(DAY_MS, Date.now, { book: usage, name: platform });
  const allowances: Record<SocialPlatform, { allowance: Allowance; perDay: number; cityPerDay: number }> = {
    bsky: { allowance: day("bsky"), perDay: config.perDay, cityPerDay: config.cityPerDay },
    farcaster: { allowance: day("farcaster"), perDay: config.perDay, cityPerDay: config.cityPerDay },
    x: { allowance: day("x"), perDay: config.xPerDay, cityPerDay: config.xCityPerDay },
    ins: { allowance: day("ins"), perDay: config.perDay, cityPerDay: config.cityPerDay },
  };

  const inbox = fileReplyInbox(root, city, (m) => logger.warn(m));
  const replySync = createReplySyncer({
    inbox,
    creds,
    adapters,
    log: (m) => logger.warn(m),
  });
  const replyPoller = startReplyPoller({
    syncer: replySync,
    tickMs: config.tickMs,
    log: (m) => logger.warn(m),
  });
  ctx.effect(() => () => replyPoller.stop(), "social.replies");

  const scheduler = startSocialScheduler({
    city,
    queue,
    creds,
    media,
    adapters,
    allowances,
    mayPost: (by, holder) => holder === by || isWho(ctx, city, by, config.cityWho),
    onPublished: (platform, holder, account) => replySync.markHot(platform, holder, account),
    tickMs: config.tickMs,
    log: (m) => logger.warn(m),
  });
  ctx.effect(() => () => scheduler.stop(), "social.scheduler");

  for (const platform of SOCIAL_PLATFORMS) {
    const gate = allowances[platform];
    ctx.svc.provide(
      city,
      socialPlatformProvider({
        city,
        description: descriptions[platform],
        adapter: adapters[platform],
        creds,
        queue,
        media,
        replySync,
        allowance: gate.allowance,
        perDay: gate.perDay,
        cityPerDay: gate.cityPerDay,
        running,
        is: (asker, w) => isWho(ctx, city, asker, w),
        who: config.who,
        cityWho: config.cityWho,
        onScheduled: () => void scheduler.soon(),
        appKeys,
        // The key is kept already; a log entry the city could not sign is said in the host's log, not thrown.
        noted: (by, on) =>
          void ctx.cities.put("pol/keys", platform, { by, on }).catch((err: unknown) => {
            logger.warn(
              "could not log the change of %s's application credentials: %s",
              platform,
              err instanceof Error ? err.message : String(err),
            );
          }),
      }),
    );
  }

  // Serves verified JPEG/PNG blobs with explicit image Content-Type for external crawlers (Instagram)
  // and sends OAuth 2.0 browser callbacks back to the page that started the sign-in.
  ctx.http.mount({
    path: "pol-social/",
    methods: ["GET", "HEAD"],
    async handle(req, rest) {
      if (rest.startsWith("media/")) {
        const rawCid = rest.slice("media/".length).replace(/\.(jpg|jpeg|png)$/i, "");
        const bytes = media.read(rawCid) ?? readRawBlob(root, rawCid);
        if (!bytes || (!isJpeg(bytes) && !isPng(bytes))) {
          return new Response(JSON.stringify({ err: "not_found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }
        const mime = isJpeg(bytes) ? "image/jpeg" : "image/png";
        const headers = {
          "content-type": mime,
          "content-length": String(bytes.byteLength),
          "content-security-policy": "default-src 'none'; sandbox",
          "x-content-type-options": "nosniff",
          "access-control-allow-origin": "*",
        };
        return new Response(req.method === "HEAD" ? null : Buffer.from(bytes), { status: 200, headers });
      }

      if (rest.startsWith("callback/") && req.method === "GET") {
        const platform = rest.slice("callback/".length).split("/")[0] ?? "";
        if (!isSocialPlatform(platform)) {
          return new Response("Unknown platform", { status: 400, headers: { "content-type": "text/plain; charset=utf-8" } });
        }
        const url = new URL(req.url);
        const to = await oauthReturn(
          {
            platform,
            code: url.searchParams.get("code") ?? "",
            state: url.searchParams.get("state") ?? "",
            error: url.searchParams.get("error") ?? "",
          },
          {
            origin: publicOrigin,
            pending,
            async complete(p, by, code, state) {
              const saved = await adapters[p].completeLogin(by, { kind: "oauth", code, state });
              creds.write(p, by, saved);
              replySync.touchRead(p, by, saved.account.id);
            },
            log: (p, reason, detail) => logger.warn("%s sign-in %s: %s", p, reason, detail),
          },
        );
        return Response.redirect(to, 302);
      }

      return new Response(JSON.stringify({ err: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    },
  });
}
