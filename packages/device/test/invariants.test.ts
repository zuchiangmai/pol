import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deliverCells, parseDiffFilter, query, Storage, staticKeys } from "@pol/host";
import {
  Cid,
  compactAntichain,
  compareRecent,
  DRISL,
  decodeCell,
  encode,
  fromHex,
  type Header,
  prunesReplacedBodies,
  type RecordInput,
  recordCid,
  type Signer,
  type StateCell,
  secretKeySigner,
  signCell,
  tickVv,
  toHex,
  type ValueMap,
  vvOrder,
} from "@pol/zu";
import { Context } from "cordis";
import fc from "fast-check";
import { afterEach, describe, expect, test } from "vitest";
import {
  CellStore,
  KeyService,
  LinkService,
  type RecordClient,
  type RecordQuery,
  RecordClient as Records,
  reconcile,
  selfKey,
} from "../src/index.ts";
import { openNodeRecordDb } from "../src/node-storage.ts";
import { covers, idOf, mayHoldRecord, paramsOf, type RecordHint, type SyncSet, setOf, setsOverlap } from "../src/sync-set.ts";
import { ALICE, alice, BOB, bob, CITY, LINK, type Made, make, type Rig, rig, STORE, T } from "./rig.ts";

const rigs: Rig[] = [];
const contexts: Context[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const r of rigs.splice(0)) await r.stop();
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function storeOnly(): Promise<Rig> {
  const r = await rig({ storeOnly: true });
  rigs.push(r);
  return r;
}

async function stopRig(r: Rig): Promise<void> {
  rigs.splice(rigs.indexOf(r), 1);
  await r.stop();
}

const SIGNERS: Readonly<Record<string, Signer>> = { [ALICE]: alice, [BOB]: bob };

async function sqliteDevice(): Promise<RecordClient> {
  const dir = mkdtempSync(join(tmpdir(), "pol-device-inv-"));
  dirs.push(dir);
  const db = openNodeRecordDb(join(dir, "records.db"));
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => SIGNERS[by]?.pub === pub);
  ctx.on("store/db", () => db);
  ctx.on("link/fetch", () => Promise.reject(new TypeError("offline")));
  await ctx.use(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice, self: selfKey(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")) });
  await ctx.use(LinkService, LINK);
  await ctx.use(Records, STORE);
  return ctx.store;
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
}

function stepArb(removable: (path: number) => boolean): fc.Arbitrary<Step> {
  return fc
    .record({
      path: fc.integer({ min: 0, max: PATHS.length - 1 }),
      kind: fc.constantFrom("write" as const, "fork" as const, "remove" as const),
      val: fc.integer({ min: 0, max: 3 }),
      bump: fc.integer({ min: 0, max: 1 }),
    })
    .map((s) => (s.kind === "remove" && !removable(s.path) ? { ...s, kind: "write" as const } : s));
}

async function build(steps: readonly Step[]): Promise<Made[]> {
  const tips = PATHS.map(() => [] as Header[]);
  const out: Made[] = [];
  const held = (cid: Cid): Header | undefined => out.find((m) => m.id === cid.toString())?.header;
  for (const step of steps) {
    const spec = PATHS[step.path] as PathSpec;
    const own = tips[step.path] as Header[];
    const isFork = step.kind === "fork" && own.length > 0;
    const prev = isFork ? (own[0] as Header).prev.map(held).filter((h): h is Header => h !== undefined) : own;
    const at = prev.reduce((top, h) => Math.max(top, Number(h.at)), T) + 1 + step.bump;
    const input: Omit<RecordInput, "body"> = {
      by: spec.by,
      to: CITY,
      type: spec.type,
      key: spec.key,
      at,
      prev: prev.map((h) => recordCid(h)),
    };
    const made = await make(spec.signer, input, step.kind === "remove" ? null : { val: step.val, n: out.length });
    if (out.some((m) => m.id === made.id)) continue;
    out.push(made);
    if (isFork) own.push(made.header);
    else tips[step.path] = [made.header];
  }
  return out;
}

const arrival = (m: Made, withBody = true) => (m.body && withBody ? { header: m.header, body: m.body } : { header: m.header });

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

const pathOf = (m: Made): string => `${m.header.by} ${m.header.type} ${m.header.key}`;

function inPathOrder(made: readonly Made[], shuffled: readonly Made[]): Made[] {
  const queues = new Map<string, Made[]>();
  for (const m of made) queues.set(pathOf(m), [...(queues.get(pathOf(m)) ?? []), m]);
  return shuffled.map((m) => queues.get(pathOf(m))?.shift() as Made);
}

async function acceptPlanned(store: RecordClient, made: readonly Made[], plan: Plan, inOrder: boolean): Promise<void> {
  const shuffled = plan.order.filter((i) => i < made.length).map((i) => made[i] as Made);
  const ordered = inOrder ? inPathOrder(made, shuffled) : shuffled;
  let at = 0;
  let cut = 0;
  while (at < ordered.length) {
    const size = plan.cuts[cut++] ?? 1;
    const batch = ordered.slice(at, at + size);
    at += size;
    await store.acceptAll(batch.map((m) => arrival(m, inOrder || !plan.late[made.indexOf(m)])));
  }
  await store.keepBodies(made.filter((m) => m.body).map((m) => arrival(m)));
}

const hexItems = (items: readonly { timestamp: number | bigint; id: Uint8Array }[]): string[] =>
  items.map((i) => `${i.timestamp}:${toHex(i.id)}`).sort();

async function deviceState(store: RecordClient, bodies = true): Promise<unknown> {
  const out: unknown[] = [];
  for (const by of [ALICE, BOB]) {
    const all = await store.query({ by, all: true });
    out.push({
      all: all.map((r) => [r.cid.toString(), r.body === undefined || !bodies ? null : JSON.stringify(r.body)]),
      current: (await store.query({ by })).map((r) => r.cid.toString()),
      frontier: hexItems(await store.frontierItems({ by })),
      items: hexItems(await store.items({ by })),
    });
  }
  return out;
}

describe("device record store", () => {
  test("an in-memory device and a SQLite device given the same records in any order and batching, bodies with headers or later, hold the same records, current versions, frontier and items, and the same bodies when each path arrives in the order it was written with its bodies", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(
            stepArb(() => true),
            { minLength: 1, maxLength: 10 },
          )
          .chain((steps) => fc.tuple(fc.constant(steps), planArb(steps.length), planArb(steps.length), fc.boolean())),
        async ([steps, first, second, inOrder]) => {
          const made = await build(steps);
          const r = await storeOnly();
          await acceptPlanned(r.device.store, made, first, inOrder);
          const other = await sqliteDevice();
          await acceptPlanned(other, made, second, inOrder);
          expect(await deviceState(other, inOrder)).toEqual(await deviceState(r.device.store, inOrder));
          await stopRig(r);
        },
      ),
      { numRuns: 20 },
    );
  });

  test("a device and a host given the same records agree on what each path refers to, on the causal frontier and on the items to compare; when each path arrives in the order it was written with its bodies the device serves every body the host serves and beyond them only bodies of direct parents of current versions on paths that prune", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc
          .array(
            stepArb(() => true),
            { minLength: 1, maxLength: 10 },
          )
          .chain((steps) => fc.tuple(fc.constant(steps), planArb(steps.length), fc.boolean())),
        async ([steps, plan, inOrder]) => {
          const made = await build(steps);
          const r = await storeOnly();
          await acceptPlanned(r.device.store, made, plan, inOrder);
          await r.hostGets(...made);
          const store = r.device.store;
          const currentParents = new Set<string>();
          for (const spec of PATHS) {
            const host = query(r.storage, { by: spec.by, type: spec.type, key: spec.key });
            const device = await store.query({ by: spec.by, type: spec.type, key: spec.key });
            expect(device.map((h) => h.cid.toString())).toEqual(host.recs.map((h) => recordCid(h).toString()));
            for (const h of device) for (const p of h.header.prev) currentParents.add(p.toString());
          }
          for (const by of [ALICE, BOB]) {
            expect(hexItems(await store.frontierItems({ by }))).toEqual(hexItems(r.storage.catalog.frontierItems({ by })));
            expect(hexItems(await store.items({ by }))).toEqual(hexItems(r.storage.catalog.items({ by })));
            const hostAll = query(r.storage, { by, all: true, n: 10_000 }, { maxN: 10_000 });
            const served = new Set(Object.keys((hostAll.blocks as ValueMap | undefined) ?? {}));
            const hostServes = new Set(
              hostAll.recs.filter((h) => h.body !== null && served.has(h.body.toString())).map((h) => recordCid(h).toString()),
            );
            const deviceAll = await store.query({ by, all: true });
            expect(deviceAll.map((h) => h.cid.toString())).toEqual(hostAll.recs.map((h) => recordCid(h).toString()));
            if (!inOrder) continue;
            for (const held of deviceAll) {
              const id = held.cid.toString();
              if (hostServes.has(id)) expect(held.body).toBeDefined();
              else if (held.body !== undefined) {
                expect(prunesReplacedBodies(held.header.type)).toBe(true);
                expect(currentParents.has(id)).toBe(true);
              }
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  test("accepting what the device already holds again answers held for each record and changes nothing", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 10 },
        ),
        fc.integer({ min: 1, max: 4 }),
        async (steps, size) => {
          const made = await build(steps);
          const r = await storeOnly();
          const store = r.device.store;
          for (let i = 0; i < made.length; i += size) {
            const taken = await store.acceptAll(made.slice(i, i + size).map((m) => arrival(m)));
            expect(taken.every((t) => t === "kept")).toBe(true);
          }
          const before = await deviceState(store);
          for (let i = 0; i < made.length; i += size) {
            const taken = await store.acceptAll(made.slice(i, i + size).map((m) => arrival(m)));
            expect(taken.every((t) => t === "held")).toBe(true);
          }
          expect(await deviceState(store)).toEqual(before);
        },
      ),
      { numRuns: 20 },
    );
  });

  test("a record written on this device stays held and waiting for the host whatever records arrive from elsewhere around it, its own person's included", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 10 },
        ),
        fc.array(fc.record({ path: fc.integer({ min: 0, max: 2 }), after: fc.nat({ max: 12 }) }), { minLength: 1, maxLength: 4 }),
        async (steps, writes) => {
          const made = await build(steps);
          const r = await storeOnly();
          const store = r.device.store;
          const mine: Header[] = [];
          let given = 0;
          for (const w of [...writes].sort((a, b) => a.after - b.after)) {
            const upTo = Math.min(made.length, w.after);
            if (upTo > given) {
              await store.acceptAll(made.slice(given, upTo).map((m) => arrival(m)));
              given = upTo;
            }
            const spec = PATHS[w.path] as PathSpec;
            mine.push(
              await r.granted([spec.type], (s) =>
                s.write({ type: spec.type, key: spec.key, body: { mine: mine.length }, to: CITY, at: T }),
              ),
            );
          }
          await store.acceptAll(made.slice(given).map((m) => arrival(m)));
          const waiting = new Set(store.pending().map((e) => e.id));
          const all = new Set((await store.query({ by: ALICE, all: true })).map((h) => h.cid.toString()));
          for (const h of mine) {
            const id = recordCid(h).toString();
            expect(store.has(id)).toBe(true);
            expect(waiting.has(id)).toBe(true);
            expect(all.has(id)).toBe(true);
          }
          expect(store.pending().map((e) => e.id)).toEqual(mine.map((h) => recordCid(h).toString()));
        },
      ),
      { numRuns: 20 },
    );
  });

  test("paging a local query with any limit and the cursor of the last answer visits every answer once, most recent first", async () => {
    const filters: RecordQuery[] = [{ by: ALICE }, { by: BOB }, { type: "ev/event" }, { type: "app/*" }, { to: CITY, type: "app/listing" }];
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          stepArb(() => true),
          { minLength: 1, maxLength: 12 },
        ),
        fc.integer({ min: 1, max: 4 }),
        fc.constantFrom(...filters),
        fc.boolean(),
        async (steps, limit, filter, all) => {
          const made = await build(steps);
          const r = await storeOnly();
          const store = r.device.store;
          await store.acceptAll(made.map((m) => arrival(m)));
          const whole = await store.query({ ...filter, ...(all ? { all } : {}) });
          const seen: string[] = [];
          let from: string | undefined;
          for (let page = 0; page < 100; page++) {
            const answer = await store.query({ ...filter, ...(all ? { all } : {}), limit, ...(from === undefined ? {} : { from }) });
            expect(answer.length).toBeLessThanOrEqual(limit);
            seen.push(...answer.map((h) => h.cid.toString()));
            const last = answer.at(-1);
            if (answer.length < limit || !last) break;
            from = `${last.header.at}.${last.cid}`;
          }
          expect(seen).toEqual(whole.map((h) => h.cid.toString()));
          expect([...whole].sort((a, b) => compareRecent(a, b)).map((h) => h.cid.toString())).toEqual(seen);
        },
      ),
      { numRuns: 20 },
    );
  });

  test("a local query given any cursor text answers without throwing, and only with records strictly after a well-formed cursor", async () => {
    const r = await storeOnly();
    const store = r.device.store;
    const made = await build([0, 1, 2, 3].map((path) => ({ path, kind: "write" as const, val: path, bump: path % 2 })));
    await store.acceptAll(made.map((m) => arrival(m)));
    const cid = (made[0] as Made).id;
    const textArb = fc.oneof(
      fc.string({ unit: fc.constantFrom(..."0123456789-.x abz".split("")), maxLength: 30 }),
      fc.bigInt({ min: -(2n ** 70n), max: 2n ** 70n }).map((at) => `${at}.${cid}`),
      fc.constantFrom(`.${cid}`, `0x10.${cid}`, ` 1.${cid}`, `${T + 2}.`, `${2n ** 63n}.${cid}`),
    );
    await fc.assert(
      fc.asyncProperty(textArb, fc.boolean(), async (from, all) => {
        const answer = await store.query({ by: ALICE, from, ...(all ? { all } : {}) });
        const dot = from.indexOf(".");
        const at = /^-?(0|[1-9][0-9]*)$/.test(from.slice(0, dot)) ? BigInt(from.slice(0, dot)) : undefined;
        for (const h of answer) {
          expect(at).toBeDefined();
          expect(BigInt(h.header.at) <= (at as bigint)).toBe(true);
        }
      }),
      { numRuns: 150 },
    );
  });

  test("takeCell answers false for any bytes that are not a cell signed by a current key, and never throws", async () => {
    const r = await storeOnly();
    const store = r.device.store;
    const good = await signCell({ by: ALICE, slot: "s", vv: tickVv({}, alice.pub), at: 1, kv: 1, box: null }, alice);
    const forged = await signCell({ by: ALICE, slot: "s", vv: tickVv({}, bob.pub), at: 1, kv: 1, box: null }, bob);
    const bytesArb = fc.oneof(
      fc.uint8Array({ maxLength: 60 }),
      fc.integer({ min: 0, max: encode(good).length - 1 }).map((cut) => encode(good).slice(0, cut)),
      fc.constant(encode(forged)),
      fc.constant(encode({ ...good, slot: "other" })),
    );
    await fc.assert(
      fc.asyncProperty(bytesArb, async (bytes) => {
        expect(await store.takeCell(bytes)).toBe(false);
        expect(store.cellAntichain(ALICE, "other")).toEqual([]);
      }),
      { numRuns: 150 },
    );
    expect(await store.takeCell(encode(good))).toBe(true);
    expect(await store.takeCell(encode(good))).toBe(false);
  });
});

const actors = [alice, bob, secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"))] as const;
const OWNER = "did:web:alice.example";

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

async function makeCells(ops: readonly CellOp[], by = OWNER, slot = "s"): Promise<StateCell[]> {
  const out: StateCell[] = [];
  for (const op of ops) {
    const signer = actors[op.actor] as Signer;
    const base = op.base >= 0 && out.length > 0 ? out[op.base % out.length] : undefined;
    const at = Number(base?.at ?? 2_000) + op.bump;
    const box = op.tomb ? null : new Uint8Array([out.length & 0xff]);
    out.push(await signCell({ by, slot, vv: tickVv(base ? base.vv : {}, signer.pub), at, kv: 1, box }, signer));
  }
  return out;
}

const cellId = (cell: StateCell): string => Cid.of(DRISL, encode(cell)).toString();
const byRecency = (a: StateCell, b: StateCell): number => {
  const at = BigInt(a.at) - BigInt(b.at);
  return at !== 0n ? (at > 0n ? 1 : -1) : Cid.of(DRISL, encode(a)).compare(Cid.of(DRISL, encode(b)));
};

describe("device state cells", () => {
  test("the antichain of a slot is compactAntichain over every cell put, in any order with repeats, newest first", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(cellOpArb, { minLength: 1, maxLength: 12 }),
        fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 24 }),
        async (ops, picks) => {
          const cells = await makeCells(ops);
          const store = new CellStore();
          const put: StateCell[] = [];
          for (const pick of picks) {
            const cell = cells[pick % cells.length] as StateCell;
            put.push(cell);
            store.put(cell, encode(cell), false);
            const chain = store.antichain(OWNER, "s");
            expect(chain.map(cellId).sort()).toEqual(
              compactAntichain(put, (c) => c.vv, byRecency)
                .map(cellId)
                .sort(),
            );
            expect([...chain].sort((a, b) => byRecency(b, a))).toEqual(chain);
            for (const a of chain) for (const b of chain) if (a !== b) expect(vvOrder(a.vv, b.vv)).toBe("concurrent");
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  test("the device keeps for a slot exactly the cells the host keeps for the same cells in any order", async () => {
    const keys = staticKeys({ [OWNER]: actors.map((s) => s.pub) });
    await fc.assert(
      fc.asyncProperty(
        fc.array(cellOpArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 16 }),
        fc.array(fc.nat({ max: 40 }), { minLength: 1, maxLength: 16 }),
        async (ops, hostPicks, devicePicks) => {
          const cells = await makeCells(ops);
          const order = (picks: readonly number[]) => [...picks.map((p) => cells[p % cells.length] as StateCell), ...cells];
          const root = mkdtempSync(join(tmpdir(), "pol-device-inv-"));
          const storage = new Storage(root, { now: () => T });
          try {
            for (const cell of order(hostPicks)) await deliverCells({ storage, keys }, { cells: [encode(cell)] });
            const store = new CellStore();
            for (const cell of order(devicePicks)) store.put(cell, encode(cell), false);
            const host = storage.catalog.listCells(OWNER, 0, "s").cells.map((b) => cellId(decodeCell(b) as StateCell));
            expect(store.antichain(OWNER, "s").map(cellId).sort()).toEqual(host.sort());
          } finally {
            storage.close();
            rmSync(root, { recursive: true, force: true });
          }
        },
      ),
      { numRuns: 15 },
    );
  });

  test("a cell put as settled is never waiting again, and what waits is always in the antichain", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(cellOpArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.record({ pick: fc.nat({ max: 40 }), pending: fc.boolean(), settle: fc.boolean() }), { minLength: 1, maxLength: 20 }),
        async (ops, puts) => {
          const cells = await makeCells(ops);
          const store = new CellStore();
          const settled = new Set<string>();
          for (const { pick, pending, settle } of puts) {
            const cell = cells[pick % cells.length] as StateCell;
            const { cid } = store.put(cell, encode(cell), pending);
            if (!pending) settled.add(cid.toString());
            if (settle) {
              store.markSettled(cid.toString());
              settled.add(cid.toString());
            }
            const chain = new Set(store.antichain(OWNER, "s").map(cellId));
            for (const entry of store.pending()) {
              expect(settled.has(entry.id)).toBe(false);
              expect(chain.has(entry.id)).toBe(true);
            }
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  test("the cell watermark of a writer only moves up, and forgetting one writer leaves every other writer's cells and watermark, a writer named by a prefix of it included", async () => {
    const writers = ["did:web:a.example", "did:web:a.example:x", "did:web:b.example"];
    const cellsOf = await Promise.all(writers.map((by) => makeCells([{ actor: 0, base: -1, bump: 0, tomb: false }], by)));
    await fc.assert(
      fc.property(
        fc.array(fc.tuple(fc.integer({ min: 0, max: 2 }), fc.integer({ min: -5, max: 50 })), { maxLength: 20 }),
        fc.integer({ min: 0, max: 2 }),
        (seqs, gone) => {
          const store = new CellStore();
          for (const cells of cellsOf) for (const cell of cells) store.put(cell, encode(cell), false);
          const top = writers.map(() => 0);
          for (const [w, seq] of seqs) {
            const by = writers[w] as string;
            const before = store.seqOf(by);
            store.setSeq(by, seq);
            top[w] = Math.max(top[w] as number, seq);
            expect(store.seqOf(by)).toBe(Math.max(before, seq));
            expect(store.seqOf(by)).toBe(top[w]);
          }
          store.forget(writers[gone] as string);
          for (const [i, by] of writers.entries()) {
            expect(store.antichain(by, "s").length).toBe(i === gone ? 0 : 1);
            expect(store.seqOf(by)).toBe(i === gone ? 0 : top[i]);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

const didArb = fc.constantFrom(ALICE, BOB, CITY);
const typeArb = fc.constantFrom("ev/event", "ev/*", "app/listing", "app/*", "me/box");
const windowArb = fc.option(fc.integer({ min: 0, max: 20 }), { nil: undefined });
const setArb: fc.Arbitrary<SyncSet> = fc
  .record({
    by: fc.option(didArb, { nil: undefined }),
    to: fc.option(didArb, { nil: undefined }),
    type: fc.option(typeArb, { nil: undefined }),
    since: windowArb,
    until: windowArb,
  })
  .map((s) => Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined)) as SyncSet);
const recordArb: fc.Arbitrary<RecordHint & { readonly at: number }> = fc
  .record({
    by: didArb,
    to: fc.option(didArb, { nil: undefined }),
    type: fc.constantFrom("ev/event", "ev/other", "app/listing", "me/box"),
    at: fc.integer({ min: 0, max: 20 }),
  })
  .map(({ to, ...rest }) => (to === undefined ? rest : { ...rest, to }));

describe("device sync sets", () => {
  test("covers is reflexive and transitive, and a set covering another may hold every record the other may hold", () => {
    fc.assert(
      fc.property(setArb, setArb, setArb, recordArb, (a, b, c, record) => {
        expect(covers(a, a)).toBe(true);
        if (covers(a, b) && covers(b, c)) expect(covers(a, c)).toBe(true);
        if (covers(a, b) && mayHoldRecord(b, record)) expect(mayHoldRecord(a, record)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  test("setsOverlap is symmetric and true whenever some record may be in both sets", () => {
    fc.assert(
      fc.property(setArb, setArb, recordArb, (a, b, record) => {
        expect(setsOverlap(a, b)).toBe(setsOverlap(b, a));
        if (mayHoldRecord(a, record) && mayHoldRecord(b, record)) expect(setsOverlap(a, b)).toBe(true);
      }),
      { numRuns: 200 },
    );
  });

  test("idOf names two sets alike exactly when they are the same set", () => {
    fc.assert(
      fc.property(setArb, setArb, (a, b) => {
        expect(idOf(a) === idOf(b)).toBe(JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort()));
      }),
      { numRuns: 200 },
    );
  });

  test("the set of a query may hold every record the query matches, and the host reads the parameters of a set back as the same set", () => {
    const queryArb = fc.record({
      by: fc.option(didArb, { nil: undefined }),
      to: fc.option(didArb, { nil: undefined }),
      type: fc.option(typeArb, { nil: undefined }),
      since: fc.option(fc.integer({ min: -5, max: 20 }), { nil: undefined }),
      until: fc.option(fc.integer({ min: -5, max: 20 }), { nil: undefined }),
    });
    fc.assert(
      fc.property(queryArb, recordArb, (raw, record) => {
        const q = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined)) as RecordQuery;
        const set = setOf(q);
        if (!set) return;
        const matched =
          (q.by === undefined || q.by === record.by) &&
          (q.to === undefined || q.to === record.to) &&
          (q.type === undefined || (q.type.endsWith("/*") ? record.type.startsWith(q.type.slice(0, -1)) : q.type === record.type)) &&
          (q.since === undefined || record.at >= Number(q.since)) &&
          (q.until === undefined || record.at < Number(q.until));
        if (matched) expect(mayHoldRecord(set, record)).toBe(true);
        const read = parseDiffFilter(paramsOf(set));
        expect({
          ...read,
          ...(read.since === undefined ? {} : { since: Number(read.since) }),
          ...(read.until === undefined ? {} : { until: Number(read.until) }),
        }).toEqual(set);
      }),
      { numRuns: 200 },
    );
  });

  test("reconcile adds what the host lists and the device lacks and drops what the device bridges and the host no longer lists", () => {
    const nameArb = fc
      .string({ unit: fc.constantFrom(..."abcdefghijklmnopqrstuvwxyz-".split("")), minLength: 1, maxLength: 8 })
      .filter((n) => !(n in Object.prototype));
    const spec = Cid.of(DRISL, encode({ any: 1 }));
    fc.assert(
      fc.property(fc.uniqueArray(nameArb, { maxLength: 6 }), fc.uniqueArray(nameArb, { maxLength: 6 }), (bridged, listed) => {
        const plan = reconcile(new Map(bridged.map((n) => [n, spec])), Object.fromEntries(listed.map((n) => [n, spec])));
        expect([...plan.add].sort()).toEqual(listed.filter((n) => !bridged.includes(n)).sort());
        expect([...plan.drop].sort()).toEqual(bridged.filter((n) => !listed.includes(n)).sort());
      }),
      { numRuns: 200 },
    );
  });
});
