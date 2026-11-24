// social: host service plugin providing `bsky`, `farcaster`, `x`, and `ins`
// for the city's residents. Each resident connects their own external accounts
// (stored per DID under `<root>/social/<city>/<platform>/<did>.json`, mode 0600,
// never in records or responses); quotas (`Allowance`) cap daily usage per
// resident and per city (strictest on X where API writes are billed per post);
// a background scheduler executes queued posts on time even when devices are
// offline; and `/.well-known/pol-social/` serves verified JPEG blobs for
// Instagram's container pull plus OAuth 2.0 browser callbacks.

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
  isWho,
  operatedCity,
  type Provider,
  ProviderError,
  provider,
  Running,
  readKey,
  SvcFailure,
  type Who,
  ward,
  whoField,
} from "@pol/svc-kit";
import { Cid, RAW, toHex } from "@pol/zu";
import type { Context } from "cordis";
import { type AdapterEnv, bskyAdapter, farcasterAdapter, insAdapter, type SocialAdapter, xAdapter } from "./adapters.ts";
import {
  fileQueueStore,
  fileResidentCreds,
  PendingAuthTable,
  type QueueStore,
  type ResidentCredStore,
  type SocialCred,
  type SocialPostIn,
} from "./store.ts";

export * from "./adapters.ts";
export * from "./store.ts";
export { descriptions, SOCIAL_PLATFORMS, type SocialPlatform };

export const name = "social";
export const inject = ["svc", "cities", "records", "http"];

export interface Config {
  readonly who: Who;
  readonly timeoutMs: number;
  readonly tickMs: number;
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
  timeoutMs: field.integer(1_000, 120_000, 25_000),
  tickMs: field.integer(1_000, 300_000, 15_000),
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

function socialFailure(platform: string, err: unknown, markBroken?: () => void): SvcFailure {
  if (err instanceof SvcFailure) return err;
  if (!(err instanceof ProviderError)) return new SvcFailure("busy", `${platform} failed`);
  if (err.status === 401 && markBroken) {
    markBroken();
    return new SvcFailure("refused", `${platform} sign-in expired or was revoked; reconnect in Settings`);
  }
  if ([400, 401, 403, 404, 422].includes(err.status)) {
    return new SvcFailure("refused", `${platform} refused the request: ${err.said}`.trim());
  }
  if (err.status === 429) return new SvcFailure("busy", `${platform} rate limit reached (429); try again shortly`);
  if (err.status === 0) return new SvcFailure("busy", `cannot reach ${platform}`);
  return new SvcFailure("busy", `${platform} failed (${err.status})`);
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

export interface SocialProviderOptions<S extends SocialDescription = SocialDescription> {
  readonly city: string;
  readonly description: S;
  readonly adapter: SocialAdapter;
  readonly creds: ResidentCredStore;
  readonly queue: QueueStore;
  readonly allowance: Allowance;
  readonly perDay: number;
  readonly cityPerDay: number;
  readonly running: Running;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly who: Who;
  readonly onScheduled?: () => void;
  readonly now?: () => number;
}

/** Builds a Zu service provider for one of the four social platforms. */
export function socialPlatformProvider<S extends SocialDescription>(opts: SocialProviderOptions<S>): Provider {
  const { city, adapter, creds, queue, allowance, perDay, cityPerDay, running, is, who } = opts;
  const now = opts.now ?? Date.now;
  const platform = adapter.platform;

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "sign in to your city identity first");
    return asker;
  };

  const requireCred = (by: string): SocialCred => {
    const c = creds.read(platform, by);
    if (!c) throw new SvcFailure("refused", `not connected to ${platform}; connect in Settings → Services`);
    if (c.broken) throw new SvcFailure("refused", `${platform} authorization expired; reconnect in Settings → Services`);
    return c;
  };

  const callWard = ward(is, [who, "coordinator"]);

  const built = provider(
    descriptions.bsky,
    {
      async state(_input, ctx) {
        const by = requireAsker(ctx.asker);
        const c = creds.read(platform, by);
        const queued = queue.countQueued(platform, by);
        if (!c) return { on: false, broken: false, authKind: adapter.authKind, queued };
        return {
          on: true,
          broken: c.broken,
          authKind: adapter.authKind,
          queued,
          account: {
            id: c.account.id,
            handle: c.account.handle,
            name: c.account.name,
            ...(c.account.avatar ? { avatar: c.account.avatar } : {}),
          },
        };
      },
      async auth(input, ctx) {
        const by = requireAsker(ctx.asker);
        const res = await adapter.startAuth(by, input.redirectUri, input.returnTo);
        return {
          kind: res.kind,
          ...(res.url ? { url: res.url } : {}),
          ...(res.state ? { state: res.state } : {}),
          ...(res.publicKey ? { publicKey: res.publicKey } : {}),
        };
      },
      async login(input, ctx) {
        const by = requireAsker(ctx.asker);
        const saved = await running.run(by, () => adapter.completeLogin(by, input));
        creds.write(platform, by, saved);
        return {
          account: {
            id: saved.account.id,
            handle: saved.account.handle,
            name: saved.account.name,
            ...(saved.account.avatar ? { avatar: saved.account.avatar } : {}),
          },
        };
      },
      async logout(_input, ctx) {
        const by = requireAsker(ctx.asker);
        creds.write(platform, by, undefined);
        queue.cancelAll(platform, by);
        return {};
      },
      async publish(input, ctx) {
        const by = requireAsker(ctx.asker);
        const cred = requireCred(by);
        const posts = normalizePosts(input.posts);
        allowance.takeMany(posts.length, [by, perDay], [`city:${city}`, cityPerDay]);
        const items = await running.run(by, () =>
          adapter.publish(
            cred,
            {
              posts,
              ...(input.channel ? { channel: input.channel } : {}),
              ...(input.caption ? { caption: input.caption } : {}),
            },
            (next) => creds.write(platform, by, next),
          ),
        );
        return { items: items.map((x) => ({ id: x.id, url: x.url })) };
      },
      async remove(input, ctx) {
        const by = requireAsker(ctx.asker);
        const cred = requireCred(by);
        if (!input.id.trim()) throw new SvcFailure("bad", "missing post id");
        await running.run(by, () => adapter.remove(cred, input.id.trim(), (next) => creds.write(platform, by, next)));
        return {};
      },
      async schedule(input, ctx) {
        const by = requireAsker(ctx.asker);
        requireCred(by);
        const id = input.id.trim();
        if (!id || id.length > 80) throw new SvcFailure("bad", "invalid schedule id");
        const runAt = Number(input.runAt);
        if (!Number.isSafeInteger(runAt) || runAt < now() - 60_000) {
          throw new SvcFailure("bad", "scheduled time must be in the future");
        }
        const posts = normalizePosts(input.posts);
        if (queue.countQueued(platform, by) >= 100) throw new SvcFailure("full", "too many scheduled posts queued");
        const preview = (posts[0]?.text ?? input.caption ?? "").slice(0, 140);
        queue.upsert({
          id,
          platform,
          by,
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
        queue.cancel(platform, by, input.id.trim());
        return {};
      },
      async queue(_input, ctx) {
        const by = requireAsker(ctx.asker);
        const jobs = queue.list(platform, by).map((j) => ({
          id: j.id,
          runAt: j.runAt,
          preview: j.preview,
          status: j.status,
          ...(j.url ? { url: j.url } : {}),
          ...(j.error ? { error: j.error } : {}),
        }));
        return { jobs };
      },
      async replies(input, ctx) {
        const by = requireAsker(ctx.asker);
        const cred = requireCred(by);
        const limit = input.limit === undefined ? 25 : Number(input.limit);
        const items = await adapter.replies(
          cred,
          {
            ...(input.postId ? { postId: input.postId } : {}),
            limit,
          },
          (next) => creds.write(platform, by, next),
        );
        return {
          items: items.map((r) => ({
            id: r.id,
            postId: r.postId,
            authorName: r.authorName,
            authorHandle: r.authorHandle,
            text: r.text,
            at: Math.round(r.at),
            ...(r.url ? { url: r.url } : {}),
          })),
        };
      },
      async reply(input, ctx) {
        const by = requireAsker(ctx.asker);
        const cred = requireCred(by);
        const text = input.text.trim();
        if (!text || text.length > 2000) throw new SvcFailure("bad", "reply text must be 1 to 2000 characters");
        allowance.take([by, perDay], [`city:${city}`, cityPerDay]);
        const sent = await running.run(by, () =>
          adapter.reply(
            cred,
            {
              replyToId: input.replyToId,
              ...(input.postId ? { postId: input.postId } : {}),
              text,
            },
            (next) => creds.write(platform, by, next),
          ),
        );
        return { id: sent.id, url: sent.url };
      },
    },
    (asker) => is(asker, who) || is(asker, "coordinator"),
    {
      state: callWard,
      auth: callWard,
      login: callWard,
      logout: callWard,
      publish: callWard,
      remove: callWard,
      schedule: callWard,
      unschedule: callWard,
      queue: callWard,
      replies: callWard,
      reply: callWard,
    },
  );

  return {
    ...built,
    description: opts.description,
    call: (call, input, ctx) =>
      built.call(call, input, ctx).catch((err: unknown) => {
        const by = ctx.asker;
        const markBroken =
          by && (call === "publish" || call === "replies" || call === "reply")
            ? () => {
                const c = creds.read(platform, by);
                if (c) creds.write(platform, by, { ...c, broken: true });
              }
            : undefined;
        throw socialFailure(platform, err, markBroken);
      }),
  };
}

/** Background runner that dispatches due scheduled posts across all four platforms. */
export function startSocialScheduler(opts: {
  readonly city: string;
  readonly queue: QueueStore;
  readonly creds: ResidentCredStore;
  readonly adapters: Readonly<Record<SocialPlatform, SocialAdapter>>;
  readonly allowances: Readonly<
    Record<SocialPlatform, { readonly allowance: Allowance; readonly perDay: number; readonly cityPerDay: number }>
  >;
  readonly tickMs: number;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}): { stop: () => void; soon: () => Promise<void> } {
  const now = opts.now ?? Date.now;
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
        const due = opts.queue.due(now());
        for (const job of due) {
          if (stopped) return;
          const cred = opts.creds.read(job.platform, job.by);
          if (!cred || cred.broken) {
            opts.queue.upsert({ ...job, status: "failed", error: "account disconnected" });
            continue;
          }
          try {
            const gate = opts.allowances[job.platform];
            gate.allowance.takeMany(job.posts.length, [job.by, gate.perDay], [`city:${opts.city}`, gate.cityPerDay]);
            const sent = await opts.adapters[job.platform].publish(
              cred,
              {
                posts: job.posts,
                ...(job.channel ? { channel: job.channel } : {}),
                ...(job.caption ? { caption: job.caption } : {}),
              },
              (next) => opts.creds.write(job.platform, job.by, next),
            );
            const firstUrl = sent[0]?.url;
            opts.queue.upsert({ ...job, status: "sent", ...(firstUrl ? { url: firstUrl } : {}) });
          } catch (err) {
            const msg = err instanceof Error ? err.message.slice(0, 180) : "publish failed";
            opts.queue.upsert({ ...job, status: "failed", error: msg });
            opts.log?.(`scheduled ${job.platform} job ${job.id} failed: ${msg}`);
          }
        }
      } while (rerun && !stopped);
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
  const creds = fileResidentCreds(root, city);
  const queue = fileQueueStore(root, city);
  const pending = new PendingAuthTable();
  const running = new Running(config.running);
  const logger = ctx.logger("social");

  const xClientId = readKey(config.xClientIdEnv);
  const xClientSecret = readKey(config.xClientSecretEnv);
  const insAppId = readKey(config.insAppIdEnv);
  const insAppSecret = readKey(config.insAppSecretEnv);
  const neynarApiKey = readKey(config.neynarKeyEnv);

  const env: AdapterEnv = {
    fetcher: fetch,
    timeoutMs: config.timeoutMs,
    publicOrigin,
    readBlob: (cid) => readRawBlob(root, cid),
    pending,
    now: Date.now,
    bskyDefaultPds: config.bskyPds,
    farcasterHub: config.farcasterHub,
    ...(xClientId ? { xClientId } : {}),
    ...(xClientSecret ? { xClientSecret } : {}),
    ...(insAppId ? { insAppId } : {}),
    ...(insAppSecret ? { insAppSecret } : {}),
    ...(neynarApiKey ? { neynarApiKey } : {}),
  };

  const adapters: Record<SocialPlatform, SocialAdapter> = {
    bsky: bskyAdapter(env),
    farcaster: farcasterAdapter(env),
    x: xAdapter(env),
    ins: insAdapter(env),
  };

  const allowances: Record<SocialPlatform, { allowance: Allowance; perDay: number; cityPerDay: number }> = {
    bsky: { allowance: new Allowance(DAY_MS), perDay: config.perDay, cityPerDay: config.cityPerDay },
    farcaster: { allowance: new Allowance(DAY_MS), perDay: config.perDay, cityPerDay: config.cityPerDay },
    x: { allowance: new Allowance(DAY_MS), perDay: config.xPerDay, cityPerDay: config.xCityPerDay },
    ins: { allowance: new Allowance(DAY_MS), perDay: config.perDay, cityPerDay: config.cityPerDay },
  };

  const scheduler = startSocialScheduler({
    city,
    queue,
    creds,
    adapters,
    allowances,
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
        allowance: gate.allowance,
        perDay: gate.perDay,
        cityPerDay: gate.cityPerDay,
        running,
        is: (asker, w) => isWho(ctx, city, asker, w),
        who: config.who,
        onScheduled: () => void scheduler.soon(),
      }),
    );
  }

  // Serves verified JPEG/PNG blobs with explicit image Content-Type for external crawlers (Instagram)
  // and handles OAuth 2.0 browser redirects back to Settings → Services.
  ctx.http.mount({
    path: "pol-social/",
    methods: ["GET", "HEAD"],
    async handle(req, rest) {
      if (rest.startsWith("media/")) {
        const rawCid = rest.slice("media/".length).replace(/\.(jpg|jpeg|png)$/i, "");
        const bytes = readRawBlob(root, rawCid);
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
        const code = url.searchParams.get("code") ?? "";
        const state = url.searchParams.get("state") ?? "";
        if (!code || !state) {
          return Response.redirect(`${publicOrigin}/settings/hall/services?social_err=missing_code`, 302);
        }
        // Peek owner via take + re-put so completeLogin can verify and consume it cleanly.
        const entry = pending.take(state, platform);
        if (!entry) {
          return Response.redirect(`${publicOrigin}/settings/hall/services?social_err=expired`, 302);
        }
        const backPath =
          entry.returnTo && /^\/[A-Za-z0-9/_-]*$/.test(entry.returnTo) && !entry.returnTo.startsWith("//")
            ? entry.returnTo
            : "/settings/hall/services";
        pending.put(state, entry);
        try {
          const saved = await adapters[platform].completeLogin(entry.by, { kind: "oauth", code, state });
          creds.write(platform, entry.by, saved);
          return Response.redirect(`${publicOrigin}${backPath}?connected=${platform}`, 302);
        } catch {
          return Response.redirect(`${publicOrigin}${backPath}?social_err=failed`, 302);
        }
      }

      return new Response(JSON.stringify({ err: "not_found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    },
  });
}
