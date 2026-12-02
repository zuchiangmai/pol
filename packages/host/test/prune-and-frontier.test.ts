import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  blobRef,
  bodyCid,
  Cid,
  decode,
  encode,
  fromHex,
  type Header,
  HOLD_BACK_MS,
  Negentropy,
  NegentropyStorage,
  prunesReplacedBodies,
  RAW,
  type RecordInput,
  recordCid,
  recordCidOfId,
  type Signer,
  secretKeySigner,
  signRecord,
  utf8,
  type ValueMap,
} from "@pol/zu";
import fc from "fast-check";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  blobPath,
  createHandler,
  DiffSets,
  deliver,
  diffSet,
  type HandlerOptions,
  LiveBus,
  query,
  Storage,
  staticKeys,
  usage,
} from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T0 = 1_794_528_000_000;
const HOST = "http://pol.test";

interface Made {
  readonly header: Header;
  readonly body: ValueMap | null;
  readonly id: string;
}

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Made> {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

describe("superseded body and blob pruning + frontier sync on host", () => {
  let root: string;
  let nowMs: number;
  let storage: Storage;
  let opts: HandlerOptions;
  let handler: (req: Request) => Promise<Response>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pol-prune-host-"));
    nowMs = T0 + 10_000;
    storage = new Storage(root, { now: () => nowMs });
    opts = { storage, keys: staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] }), dev: true };
    handler = createHandler(opts);
  });

  afterEach(() => {
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  async function send(recs: readonly Made[], bodies: readonly Made[] = recs) {
    const blocks: ValueMap = {};
    for (const m of bodies) {
      if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
    }
    const req: ValueMap = { recs: recs.map((m) => m.header) };
    if (Object.keys(blocks).length > 0) req.blocks = blocks;
    return deliver(opts, decode(encode(req)));
  }

  async function putBlobBytes(bytes: Uint8Array): Promise<number> {
    const cid = Cid.of(RAW, bytes);
    const res = await handler(new Request(`${HOST}/.well-known/zu-blob/${cid}`, { method: "PUT", body: bytes.slice() }));
    return res.status;
  }

  test("prunesReplacedBodies classifies state-overwrite types versus audit/content types", () => {
    expect(prunesReplacedBodies("me/box")).toBe(true);
    expect(prunesReplacedBodies("app/listing")).toBe(true);
    expect(prunesReplacedBodies("pol/svc")).toBe(true);
    expect(prunesReplacedBodies("sola/host")).toBe(true);
    expect(prunesReplacedBodies("city/role")).toBe(false);
    expect(prunesReplacedBodies("ev/post")).toBe(false);
    expect(prunesReplacedBodies("site/page")).toBe(false);
  });

  test("sequential updates on prunable types discard superseded bodies and blobs while keeping headers", async () => {
    const blob1 = utf8("old-private-attachment-bytes");
    const blob2 = utf8("new-private-attachment-bytes");
    const v1 = await make(
      alice,
      { by: ALICE, type: "me/box", key: "slot-apps", at: T0 },
      { v: 2, kv: 1, box: utf8("cipher-v1"), blobs: [blobRef(blob1, "application/octet-stream")] },
    );
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(await putBlobBytes(blob1)).toBe(201);
    expect(existsSync(blobPath(root, Cid.of(RAW, blob1)))).toBe(true);

    let prev = v1;
    for (let step = 2; step <= 12; step++) {
      const next = await make(
        alice,
        { by: ALICE, type: "me/box", key: "slot-apps", at: T0 + step, prev: [recordCid(prev.header)] },
        step === 12
          ? { v: 2, kv: 1, box: utf8(`cipher-v${step}`), blobs: [blobRef(blob2, "application/octet-stream")] }
          : { v: 2, kv: 1, box: utf8(`cipher-v${step}-padding-${"x".repeat(200)}`) },
      );
      expect(await send([next])).toEqual({ [next.id]: "ok" });
      prev = next;
    }

    expect(existsSync(blobPath(root, Cid.of(RAW, blob1)))).toBe(false);
    expect(usage(storage, ALICE)).toBe(0);
    expect(await putBlobBytes(blob2)).toBe(201);
    expect(usage(storage, ALICE)).toBe(blob2.byteLength);

    const cur = query(storage, { by: ALICE, type: "me/box", includePrivate: true });
    expect(cur.recs.map((h) => recordCid(h).toString())).toEqual([prev.id]);
    expect(Object.keys(cur.blocks ?? {})).toEqual([prev.header.body?.toString()]);

    const all = query(storage, { by: ALICE, type: "me/box", all: true, includePrivate: true });
    expect(all.recs).toHaveLength(12);
    expect(Object.keys(all.blocks ?? {})).toEqual([prev.header.body?.toString()]);

    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(storage.catalog.hasBody(ALICE, v1.header.body as Cid)).toBe(false);
  });

  test("preserves concurrent fork bodies until merged, and defers pruning for held-back updates until release", async () => {
    const base = await make(alice, { by: ALICE, to: CITY, type: "app/listing", key: "app-1", at: T0 }, { code: "v1" });
    const forkA = await make(
      alice,
      { by: ALICE, to: CITY, type: "app/listing", key: "app-1", at: T0 + 10, prev: [recordCid(base.header)] },
      { code: "v2-a" },
    );
    const forkB = await make(
      alice,
      { by: ALICE, to: CITY, type: "app/listing", key: "app-1", at: T0 + 20, prev: [recordCid(base.header)] },
      { code: "v2-b" },
    );
    await send([base, forkA, forkB]);

    expect(storage.catalog.hasBody(ALICE, base.header.body as Cid)).toBe(false);
    expect(storage.catalog.hasBody(ALICE, forkA.header.body as Cid)).toBe(true);
    expect(storage.catalog.hasBody(ALICE, forkB.header.body as Cid)).toBe(true);

    const futureAt = nowMs + HOLD_BACK_MS + 5_000;
    const mergedFuture = await make(
      alice,
      {
        by: ALICE,
        to: CITY,
        type: "app/listing",
        key: "app-1",
        at: futureAt,
        prev: [recordCid(forkA.header), recordCid(forkB.header)],
      },
      { code: "v3-merged" },
    );
    await send([mergedFuture]);

    expect(storage.catalog.hasBody(ALICE, forkA.header.body as Cid)).toBe(true);
    expect(storage.catalog.hasBody(ALICE, forkB.header.body as Cid)).toBe(true);

    nowMs = futureAt - HOLD_BACK_MS + 1;
    storage.releaseHeldBack(nowMs);

    expect(storage.catalog.hasBody(ALICE, forkA.header.body as Cid)).toBe(false);
    expect(storage.catalog.hasBody(ALICE, forkB.header.body as Cid)).toBe(false);
    expect(storage.catalog.hasBody(ALICE, mergedFuture.header.body as Cid)).toBe(true);
  });

  test("out-of-order superseded ancestor arriving after its successor marks body gone and answers ok", async () => {
    const v1 = await make(alice, { by: ALICE, type: "me/box", key: "k-late", at: T0 }, { box: utf8("old") });
    const v2 = await make(
      alice,
      { by: ALICE, type: "me/box", key: "k-late", at: T0 + 5, prev: [recordCid(v1.header)] },
      { box: utf8("new") },
    );
    expect(await send([v2])).toEqual({ [v2.id]: "ok" });
    expect(await send([v1], [])).toEqual({ [v1.id]: "ok" });
    expect(await send([v1])).toEqual({ [v1.id]: "ok" });
    expect(storage.catalog.hasBody(ALICE, v1.header.body as Cid)).toBe(false);
    expect(storage.catalog.isGone(ALICE, recordCid(v1.header))).toBe(true);
  });

  test("startup migration compacts pre-existing unpruned superseded bodies in legacy host.sqlite", async () => {
    const v1 = await make(alice, { by: ALICE, type: "me/box", key: "legacy-slot", at: T0 }, { box: utf8("old-bytes") });
    const v2 = await make(
      alice,
      { by: ALICE, type: "me/box", key: "legacy-slot", at: T0 + 1, prev: [recordCid(v1.header)] },
      { box: utf8("new-bytes") },
    );
    storage.close();

    const rawDb = new DatabaseSync(join(root, "host.sqlite"));
    const b1 = encode(v1.body as ValueMap);
    const b2 = encode(v2.body as ValueMap);
    const b1Cid = (v1.header.body as Cid).bytes;
    const b2Cid = (v2.header.body as Cid).bytes;
    rawDb
      .prepare(
        "insert into heads (cid, by_did, to_did, type, cls, key, at, body_cid, is_gone, header) values (?, ?, null, 'me/box', 'me/', 'legacy-slot', ?, ?, 0, ?)",
      )
      .run(recordCid(v1.header).bytes, ALICE, BigInt(T0), b1Cid, encode(v1.header));
    rawDb
      .prepare(
        "insert into heads (cid, by_did, to_did, type, cls, key, at, body_cid, is_gone, header) values (?, ?, null, 'me/box', 'me/', 'legacy-slot', ?, ?, 0, ?)",
      )
      .run(recordCid(v2.header).bytes, ALICE, BigInt(T0 + 1), b2Cid, encode(v2.header));
    rawDb.prepare("insert into bodies (cid, bytes) values (?, ?), (?, ?)").run(b1Cid, b1, b2Cid, b2);
    rawDb
      .prepare("insert into body_owners (by_did, body_cid, size) values (?, ?, ?), (?, ?, ?)")
      .run(ALICE, b1Cid, b1.byteLength, ALICE, b2Cid, b2.byteLength);
    rawDb.prepare("delete from meta where k = 'replaced_pruned_v1'").run();
    rawDb.prepare("insert or replace into meta (k, v) values ('layout', '1')").run();
    rawDb.close();

    storage = new Storage(root, { now: () => nowMs });
    expect(storage.catalog.hasBody(ALICE, v1.header.body as Cid)).toBe(false);
    expect(storage.catalog.hasBody(ALICE, v2.header.body as Cid)).toBe(true);
  });

  test("frontier query and mode=frontier Negentropy reconcile only causal frontier tips and latest tombstones", async () => {
    const livePrev = await make(alice, { by: ALICE, type: "me/box", key: "s-live", at: T0 }, { box: utf8("1") });
    const liveWin = await make(
      alice,
      { by: ALICE, type: "me/box", key: "s-live", at: T0 + 2, prev: [recordCid(livePrev.header)] },
      { box: utf8("2") },
    );
    const delPrev = await make(alice, { by: ALICE, type: "me/box", key: "s-del", at: T0 + 3 }, { box: utf8("gone") });
    const delTip = await make(alice, { by: ALICE, type: "me/box", key: "s-del", at: T0 + 4, prev: [recordCid(delPrev.header)] }, null);
    const forkBase = await make(alice, { by: ALICE, type: "me/box", key: "s-fork", at: T0 + 5 }, { box: utf8("base") });
    const fork1 = await make(
      alice,
      { by: ALICE, type: "me/box", key: "s-fork", at: T0 + 6, prev: [recordCid(forkBase.header)] },
      { box: utf8("f1") },
    );
    const fork2 = await make(
      alice,
      { by: ALICE, type: "me/box", key: "s-fork", at: T0 + 7, prev: [recordCid(forkBase.header)] },
      { box: utf8("f2") },
    );
    await send([livePrev, liveWin, delPrev, delTip, forkBase, fork1, fork2]);

    const frontierAns = query(storage, { by: ALICE, type: "me/box", frontier: true, includePrivate: true });
    expect(frontierAns.recs.map((h) => recordCid(h).toString())).toEqual([fork2.id, fork1.id, delTip.id, liveWin.id]);
    expect(Object.keys(frontierAns.blocks ?? {}).sort()).toEqual(
      [fork2.header.body?.toString(), fork1.header.body?.toString(), liveWin.header.body?.toString()].sort(),
    );

    const sets = new DiffSets(storage, 100_000);
    const hostHandler = createHandler({ ...opts, diffSets: sets });
    const authHeader = await (async () => {
      const { authorize } = await import("@pol/zu");
      return authorize(ALICE, HOST, alice);
    })();

    const clientNe = new Negentropy(NegentropyStorage.of([]));
    const msg = clientNe.initiate();
    const res = await hostHandler(
      new Request(`${HOST}/.well-known/zu-diff?by=${ALICE}&type=me%2Fbox&mode=frontier`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream", authorization: authHeader },
        body: msg,
      }),
    );
    expect(res.status).toBe(200);
    const reconciled = clientNe.reconcile(new Uint8Array(await res.arrayBuffer()));
    expect(reconciled.output).toBeNull();
    expect(reconciled.need.map((id) => recordCidOfId(id).toString()).sort()).toEqual([liveWin.id, delTip.id, fork1.id, fork2.id].sort());
  });

  test("zu-live?after=<seq> replays missed records immediately upon stream open", async () => {
    const liveBus = new LiveBus();
    opts = { ...opts, live: liveBus };
    const beforeSeq = storage.catalog.lastAdded();
    const e1 = await make(alice, { by: ALICE, to: CITY, type: "ev/event", key: "e1", at: T0 + 1 }, { title: "Missed 1" });
    const e2 = await make(bob, { by: BOB, to: CITY, type: "ev/event", key: "e2", at: T0 + 2 }, { title: "Missed 2" });
    await send([e1, e2]);

    const liveHandler = createHandler(opts);
    const ctrl = new AbortController();
    const res = await liveHandler(
      new Request(`${HOST}/.well-known/zu-live?to=${CITY}&type=ev/*&after=${beforeSeq}`, {
        headers: { accept: "text/event-stream; carry=record" },
        signal: ctrl.signal,
      }),
    );
    expect(res.status).toBe(200);
    const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
    let text = "";
    while (reader && !text.includes(e2.id)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += chunk.value;
    }
    ctrl.abort();
    expect(text).toContain(e1.id);
    expect(text).toContain(e2.id);
  });

  test("property: DiffSets frontier view always equals uncached diffSet across randomized DAG updates, forks, and removals", async () => {
    type Op =
      | { readonly kind: "write"; readonly key: string; readonly fork: boolean; readonly val: number }
      | { readonly kind: "remove"; readonly key: string };
    const opArb: fc.Arbitrary<Op> = fc.oneof(
      fc.record({
        kind: fc.constant("write" as const),
        key: fc.constantFrom("k1", "k2", "k3"),
        fork: fc.boolean(),
        val: fc.integer({ min: 1, max: 999 }),
      }),
      fc.record({
        kind: fc.constant("remove" as const),
        key: fc.constantFrom("k1", "k2", "k3"),
      }),
    );

    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 4, maxLength: 24 }), async (ops) => {
        const subRoot = mkdtempSync(join(tmpdir(), "pol-pbt-frontier-"));
        const subStorage = new Storage(subRoot, { now: () => nowMs });
        const subSets = new DiffSets(subStorage, 100_000);
        const subOpts: HandlerOptions = { storage: subStorage, keys: staticKeys({ [ALICE]: [alice.pub] }), dev: true };
        const historyByKey = new Map<string, Header[]>();
        let clock = T0;
        try {
          for (const op of ops) {
            clock += 1;
            const known = historyByKey.get(op.key) ?? [];
            if (op.kind === "write") {
              const prev =
                known.length === 0
                  ? []
                  : op.fork && known.length >= 2
                    ? [recordCid(known[0] as Header)]
                    : known.map((h) => recordCid(h)).sort((a, b) => a.compare(b));
              const m = await make(alice, { by: ALICE, to: CITY, type: "app/listing", key: op.key, at: clock, prev }, { val: op.val });
              const blocks = { [bodyCid(m.body as ValueMap).toString()]: m.body as ValueMap };
              await deliver(subOpts, decode(encode({ recs: [m.header], blocks })));
              historyByKey.set(op.key, [...known, m.header]);
            } else if (known.length > 0) {
              const prev = known.map((h) => recordCid(h)).sort((a, b) => a.compare(b));
              const m = await make(alice, { by: ALICE, to: CITY, type: "app/listing", key: op.key, at: clock, prev }, null);
              await deliver(subOpts, decode(encode({ recs: [m.header] })));
              historyByKey.set(op.key, [...known, m.header]);
            }

            const filter = { to: CITY, type: "app/listing", frontier: true as const };
            const cachedView = subSets.view(filter);
            const directView = diffSet(subStorage, filter);
            expect(cachedView.size).toBe(directView.size);
            for (let i = 0; i < directView.size; i++) {
              expect(cachedView.timestamp(i)).toBe(directView.timestamp(i));
              expect(cachedView.id(i)).toEqual(directView.id(i));
            }
          }
        } finally {
          subStorage.close();
          rmSync(subRoot, { recursive: true, force: true });
        }
      }),
      { numRuns: 25 },
    );
  });
});
