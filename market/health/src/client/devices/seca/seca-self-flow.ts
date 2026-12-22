import { hpkeOpen } from "../../lib/health/proto/hpke.ts";
import { type Failure, type Net, readReply } from "../../lib/health/proto/request.ts";
import type { KeyStore } from "../../lib/health/store/keys.ts";
import { unb64url } from "../../lib/sig.ts";
import { isWaist } from "./seca-model.ts";

export const SECA_INFO = new TextEncoder().encode("sibian-health-seca-1");

import type { Ethnicity } from "../../lib/health/profile-values.ts";

export { ETHNICITIES, type Ethnicity } from "../../lib/health/profile-values.ts";
export interface Profile {
  birth: string;
  gender: "Male" | "Female";
  ethnicity: Ethnicity;
}

const RECENT_MS = 60_000;
export const WAIT_MS = 10 * 60_000;
export const POLL_MS = 5_000;
const KEEP_MS = 7 * 86_400_000;

const K_IDP = "seca-idp";
const K_TICKET = "seca-ticket";
const K_GEN = "seca-gen";
const kPdf = (device: string, at: number) => `seca-pdf:${device}|${at}`;
const kSent = (device: string, at: number) => `seca-sent:${device}|${at}`;
const IDP = /^[A-Za-z0-9-]{8,64}$/;
const TICKET = /^[A-Za-z0-9_-]{43}$/;

interface SecaSelfDeps {
  scratch: { get(k: string): Promise<unknown>; set(k: string, v: unknown): Promise<unknown> };
  box: { seal(v: unknown): Promise<unknown>; open(b: unknown): Promise<unknown> };
  keys: Pick<KeyStore, "registeredPk" | "register" | "secret" | "post">;
  net: Pick<Net, "fetch" | "base">;
  ingest(doc: Record<string, unknown>): Promise<"saved" | "seen">;
  me(): string | Promise<string>;
  now(): number;
}

type PollState =
  | { state: "none" | "waiting" | "timeout" | "replaced" | "cancelled" | "failed" | "error" | "unsaved" }
  | { state: "ready"; at: number };

export interface SecaSelf {
  idp(): Promise<string | null>;
  forget(): Promise<void>;
  register(p: Profile): Promise<{ ok: true; idp: string } | Failure | { ok: false; code: "server" }>;
  shouldWarn(): Promise<{ warn: boolean; queue: number }>;
  start(device: string, waist?: number): Promise<{ ok: true } | Failure | { ok: false; code: "noprofile" | "server" | "waist" }>;
  cancel(): Promise<void>;
  pending(): Promise<number | null>;
  sentWaist(): Promise<number | null>;
  poll(): Promise<PollState>;
  pdfFor(device: string, at: number): Promise<string | null>;
  sentFor(device: string, at: number): Promise<boolean | null>;
}

export const needsWarning = (s: { busy: boolean; last: number | null }, now: number): boolean =>
  s.busy || (s.last !== null && now - s.last < RECENT_MS);

interface Ticket {
  ticket: string;
  device: string;
  at: number;
  waist?: unknown;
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
    await d.scratch.set(kSent(t.device, at), { sent: t.waist !== undefined, until: d.now() + KEEP_MS });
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
    async start(device, waist) {
      if (waist !== undefined && !isWaist(waist)) return { ok: false, code: "waist" };
      const idp = await this.idp();
      if (!idp) return { ok: false, code: "noprofile" };
      let pk = await d.keys.registeredPk();
      if (!pk) {
        const r = await d.keys.register();
        if (!r.ok) return r;
        pk = r.pk;
      }
      const body = waist === undefined ? { op: "start", idp, pk } : { op: "start", idp, pk, waist };
      const r = await d.keys.post<{ ticket?: unknown }>("/h/1/seca", "health/seca", body, { retryOn: ["unknown"] });
      if (!r.ok) return r;
      const ticket = r.body.ticket;
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return { ok: false, code: "server" };
      const at = d.now();
      await d.scratch.set(
        K_TICKET,
        (waist === undefined ? { ticket, device, at } : { ticket, device, at, waist: await d.box.seal(waist) }) satisfies Ticket,
      );
      return { ok: true };
    },
    async cancel() {
      const t = await ticketOf();
      if (!t) return;
      await clear();
      await d.keys.post("/h/1/seca", "health/seca", { op: "cancel", ticket: t.ticket });
    },
    pending: async () => (await ticketOf())?.at ?? null,
    async sentWaist() {
      const t = await ticketOf();
      if (t?.waist === undefined) return null;
      try {
        const v = await d.box.open(t.waist);
        return isWaist(v) ? v : null;
      } catch {
        return null;
      }
    },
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
        let at: number | null;
        try {
          at = await take(t, r.ct);
        } catch {
          return { state: "unsaved" };
        }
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
    async sentFor(device, at) {
      const v = (await d.scratch.get(kSent(device, at))) as { sent?: unknown; until?: unknown } | undefined;
      return v && typeof v.sent === "boolean" && typeof v.until === "number" && v.until > d.now() ? v.sent : null;
    },
  };
}
