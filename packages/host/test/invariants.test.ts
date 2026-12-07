import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  blobRef,
  bodyCid,
  Cid,
  compactAntichain,
  compareRecent,
  DRISL,
  decode,
  decodeCell,
  encode,
  fromHex,
  type Header,
  type Held,
  prunesReplacedBodies,
  RAW,
  type RecordInput,
  recordCid,
  resolvePath,
  type Signer,
  type StateCell,
  secretKeySigner,
  service,
  signCell,
  signRecord,
  tickVv,
  toHex,
  utf8,
  type Value,
  type ValueMap,
  type VersionVector,
  vvOrder,
} from "@pol/zu";
import fc from "fast-check";
import { afterEach, describe, expect, test } from "vitest";
import {
  BadRequest,
  blobPath,
  createHandler,
  DiffSets,
  deliver,
  deliverCells,
  diffSet,
  type HostOptions,
  parseQuery,
  provider,
  putBlob,
  query,
  readDelivery,
  Services,
  Storage,
  staticKeys,
} from "../src/index.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1_794_528_000_000;
const NOW = T + 1_000_000;
const HOST = "http://pol.test";
const KEYS = staticKeys({ [ALICE]: [alice.pub], [BOB]: [bob.pub] });

const dirs: string[] = [];
const opened: Storage[] = [];

afterEach(() => {
  for (const storage of opened.splice(0)) storage.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-host-inv-"));
  dirs.push(dir);
  return dir;
}

function openStorage(root = tempRoot(), options: ConstructorParameters<typeof Storage>[1] = {}): Storage {
  const storage = new Storage(root, { now: () => NOW, ...options });
  opened.push(storage);
  return storage;
}

function closeStorage(storage: Storage): void {
  storage.close();
  opened.splice(opened.indexOf(storage), 1);
}

interface Made {
  readonly header: Header;
  readonly body: ValueMap | null;
  readonly id: string;
}

interface PathSpec {
  readonly signer: Signer;
  readonly by: string;
  readonly type: string;
  readonly key: string;
}

const PATHS: readonly PathSpec[] = [
  { signer: alice, by: ALICE, type: "app/listing", key: "a" },
  { signer: alice, by: ALICE, type: "app/listing", key: "b" },
  { signer: alice, by: ALICE, type: "ev/event", key: "a" },
  { signer: bob, by: BOB, type: "ev/event", key: "a" },
];

interface Step {
  readonly path: number;
  readonly kind: "write" | "fork" | "remove";
  readonly val: number;
  readonly bump: number;
  readonly link: number | undefined;
}

function stepArb(removable: (path: number) => boolean): fc.Arbitrary<Step> {
  return fc
    .record({
      path: fc.integer({ min: 0, max: PATHS.length - 1 }),
      kind: fc.constantFrom("write" as const, "fork" as const, "remove" as const),
      val: fc.integer({ min: 0, max: 3 }),
      bump: fc.integer({ min: 0, max: 1 }),
      link: fc.option(fc.integer({ min: 0, max: PATHS.length - 1 }), { nil: undefined }),
    })
    .map((s) => (s.kind === "remove" && !removable(s.path) ? { ...s, kind: "write" as const } : s));
}

const removableOnlyWherePruned = (path: number): boolean => prunesReplacedBodies((PATHS[path] as PathSpec).type);

async function make(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null): Promise<Made> {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  return { header, body, id: recordCid(header).toString() };
}

async function build(steps: readonly Step[], blobs: readonly Uint8Array[] = []): Promise<Made[]> {
  const tips = PATHS.map(() => [] as Header[]);
  const out: Made[] = [];
  const held = (cid: Cid): Header | undefined => out.find((m) => m.id === cid.toString())?.header;
  for (const step of steps) {
    const spec = PATHS[step.path] as PathSpec;
    const own = tips[step.path] as Header[];
    const isFork = step.kind === "fork" && own.length > 0;
    let prev: Header[] = isFork ? (own[0] as Header).prev.map(held).filter((h): h is Header => h !== undefined) : [...own];
    const linked = step.link === undefined || step.link === step.path ? undefined : step.link;
    if (linked !== undefined && (PATHS[linked] as PathSpec).by === spec.by) prev = [...prev, ...(tips[linked] as Header[])];
    const at = prev.reduce((top, h) => Math.max(top, Number(h.at)), T) + 1 + step.bump;
    const blob = blobs.length > 0 ? blobs[step.val % blobs.length] : undefined;
    const body = step.kind === "remove" ? null : blob ? { val: step.val, file: blobRef(blob) } : { val: step.val };
    const made = await make(
      spec.signer,
      {
        by: spec.by,
        to: CITY,
        type: spec.type,
        key: spec.key,
        at,
        prev: [...new Set(prev.map((h) => recordCid(h).toString()))].map(Cid.parse),
      },
      body,
    );
    if (out.some((m) => m.id === made.id)) continue;
    out.push(made);
    if (isFork) own.push(made.header);
    else tips[step.path] = [made.header];
  }
  return out;
}

function blocksOf(made: readonly Made[]): ValueMap {
  const blocks: ValueMap = {};
  for (const m of made) if (m.body) blocks[bodyCid(m.body).toString()] = m.body;
  return blocks;
}

function send(opts: HostOptions, recs: readonly Made[], withBodies = true): Promise<Record<string, string>> {
  const request: ValueMap = { recs: recs.map((m) => m.header) };
  if (withBodies) request.blocks = blocksOf(recs);
  return deliver(opts, decode(encode(request)));
}

interface Plan {
  readonly order: readonly number[];
  readonly cuts: readonly number[];
  readonly late: readonly boolean[];
}

function planArb(n: number): fc.Arbitrary<Plan> {
  const indices = Array.from({ length: n }, (_, i) => i);
  return fc.record({
    order: fc.shuffledSubarray(indices, { minLength: n, maxLength: n }),
    cuts: fc.array(fc.integer({ min: 1, max: 4 }), { minLength: n, maxLength: n }),
    late: fc.array(fc.boolean(), { minLength: n, maxLength: n }),
  });
}

async function deliverPlanned(opts: HostOptions, made: readonly Made[], plan: Plan): Promise<void> {
  const ordered = plan.order.map((i) => made[i] as Made);
  let at = 0;
  let cut = 0;
  while (at < ordered.length) {
    const size = plan.cuts[cut++] ?? 1;
    const batch = ordered.slice(at, at + size);
    at += size;
    const inline = batch.filter((m) => !plan.late[made.indexOf(m)]);
    const request: ValueMap = { recs: batch.map((m) => m.header), blocks: blocksOf(inline) };
    await deliver(opts, decode(encode(request)));
  }
  await deliver(opts, decode(encode({ recs: [], blocks: blocksOf(made) })));
}

const ids = (recs: readonly Header[]): string[] => recs.map((h) => recordCid(h).toString());

function snapshot(storage: Storage, made: readonly Made[], people: readonly string[] = [ALICE, BOB]): unknown {
  const answers = people.map((by) => {
    const all = query(storage, { by, all: true, n: 10_000 }, { maxN: 10_000 });
    const current = query(storage, { by, n: 10_000 }, { maxN: 10_000 });
    const frontier = query(storage, { by, frontier: true, n: 10_000 }, { maxN: 10_000 });
    return {
      all: ids(all.recs),
      allBlocks: Object.keys((all.blocks as ValueMap | undefined) ?? {}).sort(),
      current: ids(current.recs),
      currentBlocks: Object.keys((current.blocks as ValueMap | undefined) ?? {}).sort(),
      frontier: ids(frontier.recs),
      items: storage.catalog
        .items({ by })
        .map((i) => `${i.timestamp}:${toHex(i.id)}`)
        .sort(),
    };
  });
  const records = made.map((m) => {
    const store = storage.existing(m.header.by);
    const cid = recordCid(m.header);
    return {
      id: m.id,
      held: store?.get(cid) !== undefined,
      gone: store?.isGone(cid) ?? false,
      body: m.header.body === null ? null : (store?.hasBody(m.header.body) ?? false),
    };
  });
  return { answers, records };
}

function pathState(storage: Storage, spec: Pick<PathSpec, "by" | "type" | "key">) {
  const store = storage.existing(spec.by);
  const atPath: Held[] = store ? store.atPath(spec.type, spec.key) : [];
  return resolvePath(atPath, storage.lookup);
}

describe("host record storage: delivery", () => {
  test("the same records end in the same state whatever the order, the batching, and whether a body comes with its header or later, where removals touch only types that prune replaced bodies", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(stepArb(removableOnlyWherePruned), { minLength: 1, maxLength: 12 })
          .chain((steps) => fc.tuple(fc.constant(steps), planArb(steps.length), planArb(steps.length))),
        async ([steps, first, second]) => {
          const made = await build(steps);
          const plans = [first, second].map((p) => ({ ...p, order: p.order.filter((i) => i < made.length) }));
          const states: unknown[] = [];
          for (const plan of plans) {
            const storage = openStorage();
            await deliverPlanned({ storage, keys: KEYS }, made, plan);
            states.push(snapshot(storage, made));
            closeStorage(storage);
          }
          const storage = openStorage();
          await send({ storage, keys: KEYS }, made);
          states.push(snapshot(storage, made));
          expect(states[0]).toEqual(states[2]);
          expect(states[1]).toEqual(states[2]);
        },
      ),
      { numRuns: 12 },
    );
  });

  test("delivering what the host already holds again answers ok, keeps nothing new, tells nobody, and changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 10 },
        ),
        fc.integer({ min: 1, max: 4 }),
        async (steps, size) => {
          const made = await build(steps);
          const storage = openStorage();
          let told = 0;
          const opts: HostOptions = { storage, keys: KEYS, kept: () => void told++ };
          for (let i = 0; i < made.length; i += size) {
            const stat = await send(opts, made.slice(i, i + size));
            expect(Object.values(stat).every((s) => s === "ok")).toBe(true);
          }
          const before = snapshot(storage, made);
          const top = storage.catalog.lastAdded();
          const toldBefore = told;
          for (let i = 0; i < made.length; i += size) {
            const stat = await send(opts, made.slice(i, i + size));
            expect(Object.values(stat).every((s) => s === "ok")).toBe(true);
          }
          expect(told).toBe(toldBefore);
          expect(storage.catalog.lastAdded()).toBe(top);
          expect(snapshot(storage, made)).toEqual(before);
        },
      ),
      { numRuns: 20 },
    );
  });

  test("what each path refers to, and its causal frontier, equal resolvePath from @pol/zu over the records held at the path", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 14 },
        ),
        planArb(14),
        async (steps, plan) => {
          const made = await build(steps);
          const storage = openStorage();
          await deliverPlanned({ storage, keys: KEYS }, made, { ...plan, order: plan.order.filter((i) => i < made.length) });
          for (const spec of PATHS) {
            const state = pathState(storage, spec);
            const current = query(storage, { by: spec.by, type: spec.type, key: spec.key });
            expect(ids(current.recs)).toEqual(state.refersTo ? [state.refersTo.cid.toString()] : []);
            const frontier = query(storage, { by: spec.by, type: spec.type, key: spec.key, frontier: true, n: 10_000 }, { maxN: 10_000 });
            expect(ids(frontier.recs)).toEqual(state.current.map((r) => r.cid.toString()));
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  test("pruning discards exactly the replaced bodies of pruning types: a body is gone only when an active record replaced its record, and every other body delivered is held", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(stepArb(removableOnlyWherePruned), { minLength: 1, maxLength: 14 })
          .chain((steps) => fc.tuple(fc.constant(steps), planArb(steps.length))),
        async ([steps, plan]) => {
          const made = await build(steps);
          const storage = openStorage();
          await deliverPlanned({ storage, keys: KEYS }, made, { ...plan, order: plan.order.filter((i) => i < made.length) });
          for (const m of made) {
            const body = m.header.body;
            if (body === null) continue;
            const state = pathState(storage, m.header);
            const isCurrent = state.current.some((r) => r.cid.toString() === m.id);
            const store = storage.existing(m.header.by);
            const replaced = prunesReplacedBodies(m.header.type) && !isCurrent;
            expect(store?.isGone(recordCid(m.header))).toBe(replaced);
            const sharedWithKept = made.some(
              (o) => o.header.by === m.header.by && o.header.body?.equals(body) && !store?.isGone(recordCid(o.header)),
            );
            expect(store?.hasBody(body)).toBe(!replaced || sharedWithKept);
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  test("a blob on disk is never removed while the record a path refers to still names it", async () => {
    const files = [utf8("blob-one"), utf8("blob-two"), utf8("blob-three")];
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 12 },
        ),
        async (steps) => {
          const made = await build(steps, files);
          const storage = openStorage();
          const opts: HostOptions = { storage, keys: KEYS };
          const onDisk = () =>
            new Set(
              files
                .map((f) => Cid.of(RAW, f))
                .filter((c) => existsSync(blobPath(storage.root, c)))
                .map(String),
            );
          for (const m of made) {
            const before = onDisk();
            await send(opts, [m]);
            for (const f of files) {
              const cid = Cid.of(RAW, f);
              await putBlob(opts, cid, new Response(f.slice()).body, f.length);
            }
            const after = onDisk();
            for (const spec of PATHS) {
              const refersTo = pathState(storage, spec).refersTo;
              if (!refersTo || refersTo.header.body === null) continue;
              const body = storage.existing(spec.by)?.getBody(refersTo.header.body);
              if (!body) continue;
              const file = (decode(body) as ValueMap).file as ValueMap | undefined;
              const ref = file?.ref;
              if (!(ref instanceof Cid)) continue;
              expect(before.has(ref.toString()) ? after.has(ref.toString()) : true).toBe(true);
            }
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  test("the bytes counted for a person stay what a fresh count from the database gives, through any deliveries and prunings", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 12 },
        ),
        fc.integer({ min: 1, max: 3 }),
        async (steps, size) => {
          const made = await build(steps);
          const root = tempRoot();
          const storage = openStorage(root);
          const warm = [storage.recordBytes(ALICE), storage.recordBytes(BOB)];
          expect(warm).toEqual([0, 0]);
          for (let i = 0; i < made.length; i += size) await send({ storage, keys: KEYS }, made.slice(i, i + size));
          const counted = [storage.recordBytes(ALICE), storage.recordBytes(BOB)];
          closeStorage(storage);
          const fresh = openStorage(root);
          expect(counted).toEqual([fresh.recordBytes(ALICE), fresh.recordBytes(BOB)]);
        },
      ),
      { numRuns: 15 },
    );
  });

  test("forgetting a person removes every trace of them and leaves what every other person's paths refer to as it was", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 12 },
        ),
        async (steps) => {
          const made = await build(steps);
          const storage = openStorage();
          await send({ storage, keys: KEYS }, made);
          const aliceBefore = snapshot(
            storage,
            made.filter((m) => m.header.by === ALICE),
            [ALICE],
          );
          storage.forget(BOB);
          expect(storage.dids()).not.toContain(BOB);
          expect(query(storage, { by: BOB, all: true }).recs).toEqual([]);
          expect(storage.catalog.items({ by: BOB })).toEqual([]);
          expect(storage.recordBytes(BOB)).toBe(0);
          for (const m of made.filter((x) => x.header.by === BOB)) expect(storage.catalog.get(recordCid(m.header))).toBeUndefined();
          expect(
            snapshot(
              storage,
              made.filter((m) => m.header.by === ALICE),
              [ALICE],
            ),
          ).toEqual(aliceBefore);
        },
      ),
      { numRuns: 15 },
    );
  });

  test("with the clock still, no more new people are let in than the burst allows; the rest are answered busy and nothing of theirs is kept", async () => {
    const alphabet = "abcdefghijklmnopqrstuvwxyz234567".split("");
    const didArb = fc.array(fc.constantFrom(...alphabet), { minLength: 24, maxLength: 24 }).map((cs) => `did:zu:${cs.join("")}`);
    await fc.assert(
      fc.asyncProperty(fc.uniqueArray(didArb, { minLength: 1, maxLength: 8 }), fc.integer({ min: 0, max: 5 }), async (people, burst) => {
        const keys = staticKeys(Object.fromEntries(people.map((did) => [did, [alice.pub]])));
        const storage = openStorage(tempRoot(), { newPeopleBurst: burst, newPeoplePerHour: 1 });
        let admitted = 0;
        for (const did of people) {
          const m = await make(alice, { by: did, to: CITY, type: "ev/event", key: "k", at: T }, { val: 1 });
          const stat = await send({ storage, keys }, [m]);
          if (stat[m.id] === "ok") admitted++;
          else expect(stat[m.id]).toBe("busy");
          const again = await make(alice, { by: did, to: CITY, type: "ev/event", key: "k2", at: T }, { val: 2 });
          expect((await send({ storage, keys }, [again]))[again.id]).toBe(stat[m.id]);
        }
        expect(admitted).toBe(Math.min(burst, people.length));
        expect(storage.dids().length).toBe(admitted);
      }),
      { numRuns: 20 },
    );
  });
});

describe("host record storage: reading", () => {
  test("paging with any page size visits every answer once, in the order of the whole answer, in each of the three modes", async () => {
    const filters = [{ by: ALICE }, { by: BOB }, { type: "ev/event" }, { type: "app/*" }, { type: "app/listing", to: CITY }];
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 14 },
        ),
        fc.integer({ min: 1, max: 4 }),
        fc.constantFrom(...filters),
        fc.constantFrom("current" as const, "all" as const, "frontier" as const),
        async (steps, n, filter, mode) => {
          const made = await build(steps);
          const storage = openStorage();
          await send({ storage, keys: KEYS }, made);
          const flags = mode === "all" ? { all: true } : mode === "frontier" ? { frontier: true } : {};
          const whole = query(storage, { ...filter, ...flags, n: 10_000 }, { maxN: 10_000 });
          const seen: Header[] = [];
          let from: string | undefined;
          for (let page = 0; page < 100; page++) {
            const answer = query(storage, { ...filter, ...flags, n, ...(from === undefined ? {} : { from }) });
            expect(answer.recs.length).toBeLessThanOrEqual(n);
            seen.push(...answer.recs);
            if (typeof answer.next !== "string") break;
            from = answer.next;
          }
          expect(ids(seen)).toEqual(ids(whole.recs));
          const held = seen.map((header) => ({ cid: recordCid(header), header }));
          expect([...held].sort(compareRecent).map((r) => r.cid.toString())).toEqual(ids(seen));
        },
      ),
      { numRuns: 20 },
    );
  });

  test("a kept set to compare is always the set read afresh, for any filter and any run of deliveries between comparisons", async () => {
    const filters = [
      { by: ALICE },
      { by: BOB },
      { type: "ev/event" },
      { type: "app/*" },
      { to: CITY, type: "app/listing" },
      { to: CITY, type: "app/listing", frontier: true },
      { by: ALICE, type: "ev/*", frontier: true },
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 12 },
        ),
        fc.array(fc.constantFrom(...filters), { minLength: 1, maxLength: 12 }),
        async (steps, asks) => {
          const made = await build(steps);
          const storage = openStorage();
          const sets = new DiffSets(storage, 1_000_000);
          for (let i = 0; i < made.length; i++) {
            await send({ storage, keys: KEYS }, [made[i] as Made]);
            const filter = asks[i % asks.length] as (typeof filters)[number];
            const kept = sets.view(filter);
            const fresh = diffSet(storage, filter);
            expect(kept.size).toBe(fresh.size);
            for (let j = 0; j < fresh.size; j++) {
              expect(kept.timestamp(j)).toBe(fresh.timestamp(j));
              expect(kept.id(j)).toEqual(fresh.id(j));
            }
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});

const printable = fc.string({ unit: fc.constantFrom(..."abcz019-/*._:%+ ".split("")), maxLength: 12 });
const int64 = fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n });

describe("host request parsing: arbitrary input is refused with the endpoint's own error or answered", () => {
  test("parseQuery gives a query or throws BadRequest for any list of parameters", () => {
    const names = fc.constantFrom("by", "to", "type", "key", "since", "until", "n", "from", "all", "frontier", "x");
    const values = fc.oneof(printable, int64.map(String), fc.constantFrom(ALICE, "ev/event", "app/*", "k", ""));
    fc.assert(
      fc.property(fc.array(fc.tuple(names, values), { maxLength: 8 }), (pairs) => {
        try {
          const q = parseQuery(new URLSearchParams(pairs));
          if (q.n !== undefined) expect(q.n >= 1 && q.n <= 10_000).toBe(true);
        } catch (err) {
          expect(err).toBeInstanceOf(BadRequest);
        }
      }),
      { numRuns: 200 },
    );
  });

  test("GET zu-recs, zu-diff and zu-cells answer every query string with a status below 500, cursors inside signed 64 bits included", async () => {
    const storage = openStorage();
    const made = await build([{ path: 2, kind: "write", val: 1, bump: 0, link: undefined }]);
    await send({ storage, keys: KEYS }, made);
    const handler = createHandler({ storage, keys: KEYS });
    const cid = (made[0] as Made).id;
    const names = fc.constantFrom("by", "to", "type", "key", "since", "until", "n", "from", "all", "frontier", "mode", "after", "slot");
    const values = fc.oneof(
      printable,
      int64.map(String),
      int64.map((at) => `${at}.${cid}`),
      fc.constantFrom(ALICE, "ev/event", "app/*", "frontier", "all", `.${cid}`, `x.${cid}`),
    );
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("zu-recs", "zu-diff", "zu-cells"),
        fc.array(fc.tuple(names, values), { maxLength: 6 }),
        async (path, pairs) => {
          const method = path === "zu-diff" ? "POST" : "GET";
          const url = `${HOST}/.well-known/${path}?${new URLSearchParams(pairs)}`;
          const res = await handler(new Request(url, method === "POST" ? { method, body: new Uint8Array([0x61]) } : { method }));
          expect(res.status).toBeLessThan(500);
        },
      ),
      { numRuns: 200 },
    );
  });

  const keyArb = fc.constantFrom(
    "recs",
    "blocks",
    "cells",
    "by",
    "to",
    "type",
    "key",
    "at",
    "prev",
    "body",
    "sig",
    "pub",
    "$type",
    "constructor",
    "toString",
  );
  const leafArb: fc.Arbitrary<Value> = fc.oneof(
    fc.constant(null),
    fc.boolean(),
    fc.integer(),
    int64,
    printable,
    fc.uint8Array({ maxLength: 8 }),
    fc.constantFrom(ALICE, CITY, "ev/event", "app/listing"),
  );
  const valueArb: fc.Arbitrary<Value> = fc.letrec<{ value: Value }>((tie) => ({
    value: fc.oneof(
      { depthSize: "small", withCrossShrink: true },
      leafArb,
      fc.array(tie("value"), { maxLength: 4 }),
      fc.dictionary(keyArb, tie("value"), { maxKeys: 5 }) as fc.Arbitrary<Value>,
    ),
  })).value;

  test("readDelivery keeps only blocks named by a DRISL CID of their own bytes, and refuses anything else with BadRequest", () => {
    const body = { val: 1 };
    const good = bodyCid(body).toString();
    fc.assert(
      fc.property(valueArb, fc.boolean(), (value, named) => {
        const request = named ? { recs: [], blocks: { [good]: body, x: value, [bodyCid({ val: 2 }).toString()]: value } } : value;
        try {
          const { blocks } = readDelivery(request);
          for (const [id, bytes] of blocks) {
            const cid = Cid.parse(id);
            expect(cid.codec).toBe(DRISL);
            expect(cid.matches(bytes)).toBe(true);
          }
          if (named) expect(blocks.has(good)).toBe(true);
        } catch (err) {
          expect(err).toBeInstanceOf(BadRequest);
        }
      }),
      { numRuns: 200 },
    );
  });

  test("POST zu-recs and zu-cells answer any DRISL value and any bytes with a status below 500, and keep nothing that does not check", async () => {
    const storage = openStorage();
    const handler = createHandler({ storage, keys: KEYS });
    const bodyArb = fc.oneof(
      valueArb.map((v) => encode(v)),
      fc.array(valueArb, { maxLength: 3 }).map((recs) => encode({ recs })),
      fc.array(fc.uint8Array({ maxLength: 40 }), { maxLength: 3 }).map((cells) => encode({ cells })),
      fc.uint8Array({ maxLength: 40 }),
    );
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("zu-recs", "zu-cells"), bodyArb, async (path, bytes) => {
        const res = await handler(new Request(`${HOST}/.well-known/${path}`, { method: "POST", body: bytes.slice() }));
        expect(res.status).toBeLessThan(500);
        expect(storage.catalog.lastAdded()).toBe(0);
        expect(storage.dids()).toEqual([]);
      }),
      { numRuns: 200 },
    );
  });

  test("POST zu-svc answers 404 for every call a service does not describe, with or without wards, and never throws", async () => {
    const d = service({ $type: "svc", v: 1, name: "echo", calls: { say: { args: { type: "map" }, ret: { type: "map" } } } });
    const services = new Services();
    services.load(CITY, provider(d, { say: async () => ({}) }, undefined, { say: { allows: () => true } }));
    const handler = createHandler({ storage: openStorage(), keys: KEYS, services });
    const callArb = fc
      .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz0123456789-".split("")), minLength: 1, maxLength: 12 })
      .filter((name) => name !== "say" && !(name in Object.prototype));
    await fc.assert(
      fc.asyncProperty(callArb, async (call) => {
        const res = await handler(new Request(`${HOST}/.well-known/zu-svc/echo/${call}`, { method: "POST", body: encode({}).slice() }));
        expect(res.status).toBe(404);
      }),
      { numRuns: 100 },
    );
  });
});

const signers = [alice, bob, secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"))] as const;
const CELL_OWNER = "did:web:alice.example";
const cellKeys = staticKeys({ [CELL_OWNER]: signers.map((s) => s.pub) });

interface CellOp {
  readonly actor: number;
  readonly base: number;
  readonly bump: number;
  readonly tomb: boolean;
}

const cellOpArb: fc.Arbitrary<CellOp> = fc.record({
  actor: fc.integer({ min: 0, max: 2 }),
  base: fc.integer({ min: -1, max: 15 }),
  bump: fc.integer({ min: 0, max: 1 }),
  tomb: fc.boolean(),
});

async function makeCells(ops: readonly CellOp[]): Promise<StateCell[]> {
  const out: StateCell[] = [];
  for (const op of ops) {
    const signer = signers[op.actor] as Signer;
    const base = op.base >= 0 && out.length > 0 ? out[op.base % out.length] : undefined;
    const vv: VersionVector = tickVv(base ? base.vv : {}, signer.pub);
    const at = Number(base?.at ?? 2_000) + op.bump;
    out.push(
      await signCell({ by: CELL_OWNER, slot: "s", vv, at, kv: 1, box: op.tomb ? null : new Uint8Array([out.length & 0xff]) }, signer),
    );
  }
  return out;
}

const cellId = (cell: StateCell): string => Cid.of(DRISL, encode(cell)).toString();
const byRecency = (a: StateCell, b: StateCell): number => {
  const at = BigInt(a.at) - BigInt(b.at);
  return at !== 0n ? (at > 0n ? 1 : -1) : Cid.of(DRISL, encode(a)).compare(Cid.of(DRISL, encode(b)));
};

describe("host state cells", () => {
  test("the stored cells of a slot are always compactAntichain over everything delivered, whatever the order and with repeats", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(cellOpArb, { minLength: 1, maxLength: 12 }),
        fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 24 }),
        async (ops, picks) => {
          const cells = await makeCells(ops);
          const storage = openStorage();
          const delivered: StateCell[] = [];
          for (const pick of picks) {
            const cell = cells[pick % cells.length] as StateCell;
            delivered.push(cell);
            await deliverCells({ storage, keys: cellKeys }, { cells: [encode(cell)] });
            const stored = storage.catalog.listCells(CELL_OWNER, 0, "s").cells.map((b) => decodeCell(b) as StateCell);
            const expected = compactAntichain(delivered, (c) => c.vv, byRecency);
            expect(stored.map(cellId).sort()).toEqual(expected.map(cellId).sort());
            for (const a of stored) for (const b of stored) if (a !== b) expect(vvOrder(a.vv, b.vv)).toBe("concurrent");
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  test("the cell sequence of a writer moves up by one for each cell kept and never otherwise, and a listing after s holds only what was kept after s", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(cellOpArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 16 }),
        async (ops, picks) => {
          const cells = await makeCells(ops);
          const storage = openStorage();
          const keptAt = new Map<string, number>();
          let seq = 0;
          for (const pick of picks) {
            const cell = cells[pick % cells.length] as StateCell;
            const before = storage.catalog.listCells(CELL_OWNER, 0).cells.map((b) => cellId(decodeCell(b) as StateCell));
            await deliverCells({ storage, keys: cellKeys }, { cells: [encode(cell)] });
            const listing = storage.catalog.listCells(CELL_OWNER, 0);
            const now = listing.cells.map((b) => cellId(decodeCell(b) as StateCell));
            const isKept = !before.includes(cellId(cell)) && now.includes(cellId(cell));
            expect(listing.seq).toBe(isKept ? seq + 1 : seq);
            seq = listing.seq;
            if (isKept) keptAt.set(cellId(cell), seq);
            for (let after = 0; after <= seq; after++) {
              const later = storage.catalog.listCells(CELL_OWNER, after).cells.map((b) => cellId(decodeCell(b) as StateCell));
              expect(later.sort()).toEqual(now.filter((id) => (keptAt.get(id) ?? 0) > after).sort());
            }
          }
        },
      ),
      { numRuns: 15 },
    );
  });
});
