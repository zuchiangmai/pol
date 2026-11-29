import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorize,
  bodyCid,
  decode,
  diffWithHost,
  encode,
  fromHex,
  type Header,
  liveEvents,
  liveUrl,
  NegentropyStorage,
  type RecordInput,
  recordCid,
  type Signer,
  secretKeySigner,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHandler, deliver, LiveBus, Storage } from "../src/index.ts";

const aliceDev1 = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const aliceDev2 = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const bob = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ORIGIN = "http://host.test";
const T0 = 1_764_300_000_000;

async function makeRecord(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

describe("host me/* privacy and multi-key revocation gate", () => {
  let root: string;
  let storage: Storage;
  let live: LiveBus;
  let currentAliceKeys: Set<string>;
  let removedAliceKeys: Map<string, number>;
  let handle: (req: Request) => Promise<Response>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pol-host-private-"));
    storage = new Storage(root);
    live = new LiveBus();
    currentAliceKeys = new Set([aliceDev1.pub, aliceDev2.pub]);
    removedAliceKeys = new Map();
    const keys = {
      isKeyOf: (by: string, pub: string, at: number | bigint) => {
        if (by === BOB) return pub === bob.pub;
        if (by !== ALICE) return false;
        if (currentAliceKeys.has(pub)) return true;
        const removedAt = removedAliceKeys.get(pub);
        return removedAt !== undefined && BigInt(at) <= BigInt(removedAt);
      },
      isCurrentKey: (by: string, pub: string) => {
        if (by === BOB) return pub === bob.pub;
        return by === ALICE && currentAliceKeys.has(pub);
      },
    };
    handle = createHandler({ storage, keys, live });
  });

  afterEach(() => {
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function storeRecord(made: { header: Header; body: ValueMap | null; id: string }) {
    const blocks: ValueMap = {};
    if (made.body) blocks[bodyCid(made.body).toString()] = made.body;
    const stat = await deliver(
      {
        storage,
        live,
        keys: {
          isKeyOf: () => true,
          isCurrentKey: () => true,
        },
      },
      decode(encode({ recs: [made.header], blocks })),
    );
    expect(stat[made.id]).toBe("ok");
  }

  it("hides me/* from unauthenticated and third-party queries/diffs/live streams while serving authorized owner devices and blocking revoked keys", async () => {
    const pubRec = await makeRecord(aliceDev1, { by: ALICE, to: CITY, type: "ev/event", key: "pub1", at: T0 }, { title: "Public" });
    const priv1 = await makeRecord(
      aliceDev1,
      { by: ALICE, type: "me/box", key: "slot1", at: T0 + 1 },
      { v: 1, box: new Uint8Array([1, 2, 3]) },
    );
    const priv2 = await makeRecord(
      aliceDev2,
      { by: ALICE, type: "me/box", key: "slot2", at: T0 + 2 },
      { v: 1, box: new Uint8Array([4, 5, 6]) },
    );
    await storeRecord(pubRec);
    await storeRecord(priv1);
    await storeRecord(priv2);

    const unauthExplicit = await handle(new Request(`${ORIGIN}/.well-known/zu-recs?by=${ALICE}&type=me/box`));
    expect(unauthExplicit.status).toBe(401);

    const unauthCross = await handle(new Request(`${ORIGIN}/.well-known/zu-recs?type=me/box&all`));
    expect(unauthCross.status).toBe(401);

    const bobUrl = `${ORIGIN}/.well-known/zu-recs?by=${ALICE}&type=me/box`;
    const bobRes = await handle(new Request(bobUrl, { headers: { authorization: await authorize(BOB, bobUrl, bob) } }));
    expect(bobRes.status).toBe(403);

    const unauthBroad = await handle(new Request(`${ORIGIN}/.well-known/zu-recs?by=${ALICE}&all`));
    expect(unauthBroad.status).toBe(200);
    const broadDecoded = decode(new Uint8Array(await unauthBroad.arrayBuffer())) as { recs: Header[] };
    expect(broadDecoded.recs.map((r) => r.type)).toEqual(["ev/event"]);

    const unauthDiff = await diffWithHost(`${ORIGIN}/.well-known/zu-diff`, { by: ALICE }, NegentropyStorage.of([]), {
      fetch: (input, init) => handle(new Request(input, init)),
    });
    expect(unauthDiff.need).toHaveLength(1);

    const dev2RecsUrl = `${ORIGIN}/.well-known/zu-recs?by=${ALICE}&type=me/box&all`;
    const dev2AuthRes = await handle(
      new Request(dev2RecsUrl, { headers: { authorization: await authorize(ALICE, dev2RecsUrl, aliceDev2) } }),
    );
    expect(dev2AuthRes.status).toBe(200);
    const dev2Decoded = decode(new Uint8Array(await dev2AuthRes.arrayBuffer())) as { recs: Header[] };
    expect(dev2Decoded.recs).toHaveLength(2);

    const authedDiff = await diffWithHost(`${ORIGIN}/.well-known/zu-diff`, { by: ALICE, type: "me/box" }, NegentropyStorage.of([]), {
      fetch: async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        headers.set("authorization", await authorize(ALICE, url, aliceDev2));
        return handle(new Request(input, { ...init, headers }));
      },
    });
    expect(authedDiff.need).toHaveLength(2);

    const unauthAbort = new AbortController();
    const unauthSeen: string[] = [];
    const unauthLoop = (async () => {
      for await (const ev of liveEvents(liveUrl(ORIGIN, { by: ALICE }), unauthAbort.signal, (input, init) =>
        handle(new Request(input, init)),
      )) {
        unauthSeen.push(ev.type);
      }
    })();

    const authAbort = new AbortController();
    const authSeen: string[] = [];
    const authLoop = (async () => {
      for await (const ev of liveEvents(liveUrl(ORIGIN, { by: ALICE }), authAbort.signal, async (input, init) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const headers = new Headers(init?.headers);
        headers.set("authorization", await authorize(ALICE, url, aliceDev1));
        return handle(new Request(input, { ...init, headers }));
      })) {
        authSeen.push(ev.type);
        if (authSeen.length >= 2) authAbort.abort();
      }
    })();

    await new Promise((r) => setTimeout(r, 20));
    const priv3 = await makeRecord(
      aliceDev1,
      { by: ALICE, type: "me/box", key: "slot3", at: T0 + 3 },
      { v: 1, box: new Uint8Array([7, 8, 9]) },
    );
    const pub2 = await makeRecord(aliceDev1, { by: ALICE, to: CITY, type: "ev/event", key: "pub2", at: T0 + 4 }, { title: "Public 2" });
    await storeRecord(priv3);
    await storeRecord(pub2);
    await authLoop.catch(() => undefined);
    unauthAbort.abort();
    await unauthLoop.catch(() => undefined);

    expect(authSeen).toEqual(["me/box", "ev/event"]);
    expect(unauthSeen).toEqual(["ev/event"]);

    currentAliceKeys.delete(aliceDev2.pub);
    removedAliceKeys.set(aliceDev2.pub, T0 + 10);

    const revokedRes = await handle(
      new Request(dev2RecsUrl, { headers: { authorization: await authorize(ALICE, dev2RecsUrl, aliceDev2) } }),
    );
    expect(revokedRes.status).toBe(401);

    const dev1ResAfterRevoke = await handle(
      new Request(dev2RecsUrl, { headers: { authorization: await authorize(ALICE, dev2RecsUrl, aliceDev1) } }),
    );
    expect(dev1ResAfterRevoke.status).toBe(200);
    const dev1After = decode(new Uint8Array(await dev1ResAfterRevoke.arrayBuffer())) as { recs: Header[] };
    expect(dev1After.recs.some((r) => r.key === "slot2")).toBe(true);
  });
});
