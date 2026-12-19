import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  authorize,
  base64urlEncode,
  bodyCid,
  decode,
  encode,
  fromHex,
  type Header,
  NegentropyStorage,
  NonceStore,
  type RecordInput,
  recordCid,
  recordItem,
  type Signer,
  secretKeySigner,
  signRecord,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, DIFF_SUM_LIMIT, DiffSets, deliver, type HandlerOptions, Storage, staticKeys } from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ORIGIN = "http://host.test";
const T = 1_794_528_000_000;

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Header> {
  return signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
}

function sumOf(headers: readonly Header[]): Uint8Array {
  const view = NegentropyStorage.of(headers.map(recordItem));
  return view.fingerprint(0, view.size);
}

describe.each([
  ["without DiffSets cache", false],
  ["with DiffSets cache", true],
])("GET /.well-known/pol-diff-sum (%s)", (_label, useDiffSets) => {
  let root: string;
  let storage: Storage;
  let opts: HandlerOptions;
  let handle: (req: Request) => Promise<Response>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pol-diff-sum-"));
    storage = new Storage(root);
    opts = {
      storage,
      keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }),
      nonces: new NonceStore(),
      ...(useDiffSets ? { diffSets: new DiffSets(storage, 1_000_000) } : {}),
    };
    handle = createHandler(opts);
  });

  afterEach(() => {
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("computes exact 16-byte root fingerprints across history, frontier, and windowed sets with no-store headers", async () => {
    const post1 = await make(alice, { by: ALICE, to: CITY, type: "ev/post", key: "p1", at: T + 10 }, { n: 1 });
    const post2 = await make(bob, { by: BOB, to: CITY, type: "ev/post", key: "p2", at: T + 20 }, { n: 2 });
    const cardV1 = await make(alice, { by: ALICE, to: CITY, type: "site/card", key: "home", at: T + 30 }, { v: 1 });
    const cardV2 = await make(
      alice,
      { by: ALICE, to: CITY, type: "site/card", key: "home", at: T + 40, prev: [recordCid(cardV1)] },
      { v: 2 },
    );

    const stat = await deliver(opts, decode(encode({ recs: [post1, post2, cardV1, cardV2] })));
    for (const word of Object.values(stat)) expect(["ok", "want"]).toContain(word);

    const specs: Value[] = [
      { to: CITY, type: "ev/post" },
      { to: CITY, type: "ev/post", since: T + 15, until: T + 25 },
      { to: CITY, type: "site/card", mode: "frontier" },
      { to: CITY, type: "site/card", mode: "all" },
      { to: CITY, type: "doc/empty" },
    ];
    const url = `${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode(specs))}`;
    const res = await handle(new Request(url));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/cbor");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");

    const decoded = decode(new Uint8Array(await res.arrayBuffer())) as { sums: Uint8Array[] };
    expect(decoded.sums).toHaveLength(5);
    expect(decoded.sums[0]).toEqual(sumOf([post1, post2]));
    expect(decoded.sums[1]).toEqual(sumOf([post2]));
    expect(decoded.sums[2]).toEqual(sumOf([cardV2]));
    expect(decoded.sums[3]).toEqual(sumOf([cardV1, cardV2]));
    expect(decoded.sums[4]).toEqual(sumOf([]));
  });

  test("authenticates caller once per batch so multiple private me/* sets succeed under a single nonce", async () => {
    const pub = await make(alice, { by: ALICE, to: CITY, type: "ev/post", key: "pub1", at: T + 1 }, { n: 1 });
    const box1 = await make(alice, { by: ALICE, type: "me/box", key: "s1", at: T + 2 }, { v: 1 });
    const prefs = await make(alice, { by: ALICE, type: "me/prefs", key: "theme", at: T + 3 }, { dark: true });
    const notes = await make(alice, { by: ALICE, type: "me/notes", key: "n1", at: T + 4 }, { body: "secret" });
    await deliver(opts, decode(encode({ recs: [pub, box1, prefs, notes] })));

    const privateSpecs: Value[] = [
      { by: ALICE, type: "me/box", mode: "frontier" },
      { by: ALICE, type: "me/prefs", mode: "frontier" },
      { by: ALICE, type: "me/notes" },
      { by: ALICE },
    ];
    const url = `${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode(privateSpecs))}`;

    expect((await handle(new Request(url))).status).toBe(401);

    const bobAuth = await authorize(BOB, url, bob);
    expect((await handle(new Request(url, { headers: { authorization: bobAuth } }))).status).toBe(403);

    const aliceAuth = await authorize(ALICE, url, alice);
    const authedRes = await handle(new Request(url, { headers: { authorization: aliceAuth } }));
    expect(authedRes.status).toBe(200);
    const decoded = decode(new Uint8Array(await authedRes.arrayBuffer())) as { sums: Uint8Array[] };
    expect(decoded.sums).toEqual([sumOf([box1]), sumOf([prefs]), sumOf([notes]), sumOf([pub, box1, prefs, notes])]);

    const replayedRes = await handle(new Request(url, { headers: { authorization: aliceAuth } }));
    expect(replayedRes.status).toBe(401);

    const unauthBroadUrl = `${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode([{ by: ALICE }]))}`;
    const unauthBroadRes = await handle(new Request(unauthBroadUrl));
    expect(unauthBroadRes.status).toBe(200);
    const unauthDecoded = decode(new Uint8Array(await unauthBroadRes.arrayBuffer())) as { sums: Uint8Array[] };
    expect(unauthDecoded.sums).toEqual([sumOf([pub])]);
  });

  test("rejects malformed queries, invalid filter fields, oversized batches, and unsupported methods cleanly", async () => {
    const preflight = await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum`, { method: "OPTIONS" }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-methods")).toBe("GET");

    expect((await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum`, { method: "POST" }))).status).toBe(405);
    expect((await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum`))).status).toBe(400);
    expect((await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum?q=%%%`))).status).toBe(400);
    expect((await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode([]))}`))).status).toBe(400);
    expect(
      (
        await handle(
          new Request(
            `${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(
              encode(Array.from({ length: DIFF_SUM_LIMIT + 1 }, () => ({ type: "ev/post" }))),
            )}`,
          ),
        )
      ).status,
    ).toBe(400);
    expect((await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode([{ to: CITY }]))}`))).status).toBe(400);
    expect(
      (await handle(new Request(`${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode([{ type: "ev/post", key: "k1" }]))}`)))
        .status,
    ).toBe(400);
    expect(
      (
        await handle(
          new Request(`${ORIGIN}/.well-known/pol-diff-sum?q=${base64urlEncode(encode([{ type: "ev/post", since: 10, until: 10 }]))}`),
        )
      ).status,
    ).toBe(400);
  });
});
