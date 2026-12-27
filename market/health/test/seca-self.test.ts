import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import { createSecaSelf, needsWarning, SECA_INFO, SECA_PDF_INFO } from "../src/client/devices/seca/seca-self-flow.ts";
import { sha256Hex } from "../src/client/lib/health/packs.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";
import vector from "./fixtures/seca/sealed-pdf.json" with { type: "json" };

const SK = x25519.utils.randomSecretKey();
const PK = Buffer.from(x25519.getPublicKey(SK)).toString("base64url");
const ME = "c".repeat(64);
const T0 = Date.UTC(2026, 10, 17, 3, 0, 0);

async function sealed(payload: Record<string, unknown>, pk = x25519.getPublicKey(SK)): Promise<string> {
  const { enc, ct } = await hpkeSeal(pk, new TextEncoder().encode(JSON.stringify(payload)), { info: SECA_INFO });
  return Buffer.from([...enc, ...ct]).toString("base64url");
}

function rig(secret = SK, start = T0) {
  let now = start;
  const scratch = new Map<string, unknown>();
  const posts: { path: string; type: string; body: Record<string, unknown>; opts?: unknown }[] = [];
  const replies: Record<string, unknown>[] = [];
  const gets: Record<string, () => Record<string, unknown>> = {};
  const ingested: Record<string, unknown>[] = [];
  const db = { shut: false };
  const pdfs = new Map<string, Uint8Array>();
  const files: Record<string, () => Response> = {};
  const s = createSecaSelf({
    scratch: { get: async (k) => scratch.get(k), set: async (k, v) => void (v === undefined ? scratch.delete(k) : scratch.set(k, v)) },
    keys: {
      registeredPk: async () => PK,
      register: async () => ({ ok: true, pk: PK }),
      secret: async () => secret,
      post: async (path: string, type: string, body: Record<string, unknown>, opts?: unknown) => {
        posts.push(opts === undefined ? { path, type, body } : { path, type, body, opts });
        const r = replies.shift();
        return r ? { ok: true, body: r } : { ok: false, code: "network" };
      },
    } as never,
    net: {
      base: "https://api.example",
      fetch: async (url) => {
        const path = String(url).replace("https://api.example", "");
        const file = files[path];
        if (file) return file();
        const f = gets[path];
        if (!f) return new Response('{"err":"bad"}', { status: 400 });
        return new Response(JSON.stringify(f()), { status: 200, headers: { "content-type": "application/json" } });
      },
    },
    ingest: async (doc) => {
      if (db.shut) throw new Error("closed");
      ingested.push(doc);
      return "saved";
    },
    me: () => ME,
    now: () => now,
    pdfs: {
      read: async (device, at) => pdfs.get(`${device}|${at}`) ?? null,
      keep: async (a) => {
        if (db.shut) throw new Error("closed");
        pdfs.set(`${a.device}|${a.at}`, a.bytes);
        return true;
      },
    },
  });
  return { s, scratch, posts, replies, gets, files, pdfs, ingested, db, tick: (ms: number) => (now += ms), now: () => now };
}

describe("the one-time profile", () => {
  it("sends birth month, sex and ethnicity once and keeps the IDP on this device", async () => {
    const r = rig();
    expect(await r.s.idp()).toBeNull();
    r.replies.push({ idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX" });
    expect(await r.s.register({ birth: "1990-07", gender: "Female", ethnicity: "Asian" })).toEqual({
      ok: true,
      idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX",
    });
    expect(r.posts).toEqual([
      { path: "/h/1/seca", type: "health/seca", body: { op: "patient", birth: "1990-07", gender: "Female", ethnicity: "Asian" } },
    ]);
    expect(await r.s.idp()).toBe("H-ABCDEFGHIJKLMNOPQRSTUVWX");
  });

  it("keeps nothing when the backend fails or answers nonsense", async () => {
    const r = rig();
    expect((await r.s.register({ birth: "1990-07", gender: "Male", ethnicity: "Other" })).ok).toBe(false);
    r.replies.push({ idp: "../x" });
    expect(await r.s.register({ birth: "1990-07", gender: "Male", ethnicity: "Other" })).toEqual({ ok: false, code: "server" });
    expect(await r.s.idp()).toBeNull();
  });
});

describe("settings changed while registering (2026-11-18 review)", () => {
  it("an IDP obtained for the old details is not kept when the details change before it comes back", async () => {
    const r = rig();
    r.replies.push({ idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX" });
    const p = r.s.register({ birth: "1990-07", gender: "Female", ethnicity: "Asian" });
    await r.s.forget();
    expect(await p).toMatchObject({ ok: false });
    expect(await r.s.idp()).toBeNull();
  });
});

describe("before starting", () => {
  it("warns when someone else's measurement is still pending or the last start was under a minute ago", () => {
    expect(needsWarning({ busy: false, last: null }, T0)).toBe(false);
    expect(needsWarning({ busy: true, last: T0 - 600_000 }, T0)).toBe(true);
    expect(needsWarning({ busy: false, last: T0 - 59_000 }, T0)).toBe(true);
    expect(needsWarning({ busy: false, last: T0 - 61_000 }, T0)).toBe(false);
  });

  it("asks the backend how many are still waiting, and warns to be safe when it cannot", async () => {
    const r = rig();
    expect(await r.s.shouldWarn()).toEqual({ warn: true, queue: 0 });
    r.gets["/h/1/seca/state"] = () => ({ busy: false, queue: 0, last: T0 - 120_000 });
    expect(await r.s.shouldWarn()).toEqual({ warn: false, queue: 0 });
    r.gets["/h/1/seca/state"] = () => ({ busy: true, queue: 2, last: T0 - 120_000 });
    expect(await r.s.shouldWarn()).toEqual({ warn: true, queue: 2 });
  });
});

describe("measuring", () => {
  const T = "T".repeat(43);
  const payload = (at: number) => ({
    v: 1,
    id: "0193a1b2-0000-7000-8000-000000000001",
    device: "seca-mbca-01",
    at,
    tz: 420,
    obs: [{ code: "loinc:29463-7", v: 61.5, u: "kg" }],
    pdf: `/h/1/seca/pdf/${"P".repeat(43)}`,
    pdfUntil: at + 7 * 86_400_000,
  });

  it("starts with the saved IDP and this device's key, keeps the ticket, and on ready stores the result as this person's lab result", async () => {
    const r = rig();
    r.scratch.set("seca-idp", "H-ABCDEFGHIJKLMNOPQRSTUVWX");
    r.replies.push({ ticket: T });
    expect(await r.s.start("seca-mbca-01")).toEqual({ ok: true });
    expect(r.posts[0]).toEqual({
      path: "/h/1/seca",
      type: "health/seca",
      body: { op: "start", idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX", pk: PK, vatRange: true, sealedPdf: true },
      opts: { retryOn: ["unknown"] },
    });
    expect(r.scratch.get("seca-ticket")).toEqual({ ticket: T, device: "seca-mbca-01", at: T0 });
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "waiting" });
    expect(await r.s.poll()).toEqual({ state: "waiting" });
    const at = T0 + 30_000;
    const ct = await sealed(payload(at));
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    expect(await r.s.poll()).toEqual({ state: "ready", at, device: "seca-mbca-01" });
    expect(r.ingested).toEqual([
      {
        v: 1,
        id: "0193a1b2-0000-7000-8000-000000000001",
        uid: ME,
        src: "lab:seca-mbca-01",
        at,
        tz: 420,
        obs: [{ code: "loinc:29463-7", v: 61.5, u: "kg" }],
      },
    ]);
    expect(await r.s.poll()).toEqual({ state: "none" });
  });

  it("a result the database can't take (held in another tab) is unsaved: the ticket stays and the next poll stores it", async () => {
    const r = rig();
    r.scratch.set("seca-idp", "H-ABCDEFGHIJKLMNOPQRSTUVWX");
    r.replies.push({ ticket: T });
    await r.s.start("seca-mbca-01");
    const at = T0 + 30_000;
    const ct = await sealed(payload(at));
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    r.db.shut = true;
    expect(await r.s.poll()).toEqual({ state: "unsaved" });
    expect(await r.s.pending()).toBeTypeOf("number");
    expect(r.ingested).toEqual([]);
    r.db.shut = false;
    expect(await r.s.poll()).toEqual({ state: "ready", at, device: "seca-mbca-01" });
    expect(r.ingested).toHaveLength(1);
    expect(await r.s.pending()).toBeNull();
  });

  it("cancels with the saved ticket and forgets it, even when the backend cannot be reached", async () => {
    const r = rig();
    await r.s.cancel();
    expect(r.posts).toEqual([]);
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
    r.replies.push({});
    await r.s.cancel();
    expect(r.posts).toEqual([{ path: "/h/1/seca", type: "health/seca", body: { op: "cancel", ticket: T } }]);
    expect(r.scratch.has("seca-ticket")).toBe(false);
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
    await r.s.cancel();
    expect(r.scratch.has("seca-ticket")).toBe(false);
  });

  it("a late answer for a replaced ticket leaves the new ticket in place", async () => {
    const r = rig();
    const N = "N".repeat(43);
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
    r.gets[`/h/1/seca/result/${T}`] = () => {
      r.scratch.set("seca-ticket", { ticket: N, device: "seca-mbca-01", at: T0 });
      return { state: "replaced" };
    };
    expect(await r.s.poll()).toEqual({ state: "replaced" });
    expect(r.scratch.get("seca-ticket")).toMatchObject({ ticket: N });
  });

  it("needs the profile first", async () => {
    const r = rig();
    expect(await r.s.start("seca-mbca-01")).toEqual({ ok: false, code: "noprofile" });
    expect(r.posts).toEqual([]);
  });

  it("drops the ticket when it timed out, was replaced or failed, and when it is a week old", async () => {
    for (const state of ["timeout", "replaced", "cancelled", "failed"]) {
      const r = rig();
      r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
      r.gets[`/h/1/seca/result/${T}`] = () => ({ state });
      expect(await r.s.poll()).toEqual({ state });
      expect(r.scratch.has("seca-ticket")).toBe(false);
    }
    const r = rig();
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 - 8 * 86_400_000 });
    expect(await r.s.poll()).toEqual({ state: "none" });
    expect(r.scratch.has("seca-ticket")).toBe(false);
  });

  it("keeps the ticket on a network error, and refuses a result sealed for another key or for another device", async () => {
    const r = rig();
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
    expect(await r.s.poll()).toEqual({ state: "error" });
    expect(r.scratch.has("seca-ticket")).toBe(true);
    const other = x25519.getPublicKey(x25519.utils.randomSecretKey());
    const bad = await sealed(payload(T0), other);
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct: bad });
    expect(await r.s.poll()).toEqual({ state: "failed" });
    r.scratch.set("seca-ticket", { ticket: T, device: "seca-mbca-01", at: T0 });
    const wrong = await sealed({ ...payload(T0), device: "endopat-01" });
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct: wrong });
    expect(await r.s.poll()).toEqual({ state: "failed" });
    expect(r.ingested).toEqual([]);
  });
});

describe("the PDF report", () => {
  const T = "T".repeat(43);
  const NAME = `/h/1/seca/pdf/${"P".repeat(43)}`;
  const DEVICE = "seca-mbca-01";
  const PDF = new TextEncoder().encode("%PDF-1.7 a made-up report");
  const at = T0 + 30_000;
  const seal = async () => {
    const { enc, ct } = await hpkeSeal(x25519.getPublicKey(SK), PDF, { info: SECA_PDF_INFO });
    return new Uint8Array([...enc, ...ct]);
  };
  const measured = async (r: ReturnType<typeof rig>, extra: Record<string, unknown>) => {
    r.scratch.set("seca-ticket", { ticket: T, device: DEVICE, at: T0 });
    const ct = await sealed({ v: 1, id: "a", device: DEVICE, at, tz: 0, obs: [], pdf: NAME, pdfUntil: at + 7 * 86_400_000, ...extra });
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    expect((await r.s.poll()).state).toBe("ready");
  };
  const read = async (r: ReturnType<typeof rig>) => {
    const got = await r.s.pdfFor(DEVICE, at);
    return got.got === "file" ? await got.file.text() : got.got;
  };

  it("is saved with the result, opened with this device's key, and stays after the server has deleted it", async () => {
    const r = rig();
    const body = await seal();
    r.files[NAME] = () => new Response(body);
    await measured(r, { pdfSealed: true, pdfSha256: await sha256Hex(PDF) });
    expect(await read(r)).toBe("%PDF-1.7 a made-up report");
    r.files[NAME] = () => new Response(null, { status: 404 });
    r.tick(30 * 86_400_000);
    expect(await read(r)).toBe("%PDF-1.7 a made-up report");
    expect([...r.scratch.keys()].filter((k) => k.startsWith("seca-pdf"))).toEqual([]);
  });

  it("is saved from a server that doesn't seal it yet", async () => {
    const r = rig();
    r.files[NAME] = () => new Response(PDF);
    await measured(r, {});
    expect(await read(r)).toBe("%PDF-1.7 a made-up report");
    expect(r.pdfs.size).toBe(1);
  });

  it("is refused when it isn't the file the result names, or isn't a PDF", async () => {
    const other = rig();
    const body = await seal();
    other.files[NAME] = () => new Response(body);
    await measured(other, { pdfSealed: true, pdfSha256: "0".repeat(64) });
    expect(await read(other)).toBe("failed");
    const page = rig();
    page.files[NAME] = () => new Response("<html>");
    await measured(page, {});
    expect(await read(page)).toBe("failed");
    expect(other.pdfs.size + page.pdfs.size).toBe(0);
    let asked = 0;
    page.files[NAME] = () => {
      asked++;
      return new Response("<html>");
    };
    await page.s.savePdfs([{ device: DEVICE, start_ms: at }]);
    expect(asked).toBe(0);
    expect(await read(page)).toBe("failed");
    expect(asked).toBe(1);
  });

  it("a file the server no longer has is gone, and isn't asked for again", async () => {
    const r = rig();
    r.files[NAME] = () => new Response(null, { status: 404 });
    await measured(r, {});
    expect(await read(r)).toBe("none");
    r.files[NAME] = () => new Response(PDF);
    expect(await read(r)).toBe("none");
  });

  it("a download that failed is made up for the next time the results are read, also from a link an older version kept", async () => {
    const r = rig();
    r.files[NAME] = () => new Response(null, { status: 503 });
    await measured(r, {});
    expect(await read(r)).toBe("failed");
    r.files[NAME] = () => new Response(PDF);
    r.scratch.set(`seca-pdf:${DEVICE}|${at + 1}`, { url: `https://api.example${NAME}`, until: at + 7 * 86_400_000 });
    await r.s.savePdfs([
      { device: DEVICE, start_ms: at },
      { device: DEVICE, start_ms: at + 1 },
    ]);
    expect(r.pdfs.size).toBe(2);
  });

  it("keeps the link when the database can't take the file, and asks for nothing once the link has expired", async () => {
    const r = rig();
    r.files[NAME] = () => new Response(PDF);
    await measured(r, {});
    await read(r);
    r.pdfs.clear();
    r.scratch.set(`seca-pdf:${DEVICE}|${at}`, { url: `https://api.example${NAME}`, until: at + 7 * 86_400_000 });
    r.db.shut = true;
    expect(await read(r)).toBe("%PDF-1.7 a made-up report");
    expect(r.scratch.has(`seca-pdf:${DEVICE}|${at}`)).toBe(true);
    r.tick(8 * 86_400_000);
    expect(await read(r)).toBe("none");
  });

  it("sealed by the backend's own code opens here, and is refused with one byte changed", async () => {
    const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, "base64url"));
    const { at } = vector;
    for (const flip of [false, true]) {
      const r = rig(bytes(vector.sk), at);
      r.scratch.set("seca-ticket", { ticket: T, device: DEVICE, at });
      r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct: vector.resultCt });
      const body = bytes(vector.pdfCt);
      if (flip) body[60] = (body[60] ?? 0) ^ 1;
      r.files[vector.path] = () => new Response(body);
      expect((await r.s.poll()).state).toBe("ready");
      const got = await r.s.pdfFor(DEVICE, at);
      expect(got.got).toBe(flip ? "failed" : "file");
      if (got.got === "file") expect(Buffer.from(await got.file.arrayBuffer()).toString("base64url")).toBe(vector.pdf);
    }
  });
});
