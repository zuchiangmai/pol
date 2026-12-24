import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import {
  descriptions,
  grantKey,
  isSocialGrantee,
  parseSocialGrant,
  SOCIAL_GRANT_TYPE,
  SOCIAL_PLATFORMS,
  type SocialDescription,
  type SocialGrant,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/http";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import {
  cityKeys,
  followKey,
  isWho,
  keyOf,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Provider,
  ProviderError,
  provider,
  Running,
  readKey,
  StateBroken,
  SvcFailure,
  type Who,
  ward,
  whoField,
} from "@pol/svc-kit";
import { Cid, decode, decodeHeader, hasRole, RAW, resolveSeatDid, toHex } from "@pol/zu";
import type { Context } from "cordis";
import {
  bskyAdapter,
  farcasterAdapter,
  fbAdapter,
  insAdapter,
  PartialPublish,
  type SaveCredFn,
  type SocialAdapter,
  threadsAdapter,
  xAdapter,
} from "./adapters.ts";
import { APP_KEY_NAMES, appKeyEntry, isAppKeyName, liveAdapterEnv, SocialAppKeys } from "./app-keys.ts";
import { handleSocialHandoff } from "./handoff.ts";
import { oauthReturn } from "./oauth-return.ts";
import { createReplySyncer, type ReplySyncer, startReplyPoller } from "./replies.ts";
import {
  type AccountCredStore,
  fileAccountCreds,
  fileQueueStore,
  fileReplyInbox,
  fileSocialAuditLog,
  fileSocialIdempotencyStore,
  fileSocialMedia,
  holderOf,
  isIsoVideoBytes,
  isQuickTimeBytes,
  markBroken,
  memorySocialIdempotencyStore,
  PendingAuthTable,
  pendingFile,
  QUEUED_PER_ASKER,
  type QueueStore,
  type ScheduledJob,
  type SocialArticleBlockIn,
  type SocialArticleBlockKind,
  type SocialArticleIn,
  type SocialAuditAction,
  type SocialAuditEntry,
  type SocialCred,
  type SocialIdempotencyStore,
  type SocialMediaIn,
  type SocialMediaStore,
  type SocialPostIn,
} from "./store.ts";

export * from "./adapters.ts";
export * from "./app-keys.ts";
export * from "./handoff.ts";
export * from "./oauth-return.ts";
export * from "./replies.ts";
export * from "./store.ts";
export {
  descriptions,
  grantKey,
  isSocialGrantee,
  parseSocialGrant,
  SOCIAL_GRANT_TYPE,
  SOCIAL_PLATFORMS,
  type SocialGrant,
  type SocialPlatform,
};

export const name = "social";
export const inject = ["svc", "cities", "records", "http", "quota"];

export interface Config {
  readonly who: Volatile<Who>;
  readonly cityWho: Volatile<Who>;
  readonly timeoutMs: Volatile<number>;
  readonly tickMs: Volatile<number>;
  readonly lateMs: Volatile<number>;
  readonly perDay: Volatile<number>;
  readonly cityPerDay: Volatile<number>;
  readonly xPerDay: Volatile<number>;
  readonly xCityPerDay: Volatile<number>;
  readonly running: Volatile<number>;
  readonly bskyPds: string;
  readonly farcasterHub: string;
  readonly xClientIdEnv: string;
  readonly xClientSecretEnv: string;
  readonly insConfigIdEnv: string;
  readonly insAppIdEnv: string;
  readonly insAppSecretEnv: string;
  readonly fbAppIdEnv: string;
  readonly fbAppSecretEnv: string;
  readonly threadsAppIdEnv: string;
  readonly threadsAppSecretEnv: string;
  readonly neynarKeyEnv: string;
}

export const Config = fields<Config>({
  who: field.volatile(whoField("resident")),
  cityWho: field.volatile(whoField("coordinator")),
  timeoutMs: field.volatile(field.integer(1_000, 120_000, 25_000)),
  tickMs: field.volatile(field.integer(1_000, 300_000, 15_000)),
  lateMs: field.volatile(field.integer(0, 3_600_000, 120_000)),
  perDay: field.volatile(field.integer(1, 100_000, 60)),
  cityPerDay: field.volatile(field.integer(1, 1_000_000, 2_000)),
  xPerDay: field.volatile(field.integer(1, 10_000, 10)),
  xCityPerDay: field.volatile(field.integer(1, 100_000, 300)),
  running: field.volatile(field.integer(1, 200, 8)),
  bskyPds: field.string("https://bsky.social"),
  farcasterHub: field.string("https://api.neynar.com"),
  xClientIdEnv: field.string("X_CLIENT_ID"),
  xClientSecretEnv: field.string("X_CLIENT_SECRET"),
  insConfigIdEnv: field.string("INS_CONFIG_ID"),
  insAppIdEnv: field.string("INS_APP_ID"),
  insAppSecretEnv: field.string("INS_APP_SECRET"),
  fbAppIdEnv: field.string("FB_APP_ID"),
  fbAppSecretEnv: field.string("FB_APP_SECRET"),
  threadsAppIdEnv: field.string("THREADS_APP_ID"),
  threadsAppSecretEnv: field.string("THREADS_APP_SECRET"),
  neynarKeyEnv: field.string("NEYNAR_API_KEY"),
});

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

function signInGone(err: unknown): boolean {
  const root = err instanceof PartialPublish ? err.cause : err;
  if (!(root instanceof ProviderError)) return false;
  if (root.status === 401) return true;
  if (root.status === 403 && /user used for authentication is suspended|account is suspended/i.test(root.said)) return true;
  return root.status === 400 && /invalid oauth|error validating access token|session has expired/i.test(root.said);
}

const RECENT_PUBLISH_FAILURE_TTL_MS = 60_000;

function isTerminalPublishFailure(failure: SvcFailure): boolean {
  return (
    failure.word === "refused" || failure.word === "bad" || failure.word === "big" || failure.word === "deny" || failure.word === "auth"
  );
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
    if (text.length > 25_000) throw new SvcFailure("big", "post text exceeds 25000 characters");
    return { text, ...(media.length > 0 ? { media } : {}) };
  });
}

const ARTICLE_KINDS = new Set<SocialArticleBlockKind>(["heading", "paragraph", "quote", "image"]);

function normalizeArticle(
  raw:
    | {
        readonly title: string;
        readonly lead?: string;
        readonly cover?: { readonly cid: string; readonly mime: string; readonly alt?: string };
        readonly blocks: readonly {
          readonly kind: string;
          readonly text?: string;
          readonly html?: string;
          readonly media?: { readonly cid: string; readonly mime: string; readonly alt?: string };
          readonly caption?: string;
        }[];
        readonly draftOnly?: boolean;
      }
    | undefined,
): SocialArticleIn | undefined {
  if (!raw) return undefined;
  const title = raw.title.trim().slice(0, 500) || "Untitled";
  const lead = raw.lead?.trim().slice(0, 2_000);
  const coverCid = raw.cover?.cid.trim();
  const cover =
    raw.cover && coverCid
      ? {
          cid: coverCid,
          mime: raw.cover.mime.trim(),
          ...(raw.cover.alt ? { alt: raw.cover.alt.slice(0, 1000) } : {}),
        }
      : undefined;
  if (raw.blocks.length > 500) throw new SvcFailure("big", "article exceeds 500 blocks");
  const blocks: SocialArticleBlockIn[] = [];
  let totalChars = 0;
  for (const b of raw.blocks) {
    const kind = b.kind.trim() as SocialArticleBlockKind;
    if (!ARTICLE_KINDS.has(kind)) throw new SvcFailure("bad", `unknown article block kind ${b.kind}`);
    const text = b.text?.trim();
    if (text && text.length > 50_000) throw new SvcFailure("big", "article block exceeds 50000 characters");
    totalChars += text?.length ?? 0;
    if (totalChars > 100_000) throw new SvcFailure("big", "article exceeds 100000 characters");
    const html = b.html?.trim().slice(0, 75_000);
    const caption = b.caption?.trim().slice(0, 1_000);
    const media = b.media
      ? {
          cid: b.media.cid.trim(),
          mime: b.media.mime.trim(),
          ...(b.media.alt ? { alt: b.media.alt.slice(0, 1000) } : {}),
        }
      : undefined;
    if (kind === "image") {
      if (!media?.cid) continue;
      blocks.push({ kind, media, ...(caption ? { caption } : {}) });
    } else if (text) {
      blocks.push({ kind, text, ...(html ? { html } : {}) });
    }
  }
  return {
    title,
    ...(lead ? { lead } : {}),
    ...(cover ? { cover } : {}),
    blocks,
    ...(raw.draftOnly ? { draftOnly: true } : {}),
  };
}

function draftArticle(raw: NonNullable<Parameters<typeof normalizeArticle>[0]> & { readonly cover?: SocialMediaIn }): SocialArticleIn {
  const validateImage = (media?: SocialMediaIn) => {
    if (!media?.cid.trim() || !/^image\/(jpeg|png|webp|gif)$/.test(media.mime.trim())) {
      throw new SvcFailure("bad", "An X draft image is missing or unsupported.");
    }
    if (media.alt && media.alt.length > 1000) throw new SvcFailure("big", "Shorten the image description.");
  };
  if (raw.cover) validateImage(raw.cover);
  for (const block of raw.blocks) {
    if (block.kind === "image") {
      validateImage(block.media);
      if (block.text || block.html) throw new SvcFailure("bad", "Keep the caption with its image.");
    } else if (block.media || block.caption) {
      throw new SvcFailure("bad", "Check the positions of the images and their captions.");
    }
    if ((block.html?.length ?? 0) > 75000 || (block.caption?.length ?? 0) > 1000) {
      throw new SvcFailure("big", "Shorten the article block or caption before saving.");
    }
  }
  const article = normalizeArticle(raw);
  if (
    !article?.blocks.length ||
    article.title.length > 250 ||
    article.blocks.length !== raw.blocks.length ||
    article.title !== raw.title.trim() ||
    (article.lead ?? "") !== (raw.lead ?? "").trim()
  ) {
    throw new SvcFailure("bad", "Check the title and article blocks before saving.");
  }
  return {
    ...article,
    ...(raw.cover
      ? { cover: { cid: raw.cover.cid.trim(), mime: raw.cover.mime.trim(), ...(raw.cover.alt ? { alt: raw.cover.alt } : {}) } }
      : {}),
    draftOnly: true,
  };
}

const accountOut = (c: SocialCred) => ({
  id: c.account.id,
  handle: c.account.handle,
  name: c.account.name,
  ...(c.account.avatar ? { avatar: c.account.avatar } : {}),
});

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
  readonly idempotency?: SocialIdempotencyStore;
  readonly media?: SocialMediaStore;
  readonly meter: Meter;
  readonly running: Running;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly who: Live<Who>;
  readonly cityWho?: Live<Who>;
  readonly onScheduled?: () => void;
  readonly now?: () => number;
  readonly readGrants?: () => readonly SocialGrant[];
  readonly onAudit?: (entry: SocialAuditEntry) => void;
  readonly replySync?: ReplySyncer;
  readonly appKeys?: SocialAppKeys;
  readonly noted?: (by: string, on: boolean) => void;
}

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  bsky: "Bluesky",
  farcaster: "Farcaster",
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
};

export function socialMeter(config: LiveFields<Config>, platform: SocialPlatform): MeterSpec {
  const x = platform === "x";
  return {
    service: platform,
    id: "posts",
    label: `${PLATFORM_NAMES[platform]} posts`,
    unit: "posts",
    window: "day",
    perPerson: x ? config.xPerDay : config.perDay,
    perCity: x ? config.xCityPerDay : config.cityPerDay,
    carry: { book: name, name: platform },
  };
}

export function socialPlatformProvider<S extends SocialDescription>(opts: SocialProviderOptions<S>): Provider {
  const { city, adapter, creds, queue, meter, running, is, who } = opts;
  const idempotency = opts.idempotency ?? memorySocialIdempotencyStore();
  const cityWho = opts.cityWho ?? "coordinator";
  const now = opts.now ?? Date.now;
  const platform = adapter.platform;
  const publishInflight = new Map<string, Promise<{ items: { id: string; url: string }[]; error?: string }>>();
  const recentPublishFailures = new Map<string, { readonly err: SvcFailure; readonly until: number }>();
  const replyInflight = new Map<string, Promise<{ id: string; url: string }>>();

  const cleanIdempotencyKey = (raw: string | undefined): string | undefined => {
    if (raw === undefined) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    if (trimmed.length > 128) throw new SvcFailure("bad", "idempotency key must be 1 to 128 characters");
    return trimmed;
  };

  const requireAsker = (asker: string | undefined): string => {
    if (!asker) throw new SvcFailure("deny", "sign in to your city identity first");
    return asker;
  };

  const activeGrantsFor = (by: string): SocialGrant[] => {
    const seen = new Set<string>();
    const out: SocialGrant[] = [];
    for (const grant of opts.readGrants?.() ?? []) {
      if (grant.platform !== platform) continue;
      if (!isSocialGrantee(grant, by, (role) => is(by, role))) continue;
      const k = `${grant.holder}\u0000${grant.account}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(grant);
    }
    return out;
  };

  const manageHolderFor = (by: string, owner: string | undefined): string => {
    if (owner === undefined || owner === "" || owner === "me") return by;
    if (owner === "delegated") {
      throw new SvcFailure("deny", "only the account holder may connect or disconnect this account");
    }
    if (owner !== "city") throw new SvcFailure("bad", "owner is me, city, or delegated");
    if (!is(by, "coordinator")) {
      throw new SvcFailure("deny", "only coordinators connect or disconnect the city's accounts");
    }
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

  const resolvePostTarget = (
    by: string,
    owner: string | undefined,
    holderArg: string | undefined,
    accountArg: string | undefined,
  ): { holder: string; cred: SocialCred } => {
    const holderInput = holderArg?.trim() || undefined;
    const accountInput = accountArg?.trim() || undefined;
    if (owner === undefined || owner === "" || owner === "me") {
      if (holderInput && holderInput !== by) {
        throw new SvcFailure("deny", "you may not post from another resident's account");
      }
      return { holder: by, cred: requireCred(by, accountInput) };
    }
    if (owner === "city") {
      if (holderInput && holderInput !== city) {
        throw new SvcFailure("deny", "mismatched city account holder");
      }
      if (is(by, readLive(cityWho))) return { holder: city, cred: requireCred(city, accountInput) };
      const cityGrants = activeGrantsFor(by).filter((g) => g.holder === city);
      if (accountInput) {
        if (!cityGrants.some((g) => g.account === accountInput)) {
          throw new SvcFailure("deny", "you may not post from the city's accounts");
        }
        return { holder: city, cred: requireCred(city, accountInput) };
      }
      if (cityGrants.length === 0) throw new SvcFailure("deny", "you may not post from the city's accounts");
      const usable = cityGrants.map((g) => creds.read(platform, city, g.account)).filter((c): c is SocialCred => c !== undefined);
      if (usable.length > 1) throw new SvcFailure("bad", `name the ${platform} account to use`);
      const target = usable[0];
      if (!target) throw new SvcFailure("refused", `not connected to ${platform}; connect in Settings → Services`);
      if (target.broken) throw new SvcFailure("refused", `${platform} authorization expired; reconnect in Settings → Services`);
      return { holder: city, cred: target };
    }
    if (owner === "delegated") {
      const grants = activeGrantsFor(by).filter(
        (g) => (!holderInput || g.holder === holderInput) && (!accountInput || g.account === accountInput),
      );
      if (grants.length === 0) throw new SvcFailure("deny", "you may not post from this delegated account");
      const resolved = grants
        .map((g) => ({ holder: g.holder, cred: creds.read(platform, g.holder, g.account) }))
        .filter((item): item is { holder: string; cred: SocialCred } => item.cred !== undefined);
      if (resolved.length > 1) throw new SvcFailure("bad", `name the ${platform} account to use`);
      const target = resolved[0];
      if (!target) throw new SvcFailure("refused", `not connected to ${platform}; connect in Settings → Services`);
      if (target.cred.broken) throw new SvcFailure("refused", `${platform} authorization expired; reconnect in Settings → Services`);
      return target;
    }
    throw new SvcFailure("bad", "owner is me, city, or delegated");
  };

  const recordAudit = (
    action: SocialAuditAction,
    by: string,
    holder: string,
    cred: SocialCred,
    extra?: { readonly jobId?: string; readonly status?: string; readonly postIds?: readonly string[] },
  ): void => {
    if (holder === by) return;
    opts.onAudit?.({
      at: now(),
      city,
      platform,
      action,
      by,
      holder,
      account: cred.account.id,
      handle: cred.account.handle,
      ...extra,
    });
  };

  const using = async <T>(holder: string, cred: SocialCred, work: (save: SaveCredFn) => Promise<T>): Promise<T> => {
    let tried = cred;
    try {
      return await work((next) => {
        tried = next;
        creds.write(platform, holder, next);
      });
    } catch (err) {
      if (signInGone(err)) markBroken(creds, platform, holder, tried);
      throw err;
    }
  };

  const jobOut = (j: ScheduledJob) => {
    const jobHolder = holderOf(j);
    const owner = jobHolder === city ? "city" : jobHolder === j.by ? "me" : "delegated";
    return {
      id: j.id,
      runAt: j.runAt,
      preview: j.preview,
      status: j.status,
      ...(j.url ? { url: j.url } : {}),
      ...(j.error ? { error: j.error } : {}),
      ...(j.account ? { account: j.account } : {}),
      owner,
      ...(owner === "delegated" ? { holder: jobHolder } : {}),
      ...(j.handle ? { handle: j.handle } : {}),
      ...(j.items ? { items: j.items.map((x) => ({ id: x.id, url: x.url })) } : {}),
      ...(j.status === "sent" || j.status === "partial"
        ? { posts: j.posts.map((p) => ({ text: p.text, ...(p.media ? { media: p.media.map((m) => ({ ...m })) } : {}) })) }
        : {}),
      ...(j.attempts ? { attempts: j.attempts } : {}),
    };
  };

  const callWard = ward(is, [who, "coordinator"]);
  const appKeyWard = ward(is, ["coordinator"], "only coordinators see or set the city's application credentials");
  const requireCoordinator = (asker: string | undefined): string => {
    if (asker === undefined || !is(asker, "coordinator")) {
      throw new SvcFailure("deny", "only coordinators see or set the city's application credentials");
    }
    return asker;
  };
  const appKeysOut = () => ({ keys: opts.appKeys?.report(platform) ?? [] });

  const built = provider(
    descriptions.x,
    {
      async state(_input, ctx) {
        const by = requireAsker(ctx.asker);
        const mine = creds.list(platform, by);
        const cityOnes = is(by, readLive(cityWho)) ? creds.list(platform, city) : [];
        const cityIds = new Set(cityOnes.map((c) => c.account.id));
        const delegatedCity: SocialCred[] = [];
        const delegated: { holder: string; cred: SocialCred }[] = [];
        const seenDelegated = new Set<string>();
        for (const grant of activeGrantsFor(by)) {
          if (grant.holder === by) continue;
          const cred = creds.read(platform, grant.holder, grant.account);
          if (!cred) continue;
          if (grant.holder === city) {
            if (cityIds.has(cred.account.id)) continue;
            cityIds.add(cred.account.id);
            delegatedCity.push(cred);
            continue;
          }
          const k = `${grant.holder}\u0000${cred.account.id}`;
          if (seenDelegated.has(k)) continue;
          seenDelegated.add(k);
          delegated.push({ holder: grant.holder, cred });
        }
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
            ...delegatedCity.map((c) => ({ ...accountOut(c), owner: "city", broken: c.broken })),
            ...delegated.map(({ holder, cred }) => ({
              ...accountOut(cred),
              owner: "delegated",
              holder,
              broken: cred.broken,
            })),
          ],
        };
      },
      async auth(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = manageHolderFor(by, input.owner);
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
        const holder = manageHolderFor(by, input.owner);
        const list = await running.run(by, async () =>
          adapter.completeLoginAll ? adapter.completeLoginAll(holder, input) : [await adapter.completeLogin(holder, input)],
        );
        const first = list[0];
        if (!first) throw new SvcFailure("refused", `${platform} returned no account`);
        for (const saved of list) {
          creds.write(platform, holder, saved);
          opts.replySync?.touchRead(platform, holder, saved.account.id);
        }
        for (const key of recentPublishFailures.keys()) {
          if (key.startsWith(`${by}\u0000`)) recentPublishFailures.delete(key);
        }
        return { account: accountOut(first) };
      },
      async logout(input, ctx) {
        const by = requireAsker(ctx.asker);
        const holder = manageHolderFor(by, input.owner);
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
        if (input.bytes === undefined) {
          if (input.uploadId !== undefined) throw new SvcFailure("bad", "bytes required for chunked media upload");
          if (input.cid === undefined) throw new SvcFailure("bad", "upload requires bytes or cid");
          const stamp = now();
          const staged = opts.media.stageExisting
            ? opts.media.stageExisting(input.cid, input.mime, stamp)
            : (() => {
                const existing = opts.media.read(input.cid);
                return existing ? opts.media.put(existing, input.mime, stamp) : undefined;
              })();
          if (!staged) throw new SvcFailure("not-found", "blob is not on host yet");
          return { cid: staged };
        }
        if (input.uploadId !== undefined) {
          const cid = opts.media.putChunk({
            uploadId: input.uploadId,
            bytes: input.bytes,
            mime: input.mime,
            offset: Number(input.offset ?? 0),
            total: Number(input.total ?? input.bytes.byteLength),
            done: input.done === true,
            now: now(),
          });
          if (input.cid !== undefined && input.done === true && cid !== input.cid.trim()) {
            throw new SvcFailure("bad", "uploaded bytes do not match cid");
          }
          return { cid };
        }
        const cid = opts.media.put(input.bytes, input.mime, now());
        if (input.cid !== undefined && cid !== input.cid.trim()) {
          throw new SvcFailure("bad", "uploaded bytes do not match cid");
        }
        return { cid };
      },
      async savedraft(input, ctx) {
        const by = requireAsker(ctx.asker);
        const saveDraft = adapter.saveXDraft;
        if (platform !== "x" || !saveDraft) throw new SvcFailure("none");
        const id = cleanIdempotencyKey(input.id);
        if (!id || !input.account?.trim()) throw new SvcFailure("bad", "Choose an X account and a stable draft ID.");
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        if (cred.account.id !== input.account) throw new SvcFailure("refused", "The selected X account changed.");
        const article = draftArticle(input.article);
        const articleId = await idempotency.saveXDraft(input.account, id, article, async (progress) => {
          meter.take(by, 1);
          try {
            const remote = await running.run(by, () => using(holder, cred, (save) => saveDraft(cred, article, progress, save)));
            recordAudit("saveXDraft", by, holder, cred, { postIds: [remote] });
            return remote;
          } catch (err) {
            meter.giveBack(by, 1);
            throw err;
          }
        });
        return { items: [{ id: articleId, url: `https://x.com/compose/articles/edit/${articleId}` }] };
      },
      async publish(input, ctx) {
        const by = requireAsker(ctx.asker);
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        const reqId = cleanIdempotencyKey(input.id);
        const posts = normalizePosts(input.posts);
        const article = normalizeArticle(input.article);
        const replyToId = input.replyToId?.trim() || undefined;
        if (reqId) {
          const stampNow = now();
          for (const [k, entry] of recentPublishFailures) {
            if (entry.until <= stampNow) recentPublishFailures.delete(k);
          }
          const cached = idempotency.readPublish(platform, by, reqId, stampNow);
          if (cached) {
            return {
              items: cached.items.map((x) => ({ id: x.id, url: x.url })),
              ...(cached.error ? { error: cached.error } : {}),
            };
          }
          const key = `${by}\u0000${reqId}`;
          const recentErr = recentPublishFailures.get(key);
          if (recentErr && recentErr.until > stampNow) {
            throw recentErr.err;
          }
          const inflight = publishInflight.get(key);
          if (inflight) return inflight;
        }
        const runPublish = async (): Promise<{ items: { id: string; url: string }[]; error?: string }> => {
          meter.take(by, posts.length);
          try {
            const items = await running.run(by, () =>
              using(holder, cred, (save) =>
                adapter.publish(
                  cred,
                  {
                    posts,
                    ...(article ? { article } : {}),
                    ...(input.channel ? { channel: input.channel } : {}),
                    ...(input.caption ? { caption: input.caption } : {}),
                    ...(replyToId ? { replyToId } : {}),
                  },
                  save,
                ),
              ),
            );
            opts.replySync?.markHot(platform, holder, cred.account.id);
            recordAudit("publish", by, holder, cred, { postIds: items.map((x) => x.id) });
            const outItems = items.map((x) => ({ id: x.id, url: x.url }));
            if (reqId) {
              const stamp = now();
              recentPublishFailures.delete(`${by}\u0000${reqId}`);
              idempotency.writePublish({ kind: "publish", platform, by, id: reqId, items: outItems, at: stamp }, stamp);
            }
            return { items: outItems };
          } catch (err) {
            if (!(err instanceof PartialPublish)) {
              meter.giveBack(by, posts.length);
              if (reqId) {
                const mapped = socialFailure(platform, err);
                if (isTerminalPublishFailure(mapped)) {
                  recentPublishFailures.set(`${by}\u0000${reqId}`, {
                    err: mapped,
                    until: now() + RECENT_PUBLISH_FAILURE_TTL_MS,
                  });
                }
              }
              throw err;
            }
            meter.giveBack(by, posts.length - err.items.length);
            opts.replySync?.markHot(platform, holder, cred.account.id);
            const outItems = err.items.map((x) => ({ id: x.id, url: x.url }));
            const error = socialFailure(platform, err).message;
            if (err.items.length > 0) {
              recordAudit("publish", by, holder, cred, { status: "partial", postIds: err.items.map((x) => x.id) });
              if (reqId) {
                const stamp = now();
                idempotency.writePublish({ kind: "publish", platform, by, id: reqId, items: outItems, error, at: stamp }, stamp);
              }
            }
            return { items: outItems, error };
          }
        };
        if (!reqId) return runPublish();
        const key = `${by}\u0000${reqId}`;
        const pendingCall = runPublish().finally(() => {
          if (publishInflight.get(key) === pendingCall) publishInflight.delete(key);
        });
        publishInflight.set(key, pendingCall);
        return pendingCall;
      },
      async remove(input, ctx) {
        const by = requireAsker(ctx.asker);
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        if (!input.id.trim()) throw new SvcFailure("bad", "missing post id");
        const postId = input.id.trim();
        await running.run(by, () => using(holder, cred, (save) => adapter.remove(cred, postId, save)));
        recordAudit("remove", by, holder, cred, { postIds: [postId] });
        return {};
      },
      async schedule(input, ctx) {
        const by = requireAsker(ctx.asker);
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        const id = input.id.trim();
        if (!id || id.length > 80) throw new SvcFailure("bad", "invalid schedule id");
        const runAt = Number(input.runAt);
        if (!Number.isSafeInteger(runAt) || runAt < now() - 60_000) {
          throw new SvcFailure("bad", "scheduled time must be in the future");
        }
        const posts = normalizePosts(input.posts);
        const article = normalizeArticle(input.article);
        if (queue.countQueued(platform, by) >= QUEUED_PER_ASKER) throw new SvcFailure("full", "too many scheduled posts queued");
        const preview = (article?.title ?? posts[0]?.text ?? input.caption ?? "").slice(0, 140);
        queue.upsert({
          id,
          platform,
          by,
          holder,
          account: cred.account.id,
          handle: cred.account.handle,
          runAt,
          posts,
          ...(article ? { article } : {}),
          ...(input.channel ? { channel: input.channel } : {}),
          ...(input.caption ? { caption: input.caption } : {}),
          preview,
          status: "queued",
          createdAt: now(),
        });
        recordAudit("schedule", by, holder, cred, { jobId: id });
        opts.onScheduled?.();
        return { id, runAt };
      },
      async unschedule(input, ctx) {
        const by = requireAsker(ctx.asker);
        queue.cancel(platform, by, input.id.trim(), input.account?.trim() || undefined, input.holder?.trim() || undefined);
        return {};
      },
      async queue(_input, ctx) {
        const by = requireAsker(ctx.asker);
        return { jobs: queue.list(platform, by).map(jobOut) };
      },
      async replies(input, ctx) {
        const by = requireAsker(ctx.asker);
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        const limit = input.limit === undefined ? 25 : Number(input.limit);
        const since = input.since === undefined ? undefined : Number(input.since);
        if (opts.replySync) {
          const out = await opts.replySync.read(platform, holder, cred, {
            ...(input.postId ? { postId: input.postId } : {}),
            limit,
            ...(since !== undefined ? { since } : {}),
            ...(input.force ? { force: true } : {}),
          });
          recordAudit("replies", by, holder, cred);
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
        recordAudit("replies", by, holder, cred);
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
        const { holder, cred } = resolvePostTarget(by, input.owner, input.holder, input.account);
        const reqId = cleanIdempotencyKey(input.id);
        const text = input.text.trim();
        if (!text || text.length > 2000) throw new SvcFailure("bad", "reply text must be 1 to 2000 characters");
        if (reqId) {
          const cached = idempotency.readReply(platform, by, reqId, now());
          if (cached) return { id: cached.item.id, url: cached.item.url };
          const inflight = replyInflight.get(`${by}\u0000${reqId}`);
          if (inflight) return inflight;
        }
        const runReply = async (): Promise<{ id: string; url: string }> => {
          meter.take(by);
          try {
            const sent = await running.run(by, () =>
              using(holder, cred, (save) =>
                adapter.reply(cred, { replyToId: input.replyToId, ...(input.postId ? { postId: input.postId } : {}), text }, save),
              ),
            );
            opts.replySync?.markReplied(platform, holder, cred.account.id, input.replyToId, text);
            opts.replySync?.markHot(platform, holder, cred.account.id);
            recordAudit("reply", by, holder, cred, { postIds: [sent.id] });
            const outItem = { id: sent.id, url: sent.url };
            if (reqId) {
              const stamp = now();
              idempotency.writeReply({ kind: "reply", platform, by, id: reqId, item: outItem, at: stamp }, stamp);
            }
            return outItem;
          } catch (err) {
            meter.giveBack(by, 1);
            throw err;
          }
        };
        if (!reqId) return runReply();
        const key = `${by}\u0000${reqId}`;
        const pendingCall = runReply().finally(() => {
          if (replyInflight.get(key) === pendingCall) replyInflight.delete(key);
        });
        replyInflight.set(key, pendingCall);
        return pendingCall;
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
    (asker) => is(asker, readLive(who)) || is(asker, "coordinator"),
    {
      state: callWard,
      auth: callWard,
      login: callWard,
      logout: callWard,
      upload: callWard,
      ...(platform === "x" ? { savedraft: callWard } : {}),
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

export function retryDelayMs(err: unknown, attempts: number): number | undefined {
  if (!(err instanceof ProviderError)) return undefined;
  if (err.status !== 0 && err.status < 500) return undefined;
  return RETRY_WAITS_MS[attempts - 1];
}

const RETRY_WAITS_MS: readonly number[] = [60_000, 5 * 60_000, 15 * 60_000];

export const MISSED_WHILE_OFF = "the city's social service was off when this post came due; it was not sent";

export function failMissed(queue: QueueStore, now: number, lateMs: number): number {
  const missed = queue.due(now - lateMs);
  for (const job of missed) {
    const { retryAt: _retryAt, ...rest } = job;
    queue.upsert({ ...rest, status: "failed", error: MISSED_WHILE_OFF });
  }
  return missed.length;
}

export function startSocialScheduler(opts: {
  readonly city: string;
  readonly queue: QueueStore;
  readonly creds: AccountCredStore;
  readonly media?: SocialMediaStore;
  readonly adapters: Readonly<Record<SocialPlatform, SocialAdapter>>;
  readonly meters: Readonly<Record<SocialPlatform, Meter>>;
  readonly mayPost?: (by: string, holder: string, platform: SocialPlatform, account: string) => boolean;
  readonly retryDelayMs?: (err: unknown, attempts: number) => number | undefined;
  readonly onPublished?: (platform: SocialPlatform, holder: string, account: string) => void;
  readonly onAudit?: (entry: SocialAuditEntry) => void;
  readonly tickMs: Live<number>;
  readonly now?: () => number;
  readonly log?: (msg: string) => void;
}): { stop: () => void; soon: () => Promise<void>; reschedule: () => void } {
  const now = opts.now ?? Date.now;
  const retryIn = opts.retryDelayMs ?? retryDelayMs;
  let stopped = false;
  let busy = false;
  let rerun = false;
  let told = false;
  let currentMs = readLive(opts.tickMs);

  const run = async (job: ScheduledJob): Promise<void> => {
    const holder = holderOf(job);
    const { retryAt: _retryAt, error: _error, ...rest } = job;
    const cred = accountOf(opts.creds.list(job.platform, holder), job.account);
    if (!cred || cred.broken) {
      opts.queue.upsert({ ...rest, status: "failed", error: "account disconnected" });
      return;
    }
    if (opts.mayPost && !opts.mayPost(job.by, holder, job.platform, cred.account.id)) {
      opts.queue.upsert({ ...rest, status: "failed", error: "no longer allowed to post from this account" });
      return;
    }
    const attempts = (job.attempts ?? 0) + 1;
    const gate = opts.meters[job.platform];
    let reserved = false;
    try {
      gate.take(job.by, job.posts.length);
      reserved = true;
      const sent = await opts.adapters[job.platform].publish(
        cred,
        {
          posts: job.posts,
          ...(job.article ? { article: job.article } : {}),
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
      if (holder !== job.by) {
        opts.onAudit?.({
          at: now(),
          city: opts.city,
          platform: job.platform,
          action: "scheduled_publish",
          by: job.by,
          holder,
          account: cred.account.id,
          handle: cred.account.handle,
          jobId: job.id,
          status: "sent",
          postIds: sent.map((x) => x.id),
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 180) : "publish failed";
      if (signInGone(err)) markBroken(opts.creds, job.platform, holder, cred);
      if (err instanceof PartialPublish) {
        if (reserved) gate.giveBack(job.by, job.posts.length - err.items.length);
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
        if (holder !== job.by && err.items.length > 0) {
          opts.onAudit?.({
            at: now(),
            city: opts.city,
            platform: job.platform,
            action: "scheduled_publish",
            by: job.by,
            holder,
            account: cred.account.id,
            handle: cred.account.handle,
            jobId: job.id,
            status: "partial",
            postIds: err.items.map((x) => x.id),
          });
        }
        opts.log?.(`scheduled ${job.platform} job ${job.id} stopped after ${err.items.length} of ${job.posts.length}: ${msg}`);
        return;
      }
      if (reserved) gate.giveBack(job.by, job.posts.length);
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

  let timer = setInterval(() => void sweep(), currentMs);
  timer.unref?.();

  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
    soon: sweep,
    reschedule() {
      if (stopped) return;
      const nextMs = readLive(opts.tickMs);
      if (nextMs === currentMs) return;
      currentMs = nextMs;
      clearInterval(timer);
      timer = setInterval(() => void sweep(), currentMs);
      timer.unref?.();
    },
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

function servedMediaMime(bytes: Uint8Array, extHint: string): string | undefined {
  if (isJpeg(bytes)) return "image/jpeg";
  if (isPng(bytes)) return "image/png";
  if (isIsoVideoBytes(bytes)) {
    return extHint === "mov" || isQuickTimeBytes(bytes) ? "video/quicktime" : "video/mp4";
  }
  return undefined;
}

export function serveSocialMedia(req: Request, fileName: string, readBytes: (cid: string) => Uint8Array | undefined): Response {
  const extMatch = /\.(jpg|jpeg|png|mp4|mov)$/i.exec(fileName);
  const extHint = (extMatch?.[1] ?? "").toLowerCase();
  const rawCid = extMatch ? fileName.slice(0, -extMatch[0].length) : fileName;
  const bytes = readBytes(rawCid);
  const mime = bytes ? servedMediaMime(bytes, extHint) : undefined;
  if (!bytes || !mime) {
    return new Response(JSON.stringify({ err: "not_found" }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  }
  const total = bytes.byteLength;
  const baseHeaders: Record<string, string> = {
    "content-type": mime,
    "accept-ranges": "bytes",
    "content-security-policy": "default-src 'none'; sandbox",
    "x-content-type-options": "nosniff",
    "access-control-allow-origin": "*",
  };
  const rangeRaw = req.headers.get("range");
  if (req.method === "GET" && rangeRaw && /^bytes=/i.test(rangeRaw)) {
    const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeRaw.trim());
    if (!m || (!m[1] && !m[2])) {
      return new Response(null, { status: 416, headers: { ...baseHeaders, "content-range": `bytes */${total}` } });
    }
    let start: number;
    let end: number;
    if (!m[1] && m[2]) {
      const suffix = Number(m[2]);
      start = Math.max(0, total - suffix);
      end = total - 1;
    } else {
      start = Number(m[1]);
      end = m[2] ? Math.min(total - 1, Number(m[2])) : total - 1;
    }
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start > end || start >= total) {
      return new Response(null, { status: 416, headers: { ...baseHeaders, "content-range": `bytes */${total}` } });
    }
    const slice = bytes.subarray(start, end + 1);
    return new Response(Buffer.from(slice), {
      status: 206,
      headers: {
        ...baseHeaders,
        "content-range": `bytes ${start}-${end}/${total}`,
        "content-length": String(slice.byteLength),
      },
    });
  }
  return new Response(req.method === "HEAD" ? null : Buffer.from(bytes), {
    status: 200,
    headers: { ...baseHeaders, "content-length": String(total) },
  });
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
    missed = failMissed(queue, Date.now(), readLive(config.lateMs));
  } catch (err) {
    if (!(err instanceof StateBroken)) throw err;
  }
  const pending = new PendingAuthTable(Date.now, pendingFile(root, city));
  const running = new Running(config.running);
  if (missed > 0) logger.warn("%d scheduled post(s) came due while the service was off: marked failed, not sent", missed);

  const envNames: Readonly<Record<string, string>> = {
    [appKeyEntry("x", "clientId")]: config.xClientIdEnv,
    [appKeyEntry("x", "clientSecret")]: config.xClientSecretEnv,
    [appKeyEntry("ins", "configId")]: config.insConfigIdEnv,
    [appKeyEntry("ins", "appId")]: config.insAppIdEnv,
    [appKeyEntry("ins", "appSecret")]: config.insAppSecretEnv,
    [appKeyEntry("fb", "appId")]: config.fbAppIdEnv,
    [appKeyEntry("fb", "appSecret")]: config.fbAppSecretEnv,
    [appKeyEntry("threads", "appId")]: config.threadsAppIdEnv,
    [appKeyEntry("threads", "appSecret")]: config.threadsAppSecretEnv,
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
      get timeoutMs() {
        return readLive(config.timeoutMs);
      },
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
    fb: fbAdapter(env),
    threads: threadsAdapter(env),
  };

  const meters = Object.fromEntries(
    SOCIAL_PLATFORMS.map((platform) => [platform, ctx.quota.meter(socialMeter(config, platform))]),
  ) as Record<SocialPlatform, Meter>;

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

  const auditLog = fileSocialAuditLog(root, city, (m) => logger.warn(m));
  const idempotency = fileSocialIdempotencyStore(root, city, (m) => logger.warn(m));
  const emitAudit = (entry: SocialAuditEntry): void => {
    auditLog.append(entry);
    logger.info(
      "delegated %s %s account %s (@%s) holder=%s by=%s",
      entry.platform,
      entry.action,
      entry.account,
      entry.handle ?? "",
      entry.holder,
      entry.by,
    );
  };
  const readGrants = (): SocialGrant[] => {
    const storage = ctx.records.storage;
    storage.releaseHeldBack();
    const state = ctx.cities.state(city);
    const winners = new Map<string, { at: number; cid: Uint8Array; grant: SocialGrant }>();
    let cursor: { at: bigint; cid: Uint8Array } | undefined;
    for (;;) {
      const rows = storage.catalog.recentCurrent({ to: city, type: SOCIAL_GRANT_TYPE }, 500, cursor);
      for (const row of rows) {
        if (!row.body) continue;
        const decoded = decode(row.body);
        if (!decoded || typeof decoded !== "object" || Array.isArray(decoded) || decoded instanceof Uint8Array) continue;
        const parsed = parseSocialGrant(decoded as Record<string, unknown>);
        if (!parsed) continue;
        const header = decodeHeader(row.header);
        if (typeof header === "string" || header.key !== grantKey(parsed.platform, parsed.holder, parsed.account)) continue;
        const signer = row.by;
        const allowedSigner =
          parsed.holder === city ? hasRole(state, signer, "coordinator") : signer === parsed.holder && state.residents.has(signer);
        if (!allowedSigner) continue;
        const id = `${parsed.platform}\u0000${parsed.holder}\u0000${parsed.account}`;
        const rowAt = Number(row.at);
        const prev = winners.get(id);
        if (!prev || rowAt > prev.at || (rowAt === prev.at && Buffer.compare(row.cid, prev.cid) > 0)) {
          winners.set(id, { at: rowAt, cid: row.cid, grant: parsed });
        }
      }
      if (rows.length < 500) break;
      const last = rows.at(-1);
      if (!last) break;
      cursor = { at: last.at, cid: last.cid };
    }
    return [...winners.values()]
      .map((entry) => ({
        ...entry.grant,
        members: [...new Set(entry.grant.members.map((m) => resolveSeatDid(state, m)))],
      }))
      .filter((grant) => grant.shared && (grant.members.length > 0 || grant.roles.length > 0));
  };

  const scheduler = startSocialScheduler({
    city,
    queue,
    creds,
    media,
    adapters,
    meters,
    mayPost: (by, holder, platform, account) => {
      if (holder === by) return true;
      const whoVal = readLive(config.who);
      if (whoVal !== "anyone" && !isWho(ctx, city, by, whoVal) && !isWho(ctx, city, by, "coordinator")) return false;
      if (holder === city && isWho(ctx, city, by, readLive(config.cityWho))) return true;
      return readGrants().some(
        (grant) =>
          grant.platform === platform &&
          grant.holder === holder &&
          grant.account === account &&
          isSocialGrantee(grant, by, (role) => isWho(ctx, city, by, role)),
      );
    },
    onPublished: (platform, holder, account) => replySync.markHot(platform, holder, account),
    onAudit: emitAudit,
    tickMs: config.tickMs,
    log: (m) => logger.warn(m),
  });
  ctx.effect(() => () => scheduler.stop(), "social.scheduler");
  ctx.on("loader/volatile-update", () => {
    replyPoller.reschedule();
    scheduler.reschedule();
  });

  for (const platform of SOCIAL_PLATFORMS) {
    ctx.svc.provide(
      city,
      socialPlatformProvider({
        city,
        description: descriptions[platform],
        adapter: adapters[platform],
        creds,
        queue,
        idempotency,
        media,
        replySync,
        meter: meters[platform],
        running,
        is: (asker, w) => isWho(ctx, city, asker, w),
        who: config.who,
        cityWho: config.cityWho,
        readGrants,
        onAudit: emitAudit,
        onScheduled: () => void scheduler.soon(),
        appKeys,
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

  ctx.http.mount({
    path: "pol-social/",
    methods: ["GET", "HEAD", "POST"],
    async handle(req, rest) {
      if (rest === "handoff" || rest.startsWith("connect/")) {
        const handoffRes = await handleSocialHandoff(req, rest, {
          city,
          pending,
          origin: publicOrigin,
          completeForm: (p, by, form) =>
            running.run(by, async () => {
              const adapter = adapters[p];
              const loginIn = {
                kind: p === "farcaster" ? "signer" : "password",
                state: form.state,
                handle: form.handle,
                secret: form.secret,
                ...(form.pds ? { pds: form.pds } : {}),
                ...(form.fid ? { fid: form.fid } : {}),
                ...(form.apiKey ? { apiKey: form.apiKey } : {}),
              };
              const list = adapter.completeLoginAll
                ? await adapter.completeLoginAll(by, loginIn)
                : [await adapter.completeLogin(by, loginIn)];
              for (const saved of list) {
                creds.write(p, by, saved);
                replySync.touchRead(p, by, saved.account.id);
              }
            }),
          log: (p, reason, detail) => logger.warn("%s handoff %s: %s", p, reason, detail),
        });
        if (handoffRes) return handoffRes;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        return new Response(JSON.stringify({ err: "method_not_allowed" }), {
          status: 405,
          headers: { "content-type": "application/json" },
        });
      }

      if (rest.startsWith("media/")) {
        return serveSocialMedia(req, rest.slice("media/".length), (rawCid) => media.read(rawCid) ?? readRawBlob(root, rawCid));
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
              const adapter = adapters[p];
              const list = adapter.completeLoginAll
                ? await adapter.completeLoginAll(by, { kind: "oauth", code, state })
                : [await adapter.completeLogin(by, { kind: "oauth", code, state })];
              for (const saved of list) {
                creds.write(p, by, saved);
                replySync.touchRead(p, by, saved.account.id);
              }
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
