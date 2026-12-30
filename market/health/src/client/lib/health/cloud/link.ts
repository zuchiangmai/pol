import { b64url } from "../../sig.ts";
import type { ObsRow } from "../db/write.ts";
import { DAY_MS } from "../time.ts";

const EVERY_MS = 3_600_000;
const SKEW_MS = 60_000;
const TIMEOUT_MS = 30_000;
const LOCK_WAIT_MS = 5 * 60_000;
const timeout = (): { signal?: AbortSignal } =>
  typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? { signal: AbortSignal.timeout(TIMEOUT_MS) } : {};

export type LinkStatus =
  | { state: "none" | "reauth"; clientId?: string; name?: string; lastSync?: number }
  | { state: "connected" | "held"; lastSync: number | null; name?: string };
export type LinkCode = "held" | "state" | "denied" | "client" | "network" | "server" | "reauth" | "slow" | "forbidden" | "none";
export type LinkSync = { ok: true; written: number } | { ok: true; skipped: true } | { ok: false; code: LinkCode };

interface LinkRequest {
  url: string;
  init: RequestInit;
}

export interface Provider<R = ObsRow[]> {
  key: string;
  authUrl: string;
  scope: string;
  pkce?: boolean;
  open?: boolean;
  revoke?: string;
  revokeWith?(token: string, clientId: string, all: boolean): LinkRequest;
  issuer?: string;
  everyMs?: number;
  keepsOld?: boolean;
  firstDays: number;
  againDays: number;
  gapDays: number;
  token(base: string, form: Record<string, string>): LinkRequest;
  readToken(j: Record<string, unknown>): { access: string; refresh?: string; ttl?: number; user?: string; name?: string } | null;
  tokenFail?(j: Record<string, unknown>): LinkCode | null;
  unwrap?(j: Record<string, unknown>): Record<string, unknown> | "auth" | "slow" | "server";
  api(base: string, access: string, path: string, q?: URLSearchParams, body?: unknown): LinkRequest;
  enroll?(post: (path: string, body: unknown) => Promise<number>): Promise<LinkCode | null>;
  user?(get: Get): Promise<string | null>;
  pull(get: Get, span: { from: number; now: number; tz: number }, maybe: Maybe): Promise<R | null>;
}

export type Get = (path: string, q?: URLSearchParams) => Promise<Record<string, unknown>>;
export type Maybe = (path: string, q?: URLSearchParams) => Promise<Record<string, unknown> | null>;

interface Saved {
  clientId: string;
  clientSecret: string;
  pending?: string;
  verifier?: string;
  userId?: string;
  access?: string;
  refresh?: string;
  expires?: number;
  lastSync?: number;
  reauth?: boolean;
  connectedAt?: number;
  name?: string;
  vetted?: string;
  held?: boolean;
}

interface LinkDeps<R> {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  net: { fetch: typeof fetch; base: string };
  importRows(userId: string, rows: R): Promise<{ written: number }>;
  others?(userId: string): Promise<boolean>;
  redirect: string;
  now(): number;
  tz(): number;
  lock?<T>(name: string, fn: () => Promise<T>, waitMs?: number): Promise<T>;
}

export interface Link {
  status(): Promise<LinkStatus>;
  begin(clientId: string, clientSecret: string): Promise<string>;
  complete(q: URLSearchParams): Promise<{ ok: true } | { ok: false; code: LinkCode }>;
  sync(o?: { force?: boolean }): Promise<LinkSync>;
  disconnect(o?: { all?: boolean; after?: () => Promise<void> }): Promise<void>;
  accept(): Promise<void>;
  connection(): Promise<{ connectedAt?: number } | null>;
}

const live = (s: Saved): boolean => !!s.userId && !!(s.refresh || s.access);

export class Stop extends Error {
  code: LinkCode;
  constructor(code: LinkCode) {
    super(code);
    this.code = code;
  }
}

const random = (n: number): string => b64url(crypto.getRandomValues(new Uint8Array(n)));
const challenge = async (verifier: string): Promise<string> =>
  b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));

export function createLink<R = ObsRow[]>(p: Provider<R>, d: LinkDeps<R>): Link {
  const load = async (): Promise<Saved | null> => {
    const raw = await d.scratch.get(p.key);
    if (raw == null) return null;
    try {
      return (await d.box.open(raw)) as Saved;
    } catch {
      return null;
    }
  };
  const save = async (s: Saved | null) => void (await d.scratch.set(p.key, s ? await d.box.seal(s) : undefined));

  const send = async (r: LinkRequest): Promise<Response> => {
    let res: Response;
    try {
      res = await d.net.fetch(r.url, { ...r.init, ...timeout() });
    } catch {
      throw new Stop("network");
    }
    if (res.headers.get("x-zu-relay") === "1") throw new Stop(res.status === 429 ? "slow" : "server");
    return res;
  };

  const token = async (
    form: Record<string, string>,
  ): Promise<{ access: string; refresh?: string; expires?: number; user?: string; name?: string }> => {
    const res = await send(p.token(d.net.base, form));
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if ((res.status === 400 || res.status === 401) && typeof j?.error === "string")
      throw new Stop(j.error === "invalid_client" ? "client" : "reauth");
    if (res.status === 429) throw new Stop("slow");
    const failed = res.ok && j && p.tokenFail ? p.tokenFail(j) : null;
    if (failed) throw new Stop(failed);
    const t = res.ok && j ? p.readToken(j) : null;
    if (!t) throw new Stop("server");
    return {
      access: t.access,
      ...(t.refresh ? { refresh: t.refresh } : {}),
      ...(t.ttl !== undefined ? { expires: d.now() + t.ttl } : {}),
      ...(t.user ? { user: t.user } : {}),
      ...(t.name ? { name: t.name } : {}),
    };
  };

  const get = async (access: string, path: string, q?: URLSearchParams): Promise<Record<string, unknown> | null> => {
    const res = await send(p.api(d.net.base, access, path, q));
    if (res.status === 401) return null;
    if (res.status === 204) return {};
    if (res.status === 403) throw new Stop("forbidden");
    if (res.status === 429) throw new Stop("slow");
    if (!res.ok) throw new Stop("server");
    const j = await res.json().catch(() => null);
    if (!j || typeof j !== "object") throw new Stop("server");
    if (!p.unwrap) return j as Record<string, unknown>;
    const body = p.unwrap(j as Record<string, unknown>);
    if (body === "auth") return null;
    if (typeof body === "string") throw new Stop(body);
    return body;
  };

  let running: Promise<LinkSync> | null = null;
  let epoch = 0;
  let runningForced = false;

  const runSync = async (force: boolean): Promise<LinkSync> => {
    const mine = epoch;
    const s = await load();
    if (!s || !live(s) || !s.userId) return { ok: false, code: "none" };
    const { userId, connectedAt } = s;
    const still = async (): Promise<boolean> => {
      const cur = await load();
      return epoch === mine && !!cur && live(cur) && cur.userId === userId && cur.connectedAt === connectedAt;
    };
    const keep = async (v: Saved) => {
      const sealed = await d.box.seal(v);
      if (await still()) await d.scratch.set(p.key, sealed);
    };
    if (s.reauth) return { ok: false, code: "reauth" };
    if (d.others && s.vetted !== userId) {
      const held = await d.others(userId);
      const { held: _, ...rest } = s;
      await keep(held ? { ...rest, held } : { ...rest, vetted: userId });
      if (held) return { ok: false, code: "held" };
      s.vetted = userId;
      delete s.held;
    }
    const now = d.now();
    if (!force && s.lastSync && now - s.lastSync < (p.everyMs ?? EVERY_MS)) return { ok: true, skipped: true };
    const refresh = async () => {
      if (!s.refresh) {
        const now2 = await load();
        if (now2?.access && now2.access !== s.access && !now2.reauth) {
          Object.assign(s, { access: now2.access, expires: now2.expires });
          fresh = true;
          return;
        }
        s.reauth = true;
        await keep(s);
        throw new Stop("reauth");
      }
      try {
        const t = await token({
          grant_type: "refresh_token",
          refresh_token: s.refresh as string,
          client_id: s.clientId,
          ...(p.open ? (s.verifier ? { code_verifier: s.verifier } : {}) : { client_secret: s.clientSecret }),
        });
        Object.assign(s, { access: t.access, refresh: t.refresh ?? s.refresh, expires: t.expires });
        await keep(s);
        fresh = true;
      } catch (e) {
        if (e instanceof Stop && (e.code === "reauth" || e.code === "client")) {
          const now2 = await load();
          if (now2?.refresh && now2.refresh !== s.refresh && !now2.reauth) {
            Object.assign(s, { access: now2.access, refresh: now2.refresh, expires: now2.expires });
            fresh = true;
            return;
          }
          s.reauth = true;
          await keep(s);
        }
        throw e;
      }
    };
    let fresh = false;
    const tryGet = async (path: string, q?: URLSearchParams): Promise<Record<string, unknown> | null> => {
      const j = await get(s.access as string, path, q);
      if (j !== null || fresh) return j;
      await refresh();
      return get(s.access as string, path, q);
    };
    const authed: Get = async (path, q) => {
      const j = await tryGet(path, q);
      if (j === null) throw new Stop("server");
      return j;
    };
    const maybe: Maybe = async (path, q) => {
      try {
        return await tryGet(path, q);
      } catch (e) {
        if (e instanceof Stop && e.code === "forbidden") return null;
        throw e;
      }
    };
    try {
      if (!s.access || (s.expires !== undefined && s.expires - now < SKEW_MS)) await refresh();
      const from = s.lastSync
        ? Math.max(now - p.gapDays * DAY_MS, Math.min(now, s.lastSync) - p.againDays * DAY_MS)
        : now - p.firstDays * DAY_MS;
      const rows = await p.pull(authed, { from, now, tz: d.tz() }, maybe);
      if (rows === null) throw new Stop("server");
      if (!(await still())) return { ok: false, code: "none" };
      const r = await d.importRows(userId, rows);
      s.lastSync = now;
      await keep(s);
      return { ok: true, written: r.written };
    } catch (e) {
      if (e instanceof Stop) return { ok: false, code: e.code === "client" ? "reauth" : e.code };
      throw e;
    }
  };

  const drop = async (s: Saved): Promise<void> => {
    if (s.reauth) return;
    if (p.revokeWith) {
      const held = s.refresh ?? s.access;
      if (!held) return;
      const r = p.revokeWith(held, s.clientId, false);
      await d.net.fetch(r.url, { ...r.init, ...timeout() }).catch(() => null);
      return;
    }
    if (!p.revoke || !s.access) return;
    const r = p.api(d.net.base, s.access, p.revoke);
    await d.net.fetch(r.url, { ...r.init, method: "DELETE", ...timeout() }).catch(() => null);
  };

  const alone = <T>(fn: () => Promise<T>): Promise<T> => (d.lock ? d.lock(`health:oauth:${p.key}`, fn, LOCK_WAIT_MS) : fn());

  const dropAll = async (s: Saved): Promise<void> => {
    if (!p.revokeWith || !s.refresh) throw new Stop("reauth");
    try {
      const t = await token({ grant_type: "refresh_token", refresh_token: s.refresh, client_id: s.clientId });
      Object.assign(s, { access: t.access, refresh: t.refresh ?? s.refresh, expires: t.expires });
      await save(s);
    } catch (e) {
      if (e instanceof Stop && e.code === "reauth") await save({ ...s, reauth: true });
      throw e;
    }
    const r = p.revokeWith(s.refresh, s.clientId, true);
    const res = await send(r);
    if (!res.ok) throw new Stop(res.status === 429 ? "slow" : "server");
  };

  const api: Link = {
    async status() {
      const s = await load();
      if (!s) return { state: "none" };
      const name = s.name ? { name: s.name } : {};
      if (!live(s) || s.reauth)
        return { state: live(s) ? "reauth" : "none", clientId: s.clientId, ...name, ...(s.lastSync ? { lastSync: s.lastSync } : {}) };
      return { state: s.held ? "held" : "connected", lastSync: s.lastSync ?? null, ...name };
    },

    async begin(id, secret) {
      const prev = await load();
      const clientId = id.trim();
      const clientSecret = secret.trim() || (prev?.clientId === clientId ? prev.clientSecret : "");
      if (prev && !p.keepsOld) await drop(prev);
      const state = random(9);
      const verifier = p.pkce ? random(48) : undefined;
      await save({
        ...(p.keepsOld ? prev : {}),
        clientId,
        clientSecret,
        pending: state,
        ...(verifier ? { verifier } : {}),
        ...(prev?.lastSync ? { lastSync: prev.lastSync } : {}),
        ...(prev?.userId ? { userId: prev.userId } : {}),
      });
      const q = new URLSearchParams({ response_type: "code", client_id: clientId, redirect_uri: d.redirect, scope: p.scope, state });
      if (verifier) {
        q.set("code_challenge", await challenge(verifier));
        q.set("code_challenge_method", "S256");
      }
      return `${p.authUrl}?${q}`;
    },

    async complete(q) {
      const s = await load();
      if (q.get("error")) return { ok: false, code: "denied" };
      const code = q.get("code");
      if (!s?.pending || !code || q.get("state") !== s.pending || (p.issuer && q.get("iss") !== p.issuer))
        return { ok: false, code: "state" };
      try {
        const t = await token({
          grant_type: "authorization_code",
          code,
          client_id: s.clientId,
          ...(p.open ? {} : { client_secret: s.clientSecret }),
          redirect_uri: d.redirect,
          ...(s.verifier ? { code_verifier: s.verifier } : {}),
        });
        const uid =
          t.user ??
          (await p.user?.(async (path, q2) => {
            const j = await get(t.access, path, q2);
            if (j === null) throw new Stop("server");
            return j;
          }));
        if (!uid || !/^[0-9A-Za-z-]{1,64}$/.test(uid)) return { ok: false, code: "server" };
        const refused = await p.enroll?.(async (path, body) => (await send(p.api(d.net.base, t.access, path, undefined, body))).status);
        if (refused) return { ok: false, code: refused };
        const same = s.userId === uid;
        await save({
          clientId: s.clientId,
          clientSecret: s.clientSecret,
          ...(p.open && s.verifier ? { verifier: s.verifier } : {}),
          access: t.access,
          ...(t.refresh ? { refresh: t.refresh } : {}),
          ...(t.expires !== undefined ? { expires: t.expires } : {}),
          userId: uid,
          ...(same && s.lastSync ? { lastSync: s.lastSync } : {}),
          connectedAt: d.now(),
          ...(t.name ? { name: t.name } : {}),
          ...(same && s.vetted === uid ? { vetted: uid } : {}),
        });
        return { ok: true };
      } catch (e) {
        if (e instanceof Stop) return { ok: false, code: e.code === "reauth" ? "state" : e.code };
        throw e;
      }
    },

    sync(o = {}) {
      if (running && o.force && !runningForced) return running.catch(() => null).then(() => api.sync(o));
      if (!running) {
        runningForced = !!o.force;
        const f = !!o.force;
        running = alone(() => runSync(f)).finally(() => (running = null));
      }
      return running;
    },

    async disconnect(o = {}) {
      epoch++;
      if (o.all || o.after) {
        await running?.catch(() => null);
        return alone(async () => {
          const s = await load();
          if (s && live(s) && !s.reauth) await (o.all ? dropAll(s) : drop(s));
          await save(null);
          await o.after?.();
        });
      }
      const s = await load();
      await save(null);
      if (s) await drop(s);
    },

    async accept() {
      const s = await load();
      if (!s?.held || !s.userId) return;
      const { held: _, ...rest } = s;
      await save({ ...rest, vetted: s.userId });
    },

    async connection() {
      const s = await load();
      if (!s || !live(s)) return null;
      return typeof s.connectedAt === "number" ? { connectedAt: s.connectedAt } : {};
    },
  };
  return api;
}
