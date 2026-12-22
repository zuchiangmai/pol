import { x25519 } from "@noble/curves/ed25519.js";
import { describe, expect, it } from "vitest";
import { createSecaSelf, needsWarning, SECA_INFO } from "../src/client/devices/seca/seca-self-flow.ts";
import { hpkeSeal } from "../src/client/lib/health/proto/hpke.ts";

const SK = x25519.utils.randomSecretKey();
const PK = Buffer.from(x25519.getPublicKey(SK)).toString("base64url");
const ME = "c".repeat(64);
const T0 = Date.UTC(2026, 10, 17, 3, 0, 0);

async function sealed(payload: Record<string, unknown>, pk = x25519.getPublicKey(SK)): Promise<string> {
  const { enc, ct } = await hpkeSeal(pk, new TextEncoder().encode(JSON.stringify(payload)), { info: SECA_INFO });
  return Buffer.from([...enc, ...ct]).toString("base64url");
}

function rig() {
  let now = T0;
  const scratch = new Map<string, unknown>();
  const posts: { path: string; type: string; body: Record<string, unknown>; opts?: unknown }[] = [];
  const replies: Record<string, unknown>[] = [];
  const gets: Record<string, () => Record<string, unknown>> = {};
  const ingested: Record<string, unknown>[] = [];
  const db = { shut: false };
  const s = createSecaSelf({
    scratch: { get: async (k) => scratch.get(k), set: async (k, v) => void (v === undefined ? scratch.delete(k) : scratch.set(k, v)) },
    box: {
      seal: async (v) => ({ sealed: JSON.stringify(v) }),
      open: async (b) => JSON.parse((b as { sealed: string }).sealed),
    },
    keys: {
      registeredPk: async () => PK,
      register: async () => ({ ok: true, pk: PK }),
      secret: async () => SK,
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
  });
  return { s, scratch, posts, replies, gets, ingested, db, tick: (ms: number) => (now += ms), now: () => now };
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
      body: { op: "start", idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX", pk: PK },
      opts: { retryOn: ["unknown"] },
    });
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "waiting" });
    expect(await r.s.poll()).toEqual({ state: "waiting" });
    const at = T0 + 30_000;
    const ct = await sealed(payload(at));
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    expect(await r.s.poll()).toEqual({ state: "ready", at });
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
    expect(await r.s.pdfFor("seca-mbca-01", at)).toBe(`https://api.example/h/1/seca/pdf/${"P".repeat(43)}`);
    expect(await r.s.poll()).toEqual({ state: "none" });
    r.tick(8 * 86_400_000);
    expect(await r.s.pdfFor("seca-mbca-01", at)).toBeNull();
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
    expect(await r.s.poll()).toEqual({ state: "ready", at });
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

  it("sends the waist with this start only, keeps it sealed on the ticket, and marks the result as sent with a waist", async () => {
    const r = rig();
    r.scratch.set("seca-idp", "H-ABCDEFGHIJKLMNOPQRSTUVWX");
    r.replies.push({ ticket: T });
    expect(await r.s.start("seca-mbca-01", 82)).toEqual({ ok: true });
    expect(r.posts[0]).toEqual({
      path: "/h/1/seca",
      type: "health/seca",
      body: { op: "start", idp: "H-ABCDEFGHIJKLMNOPQRSTUVWX", pk: PK, waist: 82 },
      opts: { retryOn: ["unknown"] },
    });
    const ticket = r.scratch.get("seca-ticket") as Record<string, unknown>;
    expect(ticket.waist).toEqual({ sealed: "82" });
    expect(await r.s.sentWaist()).toBe(82);
    const at = T0 + 30_000;
    const ct = await sealed(payload(at));
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    expect(await r.s.poll()).toEqual({ state: "ready", at });
    expect(await r.s.sentFor("seca-mbca-01", at)).toBe(true);
    expect(r.scratch.get(`seca-sent:seca-mbca-01|${at}`)).toEqual({ sent: true, until: expect.any(Number) });
    expect(await r.s.sentWaist()).toBeNull();
    r.tick(8 * 86_400_000);
    expect(await r.s.sentFor("seca-mbca-01", at)).toBeNull();
  });

  it("marks a result as sent without a waist when none was given, and knows nothing about other measurements", async () => {
    const r = rig();
    r.scratch.set("seca-idp", "H-ABCDEFGHIJKLMNOPQRSTUVWX");
    r.replies.push({ ticket: T });
    await r.s.start("seca-mbca-01");
    expect(await r.s.sentWaist()).toBeNull();
    const at = T0 + 30_000;
    const ct = await sealed(payload(at));
    r.gets[`/h/1/seca/result/${T}`] = () => ({ state: "ready", ct });
    await r.s.poll();
    expect(await r.s.sentFor("seca-mbca-01", at)).toBe(false);
    expect(await r.s.sentFor("seca-mbca-01", at + 1)).toBeNull();
  });

  it("refuses a waist that is not a whole number from 30 to 200 without asking the backend", async () => {
    const r = rig();
    r.scratch.set("seca-idp", "H-ABCDEFGHIJKLMNOPQRSTUVWX");
    for (const w of [82.5, 29, 201, Number.NaN, -80]) expect(await r.s.start("seca-mbca-01", w)).toEqual({ ok: false, code: "waist" });
    expect(r.posts).toEqual([]);
    for (const w of [30, 200]) {
      r.replies.push({ ticket: T });
      expect(await r.s.start("seca-mbca-01", w)).toEqual({ ok: true });
    }
  });
});
