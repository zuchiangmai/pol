import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorize,
  bodyCid,
  Cid,
  decode,
  encode,
  fromHex,
  type Header,
  RAW,
  type RecordInput,
  recordCid,
  type Signer,
  secretKeySigner,
  signRecord,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, deliver, MAX_PACK_CIDS, Storage } from "../src/index.ts";

const aliceDev1 = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const aliceDev2 = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const bob = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ORIGIN = "http://host.test";
const PACK_URL = `${ORIGIN}/.well-known/zu-pack`;
const T0 = 1_794_528_000_000;

async function makeRecord(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  const cid = recordCid(header);
  return { header, body, cid, id: cid.toString() };
}

describe("POST /.well-known/zu-pack batch records and bodies", () => {
  let root: string;
  let storage: Storage;
  let activeAliceKeys: Set<string>;
  let handle: (req: Request) => Promise<Response>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pol-host-pack-"));
    storage = new Storage(root);
    activeAliceKeys = new Set([aliceDev1.pub, aliceDev2.pub]);
    const keys = {
      isKeyOf: (by: string, pub: string) => (by === ALICE ? activeAliceKeys.has(pub) : by === BOB && pub === bob.pub),
      isCurrentKey: (by: string, pub: string) => (by === ALICE ? activeAliceKeys.has(pub) : by === BOB && pub === bob.pub),
    };
    handle = createHandler({ storage, keys });
  });

  afterEach(() => {
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function storeAll(recs: readonly { header: Header; body: ValueMap | null; id: string }[]) {
    const blocks: ValueMap = {};
    for (const r of recs) {
      if (r.body) blocks[bodyCid(r.body).toString()] = r.body;
    }
    const stat = await deliver(
      {
        storage,
        keys: { isKeyOf: () => true, isCurrentKey: () => true },
      },
      decode(encode({ recs: recs.map((r) => r.header), blocks })),
    );
    for (const r of recs) expect(stat[r.id]).toBe("ok");
  }

  async function postPack(body: Value, auth?: string): Promise<Response> {
    return handle(
      new Request(PACK_URL, {
        method: "POST",
        headers: {
          "content-type": "application/cbor",
          ...(auth ? { authorization: auth } : {}),
        },
        body: encode(body).slice(),
      }),
    );
  }

  test("returns matched public headers and bodies in one DRISL response for Cid or string inputs", async () => {
    const r1 = await makeRecord(aliceDev1, { by: ALICE, to: CITY, type: "ev/event", key: "e1", at: T0 }, { title: "One" });
    const r2 = await makeRecord(bob, { by: BOB, to: CITY, type: "ev/post", key: "p1", at: T0 + 1 }, { text: "Two" });
    const removed = await makeRecord(bob, { by: BOB, to: CITY, type: "ev/post", key: "p1", at: T0 + 2, prev: [r2.cid] }, null);
    const missing = await makeRecord(bob, { by: BOB, to: CITY, type: "ev/post", key: "missing", at: T0 + 3 }, { text: "Absent" });
    const rawCid = Cid.of(RAW, new Uint8Array([1, 2, 3]));
    await storeAll([r1, r2, removed]);

    const res = await postPack({
      cids: [r1.cid, r1.id, r2.id, removed.cid, missing.cid, rawCid],
    });
    expect(res.status).toBe(200);
    const decoded = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks: Record<string, ValueMap> };
    expect(decoded.recs.map((h) => recordCid(h).toString())).toEqual([r1.id, r2.id, removed.id]);
    expect(decoded.blocks).toEqual({
      [(r1.header.body as Cid).toString()]: { title: "One" },
    });
  });

  test("enforces private me/* ownership auth and rejects revoked or invalid authorization", async () => {
    const pub = await makeRecord(aliceDev1, { by: ALICE, to: CITY, type: "ev/event", key: "pub", at: T0 }, { title: "Public" });
    const aliceBox = await makeRecord(
      aliceDev1,
      { by: ALICE, type: "me/box", key: "slot-a", at: T0 + 1 },
      { v: 1, box: new Uint8Array([9, 8, 7]) },
    );
    const bobBox = await makeRecord(bob, { by: BOB, type: "me/box", key: "slot-b", at: T0 + 2 }, { v: 1, box: new Uint8Array([4, 5, 6]) });
    await storeAll([pub, aliceBox, bobBox]);

    const unauth = await postPack({ cids: [pub.cid, aliceBox.cid, bobBox.cid] });
    expect(unauth.status).toBe(200);
    const unauthBody = decode(new Uint8Array(await unauth.arrayBuffer())) as { recs: Header[]; blocks: ValueMap };
    expect(unauthBody.recs.map((h) => recordCid(h).toString())).toEqual([pub.id]);
    expect(Object.keys(unauthBody.blocks)).toEqual([(pub.header.body as Cid).toString()]);

    const bobAuth = await authorize(BOB, PACK_URL, bob);
    const asBob = await postPack({ cids: [pub.cid, aliceBox.cid, bobBox.cid] }, bobAuth);
    expect(asBob.status).toBe(200);
    const asBobBody = decode(new Uint8Array(await asBob.arrayBuffer())) as { recs: Header[]; blocks: ValueMap };
    expect(asBobBody.recs.map((h) => recordCid(h).toString())).toEqual([pub.id, bobBox.id]);
    expect(Object.keys(asBobBody.blocks).sort()).toEqual(
      [(pub.header.body as Cid).toString(), (bobBox.header.body as Cid).toString()].sort(),
    );

    const aliceAuth = await authorize(ALICE, PACK_URL, aliceDev2);
    const asAlice = await postPack({ cids: [pub.cid, aliceBox.cid, bobBox.cid] }, aliceAuth);
    expect(asAlice.status).toBe(200);
    const asAliceBody = decode(new Uint8Array(await asAlice.arrayBuffer())) as { recs: Header[]; blocks: ValueMap };
    expect(asAliceBody.recs.map((h) => recordCid(h).toString())).toEqual([pub.id, aliceBox.id]);

    activeAliceKeys.delete(aliceDev2.pub);
    const revokedAuth = await authorize(ALICE, PACK_URL, aliceDev2);
    const revokedRes = await postPack({ cids: [aliceBox.cid] }, revokedAuth);
    expect(revokedRes.status).toBe(401);
  });

  test("rejects malformed payloads, invalid CIDs, and batches over 500 CIDs with 400", async () => {
    const sample = await makeRecord(aliceDev1, { by: ALICE, to: CITY, type: "ev/event", key: "e1", at: T0 }, { title: "One" });

    expect((await handle(new Request(PACK_URL, { method: "GET" }))).status).toBe(405);
    expect((await handle(new Request(PACK_URL, { method: "POST", body: new Uint8Array([0xff, 0x00]) }))).status).toBe(400);
    expect((await postPack("not-a-map")).status).toBe(400);
    expect((await postPack({})).status).toBe(400);
    expect((await postPack({ cids: "not-a-list" })).status).toBe(400);
    expect((await postPack({ cids: [123] })).status).toBe(400);
    expect((await postPack({ cids: ["not-a-valid-cid"] })).status).toBe(400);
    expect((await postPack({ cids: Array.from({ length: MAX_PACK_CIDS + 1 }, () => sample.id) })).status).toBe(400);
  });
});
