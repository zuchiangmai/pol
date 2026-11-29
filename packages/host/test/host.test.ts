import { existsSync, mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  bodyCid,
  createGenesis,
  DidResolver,
  decode,
  encode,
  fromHex,
  type Header,
  HOLD_BACK_MS,
  operationCid,
  type RecordInput,
  randomRotationSecret,
  recordCid,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  type Value,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createHandler, deliver, diffSet, type HostOptions, LiveBus, listen, personDir, query, Storage, staticKeys } from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const stranger = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1794528000000;

let root: string;
let storage: Storage;
let opts: HostOptions;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pol-host-"));
  storage = new Storage(root);
  opts = { storage, keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }) };
});

afterEach(() => {
  storage.close();
  rmSync(root, { recursive: true, force: true });
});

interface Made {
  header: Header;
  body: ValueMap | null;
  id: string;
}

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Made> {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

/** Delivers as it goes over the wire: encoded in DRISL and decoded again. */
async function send(recs: Made[], bodies: Made[] = recs) {
  const blocks: ValueMap = {};
  for (const m of bodies) if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
  const request: ValueMap = { recs: recs.map((m) => m.header) };
  if (Object.keys(blocks).length > 0) request.blocks = blocks;
  return deliver(opts, decode(encode(request)));
}

const ids = (answer: { recs: Header[] }) => answer.recs.map((h) => recordCid(h).toString());

describe("delivering", () => {
  test("a record with its body is ok, and a query returns it with the body", async () => {
    const ev = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T }, { title: "读书会" });
    expect(await send([ev])).toEqual({ [ev.id]: "ok" });
    const answer = query(storage, { by: ALICE, type: "ev/event" });
    expect(ids(answer)).toEqual([ev.id]);
    expect(answer.blocks).toEqual({ [bodyCid(ev.body as ValueMap).toString()]: ev.body });
  });

  test("delivering the same record again succeeds and changes nothing", async () => {
    const ev = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([ev])).toEqual({ [ev.id]: "ok" });
    expect(await send([ev])).toEqual({ [ev.id]: "ok" });
    expect(query(storage, { by: ALICE, type: "ev/event", all: true }).recs).toHaveLength(1);
  });

  test("a record without its body is kept and wanted; the body can come alone later", async () => {
    const ev = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([ev], [])).toEqual({ [ev.id]: "want" });
    expect(query(storage, { by: ALICE, type: "ev/event" }).blocks).toBeUndefined();
    expect(await send([], [ev])).toEqual({});
    expect(query(storage, { by: ALICE, type: "ev/event" }).blocks).toBeDefined();
  });

  test("a body that does not match its CID is not taken", async () => {
    const ev = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const request: ValueMap = { recs: [ev.header], blocks: { [bodyCid({ n: 1 }).toString()]: { n: 2 } } };
    expect(await deliver(opts, decode(encode(request)))).toEqual({ [ev.id]: "want" });
  });

  test("an invalid record is bad: broken signature, or a key that is not the DID's", async () => {
    const ev = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const broken = { ...ev, header: { ...ev.header, key: "k2" } as Header };
    broken.id = recordCid(broken.header).toString();
    const foreign = await make(stranger, { by: ALICE, type: "ev/event", key: "k3", at: T }, { n: 3 });
    expect(await send([broken, foreign])).toEqual({ [broken.id]: "bad", [foreign.id]: "bad" });
    expect(storage.dids()).toEqual([]);
  });

  test("the host's own policy can deny a valid record", async () => {
    opts.accepts = (h) => h.to === CITY;
    const elsewhere = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([elsewhere])).toEqual({ [elsewhere.id]: "deny" });
  });

  test("a header larger than the host accepts is big", async () => {
    opts.maxHeaderBytes = 100;
    const ev = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([ev])).toEqual({ [ev.id]: "big" });
  });

  test("an inline body larger than maxBodyBytes is big and does not keep the header, clobber current, or publish live", async () => {
    const v1 = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T }, { title: "first" });
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });

    const live = new LiveBus();
    const published: string[] = [];
    const keptIds: string[] = [];
    const unsub = live.listen({}, (news) => published.push(news.plain()));
    opts.maxBodyBytes = 128;
    opts.live = live;
    opts.kept = (_header, cid) => keptIds.push(cid.toString());

    const v2 = await make(
      alice,
      { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T + 1, prev: [recordCid(v1.header)] },
      { title: "x".repeat(300) },
    );
    expect(await send([v2])).toEqual({ [v2.id]: "big" });
    unsub();

    expect(published).toEqual([]);
    expect(keptIds).toEqual([]);
    expect(storage.lookup(v2.id)).toBeUndefined();
    const answer = query(storage, { by: ALICE, type: "ev/event" });
    expect(ids(answer)).toEqual([v1.id]);
    expect(answer.blocks).toEqual({ [bodyCid(v1.body as ValueMap).toString()]: v1.body });
  });

  test("live and kept observe the inline body already stored when header and body arrive together", async () => {
    const live = new LiveBus();
    let bodyVisibleOnLive = false;
    let bodyVisibleOnKept = false;
    const ev = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T }, { title: "atomic" });
    const unsub = live.listen({}, () => {
      bodyVisibleOnLive = storage.block(ev.header.body as ReturnType<typeof bodyCid>) !== undefined;
    });
    opts.live = live;
    opts.kept = () => {
      bodyVisibleOnKept = query(storage, { by: ALICE, type: "ev/event" }).blocks !== undefined;
    };
    expect(await send([ev])).toEqual({ [ev.id]: "ok" });
    unsub();
    expect(bodyVisibleOnLive).toBe(true);
    expect(bodyVisibleOnKept).toBe(true);
  });

  test("a record that is not after a record it follows is bad, also across people", async () => {
    const a = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    await send([a]);
    const reply = await make(bob, { by: BOB, type: "ev/reply", key: "r1", at: T, prev: [recordCid(a.header)] }, { n: 2 });
    expect(await send([reply])).toEqual({ [reply.id]: "bad" });
  });

  test("each person's records are in actors/<prefix>/<did>/store.sqlite", async () => {
    await send([await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 })]);
    await send([await make(bob, { by: BOB, type: "ev/event", key: "k1", at: T }, { n: 1 })]);
    expect(storage.dids()).toEqual([ALICE, BOB].sort());
    expect(existsSync(join(personDir(root, ALICE), "store.sqlite"))).toBe(true);
    expect(personDir(root, ALICE)).toMatch(/actors\/[0-9a-f]{2}\/did:zu:ewvi7nxzyoun6zhxrhs64oiz$/);
  });

  test("holds back 5 future-dated records from queries, LiveBus, and kept until exact at - HOLD_BACK_MS, including across reopen", async () => {
    let now = T;
    storage.close();
    storage = new Storage(root, { now: () => now });

    const live = new LiveBus();
    const published: string[] = [];
    const keptIds: string[] = [];
    const unsub = live.listen({ to: CITY }, (news) => published.push(news.cid.toString()));
    opts = {
      storage,
      keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }),
      live,
      kept: (_header, cid) => keptIds.push(cid.toString()),
    };

    const present = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "p0", at: now }, { title: "now" });
    const futureAt = now + 10 * 60_000;
    const future = await Promise.all([
      make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "f0", at: futureAt }, { i: 0 }),
      make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "f1", at: futureAt + 1 }, { i: 1 }),
      make(bob, { by: BOB, to: CITY, type: "ev/event", key: "f2", at: futureAt + 2 }, { i: 2 }),
      make(bob, { by: BOB, to: CITY, type: "ev/event", key: "f3", at: futureAt + 3 }, { i: 3 }),
      make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "p0", at: futureAt + 4, prev: [recordCid(present.header)] }, null),
    ]);

    const stat = await send([present, ...future]);
    expect(stat).toEqual(Object.fromEntries([present, ...future].map((m) => [m.id, "ok"])));

    expect(diffSet(storage, { to: CITY, type: "ev/event" }).size).toBe(6);
    expect(storage.catalog.items({ to: CITY, type: "ev/event" })).toHaveLength(6);
    for (const m of [present, ...future]) {
      expect(storage.block(recordCid(m.header))).toEqual(encode(m.header));
      if (m.body) expect(storage.block(bodyCid(m.body))).toEqual(encode(m.body));
    }

    expect(ids(query(storage, { to: CITY, type: "ev/event", n: 2 }))).toEqual([present.id]);
    expect(query(storage, { to: CITY, type: "ev/event" }).blocks).toEqual({
      [bodyCid(present.body as ValueMap).toString()]: present.body,
    });
    expect(ids(query(storage, { to: CITY, type: "ev/event", all: true, n: 2 }))).toEqual([present.id]);

    await new Promise<void>((r) => queueMicrotask(r));
    expect(published).toEqual([present.id]);
    expect(keptIds).toEqual([present.id]);

    now = futureAt - HOLD_BACK_MS - 1;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([present.id]);
    expect(ids(query(storage, { to: CITY, type: "ev/event", all: true }))).toEqual([present.id]);
    await new Promise<void>((r) => queueMicrotask(r));
    expect(published).toEqual([present.id]);
    expect(keptIds).toEqual([present.id]);

    now = futureAt - HOLD_BACK_MS;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([(future[0] as Made).id, present.id]);
    await new Promise<void>((r) => queueMicrotask(r));
    expect(published).toEqual([present.id, (future[0] as Made).id]);
    expect(keptIds).toEqual([present.id, (future[0] as Made).id]);

    storage.close();
    storage = new Storage(root, { now: () => now });
    createHandler({
      storage,
      keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }),
      live,
      kept: (_header, cid) => keptIds.push(cid.toString()),
    });

    now = futureAt + 4 - HOLD_BACK_MS - 1;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([
      (future[3] as Made).id,
      (future[2] as Made).id,
      (future[1] as Made).id,
      (future[0] as Made).id,
      present.id,
    ]);
    await new Promise<void>((r) => queueMicrotask(r));
    expect(published).toEqual([present.id, (future[0] as Made).id, (future[1] as Made).id, (future[2] as Made).id, (future[3] as Made).id]);
    expect(keptIds).toEqual([present.id, (future[0] as Made).id, (future[1] as Made).id, (future[2] as Made).id, (future[3] as Made).id]);

    now = futureAt + 4 - HOLD_BACK_MS;
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([
      (future[3] as Made).id,
      (future[2] as Made).id,
      (future[1] as Made).id,
      (future[0] as Made).id,
    ]);
    expect(storage.existing(ALICE)?.hasBody(bodyCid(present.body as ValueMap))).toBe(false);
    expect(ids(query(storage, { to: CITY, type: "ev/event", all: true }))).toEqual([
      (future[4] as Made).id,
      (future[3] as Made).id,
      (future[2] as Made).id,
      (future[1] as Made).id,
      (future[0] as Made).id,
      present.id,
    ]);
    await new Promise<void>((r) => queueMicrotask(r));
    expect(published).toEqual([present.id, ...future.map((m) => m.id)]);
    expect(keptIds).toEqual([present.id, ...future.map((m) => m.id)]);
    unsub();
  });

  test("background Storage alarm automatically releases due records onto onReleased and LiveBus with zero query calls", async () => {
    const live = new LiveBus();
    const liveIds: string[] = [];
    const releasedIds: string[] = [];
    const keptIds: string[] = [];
    const unsubLive = live.listen({ to: CITY }, (news) => liveIds.push(news.cid.toString()));
    const unsubReleased = storage.onReleased((_header, cid) => releasedIds.push(cid.toString()));
    opts.live = live;
    opts.kept = (_header, cid) => keptIds.push(cid.toString());

    const futureAt = Date.now() + HOLD_BACK_MS + 40;
    const ev = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "timer", at: futureAt }, { title: "timed" });
    expect(await send([ev])).toEqual({ [ev.id]: "ok" });

    await new Promise<void>((r) => queueMicrotask(r));
    expect(releasedIds).toEqual([]);
    expect(liveIds).toEqual([]);
    expect(keptIds).toEqual([]);

    const deadline = Date.now() + 1_000;
    while (liveIds.length === 0 && Date.now() < deadline) {
      await new Promise<void>((r) => setTimeout(r, 10));
    }

    expect(releasedIds).toEqual([ev.id]);
    expect(liveIds).toEqual([ev.id]);
    expect(keptIds).toEqual([ev.id]);
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([ev.id]);
    unsubReleased();
    unsubLive();
  });
});

describe("which record a path refers to", () => {
  test("an update replaces the earlier record; with all, both are returned", async () => {
    const v1 = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const v2 = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 1, prev: [recordCid(v1.header)] }, { n: 2 });
    await send([v1, v2]);
    expect(ids(query(storage, { by: ALICE, type: "ev/event" }))).toEqual([v2.id]);
    expect(ids(query(storage, { by: ALICE, type: "ev/event", all: true }))).toEqual([v2.id, v1.id]);
  });

  test("of two concurrent records, the greater at is the one returned", async () => {
    const a = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const b = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 3, prev: [recordCid(a.header)] }, { n: 2 });
    const c = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 2, prev: [recordCid(a.header)] }, { n: 3 });
    await send([a, b, c]);
    expect(ids(query(storage, { by: ALICE, type: "ev/event" }))).toEqual([b.id]);
  });

  test("a removal hides the path and discards the bodies it follows, even if they are sent again", async () => {
    const v1 = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const v2 = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 1, prev: [recordCid(v1.header)] }, { n: 2 });
    const gone = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 2, prev: [recordCid(v2.header)] }, null);
    await send([v1, v2, gone]);
    expect(query(storage, { by: ALICE, type: "ev/event" }).recs).toEqual([]);
    const all = query(storage, { by: ALICE, type: "ev/event", all: true });
    expect(ids(all)).toEqual([gone.id, v2.id, v1.id]);
    expect(all.blocks).toBeUndefined();
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(query(storage, { by: ALICE, type: "ev/event", all: true }).blocks).toBeUndefined();
  });

  test("a record that arrives after the removal that follows it does not keep its body", async () => {
    const v1 = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const gone = await make(alice, { by: ALICE, type: "ev/event", key: "k1", at: T + 1, prev: [recordCid(v1.header)] }, null);
    await send([gone]);
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(query(storage, { by: ALICE, type: "ev/event", all: true }).blocks).toBeUndefined();
  });
});

describe("querying", () => {
  async function city() {
    const a = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "a1", at: T + 10 }, { n: 1 });
    const b = await make(bob, { by: BOB, to: CITY, type: "ev/event", key: "b1", at: T + 20 }, { n: 2 });
    const n = await make(bob, { by: BOB, to: CITY, type: "ev/note", key: "b2", at: T + 30 }, { n: 3 });
    const elsewhere = await make(alice, { by: ALICE, type: "ev/event", key: "a2", at: T + 40 }, { n: 4 });
    await send([a, b, n, elsewhere]);
    return { a, b, n, elsewhere };
  }

  test("a type meant for one city, from everyone, latest first", async () => {
    const { a, b } = await city();
    expect(ids(query(storage, { to: CITY, type: "ev/event" }))).toEqual([b.id, a.id]);
  });

  test("a type alone, and a class with a star", async () => {
    const { a, b, n, elsewhere } = await city();
    expect(ids(query(storage, { type: "ev/event" }))).toEqual([elsewhere.id, b.id, a.id]);
    expect(ids(query(storage, { type: "ev/*", to: CITY }))).toEqual([n.id, b.id, a.id]);
  });

  test("since and until", async () => {
    const { b } = await city();
    expect(ids(query(storage, { type: "ev/event", since: T + 15, until: T + 40 }))).toEqual([b.id]);
  });

  test("n and from page through the answer", async () => {
    const { a, b, n, elsewhere } = await city();
    const seen: string[] = [];
    let from: string | undefined;
    for (;;) {
      const page = query(storage, { type: "ev/*", n: 1, ...(from ? { from } : {}) });
      seen.push(...ids(page));
      if (page.next === undefined) break;
      from = page.next as string;
    }
    expect(seen).toEqual([elsewhere.id, n.id, b.id, a.id]);
  });

  test("a query with neither by nor type is refused", () => {
    expect(() => query(storage, { to: CITY })).toThrow(/by or type/);
  });
});

describe("over HTTP", () => {
  let server: Server;
  let base: string;

  beforeEach(async () => {
    server = await listen(createHandler({ ...opts, maxRequestBytes: 64 * 1024 }), 0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/.well-known/zu-recs`;
  });

  afterEach(() => new Promise<void>((resolve) => server.close(() => resolve())));

  const cbor = async (res: Response) => decode(new Uint8Array(await res.arrayBuffer())) as Record<string, Value>;

  test("deliver, then query, with CORS open", async () => {
    const ev = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "k1", at: T }, { title: "读书会" });
    const body = encode({ recs: [ev.header], blocks: { [bodyCid(ev.body as ValueMap).toString()]: ev.body as ValueMap } });
    const posted = await fetch(base, { method: "POST", body: body.slice(), headers: { "content-type": "application/cbor" } });
    expect(posted.status).toBe(200);
    expect(posted.headers.get("access-control-allow-origin")).toBe("*");
    expect(await cbor(posted)).toEqual({ stat: { [ev.id]: "ok" } });

    const got = await fetch(`${base}?to=${CITY}&type=ev/event`);
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("application/cbor");
    const answer = await cbor(got);
    expect((answer.recs as Header[]).map((h) => recordCid(h).toString())).toEqual([ev.id]);
  });

  test("400 for what cannot be parsed, 413 for too large, 204 for a preflight, 404 elsewhere", async () => {
    expect((await fetch(base, { method: "POST", body: new Uint8Array([0xff]) })).status).toBe(400);
    expect((await fetch(base, { method: "POST", body: encode({ nope: 1 }).slice() })).status).toBe(400);
    expect((await fetch(`${base}?type=Ev/event`)).status).toBe(400);
    expect((await fetch(`${base}?to=${CITY}`)).status).toBe(400);
    expect((await fetch(base, { method: "POST", body: new Uint8Array(70 * 1024) })).status).toBe(413);
    const pre = await fetch(base, { method: "OPTIONS" });
    expect(pre.status).toBe(204);
    expect(pre.headers.get("access-control-allow-methods")).toContain("POST");
    expect((await fetch(base.replace("zu-recs", "nothing"))).status).toBe(404);
  });
});

describe("with DIDs resolved from the directory", () => {
  /** A real did:zu: a genesis signed with a P-256 rotation key, holding Alice's Zu signing key. */
  async function registered() {
    const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [alice.pub] });
    const log = [{ did, operation: op, cid: operationCid(op), nullified: false, createdAt: "2026-11-01T00:00:00.000Z" }];
    return { did, log };
  }

  function directory(did: string, answer: unknown | Error) {
    return (async (input: RequestInfo | URL) => {
      if (answer instanceof Error) throw answer;
      if (String(input) === `https://plc.zuzalu.ink/${did}/log/audit`) return new Response(JSON.stringify(answer), { status: 200 });
      return new Response('{"message":"DID not registered"}', { status: 404 });
    }) as typeof fetch;
  }

  test("a record signed with a key in the DID's log is ok; another key is bad", async () => {
    const { did, log } = await registered();
    opts.keys = new DidResolver({ fetch: directory(did, log) });
    const ok = await make(alice, { by: did, type: "ev/event", key: "k1", at: T }, { n: 1 });
    const other = await make(stranger, { by: did, type: "ev/event", key: "k2", at: T }, { n: 2 });
    expect(await send([ok, other])).toEqual({ [ok.id]: "ok", [other.id]: "bad" });
  });

  test("a DID the directory does not know is bad; a directory that cannot be reached is busy", async () => {
    const { did, log } = await registered();
    opts.keys = new DidResolver({ fetch: directory(did, log) });
    const unknown = await make(bob, { by: BOB, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([unknown])).toEqual({ [unknown.id]: "bad" });

    opts.keys = new DidResolver({ fetch: directory(did, new Error("offline")) });
    const later = await make(alice, { by: did, type: "ev/event", key: "k1", at: T }, { n: 1 });
    expect(await send([later])).toEqual({ [later.id]: "busy" });
    expect(storage.dids()).toEqual([]);
  });
});
