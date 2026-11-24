// Protocol adapters for Bluesky (ATProto XRPC), Farcaster (Neynar / Hub),
// X (API v2 OAuth 2.0 PKCE), and Instagram (Instagram Graph API with public
// JPEG container pull). Each adapter speaks through `timedFetch` so tests
// supply a fake `fetch` without touching the network.

import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import type { SocialPlatform } from "@pol/contract/svc/social";
import { asArray, asObject, ProviderError, providerJson, SvcFailure, timedFetch } from "@pol/svc-kit";
import type { PendingAuthTable, SocialAccount, SocialCred, SocialPostIn } from "./store.ts";

export interface PublishedOut {
  readonly id: string;
  readonly url: string;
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

export interface AdapterEnv {
  readonly fetcher: typeof fetch;
  readonly timeoutMs: number;
  readonly publicOrigin: string;
  readonly readBlob: (cid: string) => Uint8Array | undefined;
  readonly pending: PendingAuthTable;
  readonly now: () => number;
  readonly xClientId?: string;
  readonly xClientSecret?: string;
  readonly insAppId?: string;
  readonly insAppSecret?: string;
  readonly neynarApiKey?: string;
  readonly bskyDefaultPds: string;
  readonly farcasterHub: string;
}

export interface SocialAdapter {
  readonly platform: SocialPlatform;
  readonly authKind: "oauth" | "password" | "signer";
  startAuth(by: string, redirectUri?: string, returnTo?: string): Promise<AuthStartOut>;
  completeLogin(by: string, input: LoginInput): Promise<SocialCred>;
  publish(
    cred: SocialCred,
    input: { readonly posts: readonly SocialPostIn[]; readonly channel?: string; readonly caption?: string },
  ): Promise<PublishedOut[]>;
  remove(cred: SocialCred, id: string): Promise<void>;
  replies(cred: SocialCred, query: { readonly postId?: string; readonly limit?: number }): Promise<ReplyItemOut[]>;
  reply(cred: SocialCred, input: { readonly replyToId: string; readonly postId?: string; readonly text: string }): Promise<PublishedOut>;
}

const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const cleanUrl = (u: string): string => u.replace(/\/+$/, "");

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

// ------------------------------------------------------------------ Bluesky (AT Protocol)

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
    return providerJson(P, res);
  };

  return {
    platform: "bsky",
    authKind: "password",
    async startAuth() {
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
      } catch {
        // Profile enrichment is optional when session succeeded.
      }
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
    async publish(cred, { posts }) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const pds = cred.pds ?? env.bskyDefaultPds;
      const out: PublishedOut[] = [];
      let rootRef: { uri: string; cid: string } | undefined;
      let parentRef: { uri: string; cid: string } | undefined;

      for (const post of posts) {
        const images: Record<string, unknown>[] = [];
        for (const m of (post.media ?? []).slice(0, 4)) {
          const bytes = env.readBlob(m.cid);
          if (!bytes) throw new SvcFailure("bad", `missing media blob ${m.cid}`);
          const uploaded = asObject(await xrpc(pds, "POST", "com.atproto.repo.uploadBlob", bytes, cred.token, m.mime));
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
              repo: cred.account.id,
              collection: "app.bsky.feed.post",
              record,
            },
            cred.token,
          ),
        );
        const uri = str(created?.uri);
        const cid = str(created?.cid);
        if (!uri || !cid) throw new ProviderError(P, 502, "missing post uri");
        const rkey = uri.split("/").pop() ?? cid;
        const ref = { uri, cid };
        if (!rootRef) rootRef = ref;
        parentRef = ref;
        out.push({ id: `${uri}|${cid}`, url: `https://bsky.app/profile/${cred.account.handle}/post/${rkey}` });
      }
      return out;
    },
    async remove(cred, id) {
      const pds = cred.pds ?? env.bskyDefaultPds;
      const [uri = ""] = id.split("|");
      const rkey = uri.split("/").pop() ?? id;
      await xrpc(
        pds,
        "POST",
        "com.atproto.repo.deleteRecord",
        { repo: cred.account.id, collection: "app.bsky.feed.post", rkey },
        cred.token,
      );
    },
    async replies(cred, { limit = 25 }) {
      const pds = cred.pds ?? env.bskyDefaultPds;
      const res = asObject(
        await xrpc(pds, "GET", "app.bsky.notification.listNotifications", { limit: String(Math.min(50, Math.max(1, limit))) }, cred.token),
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
    },
    async reply(cred, { replyToId, postId, text }) {
      const pds = cred.pds ?? env.bskyDefaultPds;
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
            repo: cred.account.id,
            collection: "app.bsky.feed.post",
            record: {
              $type: "app.bsky.feed.post",
              text,
              reply: { root, parent },
              createdAt: new Date(env.now()).toISOString(),
            },
          },
          cred.token,
        ),
      );
      const uri = str(created?.uri);
      const cid = str(created?.cid);
      const rkey = uri.split("/").pop() ?? "";
      return { id: `${uri}|${cid}`, url: `https://bsky.app/profile/${cred.account.handle}/post/${rkey}` };
    },
  };
}

// ------------------------------------------------------------------ Farcaster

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
    return providerJson(P, res);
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
        } catch {
          // Keep user-supplied handle/FID when lookup endpoint is unavailable.
        }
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
    async publish(cred, { posts, channel }) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const apiKey = cred.secret || env.neynarApiKey;
      if (!apiKey) throw new SvcFailure("busy", "Farcaster relay API key is not configured on this host");
      const out: PublishedOut[] = [];
      let parentHash: string | undefined;
      const cleanChannel = channel?.replace(/^\/+/, "").trim();
      for (const post of posts) {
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
      }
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

// ------------------------------------------------------------------ X (Twitter API v2)

export function xAdapter(env: AdapterEnv): SocialAdapter {
  const P = "X";
  const base = "https://api.x.com";

  const callX = async (method: "GET" | "POST" | "DELETE", path: string, token: string, body?: unknown) => {
    const headers: Record<string, string> = { accept: "application/json", authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await timedFetch(
      P,
      env.fetcher,
      `${base}${path}`,
      { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) },
      env.timeoutMs,
    );
    return providerJson(P, res);
  };

  return {
    platform: "x",
    authKind: env.xClientId ? "oauth" : "password",
    async startAuth(by, redirectUri, returnTo) {
      if (!env.xClientId) return { kind: "password", url: "https://developer.x.com/en/portal/dashboard" };
      const { state, verifier, challenge } = makePkce();
      const cb = callbackUri(env.publicOrigin, "x", redirectUri);
      env.pending.put(state, { platform: "x", by, verifier, redirectUri: cb, ...(returnTo ? { returnTo } : {}) });
      const params = new URLSearchParams({
        response_type: "code",
        client_id: env.xClientId,
        redirect_uri: cb,
        scope: "tweet.read tweet.write users.read offline.access",
        state,
        code_challenge: challenge,
        code_challenge_method: "S256",
      });
      return { kind: "oauth", state, url: `https://x.com/i/oauth2/authorize?${params}` };
    },
    async completeLogin(by, input) {
      let token = (input.secret ?? "").trim();
      let refreshToken: string | undefined;
      if (input.kind === "oauth") {
        if (!env.xClientId || !input.code || !input.state) throw new SvcFailure("bad", "missing OAuth code or state");
        const held = env.pending.take(input.state, "x", by);
        if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
        const headers: Record<string, string> = { "content-type": "application/x-www-form-urlencoded", accept: "application/json" };
        if (env.xClientSecret) {
          headers.authorization = `Basic ${Buffer.from(`${env.xClientId}:${env.xClientSecret}`).toString("base64")}`;
        }
        const form = new URLSearchParams({
          code: input.code,
          grant_type: "authorization_code",
          client_id: env.xClientId,
          redirect_uri: held.redirectUri,
          code_verifier: held.verifier,
        });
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
      }
      if (!token) throw new SvcFailure("bad", "provide an X OAuth 2.0 user token");
      const me = asObject(asObject(await callX("GET", "/2/users/me?user.fields=profile_image_url,name,username", token))?.data);
      const id = str(me?.id);
      const username = str(me?.username) || (input.handle ?? "").replace(/^@/, "");
      if (!id || !username) throw new ProviderError(P, 502, "missing user profile");
      return {
        token,
        ...(refreshToken ? { refreshToken } : {}),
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
    async publish(cred, { posts }) {
      if (posts.length === 0) throw new SvcFailure("bad", "nothing to publish");
      const out: PublishedOut[] = [];
      let replyToId: string | undefined;
      for (const post of posts) {
        const body: Record<string, unknown> = { text: post.text };
        if (replyToId) body.reply = { in_reply_to_tweet_id: replyToId };
        const j = asObject(asObject(await callX("POST", "/2/tweets", cred.token, body))?.data);
        const id = str(j?.id);
        if (!id) throw new ProviderError(P, 502, "missing tweet id");
        replyToId = id;
        out.push({ id, url: `https://x.com/${cred.account.handle}/status/${id}` });
      }
      return out;
    },
    async remove(cred, id) {
      await callX("DELETE", `/2/tweets/${encodeURIComponent(id)}`, cred.token);
    },
    async replies(cred, { limit = 20 }) {
      const q = new URLSearchParams({
        max_results: String(Math.min(100, Math.max(5, limit))),
        "tweet.fields": "created_at,conversation_id,author_id",
        expansions: "author_id",
        "user.fields": "name,username",
      });
      const j = asObject(await callX("GET", `/2/users/${encodeURIComponent(cred.account.id)}/mentions?${q}`, cred.token));
      const data = asArray(j?.data) ?? [];
      const users = new Map<string, { name: string; username: string }>();
      for (const raw of asArray(asObject(j?.includes)?.users) ?? []) {
        const u = asObject(raw);
        if (str(u?.id)) users.set(str(u?.id), { name: str(u?.name), username: str(u?.username) });
      }
      const out: ReplyItemOut[] = [];
      for (const raw of data) {
        const t = asObject(raw);
        const id = str(t?.id);
        if (!id) continue;
        const u = users.get(str(t?.author_id));
        const handle = u?.username ?? "";
        const parsedAt = Date.parse(str(t?.created_at));
        out.push({
          id,
          postId: str(t?.conversation_id) || id,
          authorName: u?.name || handle || "X",
          authorHandle: handle ? `@${handle}` : "",
          text: str(t?.text),
          at: Number.isFinite(parsedAt) ? parsedAt : env.now(),
          url: handle ? `https://x.com/${handle}/status/${id}` : `https://x.com/i/web/status/${id}`,
        });
      }
      return out;
    },
    async reply(cred, { replyToId, text }) {
      const j = asObject(
        asObject(await callX("POST", "/2/tweets", cred.token, { text, reply: { in_reply_to_tweet_id: replyToId } }))?.data,
      );
      const id = str(j?.id);
      if (!id) throw new ProviderError(P, 502, "missing reply tweet id");
      return { id, url: `https://x.com/${cred.account.handle}/status/${id}` };
    },
  };
}

// ------------------------------------------------------------------ Instagram (Graph API)

export function insAdapter(env: AdapterEnv): SocialAdapter {
  const P = "Instagram";
  const graph = "https://graph.instagram.com/v21.0";

  const callGraph = async (method: "GET" | "POST" | "DELETE", path: string, params: Record<string, string>) => {
    const q = new URLSearchParams(params);
    const url = method === "GET" ? `${graph}${path}?${q}` : `${graph}${path}`;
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
    return providerJson(P, res);
  };

  return {
    platform: "ins",
    authKind: env.insAppId && env.insAppSecret ? "oauth" : "password",
    async startAuth(by, redirectUri, returnTo) {
      if (!env.insAppId || !env.insAppSecret) {
        return { kind: "password", url: "https://developers.facebook.com/apps/" };
      }
      const state = b64url(randomBytes(18));
      const cb = callbackUri(env.publicOrigin, "ins", redirectUri);
      env.pending.put(state, { platform: "ins", by, verifier: "", redirectUri: cb, ...(returnTo ? { returnTo } : {}) });
      const params = new URLSearchParams({
        client_id: env.insAppId,
        redirect_uri: cb,
        response_type: "code",
        scope: "instagram_business_basic,instagram_business_content_publish,instagram_business_manage_comments",
        state,
      });
      return { kind: "oauth", state, url: `https://www.instagram.com/oauth/authorize?${params}` };
    },
    async completeLogin(by, input) {
      let token = (input.secret ?? "").trim();
      if (input.kind === "oauth") {
        if (!env.insAppId || !env.insAppSecret || !input.code || !input.state) {
          throw new SvcFailure("bad", "missing Instagram OAuth code or state");
        }
        const held = env.pending.take(input.state, "ins", by);
        if (!held) throw new SvcFailure("bad", "OAuth state expired; try signing in again");
        const shortForm = new URLSearchParams({
          client_id: env.insAppId,
          client_secret: env.insAppSecret,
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
            client_secret: env.insAppSecret,
            access_token: shortToken,
          })}`,
          { method: "GET", headers: { accept: "application/json" } },
          env.timeoutMs,
        );
        const longJson = asObject(await providerJson(P, longRes));
        token = str(longJson?.access_token) || shortToken;
      }
      if (!token) throw new SvcFailure("bad", "provide an Instagram Professional access token");
      const me = asObject(await callGraph("GET", "/me", { fields: "id,username,name,profile_picture_url", access_token: token }));
      const id = str(me?.id);
      const username = str(me?.username) || (input.handle ?? "").replace(/^@/, "");
      if (!id || !username) throw new ProviderError(P, 502, "missing Instagram profile");
      return {
        token,
        account: {
          id,
          handle: username,
          name: str(me?.name) || username,
          ...(str(me?.profile_picture_url) ? { avatar: str(me?.profile_picture_url) } : {}),
        },
        at: env.now(),
        broken: false,
      };
    },
    async publish(cred, { posts, caption }) {
      const media = posts.flatMap((p) => p.media ?? []).slice(0, 10);
      if (media.length === 0) {
        throw new SvcFailure("bad", "Instagram requires at least one image or rendered card");
      }
      const mergedCaption = (caption ?? posts.map((p) => p.text).join("\n\n")).slice(0, 2200);
      const igId = encodeURIComponent(cred.account.id);
      const imageUrlOf = (cid: string): string =>
        `${cleanUrl(env.publicOrigin)}/.well-known/pol-social/media/${encodeURIComponent(cid)}.jpg`;

      let containerId: string;
      if (media.length === 1) {
        const first = media[0];
        if (!first) throw new SvcFailure("bad", "missing image");
        const created = asObject(
          await callGraph("POST", `/${igId}/media`, {
            image_url: imageUrlOf(first.cid),
            caption: mergedCaption,
            access_token: cred.token,
          }),
        );
        containerId = str(created?.id);
      } else {
        const children: string[] = [];
        for (const m of media) {
          const item = asObject(
            await callGraph("POST", `/${igId}/media`, {
              image_url: imageUrlOf(m.cid),
              is_carousel_item: "true",
              access_token: cred.token,
            }),
          );
          const childId = str(item?.id);
          if (!childId) throw new ProviderError(P, 502, "missing carousel item id");
          children.push(childId);
        }
        const parent = asObject(
          await callGraph("POST", `/${igId}/media`, {
            media_type: "CAROUSEL",
            children: children.join(","),
            caption: mergedCaption,
            access_token: cred.token,
          }),
        );
        containerId = str(parent?.id);
      }
      if (!containerId) throw new ProviderError(P, 502, "missing Instagram container id");

      const published = asObject(
        await callGraph("POST", `/${igId}/media_publish`, {
          creation_id: containerId,
          access_token: cred.token,
        }),
      );
      const pubId = str(published?.id) || containerId;
      let permalink = `https://www.instagram.com/${cred.account.handle}/`;
      try {
        const info = asObject(await callGraph("GET", `/${encodeURIComponent(pubId)}`, { fields: "permalink", access_token: cred.token }));
        if (str(info?.permalink)) permalink = str(info?.permalink);
      } catch {
        // Permalink lookup is optional.
      }
      return [{ id: pubId, url: permalink }];
    },
    async remove() {
      throw new SvcFailure("refused", "Instagram API does not support deleting published media");
    },
    async replies(cred, { limit = 20 }) {
      const igId = encodeURIComponent(cred.account.id);
      const mediaRes = asObject(
        await callGraph("GET", `/${igId}/media`, {
          fields: "id,permalink,comments{id,text,username,timestamp}",
          limit: String(Math.min(10, Math.max(1, limit))),
          access_token: cred.token,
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
      return out.slice(0, limit);
    },
    async reply(cred, { replyToId, text }) {
      const j = asObject(
        await callGraph("POST", `/${encodeURIComponent(replyToId)}/replies`, {
          message: text,
          access_token: cred.token,
        }),
      );
      const id = str(j?.id);
      if (!id) throw new ProviderError(P, 502, "missing Instagram reply id");
      return { id, url: `https://www.instagram.com/${cred.account.handle}/` };
    },
  };
}
