import { sha256Hex } from "../../lib/health/packs.ts";
import { isPdf, MAX_PDF } from "../../lib/health/pdf.ts";
import type { Ethnicity } from "../../lib/health/profile-values.ts";
import { hpkeOpen } from "../../lib/health/proto/hpke.ts";
import { type Failure, readReply } from "../../lib/health/proto/request.ts";
import { inTime } from "../../lib/limits.ts";
import { KEEP_MS, publicKey, type StationDeps, takeSealed } from "../station-flow.ts";

export const SECA_INFO = new TextEncoder().encode("sibian-health-seca-1");

export const SECA_PDF_INFO = new TextEncoder().encode("sibian-health-seca-pdf-1");

export { ETHNICITIES, type Ethnicity } from "../../lib/health/profile-values.ts";
export interface Profile {
  birth: string;
  gender: "Male" | "Female";
  ethnicity: Ethnicity;
}

const RECENT_MS = 60_000;
export const WAIT_MS = 10 * 60_000;
export const POLL_MS = 5_000;

const K_IDP = "seca-idp";
const K_TICKET = "seca-ticket";
const K_GEN = "seca-gen";
const kPdf = (device: string, at: number) => `seca-pdf:${device}|${at}`;
const IDP = /^[A-Za-z0-9-]{8,64}$/;
const PDF = /^\/h\/1\/seca\/pdf\/[A-Za-z0-9_-]{43}$/;
const SHA = /^[0-9a-f]{64}$/;
export const PDF_KEPT_MS = 7 * 86_400_000;
const TICKET = /^[A-Za-z0-9_-]{43}$/;

type PollState =
  | { state: "none" | "waiting" | "timeout" | "replaced" | "cancelled" | "failed" | "error" | "unsaved" }
  | { state: "ready"; at: number; device: string };

export interface SecaSelf {
  idp(): Promise<string | null>;
  forget(): Promise<void>;
  register(p: Profile): Promise<{ ok: true; idp: string } | Failure | { ok: false; code: "server" }>;
  shouldWarn(): Promise<{ warn: boolean; queue: number }>;
  start(device: string): Promise<{ ok: true } | Failure | { ok: false; code: "noprofile" | "server" }>;
  cancel(): Promise<void>;
  pending(): Promise<number | null>;
  poll(): Promise<PollState>;
  pdfFor(device: string, at: number): Promise<SecaPdf>;
  savePdfs(scans: readonly { device: string; start_ms: number }[]): Promise<void>;
}

export type SecaPdf = { got: "file"; file: Blob } | { got: "none" } | { got: "failed" };

interface PdfStore {
  read(device: string, at: number): Promise<Uint8Array | null>;
  keep(a: { device: string; at: number; uid?: string | undefined; bytes: Uint8Array }): Promise<boolean>;
}

interface PdfLink {
  url: string;
  until: number;
  uid?: string;
  sha?: string;
}

export const needsWarning = (s: { busy: boolean; last: number | null }, now: number): boolean =>
  s.busy || (s.last !== null && now - s.last < RECENT_MS);

interface Ticket {
  ticket: string;
  device: string;
  at: number;
}

const asPdf = (bytes: Uint8Array): Blob => new Blob([new Uint8Array(bytes)], { type: "application/pdf" });

const linkOf = (v: unknown, now: number): PdfLink | null => {
  const l = v as Partial<Record<keyof PdfLink, unknown>> | undefined;
  if (!l || typeof l.url !== "string" || typeof l.until !== "number" || l.until <= now) return null;
  return {
    url: l.url,
    until: l.until,
    ...(typeof l.uid === "string" ? { uid: l.uid } : {}),
    ...(typeof l.sha === "string" ? { sha: l.sha } : {}),
  };
};

export function createSecaSelf(d: StationDeps & { pdfs: PdfStore }): SecaSelf {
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
  const clear = async (t: Ticket) => {
    if ((await ticketOf())?.ticket === t.ticket) await d.scratch.set(K_TICKET, undefined);
  };

  const download = async (link: PdfLink): Promise<Uint8Array | "none" | "failed" | "broken"> => {
    try {
      const res = await d.net.fetch(link.url);
      if (res.status === 404) return "none";
      if (!res.ok || Number(res.headers.get("content-length")) > MAX_PDF) return "failed";
      const raw = new Uint8Array(await inTime(res.arrayBuffer(), 60_000));
      if (!link.sha) return isPdf(raw) ? raw : "broken";
      const sk = await d.keys.secret();
      const pdf = sk && (await hpkeOpen(sk, raw.subarray(0, 32), raw.subarray(32), { info: SECA_PDF_INFO }));
      return pdf && isPdf(pdf) && (await sha256Hex(pdf)) === link.sha ? pdf : sk ? "broken" : "failed";
    } catch {
      return "failed";
    }
  };
  const broken = new Set<string>();
  const take = async (device: string, at: number): Promise<SecaPdf> => {
    const key = kPdf(device, at);
    const link = linkOf(await d.scratch.get(key), d.now());
    if (!link) return { got: "none" };
    const bytes = await download(link);
    if (bytes === "none") await d.scratch.set(key, undefined);
    if (bytes === "broken") broken.add(key);
    if (typeof bytes === "string") return { got: bytes === "none" ? "none" : "failed" };
    const kept = await d.pdfs.keep({ device, at, uid: link.uid, bytes }).catch(() => false);
    if (kept) await d.scratch.set(key, undefined);
    return { got: "file", file: asPdf(bytes) };
  };
  const taking = new Map<string, Promise<SecaPdf>>();
  const takeOnce = (device: string, at: number): Promise<SecaPdf> => {
    const key = kPdf(device, at);
    let run = taking.get(key);
    if (!run) {
      run = take(device, at).finally(() => taking.delete(key));
      taking.set(key, run);
    }
    return run;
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
    async start(device) {
      const idp = await this.idp();
      if (!idp) return { ok: false, code: "noprofile" };
      const pk = await publicKey(d.keys);
      if (!pk.ok) return pk;
      const r = await d.keys.post<{ ticket?: unknown }>(
        "/h/1/seca",
        "health/seca",
        { op: "start", idp, pk: pk.pk, vatRange: true, sealedPdf: true },
        { retryOn: ["unknown"] },
      );
      if (!r.ok) return r;
      const ticket = r.body.ticket;
      if (typeof ticket !== "string" || !TICKET.test(ticket)) return { ok: false, code: "server" };
      await d.scratch.set(K_TICKET, { ticket, device, at: d.now() } satisfies Ticket);
      return { ok: true };
    },
    async cancel() {
      const t = await ticketOf();
      if (!t) return;
      await clear(t);
      await d.keys.post("/h/1/seca", "health/seca", { op: "cancel", ticket: t.ticket });
    },
    pending: async () => (await ticketOf())?.at ?? null,
    async poll() {
      const t = await ticketOf();
      if (!t) return { state: "none" };
      if (d.now() - t.at > KEEP_MS) {
        await clear(t);
        return { state: "none" };
      }
      const r = await getJson<{ state?: unknown; ct?: unknown }>(`/h/1/seca/result/${t.ticket}`);
      if (!r || typeof r.state !== "string") return { state: "error" };
      if (r.state === "waiting") return { state: "waiting" };
      if (r.state === "ready" && typeof r.ct === "string") {
        const res = await takeSealed(d, SECA_INFO, t.device, r.ct);
        if (res.got === "later") return { state: "unsaved" };
        if (res.got === "bad") {
          await clear(t);
          return { state: "failed" };
        }
        const { id, at, rest } = res;
        const { pdf, pdfUntil, pdfSealed, pdfSha256 } = rest;
        const sha = typeof pdfSha256 === "string" && SHA.test(pdfSha256) ? pdfSha256 : null;
        if (typeof pdf === "string" && PDF.test(pdf) && typeof pdfUntil === "number" && (pdfSealed !== true || sha)) {
          const link: PdfLink = { url: `${d.net.base}${pdf}`, until: pdfUntil, uid: id, ...(pdfSealed === true && sha ? { sha } : {}) };
          await d.scratch.set(kPdf(t.device, at), link);
          void takeOnce(t.device, at).catch(() => {});
        }
        await clear(t);
        return { state: "ready", at, device: t.device };
      }
      await clear(t);
      return r.state === "timeout" || r.state === "replaced" || r.state === "cancelled" ? { state: r.state } : { state: "failed" };
    },
    async pdfFor(device, at) {
      try {
        const kept = await d.pdfs.read(device, at);
        if (kept) return { got: "file", file: asPdf(kept) };
        const taken = await takeOnce(device, at);
        const late = taken.got === "none" ? await d.pdfs.read(device, at) : null;
        return late ? { got: "file", file: asPdf(late) } : taken;
      } catch {
        return { got: "failed" };
      }
    },
    async savePdfs(scans) {
      for (const s of scans)
        if (d.now() - s.start_ms < 2 * PDF_KEPT_MS && !broken.has(kPdf(s.device, s.start_ms)))
          await takeOnce(s.device, s.start_ms).catch(() => {});
    },
  };
}
