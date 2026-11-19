// Results from the desk, as pol's desk sends them (market/health-desk): a
// health/result record to the person, its body the sealed bytes; inside,
// V0.2's result with `sig: {by}`. The inbox opens each with the person's key,
// takes it only when it is for this person and the staff inside signed the
// record, keeps it and notes it as taken. And every call V0.2 made to its lab
// backend is refused by net.ts. All values are invented.

import { x25519 } from "@noble/curves/ed25519.js";
import type { HealthResult } from "@pol/app-kit/views/health";
import { describe, expect, it } from "vitest";
import { hpkeSeal } from "../../../src/views/health/lib/health/proto/hpke.ts";
import { labGet, labPost, modelBase, NoService, net, whoop } from "../../../src/views/health/lib/net.ts";
import { uidOf } from "../../../src/views/health/pol-keys.ts";
import { recordInbox, resultDoc } from "../../../src/views/health/record-inbox.ts";

const ME = "did:zu:test-person";
const DESK = "did:zu:test-desk";
const INFO = new TextEncoder().encode("sibian-health-1");
const b64url = (b: Uint8Array) => Buffer.from(b).toString("base64url");

const sk = new Uint8Array(32).fill(3);
const pk = x25519.getPublicKey(sk);

async function result(over: Record<string, unknown> = {}, by = DESK) {
  const doc = {
    v: 1,
    id: "0190a0a0-0000-7000-8000-000000000001",
    uid: await uidOf(ME),
    src: "staff:desk-1",
    at: Date.UTC(2026, 10, 18, 4),
    tz: 480,
    obs: [{ code: "loinc:29463-7", v: 111, u: "kg" }],
    sig: { by },
    ...over,
  };
  const { enc, ct } = await hpkeSeal(pk, new TextEncoder().encode(JSON.stringify(doc)), { info: INFO });
  return { doc, ct: b64url(new Uint8Array([...enc, ...ct])) };
}

function rig(results: HealthResult[]) {
  const ingested: Record<string, unknown>[] = [];
  const took: string[] = [];
  let drops = 0;
  const inbox = recordInbox({
    api: { me: ME, results: () => results, took: async (id) => void took.push(id) },
    keys: { registeredPk: async () => b64url(pk), secret: async () => sk, addDrop: async () => void drops++ },
    ingest: async (doc) => {
      ingested.push(doc);
      return "saved";
    },
  });
  return { inbox, ingested, took, drops: () => drops };
}

describe("results from the desk", () => {
  it("are opened, checked and kept; the staff who signed is kept as who entered them", async () => {
    const { doc, ct } = await result();
    const r = rig([{ id: "0190-a", by: DESK, at: 1, ct, received: false }]);
    expect(await r.inbox.pollOnce()).toEqual({ status: "done", saved: 1, seen: 0, dropped: 0 });
    const { sig: _sig, ...rest } = doc;
    expect(r.ingested).toEqual([{ ...rest, sig: { rec: { e: { by: DESK } } } }]);
    expect(r.took).toEqual(["0190-a"]);
    // Taken once in this visit: not opened again.
    expect(await r.inbox.pollOnce()).toEqual({ status: "done", saved: 0, seen: 0, dropped: 0 });
  });

  it("are dropped when the staff inside did not sign the record, when meant for someone else, or when they will not open", async () => {
    const forged = await result({}, "did:zu:someone-else");
    const elsewhere = await result({ uid: await uidOf("did:zu:another-person") });
    const r = rig([
      { id: "x1", by: DESK, at: 1, ct: forged.ct, received: false },
      { id: "x2", by: DESK, at: 2, ct: elsewhere.ct, received: false },
      { id: "x3", by: DESK, at: 3, ct: "bm90IHNlYWxlZA", received: false },
    ]);
    expect(await r.inbox.pollOnce()).toEqual({ status: "done", saved: 0, seen: 0, dropped: 3 });
    expect(r.ingested).toEqual([]);
    expect(r.took).toEqual([]);
    expect(r.drops()).toBe(3);
  });

  it("already taken are left alone, and without a key nothing is opened", async () => {
    const { ct } = await result();
    expect(await rig([{ id: "y1", by: DESK, at: 1, ct, received: true }]).inbox.pollOnce()).toMatchObject({ status: "done", saved: 0 });
    const nokey = recordInbox({
      api: { me: ME, results: () => [{ id: "y2", by: DESK, at: 1, ct, received: false }], took: async () => {} },
      keys: { registeredPk: async () => null, secret: async () => null, addDrop: async () => {} },
      ingest: async () => "saved",
    });
    expect((await nokey.pollOnce()).status).toBe("nokey");
  });

  it("must be V0.2's shape, with no other signature than the signer", () => {
    const enc = (x: unknown) => new TextEncoder().encode(JSON.stringify(x));
    const uid = "00".repeat(32);
    const ok = { v: 1, id: "a", uid, src: "staff:d", at: 1, obs: [], sig: { by: DESK } };
    expect(resultDoc(enc(ok), uid, DESK)).not.toBeNull();
    expect(resultDoc(enc({ ...ok, uid: uid.toUpperCase() }), uid, DESK)).not.toBeNull();
    expect(resultDoc(enc({ ...ok, sig: { by: DESK, key: "x" } }), uid, DESK)).toBeNull();
    expect(resultDoc(enc({ ...ok, src: "self:d" }), uid, DESK)).toBeNull();
    expect(resultDoc(enc({ ...ok, v: 2 }), uid, DESK)).toBeNull();
    expect(resultDoc(enc({ ...ok, obs: [{ code: "c" }, { code: "c" }] }), uid, DESK)).toBeNull();
  });
});

describe("V0.2's lab backend", () => {
  it("is not there: each call says which service it waits for", async () => {
    await expect(labPost("/h/1/self", "health/self", {})).rejects.toThrow(NoService);
    await expect(labGet("/h/1/seca/x")).rejects.toThrow("lab service");
    await expect(whoop("/h/1/whoop/token")).rejects.toThrow("WHOOP relay");
    await expect(net.fetch("/h/1/models/abc")).rejects.toThrow("model files");
    await expect(net.fetch("/h/1/whoop/v2/cycle")).rejects.toThrow("WHOOP relay");
    await expect(net.fetch("/h/1/seca", { method: "POST" })).rejects.toThrow("lab service");
    expect(modelBase()).toBe("");
    expect(net.base).toBe("");
  });
});
