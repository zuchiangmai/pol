/* seca mBCA Pro 自助檢測（`/health/s/<設備>`）的邏輯，不碰界面文字，只返回代碼：
   1. 第一次：出生年月、性別、種族 → 簽 health/seca {op:"patient"} → 後端經 seca-554 建匿名 patient，回 IDP，存草稿區，以後不再問；
   2. 開始前：GET /h/1/seca/state，別人的測量還沒完成或上一次開始不到 1 分鐘，要用戶先確認設備上沒人（並說前面還有幾人在等）；
   3. 開始：簽 {op:"start", idp, pk} → 票（存草稿區，頁面關了下次打開還能取，7 天內有效）。幾個人在後端排隊，各拿各的；
      不量了就簽 {op:"cancel", ticket}，免得自己的時間段佔著後面的人的測量；
   4. 輪詢 GET /h/1/seca/result/<票>：ready 時用本機私鑰解開，按這個人的檢測室結果入庫，PDF 鏈接連同到期時刻記在草稿區。
   結果不帶檢測室簽名（用戶 2026-11-17 定的：App 信任自己的後端），所以只認這台設備的、封給這把鑰匙的。 */

import { hpkeOpen } from "./lib/health/proto/hpke.ts";
import { type Failure, type Net, readReply } from "./lib/health/proto/request.ts";
import type { KeyStore } from "./lib/health/store/keys.ts";
import { unb64url } from "./lib/sig.ts";

export const SECA_INFO = new TextEncoder().encode("sibian-health-seca-1");
/** secacloud 接受的寫法（seca-554 README，2026-11-17 更正）；界面上的叫法在 seca-self.tsx */
export const ETHNICITIES = ["Asian", "Caucasian", "AfroAmerican", "Hispanic", "Japanese", "Other"] as const;
export type Ethnicity = (typeof ETHNICITIES)[number];
export interface Profile {
  /** YYYY-MM */
  birth: string;
  gender: "Male" | "Female";
  ethnicity: Ethnicity;
}

/** 上一次開始不到這麼久，就提醒先看看設備上有沒有人 */
export const RECENT_MS = 60_000;
/** 點了開始以後輪詢多久 */
export const WAIT_MS = 10 * 60_000;
export const POLL_MS = 5_000;
/** 票和 PDF 在後端留 7 天 */
const KEEP_MS = 7 * 86_400_000;

const K_IDP = "seca-idp";
const K_TICKET = "seca-ticket";
/** 资料的版本：个人设置一改就加一。登记回来时版本变了，拿到的 IDP 是按旧资料建的，不要（审核 2026-11-18） */
const K_GEN = "seca-gen";
const kPdf = (device: string, at: number) => `seca-pdf:${device}|${at}`;
const IDP = /^[A-Za-z0-9-]{8,64}$/;
const TICKET = /^[A-Za-z0-9_-]{43}$/;

export interface SecaSelfDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  /** The person's account id, the uid a result names */
  me(): string | Promise<string>;
  now(): number;
}

export type PollState =
  | { state: "none" | "waiting" | "timeout" | "replaced" | "cancelled" | "failed" | "error" }
  | { state: "ready"; at: number };

export interface SecaSelf {
  /** 存在本機的 IDP；沒填過資料是 null */
  idp(): Promise<string | null>;
  /** 个人设置改了：丢掉存着的 IDP，下次检测前按新资料重新登记 */
  forget(): Promise<void>;
  register(p: Profile): Promise<{ ok: true; idp: string } | Failure | { ok: false; code: "server" }>;
  /** 要不要先提醒「確認設備上沒人在量」，還有幾個人在等；問不到後端時為了安全也提醒 */
  shouldWarn(): Promise<{ warn: boolean; queue: number }>;
  start(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "noprofile" | "server" }>;
  /** 取消這次等待：告訴後端（失敗也不管），本機的票一律清掉 */
  cancel(): Promise<void>;
  /** 有沒有還沒取到結果的票 */
  pending(): Promise<boolean>;
  /** 用存著的票問一次結果 */
  poll(): Promise<PollState>;
  /** 這次測量的 PDF 地址（沒過期才給） */
  pdfFor(device: string, at: number): Promise<string | null>;
}

export const needsWarning = (s: { busy: boolean; last: number | null }, now: number): boolean =>
  s.busy || (s.last !== null && now - s.last < RECENT_MS);

interface Ticket {
  ticket: string;
  device: string;
  at: number;
}

export function createSecaSelf(d: SecaSelfDeps): SecaSelf {
  const getJson = async <T>(path: string): Promise<T | null> => {
    try {
      const r = await readReply<T>(await d.net.fetch(`${d.net.base}${path}`));
      return r.ok ? r.body : null;
    } catch {
      return null;
    }
  };
  const ticketOf = async (): Promise<Ticket | null> => {
    const t = (await d.scratch.get(K_TICKET)) as Ticket | undefined;
    return t && typeof t.ticket === "string" && TICKET.test(t.ticket) && typeof t.device === "string" && typeof t.at === "number"
      ? t
      : null;
  };
  const clear = () => d.scratch.set(K_TICKET, undefined);

  /** 解開、核對、入庫；不對的返回 false */
  const take = async (t: Ticket, ct: string): Promise<number | null> => {
    const sk = await d.keys.secret();
    if (!sk) return null;
    let p: Record<string, unknown>;
    try {
      const bytes = unb64url(ct);
      const plain = await hpkeOpen(sk, bytes.subarray(0, 32), bytes.subarray(32), { info: SECA_INFO });
      if (!plain) return null;
      p = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    } catch {
      return null;
    }
    const { id, at, tz, obs, pdf, pdfUntil } = p;
    if (
      p.v !== 1 ||
      p.device !== t.device ||
      typeof id !== "string" ||
      typeof at !== "number" ||
      typeof tz !== "number" ||
      !Array.isArray(obs)
    )
      return null;
    await d.ingest({ v: 1, id, uid: await d.me(), src: `lab:${t.device}`, at, tz, obs });
    if (typeof pdf === "string" && /^\/h\/1\/seca\/pdf\/[A-Za-z0-9_-]{43}$/.test(pdf) && typeof pdfUntil === "number")
      await d.scratch.set(kPdf(t.device, at), { url: `${d.net.base}${pdf}`, until: pdfUntil });
    return at;
  };

  return {
    async forget() {
      const g = Number(await d.scratch.get(K_GEN)) || 0;
      await d.scratch.set(K_GEN, g + 1);
      await d.scratch.set(K_IDP, undefined);
    },
    async idp() {
      const v = await d.scratch.get(K_IDP);
      return typeof v === "string" && IDP.test(v) ? v : null;
    },
    async register(p) {
      const gen = Number(await d.scratch.get(K_GEN)) || 0;
      const r = await d.keys.post<{ idp?: unknown }>("/h/1/seca", "health/seca", { op: "patient", ...p });
      if (!r.ok) return r;
      const idp = r.body.idp;
      if (typeof idp !== "string" || !IDP.test(idp)) return { ok: false, code: "server" };
      /* 登记的时候资料改了（别的分页里改了个人设置）：这个 IDP 是按旧资料建的 */
      if ((Number(await d.scratch.get(K_GEN)) || 0) !== gen) return { ok: false, code: "server" };
      await d.scratch.set(K_IDP, idp);
      return { ok: true, idp };
    },
    async shouldWarn() {
      const s = await getJson<{ busy?: unknown; queue?: unknown; last?: unknown }>("/h/1/seca/state");
      if (!s || typeof s.busy !== "boolean") return { warn: true, queue: 0 };
      const queue = typeof s.queue === "number" && Number.isSafeInteger(s.queue) && s.queue > 0 ? s.queue : 0;
      return { warn: needsWarning({ busy: s.busy, last: typeof s.last === "number" ? s.last : null }, d.now()), queue };
    },
    async start(device) {
      const idp = await this.idp();
      if (!idp) return { ok: false, code: "noprofile" };
      let pk = await d.keys.registeredPk();
      if (!pk) {
        const r = await d.keys.register();
        if (!r.ok) return r;
        pk = r.pk;
      }
      const r = await d.keys.post<{ ticket?: unknown }>("/h/1/seca", "health/seca", { op: "start", idp, pk }, { retryOn: ["unknown"] });
      if (!r.ok) return r;
      const ticket = r.body.ticket;
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return { ok: false, code: "server" };
      await d.scratch.set(K_TICKET, { ticket, device, at: d.now() } satisfies Ticket);
      return { ok: true };
    },
    async cancel() {
      const t = await ticketOf();
      if (!t) return;
      await clear();
      await d.keys.post("/h/1/seca", "health/seca", { op: "cancel", ticket: t.ticket });
    },
    pending: async () => (await ticketOf()) !== null,
    async poll() {
      const t = await ticketOf();
      if (!t) return { state: "none" };
      if (d.now() - t.at > KEEP_MS) {
        await clear();
        return { state: "none" };
      }
      const r = await getJson<{ state?: unknown; ct?: unknown }>(`/h/1/seca/result/${t.ticket}`);
      if (!r || typeof r.state !== "string") return { state: "error" };
      if (r.state === "waiting") return { state: "waiting" };
      if (r.state === "ready" && typeof r.ct === "string") {
        const at = await take(t, r.ct);
        await clear();
        return at === null ? { state: "failed" } : { state: "ready", at };
      }
      await clear();
      return r.state === "timeout" || r.state === "replaced" || r.state === "cancelled" ? { state: r.state } : { state: "failed" };
    },
    async pdfFor(device, at) {
      const v = (await d.scratch.get(kPdf(device, at))) as { url?: unknown; until?: unknown } | undefined;
      return v && typeof v.url === "string" && typeof v.until === "number" && v.until > d.now() ? v.url : null;
    },
  };
}
