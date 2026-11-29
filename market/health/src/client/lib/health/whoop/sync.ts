import type { ObsRow } from "../db/write.ts";
import { decode, type WhoopData } from "./decode.ts";

const AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
const SCOPE = "offline read:recovery read:sleep read:cycles read:workout read:body_measurement read:profile";
const DAY = 86_400_000;
const FIRST_DAYS = 30;
const AGAIN_DAYS = 7;
const GAP_DAYS = 90;
const EVERY_MS = 3_600_000;
const SKEW_MS = 60_000;
const TIMEOUT_MS = 30_000;
const timeout = (): { signal?: AbortSignal } =>
  typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? { signal: AbortSignal.timeout(TIMEOUT_MS) } : {};
const MAX_PAGES = 40;

const K = "whoop";

interface Saved {
  clientId: string;
  clientSecret: string;
  pending?: string;
  userId?: string;
  access?: string;
  refresh?: string;
  expires?: number;
  lastSync?: number;
  reauth?: boolean;
  connectedAt?: number;
}

export type WhoopStatus = { state: "none" } | { state: "reauth" } | { state: "connected"; lastSync: number | null };
export type WhoopCode = "state" | "denied" | "client" | "network" | "server" | "reauth" | "slow" | "none";
export type SyncResult = { ok: true; written: number } | { ok: true; skipped: true } | { ok: false; code: WhoopCode };

interface WhoopDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  net: { fetch: typeof fetch; base: string };
  importRows(userId: string, rows: ObsRow[]): Promise<{ written: number; rejected: Record<string, number> }>;
  redirect: string;
  now(): number;
  tz(): number;
}

export interface Whoop {
  status(): Promise<WhoopStatus>;
  begin(clientId: string, clientSecret: string): Promise<string>;
  complete(q: URLSearchParams): Promise<{ ok: true } | { ok: false; code: WhoopCode }>;
  sync(o?: { force?: boolean }): Promise<SyncResult>;
  disconnect(): Promise<void>;
  /** pol: this device's WHOOP connection for LAN sync: null when none; connectedAt absent for one connected before it
      was kept, or a sign-in still pending */
  connection(): Promise<{ connectedAt?: number } | null>;
}

class Stop extends Error {
  code: WhoopCode;
  constructor(code: WhoopCode) {
    super(code);
    this.code = code;
  }
}

const newState = (): string => {
  const b = crypto.getRandomValues(new Uint8Array(6));
  return btoa(String.fromCharCode(...b))
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
};

export function createWhoop(d: WhoopDeps): Whoop {
  const load = async (): Promise<Saved | null> => {
    const raw = await d.scratch.get(K);
    if (raw == null) return null;
    try {
      return (await d.box.open(raw)) as Saved;
    } catch {
      return null;
    }
  };
  const save = async (s: Saved | null) => void (await d.scratch.set(K, s ? await d.box.seal(s) : undefined));

  const token = async (form: Record<string, string>): Promise<{ access: string; refresh: string; expires: number }> => {
    let res: Response;
    try {
      res = await d.net.fetch(`${d.net.base}/h/1/whoop/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(form).toString(),
        ...timeout(),
      });
    } catch {
      throw new Stop("network");
    }
    const j = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if ((res.status === 400 || res.status === 401) && typeof j?.error === "string")
      throw new Stop(j.error === "invalid_client" ? "client" : "reauth");
    if (res.status === 429) throw new Stop("slow");
    if (!res.ok || !j || typeof j.access_token !== "string" || typeof j.refresh_token !== "string") throw new Stop("server");
    const ttl = typeof j.expires_in === "number" ? j.expires_in * 1000 : 3_600_000;
    return { access: j.access_token, refresh: j.refresh_token, expires: d.now() + ttl };
  };

  const get = async (access: string, path: string, q?: URLSearchParams): Promise<Record<string, any> | null> => {
    let res: Response;
    try {
      res = await d.net.fetch(`${d.net.base}/h/1/whoop/${path}${q ? `?${q}` : ""}`, {
        headers: { authorization: `Bearer ${access}` },
        ...timeout(),
      });
    } catch {
      throw new Stop("network");
    }
    if (res.status === 401) return null;
    if (res.status === 429) throw new Stop("slow");
    if (!res.ok) throw new Stop("server");
    const j = await res.json().catch(() => null);
    if (!j || typeof j !== "object") throw new Stop("server");
    return j as Record<string, any>;
  };

  let running: Promise<SyncResult> | null = null;
  let epoch = 0;
  let runningForced = false;

  const runSync = async (force: boolean): Promise<SyncResult> => {
    const mine = epoch;
    const keep = async (v: Saved) => {
      if (epoch !== mine) return;
      const sealed = await d.box.seal(v);
      if (epoch === mine) await d.scratch.set(K, sealed);
    };
    const s = await load();
    if (!s?.refresh || !s.userId) return { ok: false, code: "none" };
    if (s.reauth) return { ok: false, code: "reauth" };
    const now = d.now();
    if (!force && s.lastSync && now - s.lastSync < EVERY_MS) return { ok: true, skipped: true };
    const refresh = async () => {
      try {
        const t = await token({
          grant_type: "refresh_token",
          refresh_token: s.refresh as string,
          client_id: s.clientId,
          client_secret: s.clientSecret,
          scope: SCOPE,
        });
        Object.assign(s, t);
        await keep(s);
      } catch (e) {
        if (e instanceof Stop && (e.code === "reauth" || e.code === "client")) {
          s.reauth = true;
          await keep(s);
        }
        throw e;
      }
    };
    const authed = async (path: string, q?: URLSearchParams) => {
      let j = await get(s.access as string, path, q);
      if (j === null) {
        await refresh();
        j = await get(s.access as string, path, q);
        if (j === null) throw new Stop("server");
      }
      return j;
    };
    try {
      if (!s.access || (s.expires ?? 0) - now < SKEW_MS) await refresh();
      const from = s.lastSync ? Math.max(now - GAP_DAYS * DAY, Math.min(now, s.lastSync) - AGAIN_DAYS * DAY) : now - FIRST_DAYS * DAY;
      const all = async (path: string, start: number) => {
        const out: Record<string, unknown>[] = [];
        let next: string | undefined;
        for (let i = 0; i < MAX_PAGES; i++) {
          const q = new URLSearchParams({ start: new Date(start).toISOString(), end: new Date(now).toISOString(), limit: "25" });
          if (next) q.set("nextToken", next);
          const j = await authed(path, q);
          if (Array.isArray(j.records)) out.push(...j.records);
          next = typeof j.next_token === "string" && j.next_token ? j.next_token : undefined;
          if (!next) break;
        }
        return out;
      };
      const data: WhoopData = {
        cycles: await all("v2/cycle", from),
        sleeps: await all("v2/activity/sleep", from - DAY),
        recoveries: await all("v2/recovery", from),
        workouts: await all("v2/activity/workout", from),
        body: await authed("v2/user/measurement/body"),
        tz: d.tz(),
      };
      if (epoch !== mine) return { ok: false, code: "none" };
      const r = await d.importRows(s.userId, decode(data, now));
      s.lastSync = now;
      await keep(s);
      return { ok: true, written: r.written };
    } catch (e) {
      if (e instanceof Stop) return { ok: false, code: e.code === "client" ? "reauth" : e.code };
      throw e;
    }
  };

  const api: Whoop = {
    async status() {
      const s = await load();
      if (!s?.refresh || !s.userId) return { state: "none" };
      if (s.reauth) return { state: "reauth" };
      return { state: "connected", lastSync: s.lastSync ?? null };
    },

    async begin(clientId, clientSecret) {
      const prev = await load();
      const state = newState();
      await save({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim(),
        pending: state,
        ...(prev?.lastSync ? { lastSync: prev.lastSync } : {}),
        ...(prev?.userId ? { userId: prev.userId } : {}),
      });
      const q = new URLSearchParams({ response_type: "code", client_id: clientId.trim(), redirect_uri: d.redirect, scope: SCOPE, state });
      return `${AUTH_URL}?${q}`;
    },

    async complete(q) {
      const s = await load();
      if (q.get("error")) return { ok: false, code: "denied" };
      const code = q.get("code");
      if (!s?.pending || !code || q.get("state") !== s.pending) return { ok: false, code: "state" };
      try {
        const t = await token({
          grant_type: "authorization_code",
          code,
          client_id: s.clientId,
          client_secret: s.clientSecret,
          redirect_uri: d.redirect,
        });
        const p = await get(t.access, "v2/user/profile/basic");
        const uid = p?.user_id;
        if (typeof uid !== "number" && typeof uid !== "string") return { ok: false, code: "server" };
        const same = s.userId === String(uid);
        const next: Saved = {
          clientId: s.clientId,
          clientSecret: s.clientSecret,
          ...t,
          userId: String(uid),
          ...(same && s.lastSync ? { lastSync: s.lastSync } : {}),
          connectedAt: d.now(),
        };
        await save(next);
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
        running = runSync(!!o.force).finally(() => (running = null));
      }
      return running;
    },

    async disconnect() {
      epoch++;
      await save(null);
    },

    async connection() {
      const s = await load();
      if (!s) return null;
      return typeof s.connectedAt === "number" ? { connectedAt: s.connectedAt } : {};
    },
  };
  return api;
}
