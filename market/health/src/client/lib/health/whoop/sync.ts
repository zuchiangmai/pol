/* Whoop 接入（需求 5.3，协议 6）：用户自备 Whoop 开发者应用（Client ID / Secret），授权和取数都经后端的 Whoop 中转（不存、不记日志）。
     begin     把 ID、Secret 和一次性的 state 封好存草稿区，返回 Whoop 授权页的网址（整页跳过去）；
     complete  Whoop 带 code、state 跳回 /health/whoop：核对 state → 经中转换 token → 取 Whoop 用户号；
     sync      拉 cycle、睡眠、恢复、运动、身体数据 → decode → 入库。第一次拉 30 天，以后重拉 7 天（补上当时还没计分的）；
               离上次不到 1 小时就跳过（force 除外）。
   refresh token 每用一次就换新的（旧的作废）：新的先存好再用；Whoop 回 invalid_grant（或 400/401）就要用户重新授权。
   同一时刻只跑一次同步。只在库开好时调用：库有 Web Lock，只一个标签页，所以不会两个标签页同时 refresh。
   原始回应不存（2026-11-17 用户定的第一版）。不放界面文字，只返回代码。 */
import type { ObsRow } from "../db/write.ts";
import { decode, type WhoopData } from "./decode.ts";

export const AUTH_URL = "https://api.prod.whoop.com/oauth/oauth2/auth";
export const SCOPE = "offline read:recovery read:sleep read:cycles read:workout read:body_measurement read:profile";
const DAY = 86_400_000;
export const FIRST_DAYS = 30;
export const AGAIN_DAYS = 7;
/** 隔了很久才再同步：从上次同步前 7 天拉起，最多往回拉这么多天 */
export const GAP_DAYS = 90;
export const EVERY_MS = 3_600_000;
/** access token 剩不到这么久就先 refresh */
const SKEW_MS = 60_000;
/** 一次请求最多等这么久：中转或 Whoop 卡住时，同步不能一直挂着 */
const TIMEOUT_MS = 30_000;
const timeout = (): { signal?: AbortSignal } =>
  typeof AbortSignal !== "undefined" && "timeout" in AbortSignal ? { signal: AbortSignal.timeout(TIMEOUT_MS) } : {};
/** 一个集合最多翻这么多页（25 条一页）：30 天的运动也到不了 */
const MAX_PAGES = 40;

const K = "whoop";

interface Saved {
  clientId: string;
  clientSecret: string;
  /** 授权还没回来时的 state */
  pending?: string;
  userId?: string;
  access?: string;
  refresh?: string;
  /** access 到期时刻（毫秒） */
  expires?: number;
  lastSync?: number;
  /** refresh token 失效，要重新授权 */
  reauth?: boolean;
  /** pol: when this device connected (ms); a newer stop from another device disconnects it (lan-sync §8) */
  connectedAt?: number;
}

export type WhoopStatus = { state: "none" } | { state: "reauth" } | { state: "connected"; lastSync: number | null };
export type WhoopCode = "state" | "denied" | "client" | "network" | "server" | "reauth" | "slow" | "none";
export type SyncResult = { ok: true; written: number } | { ok: true; skipped: true } | { ok: false; code: WhoopCode };

export interface WhoopDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  net: { fetch: typeof fetch; base: string };
  importRows(userId: string, rows: ObsRow[]): Promise<{ written: number; rejected: Record<string, number> }>;
  /** 本站的回调地址（publicUrl("/health/whoop")），要和用户在 Whoop 开发者后台登记的一字不差 */
  redirect: string;
  now(): number;
  /** 设备当前的 UTC 偏移（分钟），身体数据归日用 */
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

export const newState = (): string => {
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
    /* 只有 Whoop 自己的 OAuth 错误（带 error，如 invalid_grant、invalid_client）才算授权失效；
       中转自己回的 {err: "bad"}（中转没开、请求太大）不算，下次照常再试 */
    if ((res.status === 400 || res.status === 401) && typeof j?.error === "string")
      throw new Stop(j.error === "invalid_client" ? "client" : "reauth");
    if (res.status === 429) throw new Stop("slow");
    if (!res.ok || !j || typeof j.access_token !== "string" || typeof j.refresh_token !== "string") throw new Stop("server");
    const ttl = typeof j.expires_in === "number" ? j.expires_in * 1000 : 3_600_000;
    return { access: j.access_token, refresh: j.refresh_token, expires: d.now() + ttl };
  };

  /** GET 一个 Whoop 路径；401 时返回 null，由调用方 refresh 后再试 */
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
  /** 断开以后，还在跑的同步不许再把授权写回去 */
  let epoch = 0;
  let runningForced = false;

  const runSync = async (force: boolean): Promise<SyncResult> => {
    const mine = epoch;
    /* 断开（epoch 变了）以后就不写；封好以后、写之前再看一次，封的那一下可能正好断开了 */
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
        /* 旧的 refresh token 已经作废：先存新的再用 */
        await keep(s);
      } catch (e) {
        if (e instanceof Stop && (e.code === "reauth" || e.code === "client")) {
          s.reauth = true;
          await keep(s);
        }
        throw e;
      }
    };
    /* 401 时 refresh 一次再试 */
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
      /* 以后重拉最近 7 天；隔了很久才同步的，从上次同步前 7 天拉起（最多 90 天），中间不留空 */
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
        /* 多拉 1 天睡眠：窗口开头的恢复找得到它那次睡眠 */
        sleeps: await all("v2/activity/sleep", from - DAY),
        recoveries: await all("v2/recovery", from),
        workouts: await all("v2/activity/workout", from),
        body: await authed("v2/user/measurement/body"),
        tz: d.tz(),
      };
      /* 拉数据的时候用户断开了：什么都不写 */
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
      /* 重新连接时留着上次同步的时刻：接着只拉 7 天 */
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
        /* 重新连接的还是同一个 WHOOP 账号才接着上次同步的时刻；换了账号从 30 天拉起 */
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
      /* 正在跑的是不 force 的（可能只是跳过）：force 的等它跑完再跑一次 */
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
