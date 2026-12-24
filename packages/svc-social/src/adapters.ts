import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import type { SocialPlatform } from "@pol/contract/svc/social";
import { asArray, asObject, ProviderError, providerJson, SvcFailure, timedFetch } from "@pol/svc-kit";
import {
  isIsoVideoBytes,
  MAX_SOCIAL_MEDIA_BYTES,
  MAX_SOCIAL_VIDEO_BYTES,
  type PendingAuthTable,
  type SocialAccount,
  type SocialArticleIn,
  type SocialCred,
  type SocialMediaIn,
  type SocialPostIn,
} from "./store.ts";
import type { XDraftProgress, XUpload } from "./x-drafts.ts";

const isVideoMime = (mime: string): boolean => mime.trim().toLowerCase().startsWith("video/");

export interface PublishedOut {
  readonly id: string;
  readonly url: string;
}

export class PartialPublish extends Error {
  readonly items: readonly PublishedOut[];
  override readonly cause: unknown;

  constructor(items: readonly PublishedOut[], cause: unknown) {
    super(cause instanceof Error ? cause.message : "the thread stopped midway");
    this.name = "PartialPublish";
    this.items = items;
    this.cause = cause;
  }
}

export class SocialRateLimitError extends ProviderError {
  readonly retryAfterMs: number | undefined;

  constructor(provider: string, said: string, retryAfterMs?: number) {
    super(provider, 429, said);
    this.retryAfterMs = retryAfterMs;
  }
}

export interface ReplyItemOut {
  readonly id: string;
  readonly postId: string;
  readonly authorName: string;
  readonly authorHandle: string;
  readonly text: string;
  readonly at: number;
  readonly url?: string;
}

export interface AuthStartOut {
  readonly kind: string;
  readonly url?: string;
  readonly state?: string;
  readonly publicKey?: string;
}

export interface LoginInput {
  readonly kind: string;
  readonly handle?: string;
  readonly secret?: string;
  readonly pds?: string;
  readonly code?: string;
  readonly state?: string;
  readonly redirectUri?: string;
  readonly fid?: string;
  readonly apiKey?: string;
}

export type SaveCredFn = (next: SocialCred) => void;

export interface AdapterEnv {
  readonly fetcher: typeof fetch;
  readonly timeoutMs: number;
  readonly publicOrigin: string;
  readonly readBlob: (cid: string) => Uint8Array | undefined;
  readonly pending: PendingAuthTable;
  readonly now: () => number;
  readonly pollDelayMs?: number;
  readonly xClientId?: string | undefined;
  readonly xClientSecret?: string | undefined;
  readonly insAppId?: string | undefined;
  readonly insAppSecret?: string | undefined;
  readonly insConfigId?: string | undefined;
  readonly fbAppId?: string | undefined;
  readonly fbAppSecret?: string | undefined;
  readonly threadsAppId?: string | undefined;
  readonly threadsAppSecret?: string | undefined;
  readonly neynarApiKey?: string | undefined;
  readonly bskyDefaultPds: string;
  readonly farcasterHub: string;
}

export interface SocialAdapter {
  readonly platform: SocialPlatform;
  readonly authKind: "oauth" | "password" | "signer";
  startAuth(by: string, redirectUri?: string, returnTo?: string): Promise<AuthStartOut>;
  completeLogin(by: string, input: LoginInput): Promise<SocialCred>;
  completeLoginAll?(by: string, input: LoginInput): Promise<readonly SocialCred[]>;
  saveXDraft?(cred: SocialCred, article: SocialArticleIn, progress: XDraftProgress, saveCred?: SaveCredFn): Promise<string>;
  publish(
    cred: SocialCred,
    input: {
      readonly posts: readonly SocialPostIn[];
      readonly article?: SocialArticleIn;
      readonly channel?: string;
      readonly caption?: string;
      readonly replyToId?: string;
    },
    saveCred?: SaveCredFn,
  ): Promise<PublishedOut[]>;
  remove(cred: SocialCred, id: string, saveCred?: SaveCredFn): Promise<void>;
  replies(
    cred: SocialCred,
    query: { readonly postId?: string; readonly limit?: number; readonly sinceId?: string },
    saveCred?: SaveCredFn,
  ): Promise<ReplyItemOut[]>;
  reply(
    cred: SocialCred,
    input: { readonly replyToId: string; readonly postId?: string; readonly text: string },
    saveCred?: SaveCredFn,
  ): Promise<PublishedOut>;
}

async function inOrder(
  posts: readonly SocialPostIn[],
  out: readonly PublishedOut[],
  send: (post: SocialPostIn) => Promise<void>,
): Promise<void> {
  for (const post of posts) {
    try {
      await send(post);
    } catch (err) {
      if (out.length > 0) throw new PartialPublish([...out], err);
      throw err;
    }
  }
}

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const cleanUrl = (u: string): string => u.replace(/\/+$/, "");
const X_ROTATION_KEPT_MS = 10 * 60_000;
const pause = (ms: number): Promise<void> => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

function retryAfterFromHeaders(headers: Headers, now: number): number | undefined {
  const retryAfter = headers.get("retry-after");
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1_000);
    const parsed = Date.parse(retryAfter);
    if (Number.isFinite(parsed)) return Math.max(0, parsed - now);
  }
  const reset = headers.get("x-rate-limit-reset") ?? headers.get("ratelimit-reset");
  if (reset) {
    const epochSec = Number(reset);
    if (Number.isFinite(epochSec) && epochSec > 0) return Math.max(0, Math.round(epochSec * 1_000 - now));
  }
  return undefined;
}

async function socialJson(provider: string, res: Response, now: number): Promise<unknown> {
  if (res.status === 429) {
    const waitMs = retryAfterFromHeaders(res.headers, now);
    try {
      return await providerJson(provider, res);
    } catch (err) {
      if (err instanceof ProviderError) throw new SocialRateLimitError(provider, err.said, waitMs);
      throw err;
    }
  }
  return providerJson(provider, res);
}

function b64url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function makePkce(): { state: string; verifier: string; challenge: string } {
  const state = b64url(randomBytes(18));
  const verifier = b64url(randomBytes(32));
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { state, verifier, challenge };
}

function callbackUri(origin: string, platform: SocialPlatform, override?: string): string {
  if (override && /^https?:\/\//.test(override)) return override;
  return `${cleanUrl(origin)}/.well-known/pol-social/callback/${platform}`;
}

export function bskyAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Bluesky";
  const xrpc = async (pds: string, method: "GET" | "POST", nsid: string, body?: unknown, token?: string, contentType?: string) => {
    const headers: Record<string, string> = { accept: "application/json" };
    if (token) headers.authorization = `Bearer ${token}`;
    let payload: BodyInit | undefined;
    if (body instanceof Uint8Array) {
      headers["content-type"] = contentType ?? "application/octet-stream";
      payload = Buffer.from(body);
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const url =
      method === "GET" && body && typeof body === "object"
        ? `${cleanUrl(pds)}/xrpc/${nsid}?${new URLSearchParams(body as Record<string, string>)}`
        : `${cleanUrl(pds)}/xrpc/${nsid}`;
    const res = await timedFetch(
      P,
      env.fetcher,
      url,
      { method, headers, ...(payload === undefined ? {} : { body: payload }) },
      env.timeoutMs,
    );
    return socialJson(P, res, env.now());
  };

  const withSession = async <T>(
    cred: SocialCred,
    saveCred: SaveCredFn | undefined,
    run: (active: SocialCred) => Promise<T>,
  ): Promise<T> => {
    try {
      return await run(cred);
    } catch (err) {
      if (!(err instanceof ProviderError) || (err.status !== 400 && err.status !== 401) || !cred.refreshToken) {
        throw err;
      }
      const pds = cred.pds ?? env.bskyDefaultPds;
      const refreshed = asObject(await xrpc(pds, "POST", "com.atproto.server.refreshSession", undefined, cred.refreshToken));
      const accessJwt = str(refreshed?.accessJwt);
      if (!accessJwt) throw err;
      const next: SocialCred = {
        ...cred,
        token: accessJwt,
        refreshToken: str(refreshed?.refreshJwt) || cred.refreshToken,
        at: env.now(),
        broken: false,
      };
      saveCred?.(next);
      return run(next);
    }
  };

  return {
    platform: "bsky",
    authKind: "password",
    async startAuth(by, _redirectUri, returnTo) {
      if (returnTo === "/.well-known/pol-social/handoff") {
        const state = b64url(randomBytes(18));
        env.pending.put(state, { platform: "bsky", by, verifier: "", redirectUri: "", returnTo });
        return { kind: "password", state, url: "https://bsky.app/settings/app-passwords" };
      }
      return { kind: "password", url: "https://bsky.app/settings/app-passwords" };
    },
    async completeLogin(_by, input) {
      const identifier = (input.handle ?? "").trim().replace(/^@/, "");
      const password = (input.secret ?? "").trim();
      if (!identifier || !password) throw new SvcFailure("bad", "enter your Bluesky handle and app password");
      const pds = input.pds && /^https?:\/\//.test(input.pds) ? cleanUrl(input.pds) : cleanUrl(env.bskyDefaultPds);
      const sess = asObject(await xrpc(pds, "POST", "com.atproto.server.createSession", { identifier, password }));
      const token = str(sess?.accessJwt);
      const did = str(sess?.did);
      const handle = str(sess?.handle) || identifier;
      if (!token || !did) throw new ProviderError(P, 502, "missing session token");
      let name = handle;
      let avatar: string | undefined;
      try {
        const prof = asObject(await xrpc(pds, "GET", "app.bsky.actor.getProfile", { actor: did }, token));
        if (str(prof?.displayName)) name = str(prof?.displayName);
        if (str(prof?.avatar)) avatar = str(prof?.avatar);
      } catch {}
      const account: SocialAccount = { id: did, handle, name, ...(avatar ? { avatar } : {}) };
      return {
        token,
        ...(str(sess?.refreshJwt) ? { refreshToken: str(sess?.refreshJwt) } : {}),
        pds,
        account,
        at: env.now(),
        broken: false,
      };
    },
    async publish(cred, { posts, replyToId }, saveCred) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      return withSession(cred, saveCred, async (active) => {
        const pds = active.pds ?? env.bskyDefaultPds;
        const out: PublishedOut[] = [];
        const initialRef = replyToId
          ? (() => {
              const [uri = "", cid = ""] = replyToId.split("|");
              return uri ? { uri, cid: cid || "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } : undefined;
            })()
          : undefined;
        let rootRef: { uri: string; cid: string } | undefined = initialRef;
        let parentRef: { uri: string; cid: string } | undefined = initialRef;

        await inOrder(posts, out, async (post) => {
          if ((post.media ?? []).some((m) => isVideoMime(m.mime))) {
            throw new SvcFailure("refused", "Bluesky does not support direct video publishing");
          }
          const images: Record<string, unknown>[] = [];
          for (const m of (post.media ?? []).slice(0, 4)) {
            const bytes = env.readBlob(m.cid);
            if (!bytes) throw new SvcFailure("bad", `missing media blob ${m.cid}`);
            const uploaded = asObject(await xrpc(pds, "POST", "com.atproto.repo.uploadBlob", bytes, active.token, m.mime));
            const blob = asObject(uploaded?.blob);
            if (blob) images.push({ alt: m.alt ?? "", image: blob });
          }
          const record: Record<string, unknown> = {
            $type: "app.bsky.feed.post",
            text: post.text,
            createdAt: new Date(env.now()).toISOString(),
          };
          if (images.length > 0) record.embed = { $type: "app.bsky.embed.images", images };
          if (rootRef && parentRef) record.reply = { root: rootRef, parent: parentRef };

          const created = asObject(
            await xrpc(
              pds,
              "POST",
              "com.atproto.repo.createRecord",
              {
                repo: active.account.id,
                collection: "app.bsky.feed.post",
                record,
              },
              active.token,
            ),
          );
          const uri = str(created?.uri);
          const cid = str(created?.cid);
          if (!uri || !cid) throw new ProviderError(P, 502, "missing post uri");
          const rkey = uri.split("/").pop() ?? cid;
          const ref = { uri, cid };
          if (!rootRef) rootRef = ref;
          parentRef = ref;
          out.push({ id: `${uri}|${cid}`, url: `https://bsky.app/profile/${active.account.handle}/post/${rkey}` });
        });
        return out;
      });
    },
    async remove(cred, id, saveCred) {
      await withSession(cred, saveCred, async (active) => {
        const pds = active.pds ?? env.bskyDefaultPds;
        const [uri = ""] = id.split("|");
        const rkey = uri.split("/").pop() ?? id;
        await xrpc(
          pds,
          "POST",
          "com.atproto.repo.deleteRecord",
          { repo: active.account.id, collection: "app.bsky.feed.post", rkey },
          active.token,
        );
      });
    },
    async replies(cred, { limit = 25 }, saveCred) {
      return withSession(cred, saveCred, async (active) => {
        const pds = active.pds ?? env.bskyDefaultPds;
        const res = asObject(
          await xrpc(
            pds,
            "GET",
            "app.bsky.notification.listNotifications",
            { limit: String(Math.min(50, Math.max(1, limit))) },
            active.token,
          ),
        );
        const list = asArray(res?.notifications) ?? [];
        const items: ReplyItemOut[] = [];
        for (const raw of list) {
          const n = asObject(raw);
          const reason = str(n?.reason);
          if (reason !== "reply" && reason !== "mention") continue;
          const author = asObject(n?.author);
          const rec = asObject(n?.record);
          const uri = str(n?.uri);
          const cid = str(n?.cid);
          const handle = str(author?.handle);
          const rkey = uri.split("/").pop() ?? "";
          const parsedAt = Date.parse(str(n?.indexedAt) || str(rec?.createdAt));
          items.push({
            id: cid ? `${uri}|${cid}` : uri,
            postId: str(asObject(asObject(rec?.reply)?.root)?.uri) || uri,
            authorName: str(author?.displayName) || handle || "Bluesky",
            authorHandle: handle ? `@${handle}` : "",
            text: str(rec?.text),
            at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
            ...(handle && rkey ? { url: `https://bsky.app/profile/${handle}/post/${rkey}` } : {}),
          });
        }
        return items;
      });
    },
    async reply(cred, { replyToId, postId, text }, saveCred) {
      return withSession(cred, saveCred, async (active) => {
        const pds = active.pds ?? env.bskyDefaultPds;
        const parseRef = (raw: string): { uri: string; cid: string } => {
          const [uri = "", cid = ""] = raw.split("|");
          return { uri, cid: cid || "bafyreiaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" };
        };
        const parent = parseRef(replyToId);
        const root = postId ? parseRef(postId) : parent;
        const created = asObject(
          await xrpc(
            pds,
            "POST",
            "com.atproto.repo.createRecord",
            {
              repo: active.account.id,
              collection: "app.bsky.feed.post",
              record: {
                $type: "app.bsky.feed.post",
                text,
                reply: { root, parent },
                createdAt: new Date(env.now()).toISOString(),
              },
            },
            active.token,
          ),
        );
        const uri = str(created?.uri);
        const cid = str(created?.cid);
        const rkey = uri.split("/").pop() ?? "";
        return { id: `${uri}|${cid}`, url: `https://bsky.app/profile/${active.account.handle}/post/${rkey}` };
      });
    },
  };
}

export function farcasterAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Farcaster";
  const neynarBase = cleanUrl(env.farcasterHub);

  const callNeynar = async (method: "GET" | "POST" | "DELETE", path: string, apiKey: string, body?: unknown) => {
    const headers: Record<string, string> = { accept: "application/json", "x-api-key": apiKey };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await timedFetch(
      P,
      env.fetcher,
      `${neynarBase}${path}`,
      { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
      env.timeoutMs,
    );
    return socialJson(P, res, env.now());
  };

  return {
    platform: "farcaster",
    authKind: "signer",
    async startAuth(by, _redirectUri, returnTo) {
      const pair = generateKeyPairSync("ed25519");
      const spki = pair.publicKey.export({ type: "spki", format: "der" });
      const pkcs8 = pair.privateKey.export({ type: "pkcs8", format: "der" });
      const pubHex = `0x${Buffer.from(spki.subarray(spki.length - 32)).toString("hex")}`;
      const secHex = Buffer.from(pkcs8.subarray(pkcs8.length - 32)).toString("hex");
      const state = b64url(randomBytes(16));
      env.pending.put(state, {
        platform: "farcaster",
        by,
        verifier: pubHex,
        redirectUri: "",
        secretKeyHex: secHex,
        ...(returnTo ? { returnTo } : {}),
      });
      return {
        kind: "signer",
        state,
        publicKey: pubHex,
        url: "https://warpcast.com/~/settings",
      };
    },
    async completeLogin(by, input) {
      const handle = (input.handle ?? "").trim().replace(/^@/, "");
      const signerToken = (input.secret ?? "").trim();
      const fid = (input.fid ?? "").trim();
      const customKey = (input.apiKey ?? "").trim();
      const pending = input.state ? env.pending.take(input.state, "farcaster", by) : undefined;
      const token = signerToken || pending?.secretKeyHex || "";
      if (!token || (!handle && !fid)) {
        throw new SvcFailure("bad", "provide your Farcaster handle/FID and approved signer UUID or key");
      }
      const apiKey = customKey || env.neynarApiKey;
      let resolvedId = fid || handle;
      let resolvedHandle = handle || `fid-${fid}`;
      let name = resolvedHandle;
      let avatar: string | undefined;
      if (apiKey && handle) {
        try {
          const j = asObject(await callNeynar("GET", `/v2/farcaster/user/by_username?username=${encodeURIComponent(handle)}`, apiKey));
          const u = asObject(j?.user);
          if (str(u?.fid)) resolvedId = str(u?.fid);
          if (str(u?.username)) resolvedHandle = str(u?.username);
          if (str(u?.display_name)) name = str(u?.display_name);
          if (str(u?.pfp_url)) avatar = str(u?.pfp_url);
        } catch {}
      }
      return {
        token,
        ...(customKey ? { secret: customKey } : {}),
        ...(fid ? { fid } : {}),
        account: { id: resolvedId, handle: resolvedHandle, name, ...(avatar ? { avatar } : {}) },
        at: env.now(),
        broken: false,
      };
    },
    async publish(cred, { posts, channel, replyToId }) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const apiKey = cred.secret || env.neynarApiKey;
      if (!apiKey) throw new SvcFailure("busy", "Farcaster relay API key is not configured on this host");
      const out: PublishedOut[] = [];
      let parentHash: string | undefined = replyToId;
      const cleanChannel = channel?.replace(/^\/+/, "").trim();
      await inOrder(posts, out, async (post) => {
        if ((post.media ?? []).some((m) => isVideoMime(m.mime))) {
          throw new SvcFailure("refused", "Farcaster does not support direct video publishing");
        }
        const embeds = (post.media ?? []).map((m) => ({
          url: `${cleanUrl(env.publicOrigin)}/.well-known/pol-social/media/${encodeURIComponent(m.cid)}.jpg`,
        }));
        const body: Record<string, unknown> = {
          signer_uuid: cred.token,
          text: post.text,
          ...(embeds.length > 0 ? { embeds } : {}),
          ...(parentHash ? { parent: parentHash } : cleanChannel ? { channel_id: cleanChannel } : {}),
        };
        const j = asObject(await callNeynar("POST", "/v2/farcaster/cast", apiKey, body));
        const cast = asObject(j?.cast);
        const hash = str(cast?.hash);
        if (!hash) throw new ProviderError(P, 502, "missing cast hash");
        parentHash = hash;
        out.push({ id: hash, url: `https://warpcast.com/${cred.account.handle}/${hash.slice(0, 10)}` });
      });
      return out;
    },
    async remove(cred, id) {
      const apiKey = cred.secret || env.neynarApiKey;
      if (!apiKey) throw new SvcFailure("busy", "Farcaster relay API key is not configured on this host");
      await callNeynar("DELETE", "/v2/farcaster/cast", apiKey, { signer_uuid: cred.token, target_hash: id });
    },
    async replies(cred, { limit = 25 }) {
      const apiKey = cred.secret || env.neynarApiKey;
      if (!apiKey) return [];
      const fid = cred.fid || cred.account.id;
      const j = asObject(
        await callNeynar(
          "GET",
          `/v2/farcaster/notifications?fid=${encodeURIComponent(fid)}&type=replies,mentions&limit=${Math.min(50, Math.max(1, limit))}`,
          apiKey,
        ),
      );
      const list = asArray(j?.notifications) ?? [];
      const out: ReplyItemOut[] = [];
      for (const raw of list) {
        const n = asObject(raw);
        const cast = asObject(n?.cast);
        const author = asObject(cast?.author);
        const hash = str(cast?.hash);
        if (!hash) continue;
        const handle = str(author?.username);
        const parsedAt = Date.parse(str(cast?.timestamp));
        out.push({
          id: hash,
          postId: str(cast?.parent_hash) || hash,
          authorName: str(author?.display_name) || handle || "Farcaster",
          authorHandle: handle ? `@${handle}` : "",
          text: str(cast?.text),
          at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
          ...(handle ? { url: `https://warpcast.com/${handle}/${hash.slice(0, 10)}` } : {}),
        });
      }
      return out;
    },
    async reply(cred, { replyToId, text }) {
      const apiKey = cred.secret || env.neynarApiKey;
      if (!apiKey) throw new SvcFailure("busy", "Farcaster relay API key is not configured on this host");
      const j = asObject(await callNeynar("POST", "/v2/farcaster/cast", apiKey, { signer_uuid: cred.token, text, parent: replyToId }));
      const cast = asObject(j?.cast);
      const hash = str(cast?.hash);
      if (!hash) throw new ProviderError(P, 502, "missing reply hash");
      return { id: hash, url: `https://warpcast.com/${cred.account.handle}/${hash.slice(0, 10)}` };
    },
  };
}

export function xAdapter(env: AdapterEnv): SocialAdapter {
  const P = "X";
  const base = "https://api.x.com";
  const pollDelay = env.pollDelayMs ?? 1_500;

  const callX = async (method: "GET" | "POST" | "DELETE", path: string, token: string, body?: unknown) => {
    const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${token}` };
    let payload: BodyInit | undefined;
    if (body instanceof FormData) {
      payload = body;
    } else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await timedFetch(
      P,
      env.fetcher,
      `${base}${path}`,
      { method, headers, ...(payload === undefined ? {} : { body: payload }) },
      env.timeoutMs,
    );
    const response = await socialJson(P, res, env.now());
    if (path.startsWith("/2/media/") && asArray(asObject(response)?.errors)?.length) {
      throw new SvcFailure("refused", "X did not accept the media upload.");
    }
    return response;
  };

  const xBasicAuth = (clientId: string, clientSecret: string): string =>
    `Basic ${Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64")}`;

  const rotations = new Map<string, { readonly next: Promise<SocialCred>; readonly at: number }>();
  const refreshXToken = (cred: SocialCred, saveCred?: SaveCredFn): Promise<SocialCred> => {
    const used = cred.refreshToken;
    if (!used || !env.xClientId) return Promise.resolve(cred);
    const now = env.now();
    for (const [key, held] of rotations) if (now - held.at > X_ROTATION_KEPT_MS) rotations.delete(key);
    const held = rotations.get(used);
    if (held) return held.next;
    const next = rotateXToken(cred, saveCred);
    rotations.set(used, { next, at: now });
    next.catch(() => rotations.delete(used));
    return next;
  };

  const rotateXToken = async (cred: SocialCred, saveCred?: SaveCredFn): Promise<SocialCred> => {
    if (!cred.refreshToken || !env.xClientId) return cred;
    const headers: Record<string, string> = {
      "content-type": "application/x-www-form-urlencoded",
      accept: "application/json",
    };
    const form = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: cred.refreshToken,
    });
    if (env.xClientSecret) {
      headers.authorization = xBasicAuth(env.xClientId, env.xClientSecret);
    } else {
      form.set("client_id", env.xClientId);
    }
    let tok: Record<string, unknown> | undefined;
    try {
      const res = await timedFetch(
        P,
        env.fetcher,
        `${base}/2/oauth2/token`,
        { method: "POST", headers, body: form.toString() },
        env.timeoutMs,
      );
      tok = asObject(await providerJson(P, res));
    } catch (err) {
      if (err instanceof ProviderError && (err.status === 400 || err.status === 401)) {
        throw new ProviderError(P, 401, err.said || "failed to refresh X OAuth token");
      }
      throw err;
    }
    const nextAccess = str(tok?.access_token);
    if (!nextAccess) throw new ProviderError(P, 401, "failed to refresh X OAuth token");
    const expiresInSec = Number(tok?.expires_in) || 7200;
    const next: SocialCred = {
      ...cred,
      token: nextAccess,
      refreshToken: str(tok?.refresh_token) || cred.refreshToken,
      expiresAt: env.now() + expiresInSec * 1000,
      at: env.now(),
      broken: false,
    };
    saveCred?.(next);
    return next;
  };

  const withXCred = async <T>(cred: SocialCred, saveCred: SaveCredFn | undefined, run: (active: SocialCred) => Promise<T>): Promise<T> => {
    let active = cred;
    if (active.refreshToken && env.xClientId && active.expiresAt !== undefined && active.expiresAt - env.now() < 5 * 60_000) {
      active = await refreshXToken(active, saveCred);
    }
    try {
      return await run(active);
    } catch (err) {
      if (err instanceof ProviderError && err.status === 401 && active.refreshToken && env.xClientId) {
        const renewed = await refreshXToken(active, saveCred);
        return run(renewed);
      }
      throw err;
    }
  };

  const startXMediaUpload = async (token: string, item: SocialMediaIn): Promise<XUpload> => {
    const bytes = env.readBlob(item.cid);
    if (!bytes) throw new SvcFailure("bad", `missing media blob ${item.cid}`);
    const rawMime = (item.mime || "image/jpeg").trim().toLowerCase();
    const isVideo = isVideoMime(rawMime);
    if (isVideo) {
      if ((rawMime !== "video/mp4" && rawMime !== "video/quicktime") || !isIsoVideoBytes(bytes)) {
        throw new SvcFailure("bad", "X video must be a valid MP4 or MOV file");
      }
      if (bytes.byteLength > MAX_SOCIAL_VIDEO_BYTES) throw new SvcFailure("big", "X video exceeds 50 MB limit");
    } else if (bytes.byteLength > MAX_SOCIAL_MEDIA_BYTES) {
      throw new SvcFailure("big", "X image exceeds 5 MB limit");
    }
    const mime = rawMime;
    const ext = isVideo
      ? mime === "video/quicktime"
        ? "mov"
        : "mp4"
      : mime === "image/png"
        ? "png"
        : mime === "image/webp"
          ? "webp"
          : mime === "image/gif"
            ? "gif"
            : "jpg";
    const category = isVideo ? "tweet_video" : mime === "image/gif" ? "tweet_gif" : "tweet_image";

    const startedAt = env.now();
    const initRes = asObject(
      await callX("POST", "/2/media/upload/initialize", token, {
        total_bytes: bytes.byteLength,
        media_type: mime,
        media_category: category,
      }),
    );
    const initData = asObject(initRes?.data);
    const mediaId = str(initData?.id) || str(initRes?.media_id_string) || str(initRes?.id);
    if (!mediaId) throw new ProviderError(P, 502, "missing X media upload id");

    const chunkSize = 4 * 1024 * 1024;
    let segmentIndex = 0;
    for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
      const slice = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
      const form = new FormData();
      form.append("segment_index", String(segmentIndex));
      form.append("media", new Blob([Buffer.from(slice)], { type: mime }), `slide-${segmentIndex}.${ext}`);
      await callX("POST", `/2/media/upload/${encodeURIComponent(mediaId)}/append`, token, form);
      segmentIndex += 1;
    }

    const finRes = asObject(await callX("POST", `/2/media/upload/${encodeURIComponent(mediaId)}/finalize`, token));
    const finData = asObject(finRes?.data) ?? finRes;
    const proc = asObject(finData?.processing_info);
    if (proc?.state === "failed") throw new SvcFailure("refused", "X media processing failed");
    const ttl = Number(finData?.expires_after_secs ?? initData?.expires_after_secs);
    return {
      mediaId,
      mediaCategory: category,
      expiresAt: Number.isFinite(ttl) ? startedAt + ttl * 1000 : 0,
      ...(proc && proc.state !== "succeeded" ? { checkAfter: Number(proc.check_after_secs) || 0 } : {}),
    };
  };

  const readyXMedia = async (token: string, item: SocialMediaIn, progress?: XDraftProgress): Promise<XUpload> => {
    const cached = progress?.uploaded(item.cid, env.now());
    const asset = cached ?? (await startXMediaUpload(token, item));
    if (!cached && asset.expiresAt) progress?.remember(item.cid, asset);
    if (asset.checkAfter === undefined) return asset;
    const { mediaId, mediaCategory, expiresAt } = asset;
    const maxPolls = isVideoMime(item.mime) ? 60 : 6;
    let seconds = asset.checkAfter;
    for (let i = 0; i < maxPolls; i++) {
      await pause(Math.max(pollDelay, Math.min(30000, seconds * 1000)));
      const status = asObject(await callX("GET", `/2/media/upload?command=STATUS&media_id=${encodeURIComponent(mediaId)}`, token));
      const proc = asObject((asObject(status?.data) ?? status)?.processing_info);
      if (proc?.state === "succeeded") {
        const ready = { mediaId, mediaCategory, expiresAt };
        if (expiresAt) progress?.remember(item.cid, ready);
        return ready;
      }
      if (proc?.state === "failed") {
        progress?.remember(item.cid, { mediaId, mediaCategory, expiresAt: 0 });
        throw new SvcFailure("refused", "X media processing failed.");
      }
      if (!proc) throw new SvcFailure("busy", "X did not confirm media processing.");
      seconds = Number(proc.check_after_secs) || 0;
    }
    throw new SvcFailure("busy", "X is still processing the media.");
  };

  const mediaUploader = (active: SocialCred, progress?: XDraftProgress) => {
    const uploads = new Map<string, Promise<XUpload>>();
    return (item: SocialMediaIn) => {
      const hit = uploads.get(item.cid);
      if (hit) return hit;
      const pending = readyXMedia(active.token, item, progress);
      uploads.set(item.cid, pending);
      return pending;
    };
  };

  const decodeHtmlEntity = (raw: string): string =>
    raw
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&");

  const parseRichFragment = (
    fragment: string,
    blockType: string,
    entities: Record<string, unknown>[],
  ): Record<string, unknown> | undefined => {
    let text = "";
    const styleRanges: { readonly offset: number; readonly length: number; readonly style: string }[] = [];
    const entityRanges: { readonly key: number; readonly offset: number; readonly length: number }[] = [];
    let boldStart: number | undefined;
    let italicStart: number | undefined;
    let linkStart: { readonly offset: number; readonly url: string } | undefined;

    const tagRe = /<(\/?)(strong|b|em|i|a|br)\b([^>]*)>/gi;
    let cursor = 0;
    for (let m = tagRe.exec(fragment); m !== null; m = tagRe.exec(fragment)) {
      if (m.index > cursor) {
        text += decodeHtmlEntity(fragment.slice(cursor, m.index).replace(/<[^>]*>/g, ""));
      }
      cursor = m.index + m[0].length;
      const closing = m[1] === "/";
      const tag = (m[2] ?? "").toLowerCase();
      const attrs = m[3] ?? "";
      if (tag === "br") {
        text += "\n";
      } else if (tag === "strong" || tag === "b") {
        if (!closing && boldStart === undefined) boldStart = text.length;
        else if (closing && boldStart !== undefined) {
          if (text.length > boldStart) styleRanges.push({ offset: boldStart, length: text.length - boldStart, style: "bold" });
          boldStart = undefined;
        }
      } else if (tag === "em" || tag === "i") {
        if (!closing && italicStart === undefined) italicStart = text.length;
        else if (closing && italicStart !== undefined) {
          if (text.length > italicStart) styleRanges.push({ offset: italicStart, length: text.length - italicStart, style: "italic" });
          italicStart = undefined;
        }
      } else if (tag === "a") {
        if (!closing && linkStart === undefined) {
          const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
          const href = decodeHtmlEntity((hrefMatch?.[1] ?? hrefMatch?.[2] ?? "").trim());
          if (/^https?:\/\//i.test(href)) linkStart = { offset: text.length, url: href };
        } else if (closing && linkStart !== undefined) {
          if (text.length > linkStart.offset) {
            const entityIndex = entities.length;
            entities.push({
              key: String(entityIndex),
              value: {
                type: "link",
                mutability: "mutable",
                data: { url: linkStart.url },
              },
            });
            entityRanges.push({ key: entityIndex, offset: linkStart.offset, length: text.length - linkStart.offset });
          }
          linkStart = undefined;
        }
      }
    }
    if (cursor < fragment.length) {
      text += decodeHtmlEntity(fragment.slice(cursor).replace(/<[^>]*>/g, ""));
    }
    if (boldStart !== undefined && text.length > boldStart) {
      styleRanges.push({ offset: boldStart, length: text.length - boldStart, style: "bold" });
    }
    if (italicStart !== undefined && text.length > italicStart) {
      styleRanges.push({ offset: italicStart, length: text.length - italicStart, style: "italic" });
    }

    const leadTrim = text.length - text.trimStart().length;
    const trimmed = text.trim();
    if (!trimmed) return undefined;
    const clampRanges = <T extends { readonly offset: number; readonly length: number }>(list: readonly T[]): T[] =>
      list
        .map((r) => {
          const start = Math.max(0, r.offset - leadTrim);
          const end = Math.min(trimmed.length, r.offset + r.length - leadTrim);
          return end > start ? ({ ...r, offset: start, length: end - start } as T) : undefined;
        })
        .filter((r): r is T => r !== undefined);

    const cleanStyles = clampRanges(styleRanges);
    const cleanEntities = clampRanges(entityRanges);
    return {
      text: trimmed,
      type: blockType,
      ...(cleanStyles.length > 0 ? { inline_style_ranges: cleanStyles } : {}),
      ...(cleanEntities.length > 0 ? { entity_ranges: cleanEntities } : {}),
    };
  };

  const richBlocksForXArticle = (
    html: string,
    defaultType: "unstyled" | "header-two" | "header-three" | "blockquote",
    entities: Record<string, unknown>[],
  ): Record<string, unknown>[] => {
    const trimmedHtml = html.trim();
    if (/^<(ul|ol)\b/i.test(trimmedHtml)) {
      const listType = /^<ol\b/i.test(trimmedHtml) ? "ordered-list-item" : "unordered-list-item";
      const out: Record<string, unknown>[] = [];
      const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;
      for (let m = liRe.exec(trimmedHtml); m !== null; m = liRe.exec(trimmedHtml)) {
        const inner = (m[1] ?? "").replace(/<\/?p\b[^>]*>/gi, " ").trim();
        const blk = parseRichFragment(inner, listType, entities);
        if (blk) out.push(blk);
      }
      if (out.length > 0) return out;
    }
    const single = parseRichFragment(trimmedHtml, defaultType, entities);
    return single ? [single] : [];
  };

  const X_ARTICLE_MEDIA_CONCURRENCY = 4;

  const createXArticle = async (
    active: SocialCred,
    article: SocialArticleIn,
    uploadCached: ReturnType<typeof mediaUploader>,
    progress?: XDraftProgress,
  ): Promise<string> => {
    const title = article.title.trim() || "Untitled";
    const lead = (article.lead ?? "").trim();

    const uniqueMedia: { readonly cid: string; readonly mime: string }[] = [];
    const seenMedia = new Set<string>();
    for (const b of article.blocks) {
      if (b.kind === "image" && b.media?.cid && !seenMedia.has(b.media.cid)) {
        seenMedia.add(b.media.cid);
        uniqueMedia.push(b.media);
      }
    }
    if (uniqueMedia.length > 1) {
      let nextMediaIdx = 0;
      const workers = Array.from({ length: Math.min(X_ARTICLE_MEDIA_CONCURRENCY, uniqueMedia.length) }, async () => {
        for (;;) {
          const item = uniqueMedia[nextMediaIdx];
          nextMediaIdx += 1;
          if (!item) break;
          await uploadCached(item);
        }
      });
      const failed = (await Promise.allSettled(workers)).find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    }

    const draftBlocks: Record<string, unknown>[] = [];
    const entities: Record<string, unknown>[] = [];
    let coverMedia: { readonly media_category: string; readonly media_id: string } | undefined;

    const firstBlock = article.blocks[0];
    const hasTrailingContent =
      (lead.length > 0 && lead !== title) ||
      article.blocks.slice(1).some((b) => (b.kind === "image" ? Boolean(b.media?.cid) : Boolean(b.text?.trim())));
    let startIndex = 0;
    if (article.cover) {
      const cover = await uploadCached(article.cover);
      coverMedia = { media_category: cover.mediaCategory, media_id: cover.mediaId };
    } else if (!progress && firstBlock?.kind === "image" && firstBlock.media?.cid) {
      const uploadedCover = await uploadCached(firstBlock.media);
      coverMedia = {
        media_category: uploadedCover.mediaCategory,
        media_id: uploadedCover.mediaId,
      };
      if (!firstBlock.caption?.trim() && hasTrailingContent) {
        startIndex = 1;
      }
    }

    if (lead && (progress || lead !== title)) {
      draftBlocks.push({
        text: lead,
        type: "unstyled",
        inline_style_ranges: [{ offset: 0, length: lead.length, style: "italic" }],
      });
    }

    for (let i = startIndex; i < article.blocks.length; i++) {
      const b = article.blocks[i];
      if (!b) continue;
      if (b.kind === "image" && b.media?.cid) {
        const uploaded = await uploadCached(b.media);
        if (!coverMedia && !progress) {
          coverMedia = {
            media_category: uploaded.mediaCategory,
            media_id: uploaded.mediaId,
          };
        }
        const entityIndex = entities.length;
        const caption = (b.caption ?? "").trim();
        entities.push({
          key: String(entityIndex),
          value: {
            type: "image",
            mutability: "immutable",
            data: {
              media_items: [
                {
                  media_category: uploaded.mediaCategory,
                  media_id: uploaded.mediaId,
                },
              ],
              ...(caption ? { caption } : {}),
            },
          },
        });
        draftBlocks.push({
          text: " ",
          type: "atomic",
          entity_ranges: [{ key: entityIndex, offset: 0, length: 1 }],
        });
        continue;
      }

      const rawText = (b.text ?? "").trim();
      if (!rawText) continue;
      if (b.html?.trim()) {
        const isH3 = b.kind === "heading" && /^<h3\b/i.test(b.html.trim());
        const blockType = b.kind === "heading" ? (isH3 ? "header-three" : "header-two") : b.kind === "quote" ? "blockquote" : "unstyled";
        const convertedRich = richBlocksForXArticle(b.html, blockType, entities);
        if (convertedRich.length > 0) {
          draftBlocks.push(...convertedRich);
          continue;
        }
      }
      if (b.kind === "heading") {
        draftBlocks.push({ text: rawText, type: "header-two" });
      } else if (b.kind === "quote") {
        const cleanQuote = progress ? rawText : rawText.replace(/^[「“"]+|[」”"]+$/g, "").trim() || rawText;
        draftBlocks.push({ text: cleanQuote, type: "blockquote" });
      } else {
        const subParas = rawText
          .split(/\n{2,}/)
          .map((p) => p.trim())
          .filter(Boolean);
        for (const sp of subParas) {
          draftBlocks.push({ text: sp, type: "unstyled" });
        }
      }
    }

    if (draftBlocks.length === 0) {
      draftBlocks.push({ text: title, type: "unstyled" });
    }

    const reqBody: Record<string, unknown> = {
      title,
      content_state: {
        blocks: draftBlocks,
        entities,
      },
      ...(coverMedia ? { cover_media: coverMedia } : {}),
    };

    progress?.submit();
    const draftRes = asObject(
      await callX("POST", "/2/articles/draft", active.token, reqBody).catch((error: unknown) => {
        if (progress) {
          if (error instanceof ProviderError && [400, 401, 403, 422, 429].includes(error.status)) progress.rejected();
          else throw new SvcFailure("refused", "Check X Drafts before trying again. The save was not confirmed.");
        }
        throw error;
      }),
    );
    const draftData = asObject(draftRes?.data);
    const articleId = draftData?.id;
    if (typeof articleId !== "string" || !/^[1-9]\d*$/.test(articleId)) {
      throw new SvcFailure("refused", "Check X Drafts. No valid draft ID was returned.");
    }
    if (asArray(draftRes?.errors)?.length) {
      progress?.review(articleId);
      throw new SvcFailure("refused", `Check X draft ${articleId}. X did not accept all content.`);
    }
    return articleId;
  };

  return {
    platform: "x",
    get authKind() {
      return env.xClientId && env.xClientSecret ? "oauth" : "password";
    },
    async startAuth(by, redirectUri, returnTo) {
      if (!env.xClientId || !env.xClientSecret) return { kind: "password", url: "https://developer.x.com/en/portal/dashboard" };
      const { state, verifier, challenge } = makePkce();
      const cb = callbackUri(env.publicOrigin, "x", redirectUri);
      const params = new URLSearchParams({
        response_type: "code",
        client_id: env.xClientId,
        redirect_uri: cb,
        scope: "tweet.read tweet.write media.write users.read offline.access",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      const url = `https://x.com/i/oauth2/authorize?${params}`;
      env.pending.put(state, { platform: "x", by, verifier, redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
      return { kind: "oauth", state, url };
    },
    async completeLogin(by, input) {
      let token = (input.secret ?? "").trim();
      let refreshToken: string | undefined;
      let expiresAt: number | undefined;
      if (input.kind === "oauth") {
        if (!env.xClientId || !input.code || !input.state) throw new SvcFailure("bad", "missing OAuth code or state");
        const held = env.pending.take(input.state, "x", by);
        if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
        const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
        const form = new URLSearchParams({
          code: input.code,
          grant_type: "authorization_code",
          redirect_uri: held.redirectUri,
          code_verifier: held.verifier,
        });
        if (env.xClientSecret) {
          headers.authorization = xBasicAuth(env.xClientId, env.xClientSecret);
        } else {
          form.set("client_id", env.xClientId);
        }
        const res = await timedFetch(
          P,
          env.fetcher,
          `${base}/2/oauth2/token`,
          { method: "POST", headers, body: form.toString() },
          env.timeoutMs,
        );
        const tok = asObject(await providerJson(P, res));
        token = str(tok?.access_token);
        if (str(tok?.refresh_token)) refreshToken = str(tok?.refresh_token);
        const expiresInSec = Number(tok?.expires_in);
        if (Number.isFinite(expiresInSec) && expiresInSec > 0) {
          expiresAt = env.now() + expiresInSec * 1000;
        }
      }
      if (!token) throw new SvcFailure("bad", "provide an X OAuth 2.0 user token");
      const me = asObject(asObject(await callX("GET", "/2/users/me?user.fields=profile_image_url,name,username", token))?.data);
      const id = str(me?.id);
      const username = str(me?.username) || (input.handle ?? "").replace(/^@/, "");
      if (!id || !username) throw new ProviderError(P, 502, "missing user profile");
      return {
        token,
        ...(refreshToken ? { refreshToken } : {}),
        ...(expiresAt !== undefined ? { expiresAt } : {}),
        account: {
          id,
          handle: username,
          name: str(me?.name) || username,
          ...(str(me?.profile_image_url) ? { avatar: str(me?.profile_image_url) } : {}),
        },
        at: env.now(),
        broken: false,
      };
    },
    async saveXDraft(cred, article, progress, saveCred) {
      return withXCred(cred, saveCred, async (active) => {
        const me = asObject(await callX("GET", "/2/users/me", active.token));
        if (asArray(me?.errors)?.length || asObject(me?.data)?.id !== cred.account.id) {
          throw new SvcFailure("refused", "The authorized X account is different. Reconnect the selected account.");
        }
        return createXArticle(active, article, mediaUploader(active, progress), progress);
      });
    },
    async publish(cred, { posts, article, replyToId: initialReplyToId }, saveCred) {
      if (article?.draftOnly && initialReplyToId) throw new SvcFailure("bad", "A draft cannot be a public reply.");
      if (posts.length === 0 && !article) throw new SvcFailure("bad", "nothing to publish");
      return withXCred(cred, saveCred, async (active) => {
        const uploadCached = mediaUploader(active);
        if (article && !initialReplyToId) {
          const articleId = await createXArticle(active, article, uploadCached);
          if (article.draftOnly) return [{ id: articleId, url: "https://x.com/compose/articles" }];
          const pubRes = asObject(await callX("POST", `/2/articles/${encodeURIComponent(articleId)}/publish`, active.token));
          const pubData = asObject(pubRes?.data);
          const pubErrors = asArray(pubRes?.errors);
          const resolvedPostId = str(pubData?.post_id) || str(pubData?.id);
          if (pubErrors?.length && !resolvedPostId) {
            const firstErr = asObject(pubErrors[0]);
            const why = str(firstErr?.detail) || str(firstErr?.message) || `X did not confirm publishing article ${articleId}.`;
            throw new SvcFailure("refused", why);
          }
          const postId = resolvedPostId || articleId;
          return [{ id: postId, url: `https://x.com/${active.account.handle}/status/${postId}` }];
        }
        const out: PublishedOut[] = [];
        let replyToId: string | undefined = initialReplyToId;
        await inOrder(posts, out, async (post) => {
          const mediaSlice = (post.media ?? []).slice(0, 4);
          if (mediaSlice.some((m) => isVideoMime(m.mime)) && mediaSlice.length > 1) {
            throw new SvcFailure("bad", "X allows either 1 video or up to 4 images per post");
          }
          const mediaIds: string[] = [];
          for (const m of mediaSlice) {
            mediaIds.push((await uploadCached(m)).mediaId);
          }
          const body: Record<string, unknown> = { text: post.text };
          if (mediaIds.length > 0) body.media = { media_ids: mediaIds };
          if (replyToId) body.reply = { in_reply_to_tweet_id: replyToId };
          const j = asObject(asObject(await callX("POST", "/2/tweets", active.token, body))?.data);
          const id = str(j?.id);
          if (!id) throw new ProviderError(P, 502, "missing tweet id");
          replyToId = id;
          out.push({ id, url: `https://x.com/${active.account.handle}/status/${id}` });
        });
        return out;
      });
    },
    async remove(cred, id, saveCred) {
      await withXCred(cred, saveCred, async (active) => {
        await callX("DELETE", `/2/tweets/${encodeURIComponent(id)}`, active.token);
      });
    },
    async replies(cred, { limit = 20, sinceId }, saveCred) {
      return withXCred(cred, saveCred, async (active) => {
        const uid = encodeURIComponent(active.account.id);
        const max = Math.min(100, Math.max(5, limit));
        const sincePart = sinceId ? `&since_id=${encodeURIComponent(sinceId)}` : "";
        const j = asObject(
          await callX(
            "GET",
            `/2/users/${uid}/mentions?max_results=${max}${sincePart}&tweet.fields=created_at,conversation_id,author_id&expansions=author_id&user.fields=name,username`,
            active.token,
          ),
        );
        const tweets = asArray(j?.data) ?? [];
        const users = new Map<string, { name: string; username: string }>();
        for (const u of asArray(asObject(j?.includes)?.users) ?? []) {
          const uo = asObject(u);
          const id = str(uo?.id);
          if (id) users.set(id, { name: str(uo?.name), username: str(uo?.username) });
        }
        const out: ReplyItemOut[] = [];
        for (const raw of tweets) {
          const t = asObject(raw);
          const id = str(t?.id);
          if (!id) continue;
          const author = users.get(str(t?.author_id));
          const handle = author?.username ?? "";
          const parsedAt = Date.parse(str(t?.created_at));
          out.push({
            id,
            postId: str(t?.conversation_id) || id,
            authorName: author?.name || handle || "X User",
            authorHandle: handle ? `@${handle}` : "",
            text: str(t?.text),
            at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
            ...(handle ? { url: `https://x.com/${handle}/status/${id}` } : {}),
          });
        }
        return out;
      });
    },
    async reply(cred, { replyToId, text }, saveCred) {
      return withXCred(cred, saveCred, async (active) => {
        const j = asObject(
          asObject(
            await callX("POST", "/2/tweets", active.token, {
              text,
              reply: { in_reply_to_tweet_id: replyToId },
            }),
          )?.data,
        );
        const id = str(j?.id);
        if (!id) throw new ProviderError(P, 502, "missing reply tweet id");
        return { id, url: `https://x.com/${active.account.handle}/status/${id}` };
      });
    },
  };
}

export function insAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Instagram";
  const legacyGraph = "https://graph.instagram.com/v21.0";
  const unifiedGraph = "https://graph.facebook.com/v21.0";
  const unifiedOAuth = "https://www.facebook.com/v21.0/dialog/oauth";
  const pollDelay = env.pollDelayMs ?? 1_500;

  const fbPair = (): { readonly appId: string; readonly appSecret: string } | undefined => {
    const ownId = env.insAppId?.trim();
    const ownSecret = env.insAppSecret?.trim();
    if (ownId && ownSecret) return { appId: ownId, appSecret: ownSecret };
    if (ownId || ownSecret) return undefined;
    const fbId = env.fbAppId?.trim();
    const fbSecret = env.fbAppSecret?.trim();
    if (fbId && fbSecret) return { appId: fbId, appSecret: fbSecret };
    return undefined;
  };

  const unifiedCreds = (): { readonly appId: string; readonly appSecret: string; readonly configId: string } | undefined => {
    const configId = env.insConfigId?.trim();
    if (!configId) return undefined;
    const pair = fbPair();
    return pair ? { ...pair, configId } : undefined;
  };

  const legacyCreds = (): { readonly appId: string; readonly appSecret: string } | undefined => {
    if (env.insConfigId?.trim()) return undefined;
    const appId = env.insAppId?.trim();
    const appSecret = env.insAppSecret?.trim();
    return appId && appSecret ? { appId, appSecret } : undefined;
  };

  const fbLoginCreds = (): { readonly appId: string; readonly appSecret: string } | undefined => {
    if (env.insConfigId?.trim()) return undefined;
    if (env.insAppId?.trim() || env.insAppSecret?.trim()) return undefined;
    const fbId = env.fbAppId?.trim();
    const fbSecret = env.fbAppSecret?.trim();
    return fbId && fbSecret ? { appId: fbId, appSecret: fbSecret } : undefined;
  };

  const graphOf = (cred: SocialCred): string => (cred.graph === "facebook" ? unifiedGraph : legacyGraph);

  const callGraph = async (host: string, method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string>) => {
    const q = new URLSearchParams(params);
    const url = method === "GET" ? `${host}${path}?${q}` : `${host}${path}`;
    const res = await timedFetch(
      P,
      env.fetcher,
      url,
      {
        method,
        headers: { accept: "application/json", ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        ...(method === "POST" ? { body: q.toString() } : {}),
      },
      env.timeoutMs,
    );
    return socialJson(P, res, env.now());
  };

  const ensureFreshInsCred = async (cred: SocialCred, saveCred?: SaveCredFn): Promise<SocialCred> => {
    if (cred.expiresAt === undefined || cred.expiresAt - env.now() > 7 * 86_400_000) return cred;
    try {
      if (cred.graph === "facebook") {
        const pair = fbPair();
        if (!pair) return cred;
        const j = asObject(
          await callGraph(unifiedGraph, "GET", "/oauth/access_token", {
            grant_type: "fb_exchange_token",
            client_id: pair.appId,
            client_secret: pair.appSecret,
            fb_exchange_token: cred.token,
          }),
        );
        const nextToken = str(j?.access_token);
        if (!nextToken) return cred;
        const expiresSec = Number(j?.expires_in);
        const next: SocialCred = {
          ...cred,
          token: nextToken,
          ...(Number.isFinite(expiresSec) && expiresSec > 0 ? { expiresAt: env.now() + expiresSec * 1000 } : {}),
          at: env.now(),
          broken: false,
        };
        saveCred?.(next);
        return next;
      }
      const res = await timedFetch(
        P,
        env.fetcher,
        `https://graph.instagram.com/refresh_access_token?${new URLSearchParams({
          grant_type: "ig_refresh_token",
          access_token: cred.token,
        })}`,
        { method: "GET", headers: { accept: "application/json" } },
        env.timeoutMs,
      );
      const j = asObject(await providerJson(P, res));
      const nextToken = str(j?.access_token);
      if (!nextToken) return cred;
      const expiresSec = Number(j?.expires_in) || 5_184_000;
      const next: SocialCred = {
        ...cred,
        token: nextToken,
        expiresAt: env.now() + expiresSec * 1000,
        at: env.now(),
        broken: false,
      };
      saveCred?.(next);
      return next;
    } catch {
      return cred;
    }
  };

  const waitContainerReady = async (host: string, containerId: string, token: string, maxAttempts = 12): Promise<void> => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const info = asObject(
        await callGraph(host, "GET", `/${encodeURIComponent(containerId)}`, {
          fields: "status_code,status",
          access_token: token,
        }),
      );
      const code = str(info?.status_code).toUpperCase();
      if (!code || code === "FINISHED" || code === "PUBLISHED") return;
      if (code === "ERROR" || code === "EXPIRED") {
        const detail = str(info?.status) || code;
        throw new SvcFailure("refused", `Instagram media processing failed: ${detail}`);
      }
      await pause(pollDelay);
    }
    throw new SvcFailure("busy", "Instagram is still processing media; try again shortly");
  };

  const hydrateUnifiedAccount = async (
    raw: Record<string, unknown> | undefined,
    token: string,
    expiresAt: number | undefined,
  ): Promise<SocialCred | undefined> => {
    const id = str(raw?.id);
    if (!id) return undefined;
    let username = str(raw?.username);
    let name = str(raw?.name);
    let avatar = str(raw?.profile_picture_url);
    if (!username) {
      try {
        const prof = asObject(
          await callGraph(unifiedGraph, "GET", `/${encodeURIComponent(id)}`, {
            fields: "id,username,name,profile_picture_url",
            access_token: token,
          }),
        );
        username = str(prof?.username) || username;
        name = str(prof?.name) || name;
        avatar = str(prof?.profile_picture_url) || avatar;
      } catch {}
    }
    const handle = username || name || id;
    return {
      token,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      graph: "facebook",
      account: {
        id,
        handle,
        name: name || handle,
        ...(avatar ? { avatar } : {}),
      },
      at: env.now(),
      broken: false,
    };
  };

  const discoverUnifiedAccounts = async (
    token: string,
    u: { readonly appId: string; readonly appSecret: string },
    expiresAt: number | undefined,
    preferPages = false,
  ): Promise<readonly SocialCred[]> => {
    const rawList: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    const addRaw = (raw: Record<string, unknown> | undefined): void => {
      const id = str(raw?.id);
      if (!id || seen.has(id)) return;
      seen.add(id);
      rawList.push(raw ?? { id });
    };

    const collectPageLinked = async (): Promise<void> => {
      try {
        const pages = asObject(
          await callGraph(unifiedGraph, "GET", "/me/accounts", {
            fields: "id,name,instagram_business_account{id,username,name,profile_picture_url}",
            limit: "100",
            access_token: token,
          }),
        );
        for (const page of asArray(pages?.data) ?? []) {
          const ig = asObject(asObject(page)?.instagram_business_account);
          if (ig) addRaw(ig);
        }
      } catch {}
    };

    if (preferPages) {
      await collectPageLinked();
    } else {
      try {
        const assigned = asObject(
          await callGraph(unifiedGraph, "GET", "/me/assigned_instagram_accounts", {
            fields: "id,username,name,profile_picture_url",
            limit: "100",
            access_token: token,
          }),
        );
        for (const item of asArray(assigned?.data) ?? []) addRaw(asObject(item));
      } catch {}

      if (rawList.length === 0) {
        try {
          const me = asObject(
            await callGraph(unifiedGraph, "GET", "/me", {
              fields: "id,client_business_id",
              access_token: token,
            }),
          );
          const bizId = str(me?.client_business_id);
          if (bizId) {
            const owned = asObject(
              await callGraph(unifiedGraph, "GET", `/${encodeURIComponent(bizId)}/owned_instagram_accounts`, {
                fields: "id,username,name,profile_picture_url",
                limit: "100",
                access_token: token,
              }),
            );
            for (const item of asArray(owned?.data) ?? []) addRaw(asObject(item));
          }
        } catch {}
      }
    }

    if (rawList.length === 0) {
      try {
        const dbg = asObject(
          await callGraph(unifiedGraph, "GET", "/debug_token", {
            input_token: token,
            access_token: `${u.appId}|${u.appSecret}`,
          }),
        );
        const data = asObject(dbg?.data);
        for (const entry of asArray(data?.granular_scopes) ?? []) {
          const scopeObj = asObject(entry);
          const scope = str(scopeObj?.scope);
          if (!scope.startsWith("instagram_")) continue;
          for (const targetId of asArray(scopeObj?.target_ids) ?? []) {
            const id = str(targetId);
            if (id) addRaw({ id });
          }
        }
      } catch {}
    }

    if (!preferPages && rawList.length === 0) {
      await collectPageLinked();
    }

    const out: SocialCred[] = [];
    for (const raw of rawList) {
      const cred = await hydrateUnifiedAccount(raw, token, expiresAt);
      if (cred) out.push(cred);
    }
    if (out.length === 0) {
      throw new SvcFailure(
        "refused",
        "no Instagram professional account was authorized; switch to a Creator or Business account and select it during sign-in",
      );
    }
    return out;
  };

  const completeInsLoginAll = async (by: string, input: LoginInput): Promise<readonly SocialCred[]> => {
    if (input.kind === "oauth") {
      if (!input.code || !input.state) {
        throw new SvcFailure("bad", "missing Instagram OAuth code or state");
      }
      const u = unifiedCreds();
      const fbFlow = u ?? fbLoginCreds();
      if (fbFlow) {
        const held = env.pending.take(input.state, "ins", by);
        if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
        const shortJson = asObject(
          await callGraph(unifiedGraph, "GET", "/oauth/access_token", {
            client_id: fbFlow.appId,
            client_secret: fbFlow.appSecret,
            redirect_uri: held.redirectUri,
            code: input.code,
          }),
        );
        const shortToken = str(shortJson?.access_token);
        if (!shortToken) throw new ProviderError(P, 502, "missing Instagram access token");
        let token = shortToken;
        let expiresAt: number | undefined;
        const shortExpires = Number(shortJson?.expires_in);
        if (Number.isFinite(shortExpires) && shortExpires > 0 && shortExpires < 30 * 86_400) {
          expiresAt = env.now() + shortExpires * 1000;
          try {
            const longJson = asObject(
              await callGraph(unifiedGraph, "GET", "/oauth/access_token", {
                grant_type: "fb_exchange_token",
                client_id: fbFlow.appId,
                client_secret: fbFlow.appSecret,
                fb_exchange_token: shortToken,
              }),
            );
            const longToken = str(longJson?.access_token);
            if (longToken) {
              token = longToken;
              const longExpires = Number(longJson?.expires_in);
              expiresAt = Number.isFinite(longExpires) && longExpires > 0 ? env.now() + longExpires * 1000 : undefined;
            }
          } catch {}
        } else if (Number.isFinite(shortExpires) && shortExpires > 0) {
          expiresAt = env.now() + shortExpires * 1000;
        }
        return discoverUnifiedAccounts(token, fbFlow, expiresAt, !u);
      }

      const l = legacyCreds();
      if (!l) throw new SvcFailure("bad", "missing Instagram OAuth credentials");
      const held = env.pending.take(input.state, "ins", by);
      if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
      const shortForm = new URLSearchParams({
        client_id: l.appId,
        client_secret: l.appSecret,
        grant_type: "authorization_code",
        redirect_uri: held.redirectUri,
        code: input.code,
      });
      const shortRes = await timedFetch(
        P,
        env.fetcher,
        "https://api.instagram.com/oauth/access_token",
        { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: shortForm.toString() },
        env.timeoutMs,
      );
      const shortJson = asObject(await providerJson(P, shortRes));
      const shortToken = str(shortJson?.access_token);
      if (!shortToken) throw new ProviderError(P, 502, "missing short-lived token");
      const longRes = await timedFetch(
        P,
        env.fetcher,
        `https://graph.instagram.com/access_token?${new URLSearchParams({
          grant_type: "ig_exchange_token",
          client_secret: l.appSecret,
          access_token: shortToken,
        })}`,
        { method: "GET", headers: { accept: "application/json" } },
        env.timeoutMs,
      );
      const longJson = asObject(await providerJson(P, longRes));
      const token = str(longJson?.access_token) || shortToken;
      const expiresSec = Number(longJson?.expires_in) || 5_184_000;
      const expiresAt = env.now() + expiresSec * 1000;
      const me = asObject(
        await callGraph(legacyGraph, "GET", "/me", { fields: "id,username,name,profile_picture_url", access_token: token }),
      );
      const id = str(me?.id);
      const username = str(me?.username) || (input.handle ?? "").replace(/^@/, "");
      if (!id || !username) throw new ProviderError(P, 502, "missing Instagram profile");
      return [
        {
          token,
          expiresAt,
          graph: "instagram",
          account: {
            id,
            handle: username,
            name: str(me?.name) || username,
            ...(str(me?.profile_picture_url) ? { avatar: str(me?.profile_picture_url) } : {}),
          },
          at: env.now(),
          broken: false,
        },
      ];
    }

    const token = (input.secret ?? "").trim();
    if (!token) throw new SvcFailure("bad", "provide an Instagram Professional access token");
    const me = asObject(
      await callGraph(legacyGraph, "GET", "/me", { fields: "id,username,name,profile_picture_url", access_token: token }),
    );
    const id = str(me?.id);
    const username = str(me?.username) || (input.handle ?? "").replace(/^@/, "");
    if (!id || !username) throw new ProviderError(P, 502, "missing Instagram profile");
    return [
      {
        token,
        graph: "instagram",
        account: {
          id,
          handle: username,
          name: str(me?.name) || username,
          ...(str(me?.profile_picture_url) ? { avatar: str(me?.profile_picture_url) } : {}),
        },
        at: env.now(),
        broken: false,
      },
    ];
  };

  return {
    platform: "ins",
    get authKind() {
      return unifiedCreds() || legacyCreds() || fbLoginCreds() ? "oauth" : "password";
    },
    async startAuth(by, redirectUri, returnTo) {
      const u = unifiedCreds();
      if (u) {
        const state = b64url(randomBytes(18));
        const cb = callbackUri(env.publicOrigin, "ins", redirectUri);
        const params = new URLSearchParams({
          client_id: u.appId,
          redirect_uri: cb,
          config_id: u.configId,
          response_type: "code",
          override_default_response_type: "true",
          prompt: "login",
          state,
        });
        const url = `${unifiedOAuth}?${params}`;
        env.pending.put(state, { platform: "ins", by, verifier: "", redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
        return { kind: "oauth", state, url };
      }
      const fb = fbLoginCreds();
      if (fb) {
        const state = b64url(randomBytes(18));
        const cb = callbackUri(env.publicOrigin, "ins", redirectUri);
        const params = new URLSearchParams({
          client_id: fb.appId,
          redirect_uri: cb,
          response_type: "code",
          scope: "instagram_basic,instagram_content_publish,instagram_manage_comments,pages_show_list,pages_read_engagement",
          auth_type: "rerequest",
          state,
        });
        const url = `${unifiedOAuth}?${params}`;
        env.pending.put(state, { platform: "ins", by, verifier: "", redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
        return { kind: "oauth", state, url };
      }
      const l = legacyCreds();
      if (!l) {
        return { kind: "password", url: "https://developers.facebook.com/apps/" };
      }
      const state = b64url(randomBytes(18));
      const cb = callbackUri(env.publicOrigin, "ins", redirectUri);
      const params = new URLSearchParams({
        client_id: l.appId,
        redirect_uri: cb,
        response_type: "code",
        scope: "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments",
        state,
      });
      const url = `https://www.instagram.com/oauth/authorize?${params}`;
      env.pending.put(state, { platform: "ins", by, verifier: "", redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
      return { kind: "oauth", state, url };
    },
    async completeLogin(by, input) {
      const list = await completeInsLoginAll(by, input);
      const first = list[0];
      if (!first) throw new SvcFailure("refused", "no Instagram professional account was authorized");
      return first;
    },
    completeLoginAll: completeInsLoginAll,
    async publish(cred, { posts, caption }, saveCred) {
      const active = await ensureFreshInsCred(cred, saveCred);
      const host = graphOf(active);
      const media = posts.flatMap((p) => p.media ?? []).slice(0, 10);
      if (media.length === 0) {
        throw new SvcFailure("bad", "Instagram requires at least one image or video");
      }
      const mergedCaption = (caption ?? posts.map((p) => p.text).join("\n\n")).slice(0, 2200);
      const igId = encodeURIComponent(active.account.id);
      const imageUrlOf = (cid: string): string =>
        `${cleanUrl(env.publicOrigin)}/.well-known/pol-social/media/${encodeURIComponent(cid)}.jpg`;
      const hasVideo = media.some((m) => isVideoMime(m.mime));

      let containerId: string;
      if (hasVideo) {
        if (media.length > 1) {
          throw new SvcFailure("bad", "Instagram Reels supports 1 video per post without mixed attachments");
        }
        const vid = media[0];
        if (!vid) throw new SvcFailure("bad", "missing video");
        const cleanMime = vid.mime.trim().toLowerCase();
        const bytes = env.readBlob(vid.cid);
        if (!bytes) throw new SvcFailure("bad", `missing media blob ${vid.cid}`);
        if ((cleanMime !== "video/mp4" && cleanMime !== "video/quicktime") || !isIsoVideoBytes(bytes)) {
          throw new SvcFailure("bad", "Instagram Reels video must be a valid MP4 or MOV file");
        }
        if (bytes.byteLength > MAX_SOCIAL_VIDEO_BYTES) {
          throw new SvcFailure("big", "Instagram Reels video exceeds 50 MB limit");
        }
        const ext = cleanMime === "video/quicktime" ? "mov" : "mp4";
        const videoUrl = `${cleanUrl(env.publicOrigin)}/.well-known/pol-social/media/${encodeURIComponent(vid.cid)}.${ext}`;
        const created = asObject(
          await callGraph(host, "POST", `/${igId}/media`, {
            media_type: "REELS",
            video_url: videoUrl,
            ...(mergedCaption ? { caption: mergedCaption } : {}),
            access_token: active.token,
          }),
        );
        containerId = str(created?.id);
        if (!containerId) throw new ProviderError(P, 502, "missing Instagram Reels container id");
        await waitContainerReady(host, containerId, active.token, 60);
      } else if (media.length === 1) {
        const first = media[0];
        if (!first) throw new SvcFailure("bad", "missing image");
        const created = asObject(
          await callGraph(host, "POST", `/${igId}/media`, {
            image_url: imageUrlOf(first.cid),
            caption: mergedCaption,
            access_token: active.token,
          }),
        );
        containerId = str(created?.id);
        if (!containerId) throw new ProviderError(P, 502, "missing Instagram container id");
        await waitContainerReady(host, containerId, active.token);
      } else {
        const children: string[] = [];
        for (const m of media) {
          const item = asObject(
            await callGraph(host, "POST", `/${igId}/media`, {
              image_url: imageUrlOf(m.cid),
              is_carousel_item: "true",
              access_token: active.token,
            }),
          );
          const childId = str(item?.id);
          if (!childId) throw new ProviderError(P, 502, "missing carousel item id");
          await waitContainerReady(host, childId, active.token);
          children.push(childId);
        }
        const parent = asObject(
          await callGraph(host, "POST", `/${igId}/media`, {
            media_type: "CAROUSEL",
            children: children.join(","),
            caption: mergedCaption,
            access_token: active.token,
          }),
        );
        containerId = str(parent?.id);
        if (!containerId) throw new ProviderError(P, 502, "missing Instagram carousel container id");
        await waitContainerReady(host, containerId, active.token);
      }

      const published = asObject(
        await callGraph(host, "POST", `/${igId}/media_publish`, {
          creation_id: containerId,
          access_token: active.token,
        }),
      );
      const pubId = str(published?.id) || containerId;
      let permalink = `https://www.instagram.com/${active.account.handle}/`;
      try {
        const info = asObject(
          await callGraph(host, "GET", `/${encodeURIComponent(pubId)}`, { fields: "permalink", access_token: active.token }),
        );
        if (str(info?.permalink)) permalink = str(info?.permalink);
      } catch {}
      return [{ id: pubId, url: permalink }];
    },
    async remove() {
      throw new SvcFailure("refused", "Instagram API does not support deleting published media");
    },
    async replies(cred, { limit = 20 }, saveCred) {
      const active = await ensureFreshInsCred(cred, saveCred);
      const host = graphOf(active);
      const igId = encodeURIComponent(active.account.id);
      const mediaRes = asObject(
        await callGraph(host, "GET", `/${igId}/media`, {
          fields: "id,permalink,comments{id,text,username,timestamp}",
          limit: String(Math.min(10, Math.max(1, limit))),
          access_token: active.token,
        }),
      );
      const out: ReplyItemOut[] = [];
      for (const rawMedia of asArray(mediaRes?.data) ?? []) {
        const m = asObject(rawMedia);
        const mediaId = str(m?.id);
        const permalink = str(m?.permalink);
        const comments = asArray(asObject(m?.comments)?.data) ?? [];
        for (const rawComment of comments) {
          const c = asObject(rawComment);
          const cid = str(c?.id);
          if (!cid) continue;
          const username = str(c?.username);
          const parsedAt = Date.parse(str(c?.timestamp));
          out.push({
            id: cid,
            postId: mediaId,
            authorName: username || "Instagram",
            authorHandle: username ? `@${username}` : "",
            text: str(c?.text),
            at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
            ...(permalink ? { url: permalink } : {}),
          });
        }
      }
      out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
      return out.slice(0, limit);
    },
    async reply(cred, { replyToId, text }, saveCred) {
      const active = await ensureFreshInsCred(cred, saveCred);
      const host = graphOf(active);
      const j = asObject(
        await callGraph(host, "POST", `/${encodeURIComponent(replyToId)}/replies`, {
          message: text,
          access_token: active.token,
        }),
      );
      const id = str(j?.id) || replyToId;
      return { id, url: `https://www.instagram.com/${active.account.handle}/` };
    },
  };
}

export function fbAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Facebook";
  const graph = "https://graph.facebook.com/v21.0";

  const callGraph = async (method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string> | FormData) => {
    if (params instanceof FormData) {
      const res = await timedFetch(
        P,
        env.fetcher,
        `${graph}${path}`,
        { method, headers: { accept: "application/json" }, body: params },
        env.timeoutMs,
      );
      return socialJson(P, res, env.now());
    }
    const q = new URLSearchParams(params);
    const url = method === "POST" ? `${graph}${path}` : `${graph}${path}?${q}`;
    const res = await timedFetch(
      P,
      env.fetcher,
      url,
      {
        method,
        headers: { accept: "application/json", ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        ...(method === "POST" ? { body: q.toString() } : {}),
      },
      env.timeoutMs,
    );
    return socialJson(P, res, env.now());
  };

  const pageCredOf = (
    raw: Record<string, unknown> | undefined,
    fallbackToken?: string,
    fallbackHandle?: string,
  ): SocialCred | undefined => {
    const id = str(raw?.id);
    const token = str(raw?.access_token) || fallbackToken || "";
    if (!id || !token) return undefined;
    const name = str(raw?.name);
    const handle = str(raw?.username) || fallbackHandle || name || id;
    const avatar = str(asObject(asObject(raw?.picture)?.data)?.url);
    return {
      token,
      account: {
        id,
        handle,
        name: name || handle,
        ...(avatar ? { avatar } : {}),
      },
      at: env.now(),
      broken: false,
    };
  };

  const completePagesLogin = async (by: string, input: LoginInput): Promise<readonly SocialCred[]> => {
    if (input.kind === "oauth") {
      if (!env.fbAppId || !env.fbAppSecret || !input.code || !input.state) {
        throw new SvcFailure("bad", "missing Facebook OAuth code or state");
      }
      const held = env.pending.take(input.state, "fb", by);
      if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
      const shortJson = asObject(
        await callGraph("GET", "/oauth/access_token", {
          client_id: env.fbAppId,
          client_secret: env.fbAppSecret,
          redirect_uri: held.redirectUri,
          code: input.code,
        }),
      );
      const shortToken = str(shortJson?.access_token);
      if (!shortToken) throw new ProviderError(P, 502, "missing Facebook user access token");
      const longJson = asObject(
        await callGraph("GET", "/oauth/access_token", {
          grant_type: "fb_exchange_token",
          client_id: env.fbAppId,
          client_secret: env.fbAppSecret,
          fb_exchange_token: shortToken,
        }),
      );
      const userToken = str(longJson?.access_token) || shortToken;
      const pagesRes = asObject(
        await callGraph("GET", "/me/accounts", {
          fields: "id,name,username,access_token,picture{url}",
          limit: "100",
          access_token: userToken,
        }),
      );
      const pages: SocialCred[] = [];
      for (const raw of asArray(pagesRes?.data) ?? []) {
        const cred = pageCredOf(asObject(raw));
        if (cred) pages.push(cred);
      }
      if (pages.length === 0) {
        throw new SvcFailure("refused", "no Facebook Page was authorized; create or select a Facebook Page first");
      }
      return pages;
    }
    const token = (input.secret ?? "").trim();
    if (!token) throw new SvcFailure("bad", "provide a Facebook Page access token");
    const me = asObject(await callGraph("GET", "/me", { fields: "id,name,username,picture{url}", access_token: token }));
    const cred = pageCredOf(me, token, (input.handle ?? "").trim().replace(/^@/, ""));
    if (!cred) throw new ProviderError(P, 502, "missing Facebook Page profile");
    return [cred];
  };

  return {
    platform: "fb",
    get authKind() {
      return env.fbAppId && env.fbAppSecret ? "oauth" : "password";
    },
    async startAuth(by, redirectUri, returnTo) {
      if (!env.fbAppId || !env.fbAppSecret) {
        return { kind: "password", url: "https://developers.facebook.com/apps/" };
      }
      const state = b64url(randomBytes(18));
      const cb = callbackUri(env.publicOrigin, "fb", redirectUri);
      const params = new URLSearchParams({
        client_id: env.fbAppId,
        redirect_uri: cb,
        response_type: "code",
        scope: "pages_show_list,pages_read_engagement,pages_manage_posts,pages_manage_engagement",
        auth_type: "rerequest",
        state,
      });
      const url = `https://www.facebook.com/v21.0/dialog/oauth?${params}`;
      env.pending.put(state, { platform: "fb", by, verifier: "", redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
      return { kind: "oauth", state, url };
    },
    async completeLogin(by, input) {
      const pages = await completePagesLogin(by, input);
      const first = pages[0];
      if (!first) throw new SvcFailure("refused", "no Facebook Page was authorized");
      return first;
    },
    completeLoginAll: completePagesLogin,
    async publish(cred, { posts, caption }) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const message = (
        caption?.trim() ||
        posts
          .map((p) => p.text.trim())
          .filter(Boolean)
          .join("\n\n")
      ).slice(0, 60_000);
      const media = posts.flatMap((p) => p.media ?? []).slice(0, 10);
      if (!message && media.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const pageId = encodeURIComponent(cred.account.id);
      if (media.some((m) => isVideoMime(m.mime))) {
        if (media.length > 1) {
          throw new SvcFailure("bad", "Facebook Page video posts accept 1 video without extra attachments");
        }
        const vid = media[0];
        if (!vid) throw new SvcFailure("bad", "missing video");
        const bytes = env.readBlob(vid.cid);
        if (!bytes) throw new SvcFailure("bad", `missing media blob ${vid.cid}`);
        const cleanMime = vid.mime.trim().toLowerCase();
        if ((cleanMime !== "video/mp4" && cleanMime !== "video/quicktime") || !isIsoVideoBytes(bytes)) {
          throw new SvcFailure("bad", "Facebook Page video must be a valid MP4 or MOV file");
        }
        if (bytes.byteLength > MAX_SOCIAL_VIDEO_BYTES) {
          throw new SvcFailure("big", "Facebook Page video exceeds 50 MB limit");
        }
        const ext = cleanMime === "video/quicktime" ? "mov" : "mp4";
        const form = new FormData();
        form.append("access_token", cred.token);
        if (message) form.append("description", message);
        form.append("source", new Blob([Buffer.from(bytes)], { type: cleanMime }), `video.${ext}`);
        const createdVid = asObject(await callGraph("POST", `/${pageId}/videos`, form));
        const vidId = str(createdVid?.id);
        if (!vidId) throw new ProviderError(P, 502, "missing Facebook video upload id");
        let permalink = `https://www.facebook.com/${cred.account.handle || cred.account.id}/videos/${vidId}/`;
        try {
          const info = asObject(
            await callGraph("GET", `/${encodeURIComponent(vidId)}`, { fields: "permalink_url", access_token: cred.token }),
          );
          const rawUrl = str(info?.permalink_url);
          if (rawUrl) permalink = rawUrl.startsWith("/") ? `https://www.facebook.com${rawUrl}` : rawUrl;
        } catch {}
        return [{ id: vidId, url: permalink }];
      }
      const photoIds: string[] = [];
      for (let i = 0; i < media.length; i++) {
        const m = media[i];
        if (!m) continue;
        const bytes = env.readBlob(m.cid);
        if (!bytes) throw new SvcFailure("bad", `missing media blob ${m.cid}`);
        if (bytes.byteLength > MAX_SOCIAL_MEDIA_BYTES) throw new SvcFailure("big", "Facebook image exceeds 5 MB limit");
        const mime = m.mime || "image/jpeg";
        const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : mime === "image/gif" ? "gif" : "jpg";
        const form = new FormData();
        form.append("published", "false");
        form.append("temporary", "true");
        form.append("access_token", cred.token);
        form.append("source", new Blob([Buffer.from(bytes)], { type: mime }), `slide-${i}.${ext}`);
        const uploaded = asObject(await callGraph("POST", `/${pageId}/photos`, form));
        const photoId = str(uploaded?.id);
        if (!photoId) throw new ProviderError(P, 502, "missing Facebook photo upload id");
        photoIds.push(photoId);
      }
      const feedParams: Record<string, string> = { access_token: cred.token };
      if (message) feedParams.message = message;
      for (let i = 0; i < photoIds.length; i++) {
        feedParams[`attached_media[${i}]`] = JSON.stringify({ media_fbid: photoIds[i] });
      }
      const created = asObject(await callGraph("POST", `/${pageId}/feed`, feedParams));
      const pubId = str(created?.id);
      if (!pubId) throw new ProviderError(P, 502, "missing Facebook post id");
      let permalink = `https://www.facebook.com/${pubId}`;
      try {
        const info = asObject(
          await callGraph("GET", `/${encodeURIComponent(pubId)}`, { fields: "permalink_url", access_token: cred.token }),
        );
        if (str(info?.permalink_url)) permalink = str(info?.permalink_url);
      } catch {}
      return [{ id: pubId, url: permalink }];
    },
    async remove(cred, id) {
      await callGraph("DELETE", `/${encodeURIComponent(id)}`, { access_token: cred.token });
    },
    async replies(cred, { postId, limit = 20 }) {
      const fields = "id,permalink_url,comments.limit(25){id,message,created_time,permalink_url,from{id,name}}";
      const res = asObject(
        postId
          ? await callGraph("GET", `/${encodeURIComponent(postId)}`, { fields, access_token: cred.token })
          : await callGraph("GET", `/${encodeURIComponent(cred.account.id)}/posts`, {
              fields,
              limit: String(Math.min(10, Math.max(1, limit))),
              access_token: cred.token,
            }),
      );
      const rawPosts = postId ? (res ? [res] : []) : (asArray(res?.data) ?? []);
      const out: ReplyItemOut[] = [];
      for (const rawPost of rawPosts) {
        const post = asObject(rawPost);
        const pid = str(post?.id);
        const postPermalink = str(post?.permalink_url);
        const comments = asArray(asObject(post?.comments)?.data) ?? [];
        for (const rawComment of comments) {
          const c = asObject(rawComment);
          const cid = str(c?.id);
          if (!cid) continue;
          const from = asObject(c?.from);
          if (str(from?.id) === cred.account.id) continue;
          const parsedAt = Date.parse(str(c?.created_time));
          const url = str(c?.permalink_url) || postPermalink;
          out.push({
            id: cid,
            postId: pid,
            authorName: str(from?.name) || "Facebook User",
            authorHandle: "",
            text: str(c?.message),
            at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
            ...(url ? { url } : {}),
          });
        }
      }
      out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
      return out.slice(0, limit);
    },
    async reply(cred, { replyToId, text }) {
      const created = asObject(
        await callGraph("POST", `/${encodeURIComponent(replyToId)}/comments`, {
          message: text,
          access_token: cred.token,
        }),
      );
      const id = str(created?.id) || replyToId;
      let url = `https://www.facebook.com/${cred.account.id}`;
      try {
        const info = asObject(await callGraph("GET", `/${encodeURIComponent(id)}`, { fields: "permalink_url", access_token: cred.token }));
        if (str(info?.permalink_url)) url = str(info?.permalink_url);
      } catch {}
      return { id, url };
    },
  };
}

export const THREADS_TEXT_LIMIT = 500;
const THREADS_CAROUSEL_MAX = 10;

export function threadsAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Threads";
  const host = "https://graph.threads.net";
  const graph = `${host}/v1.0`;
  const pollDelay = env.pollDelayMs ?? 1_500;
  const keysOf = (): { readonly appId: string; readonly appSecret: string } | undefined => {
    const appId = env.threadsAppId?.trim();
    const appSecret = env.threadsAppSecret?.trim();
    return appId && appSecret ? { appId, appSecret } : undefined;
  };

  const call = async (method: "GET" | "POST" | "DELETE", url: string, params: Record<string, string>): Promise<unknown> => {
    const q = new URLSearchParams(params);
    const res = await timedFetch(
      P,
      env.fetcher,
      method === "POST" ? url : `${url}?${q}`,
      {
        method,
        headers: { accept: "application/json", ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded" } : {}) },
        ...(method === "POST" ? { body: q.toString() } : {}),
      },
      env.timeoutMs,
    );
    return socialJson(P, res, env.now());
  };

  const profileCred = async (token: string, expiresAt: number | undefined, fallbackHandle = ""): Promise<SocialCred> => {
    const me = asObject(await call("GET", `${graph}/me`, { fields: "id,username,name,threads_profile_picture_url", access_token: token }));
    const id = str(me?.id);
    const handle = str(me?.username) || fallbackHandle;
    if (!id || !handle) throw new ProviderError(P, 502, "missing Threads profile");
    const avatar = str(me?.threads_profile_picture_url);
    return {
      token,
      ...(expiresAt !== undefined ? { expiresAt } : {}),
      account: { id, handle, name: str(me?.name) || handle, ...(avatar ? { avatar } : {}) },
      at: env.now(),
      broken: false,
    };
  };

  const ensureFresh = async (cred: SocialCred, saveCred?: SaveCredFn): Promise<SocialCred> => {
    if (cred.expiresAt === undefined || cred.expiresAt - env.now() > 7 * 86_400_000) return cred;
    try {
      const j = asObject(await call("GET", `${host}/refresh_access_token`, { grant_type: "th_refresh_token", access_token: cred.token }));
      const token = str(j?.access_token);
      if (!token) return cred;
      const expiresSec = Number(j?.expires_in) || 5_184_000;
      const next: SocialCred = { ...cred, token, expiresAt: env.now() + expiresSec * 1000, at: env.now(), broken: false };
      saveCred?.(next);
      return next;
    } catch {
      return cred;
    }
  };

  const waitReady = async (containerId: string, token: string, maxAttempts = 12): Promise<void> => {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const info = asObject(
        await call("GET", `${graph}/${encodeURIComponent(containerId)}`, { fields: "status,error_message", access_token: token }),
      );
      const status = str(info?.status).toUpperCase();
      if (!status || status === "FINISHED" || status === "PUBLISHED") return;
      if (status === "ERROR" || status === "EXPIRED") {
        throw new SvcFailure("refused", `Threads media processing failed: ${str(info?.error_message) || status}`);
      }
      await pause(pollDelay);
    }
    throw new SvcFailure("busy", "Threads is still processing media; try again shortly");
  };

  const mediaUrlOf = (cid: string, ext: string): string =>
    `${cleanUrl(env.publicOrigin)}/.well-known/pol-social/media/${encodeURIComponent(cid)}.${ext}`;

  const imageOf = (m: SocialMediaIn): string => {
    const bytes = env.readBlob(m.cid);
    if (!bytes) throw new SvcFailure("bad", `missing media blob ${m.cid}`);
    if (bytes.byteLength > MAX_SOCIAL_MEDIA_BYTES) throw new SvcFailure("big", "Threads image exceeds 5 MB limit");
    return mediaUrlOf(m.cid, "jpg");
  };

  const itemOf = (m: SocialMediaIn): Record<string, string> => ({ media_type: "IMAGE", image_url: imageOf(m) });

  const publishOne = async (cred: SocialCred, post: SocialPostIn, replyTo: string | undefined): Promise<PublishedOut> => {
    const text = post.text.trim();
    if ([...text].length > THREADS_TEXT_LIMIT) {
      throw new SvcFailure("bad", `Threads posts are limited to ${THREADS_TEXT_LIMIT} characters`);
    }
    const media = post.media ?? [];
    if (media.length > THREADS_CAROUSEL_MAX) {
      throw new SvcFailure("bad", `Threads posts accept at most ${THREADS_CAROUSEL_MAX} images or videos`);
    }
    if (!text && media.length === 0) throw new SvcFailure("bad", "nothing to publish");
    if (media.some((m) => isVideoMime(m.mime))) throw new SvcFailure("refused", "Threads video publishing is not supported yet");
    const userPath = `${graph}/${encodeURIComponent(cred.account.id)}`;
    const base: Record<string, string> = { access_token: cred.token, ...(replyTo ? { reply_to_id: replyTo } : {}) };
    let params: Record<string, string>;
    const first = media[0];
    if (media.length > 1) {
      const children: string[] = [];
      for (const m of media) {
        const child = asObject(
          await call("POST", `${userPath}/threads`, { ...itemOf(m), is_carousel_item: "true", access_token: cred.token }),
        );
        const childId = str(child?.id);
        if (!childId) throw new ProviderError(P, 502, "missing Threads carousel item id");
        await waitReady(childId, cred.token);
        children.push(childId);
      }
      params = { ...base, media_type: "CAROUSEL", children: children.join(","), ...(text ? { text } : {}) };
    } else if (first) {
      params = { ...base, ...itemOf(first), ...(text ? { text } : {}) };
    } else {
      params = { ...base, media_type: "TEXT", text };
    }
    const created = asObject(await call("POST", `${userPath}/threads`, params));
    const containerId = str(created?.id);
    if (!containerId) throw new ProviderError(P, 502, "missing Threads container id");
    await waitReady(containerId, cred.token);
    const published = asObject(await call("POST", `${userPath}/threads_publish`, { creation_id: containerId, access_token: cred.token }));
    const id = str(published?.id);
    if (!id) throw new ProviderError(P, 502, "missing Threads post id");
    let url = `https://www.threads.net/@${cred.account.handle}`;
    try {
      const info = asObject(await call("GET", `${graph}/${encodeURIComponent(id)}`, { fields: "permalink", access_token: cred.token }));
      if (str(info?.permalink)) url = str(info?.permalink);
    } catch {}
    return { id, url };
  };

  return {
    platform: "threads",
    get authKind() {
      return keysOf() ? "oauth" : "password";
    },
    async startAuth(by, redirectUri, returnTo) {
      const keys = keysOf();
      if (!keys) return { kind: "password", url: "https://developers.facebook.com/apps/" };
      const state = b64url(randomBytes(18));
      const cb = callbackUri(env.publicOrigin, "threads", redirectUri);
      const params = new URLSearchParams({
        client_id: keys.appId,
        redirect_uri: cb,
        response_type: "code",
        scope: "threads_basic,threads_content_publish,threads_read_replies,threads_manage_replies,threads_delete",
        state,
      });
      const url = `https://threads.net/oauth/authorize?${params}`;
      env.pending.put(state, { platform: "threads", by, verifier: "", redirectUri: cb, authUrl: url, ...(returnTo ? { returnTo } : {}) });
      return { kind: "oauth", state, url };
    },
    async completeLogin(by, input) {
      if (input.kind === "oauth") {
        const keys = keysOf();
        if (!keys || !input.code || !input.state) throw new SvcFailure("bad", "missing Threads OAuth code or state");
        const held = env.pending.take(input.state, "threads", by);
        if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
        const short = asObject(
          await call("POST", `${host}/oauth/access_token`, {
            client_id: keys.appId,
            client_secret: keys.appSecret,
            grant_type: "authorization_code",
            redirect_uri: held.redirectUri,
            code: input.code,
          }),
        );
        const shortToken = str(short?.access_token);
        if (!shortToken) throw new ProviderError(P, 502, "missing Threads short-lived token");
        const long = asObject(
          await call("GET", `${host}/access_token`, {
            grant_type: "th_exchange_token",
            client_secret: keys.appSecret,
            access_token: shortToken,
          }),
        );
        const token = str(long?.access_token) || shortToken;
        const expiresSec = Number(long?.expires_in) || 5_184_000;
        return profileCred(token, env.now() + expiresSec * 1000);
      }
      const token = (input.secret ?? "").trim();
      if (!token) throw new SvcFailure("bad", "provide a Threads access token");
      return profileCred(token, undefined, (input.handle ?? "").trim().replace(/^@/, ""));
    },
    async publish(cred, { posts, replyToId }, saveCred) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const active = await ensureFresh(cred, saveCred);
      const out: PublishedOut[] = [];
      let parent = replyToId;
      await inOrder(posts, out, async (post) => {
        const sent = await publishOne(active, post, parent);
        out.push(sent);
        parent = sent.id;
      });
      return out;
    },
    async remove(cred, id, saveCred) {
      const active = await ensureFresh(cred, saveCred);
      await call("DELETE", `${graph}/${encodeURIComponent(id)}`, { access_token: active.token });
    },
    async replies(cred, { postId, limit = 20 }, saveCred) {
      const active = await ensureFresh(cred, saveCred);
      const fields = "id,text,username,timestamp,permalink";
      let posts: { readonly id: string; readonly permalink: string }[];
      if (postId) {
        posts = [{ id: postId, permalink: "" }];
      } else {
        const own = asObject(
          await call("GET", `${graph}/${encodeURIComponent(active.account.id)}/threads`, {
            fields: "id,permalink",
            limit: String(Math.min(10, Math.max(1, limit))),
            access_token: active.token,
          }),
        );
        posts = (asArray(own?.data) ?? []).flatMap((raw) => {
          const p = asObject(raw);
          const id = str(p?.id);
          return id ? [{ id, permalink: str(p?.permalink) }] : [];
        });
      }
      const out: ReplyItemOut[] = [];
      for (const post of posts) {
        const res = asObject(await call("GET", `${graph}/${encodeURIComponent(post.id)}/replies`, { fields, access_token: active.token }));
        for (const raw of asArray(res?.data) ?? []) {
          const r = asObject(raw);
          const id = str(r?.id);
          const username = str(r?.username);
          if (!id || username === active.account.handle) continue;
          const at = Date.parse(str(r?.timestamp));
          const url = str(r?.permalink) || post.permalink;
          out.push({
            id,
            postId: post.id,
            authorName: username || "Threads",
            authorHandle: username ? `@${username}` : "",
            text: str(r?.text),
            at: Number.isFinite(at) ? at : env.now(),
            ...(url ? { url } : {}),
          });
        }
      }
      out.sort((a, b) => b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
      return out.slice(0, limit);
    },
    async reply(cred, { replyToId, text }, saveCred) {
      const active = await ensureFresh(cred, saveCred);
      return publishOne(active, { text }, replyToId);
    },
  };
}
