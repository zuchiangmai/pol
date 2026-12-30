import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dispatchOnce, prepareApplied } from "../src/client/db/applied.ts";
import { createHandlers, type Handlers, openPrepared } from "../src/client/db/handlers.ts";
import { OPS } from "../src/client/db/ops.ts";
import { dispatch, type HandlerMap, type Reply, type Wire } from "../src/client/db/rpc.ts";
import { initLibrary } from "../src/client/lib/health/db/library.ts";
import { plainSchema } from "../src/client/lib/health/db/merge.ts";
import { type NodeDb, nodeDb } from "./sqlite.ts";

const T = Date.UTC(2026, 4, 2, 1, 0, 0);
const HOUR = 3_600_000;
const TZ = 480;
const TAB = "tab-a";
const S1 = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a51";
const S2 = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a52";
const M1 = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a53";
const M2 = "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a54";
const RAW = new TextEncoder().encode("# Heart\n\nThe heart moves blood.\n\n## Rate\n\nA resting rate is often between 60 and 100.\n");
const PACK = "heart.basics";
const DYNAMO = JSON.parse(readFileSync(join(import.meta.dirname, "fixtures", "ingest", "dynamo-result.json"), "utf8")) as {
  id: string;
  device: string;
  at: number;
  tz: number;
  obs: { t: number }[];
};
const SURVEY = { smoking: "never", diabetes: "no", bpMed: "no", lipidMed: "no", known: "no", fh: "no", ckd: "no", family: "no" } as const;

type Op = keyof Handlers;
type Step = { op: Op; args?: unknown };
type Ctx = { reply: Map<Op, unknown>; sha: string };

function world() {
  const main = nodeDb();
  const lib = nodeDb();
  openPrepared(main, { now: T });
  initLibrary(lib);
  prepareApplied(main, T);
  prepareApplied(lib, T);
  const handlers: HandlerMap = Object.fromEntries(Object.entries(createHandlers(main, { now: () => T, library: lib })));
  return { main, lib, handlers };
}

const hr = (dt: number, v: number) => ({ metric: "loinc:8867-4", start_ms: T - dt, tz_min: TZ, value: v, unit: "/min" });

const SETUP = (h: HandlerMap): Ctx => {
  const sha = "a".repeat(64);
  const review = h.ingestOcr?.({ sha, source: "text", items: [], text: "Glucose 97 mg/dL", at: T, tz: TZ, dated: true }) as {
    importId: number;
  };
  const second = h.ingestOcr?.({
    sha: "b".repeat(64),
    source: "text",
    items: [],
    text: "Glucose 99 mg/dL",
    at: T,
    tz: TZ,
    dated: true,
  }) as {
    importId: number;
  };
  return { reply: new Map<Op, unknown>([["ingestOcr", [review.importId, second.importId]]]), sha };
};

const ids = (c: Ctx): [number, number] => c.reply.get("ingestOcr") as [number, number];

const STEPS: ((c: Ctx) => Step)[] = [
  () => ({
    op: "enterManual",
    args: {
      entries: [
        { metric: "loinc:2093-3", value: 5.6, unit: "mmol/L", at: { ms: T - HOUR, tz_min: TZ } },
        { metric: "x:waist_circumference", value: 88, unit: "cm", at: { ms: T - HOUR, tz_min: TZ } },
      ],
    },
  }),
  () => ({
    op: "editManual",
    args: {
      key: { code: "loinc:2093-3", start_ms: T - HOUR },
      entry: { metric: "loinc:2093-3", value: 5.8, unit: "mmol/L", at: { ms: T - HOUR, tz_min: TZ } },
    },
  }),
  () => ({ op: "removeManual", args: { key: { code: "x:waist_circumference", start_ms: T - HOUR } } }),
  () => ({
    op: "ingest",
    args: {
      doc: {
        v: 1,
        id: DYNAMO.id,
        src: `lab:${DYNAMO.device}`,
        at: DYNAMO.obs[0]?.t ?? DYNAMO.at,
        tz: DYNAMO.tz,
        obs: DYNAMO.obs,
        uid: "c".repeat(64),
      },
    },
  }),
  () => ({ op: "importLink", args: { connector: "whoop", userId: "u-1", rows: [hr(3 * HOUR, 61), hr(2 * HOUR, 64)] } }),
  () => ({ op: "importLink", args: { connector: "oura", userId: "u-2", rows: [hr(5 * HOUR, 58)] } }),
  () => ({
    op: "importRoom",
    args: {
      room: "room-1",
      name: "Room",
      stay: "A".repeat(22),
      rows: [{ ...hr(HOUR / 2, 31), metric: "x:bed_temperature", unit: "Cel", side: "left" }],
    },
  }),
  () => ({
    op: "importRoom",
    args: {
      room: "room-2",
      name: "Room 2",
      stay: "B".repeat(22),
      rows: [{ ...hr(HOUR / 3, 22), metric: "x:room_temperature", unit: "Cel" }],
    },
  }),
  () => ({ op: "eraseRoomStay", args: { stay: "B".repeat(22) } }),
  () => ({ op: "setRoomFirst", args: { room: "room-1", side: "left", first: true, set_at: String(BigInt(T) << 16n), set_by: "t" } }),
  (c) => ({
    op: "renameReview",
    args: { importId: ids(c)[0], picks: [{ name: "Glucose", named: "Glucose" }] },
  }),
  (c) => ({
    op: "confirmReview",
    args: {
      importId: ids(c)[0],
      rows: [{ metric: "loinc:2345-7", start_ms: T, tz_min: TZ, value: 97, unit: "mg/dL" }],
      text: "Glucose 97 mg/dL",
    },
  }),
  (c) => ({ op: "discardReview", args: { importId: ids(c)[1] } }),
  () => ({ op: "chatAdd", args: { session_uid: S1, uid: M1, role: "user", blocks: JSON.stringify([{ type: "text", text: "hello" }]) } }),
  () => ({ op: "chatAdd", args: { session_uid: S2, uid: M2, role: "user", blocks: JSON.stringify([{ type: "text", text: "again" }]) } }),
  () => ({ op: "chatErase", args: { session: S1 } }),
  () => ({ op: "aiSetKey", args: { vendor: "anthropic", key: "k-1", model: "m-1" } }),
  () => ({ op: "cvdSurvey", args: { answers: SURVEY, settings: { "cvd.region": "CN" }, tz_min: TZ, waistCm: 90 } }),
  () => ({ op: "setSettings", args: { values: { "board.panel.cvd": "on", "sleep.goal.min": 420 } } }),
  () => ({ op: "libSubSet", args: { pack: PACK, picked: "all" } }),
  () => ({ op: "libPackBegin", args: { id: PACK, kind: "public", version: 1, manifest: "{}" } }),
  (c) => ({ op: "libPackFile", args: { pack: PACK, topic: "heart", sha: c.sha, name: "heart.md", raw: RAW } }),
  () => ({ op: "libPackDone", args: { id: PACK, version: 1, manifest: "{}" } }),
  () => ({ op: "libPackState", args: { id: PACK, state: "withdrawn", missing: 1 } }),
  () => ({ op: "libSaveCatalog", args: { body: "{}" } }),
  () => ({ op: "libSetFlag", args: { asked: true } }),
  () => ({ op: "libResetSeen" }),
  (c) => ({ op: "libPackDrop", args: { pack: PACK, shas: [c.sha] } }),
  () => ({ op: "libPackRemove", args: { id: PACK } }),
  () => ({ op: "libRemove", args: { id: 1 } }),
  (c) => ({ op: "eraseBatch", args: { importId: (c.reply.get("confirmReview") as { importId: number }).importId } }),
  () => ({
    op: "importMeals",
    args: {
      source: { connector: "canteen", externalId: "m" },
      parser: "canteen/1",
      asOf: 1,
      meals: [
        {
          id: "o1",
          revision: 1,
          voided: false,
          start_ms: 1_700_000_000_000,
          tz_min: 420,
          day: "2023-11-15",
          period: "lunch",
          items: [{ dish: "A", name: "Rice", portions: 1, nutrients: { "infoods:PRO-": 4 } }],
        },
      ],
    },
  }),
  () => ({ op: "leaveMealOut", args: { keys: ["a".repeat(64)], out: true } }),
  () => ({ op: "eraseSource", args: { connector: "oura" } }),
  () => ({ op: "chatEraseAll" }),
];

const READ_ARGS: Partial<Record<Op, unknown>> = {
  dynamoSeries: { source_id: 1, start_ms: 0, end_ms: T, mode: "pull" },
  bikeSeries: { source_id: 1, start_ms: 0 },
  searchMetrics: { q: "heart", limit: 5 },
  metricsByCode: { codes: ["loinc:8867-4"] },
  exportCounts: { from: 0 },
  exportRows: { from: 0 },
  history: { codes: ["loinc:29463-7"] },
  recentDays: { codes: ["loinc:29463-7"], from: "2026-12-01", to: "2026-12-31" },
  roomLatest: { room: "room-1" },
  roomSeries: { room: "room-1", from: T - 6 * HOUR, to: T, size: HOUR },
  roomNights: { room: "room-1", from: T - 6 * HOUR, to: T },
  roomReport: { room: "room-1", from: T - 6 * HOUR, to: T, ended: false, tz: 420 },
  roomFirst: { room: "room-1" },
  nextAt: { now: T },
  blobSeen: { sha: "a".repeat(64) },
  aliasCodes: { items: [{ name: "Glucose", unit: "mg/dL" }] },
  blobKept: { sha: "a".repeat(64) },
  pendingOf: { sha: "a".repeat(64) },
  batches: { connector: "whoop" },
  chatRead: { session: S2 },
  aiKey: { vendor: "anthropic" },
  aiFindMetrics: { words: ["heart"] },
  aiObservations: { codes: ["loinc:8867-4"], from: 0, to: T },
  aiSearchReports: { q: "glucose" },
  aiReadReport: { import: "x" },
  sleepNights: { from: "2026-04-01", to: "2026-05-02" },
  sleepSummary: { today: "2026-05-02", age: 40 },
  sleepPage: { today: "2026-05-02", age: 40, days: 7 },
  getSettings: { keys: ["board.panel.cvd"] },
  cvdRecord: { now: T },
  fitRides: { now: T },
  fitBase: { now: T },
  libPackMembers: { pack: PACK },
  libSearch: { groups: [["heart"]] },
  libRead: { sha: "a".repeat(64), sec: 0 },
  syncInventory: { settings: ["board.panel.cvd"] },
  syncImportStatus: { uid: "c".repeat(64) },
};

const BY_OP: Readonly<Record<string, unknown>> = READ_ARGS;

const norm = (v: unknown): unknown => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

function dump(db: NodeDb): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const tables = db.all<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'rpc_applied'",
  );
  for (const { name } of tables) {
    const st = db.raw.prepare(`SELECT * FROM "${name}"`);
    st.setReadBigInts(true);
    out[name] = st
      .all()
      .map((r) =>
        JSON.stringify(r, (_k, v) =>
          v instanceof Uint8Array
            ? Buffer.from(v).toString("hex")
            : typeof v === "bigint"
              ? v.toString()
              : typeof v === "string"
                ? v.replace(UUID, "uuid")
                : v,
        ),
      )
      .sort();
  }
  return out;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;

const changes = (db: NodeDb): number => Number(db.all<{ n: number }>("SELECT total_changes() AS n")[0]?.n);

let counter = 0;
beforeEach(() => {
  counter = 0;
  vi.useFakeTimers({ now: T, toFake: ["Date"] });
  vi.spyOn(globalThis.crypto, "getRandomValues").mockImplementation(<A extends ArrayBufferView | null>(a: A): A => {
    if (a) {
      const b = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
      for (let i = 0; i < b.length; i++) b[i] = (counter++ * 131 + 7) & 0xff;
    }
    return a;
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const resetRandom = () => {
  counter = 0;
};

async function run(forward: boolean): Promise<{ replies: Reply[]; w: ReturnType<typeof world>; sent: Wire[] }> {
  resetRandom();
  const w = world();
  const ctx = SETUP(w.handlers);
  const replies: Reply[] = [];
  const sent: Wire[] = [];
  let seq = 0;
  for (const make of STEPS) {
    const { op, args } = make(ctx);
    seq++;
    const msg: Wire = { id: seq, op, ...(args === undefined ? {} : { args }), ...(forward ? { from: { tab: TAB, seq, at: T } } : {}) };
    sent.push(msg);
    const r = forward ? await dispatchOnce(w.handlers, msg, { main: w.main, lib: w.lib }, T) : await dispatch(w.handlers, msg);
    if (r.ok) ctx.reply.set(op, r.value);
    replies.push(r.ok ? { ...r, value: norm(r.value) } : { id: r.id, ok: false, code: r.code });
  }
  return { replies, w, sent };
}

describe("a write sent from another tab", () => {
  it("covers every write operation the database has", () => {
    const writes = Object.entries(OPS)
      .filter(([, s]) => s.kind === "write")
      .map(([op]) => op)
      .sort();
    const ctx: Ctx = {
      reply: new Map<Op, unknown>([
        ["ingestOcr", [1, 2]],
        ["confirmReview", { importId: 1 }],
      ]),
      sha: "a".repeat(64),
    };
    expect([...new Set(STEPS.map((s) => s(ctx).op))].sort()).toEqual(writes);
  });

  it("returns what the same write returns in its own tab and leaves the same data behind, for every write operation", async () => {
    const local = await run(false);
    const fwd = await run(true);
    expect(fwd.replies).toEqual(local.replies);
    expect(local.replies.filter((r) => !r.ok).map((r) => `${r.id}:${r.ok ? "" : r.code}`)).toEqual([]);
    expect(dump(fwd.w.main)).toEqual(dump(local.w.main));
    expect(dump(fwd.w.lib)).toEqual(dump(local.w.lib));
  });

  it("is not done again when the tab sends it a second time, and gets back the first answer", async () => {
    const fwd = await run(true);
    const before = [dump(fwd.w.main), dump(fwd.w.lib)];
    for (const [i, msg] of fwd.sent.entries()) {
      const again = await dispatchOnce(fwd.w.handlers, { ...msg, id: 1000 + i }, { main: fwd.w.main, lib: fwd.w.lib }, T + HOUR);
      const first = fwd.replies[i];
      if (!first?.ok) continue;
      expect(again).toEqual({ id: 1000 + i, ok: true, value: first.value });
    }
    expect([dump(fwd.w.main), dump(fwd.w.lib)]).toEqual(before);
  });

  it("that failed leaves no mark, so sending it again tries it again", async () => {
    const w = world();
    const msg: Wire = { id: 1, op: "setSettings", args: { values: { "no.such.key": 1 } }, from: { tab: TAB, seq: 1, at: T } };
    const r = await dispatchOnce(w.handlers, msg, { main: w.main, lib: w.lib }, T);
    expect(r.ok).toBe(false);
    expect(w.main.all("SELECT * FROM rpc_applied")).toEqual([]);
  });

  it("older than the record keeps is refused and not done", async () => {
    const w = world();
    const before = dump(w.main);
    const msg: Wire = {
      id: 1,
      op: "chatAdd",
      args: { session_uid: "s", uid: "m", role: "user", blocks: "[]" },
      from: { tab: TAB, seq: 1, at: T - 23.5 * HOUR },
    };
    expect(await dispatchOnce(w.handlers, msg, { main: w.main, lib: w.lib }, T)).toEqual({ id: 1, ok: false, code: "stale" });
    expect(dump(w.main)).toEqual(before);
  });

  it("that was done once is still answered from the record even when it is old", async () => {
    const w = world();
    const msg: Wire = { id: 1, op: "aiSetKey", args: { vendor: "anthropic", key: "k", model: "m" }, from: { tab: TAB, seq: 9, at: T } };
    expect((await dispatchOnce(w.handlers, msg, { main: w.main, lib: w.lib }, T)).ok).toBe(true);
    expect(await dispatchOnce(w.handlers, { ...msg, id: 2 }, { main: w.main, lib: w.lib }, T + 23.5 * HOUR)).toEqual({
      id: 2,
      ok: true,
      value: undefined,
    });
  });

  it("is forgotten a day later when the database opens", () => {
    const w = world();
    w.main.exec("INSERT INTO rpc_applied VALUES ('t', 1, NULL, ?), ('t', 2, NULL, ?)", [T - 25 * HOUR, T - HOUR]);
    prepareApplied(w.main, T);
    expect(w.main.all<{ seq: number }>("SELECT seq FROM rpc_applied").map((r) => Number(r.seq))).toEqual([2]);
  });

  it("is refused when it is a heavy operation, which only runs in the tab that asks for it", async () => {
    const w = world();
    const msg: Wire = { id: 1, op: "exportPlain", from: { tab: TAB, seq: 1, at: T } };
    expect(await dispatchOnce(w.handlers, msg, { main: w.main, lib: w.lib }, T)).toEqual({ id: 1, ok: false, code: "heavy" });
  });
});

describe("a read", () => {
  it("changes neither database, for every read operation", async () => {
    const w = world();
    const ctx = SETUP(w.handlers);
    for (const make of STEPS) {
      const { op, args } = make(ctx);
      if (op === "chatEraseAll" || op === "libPackRemove" || op === "libPackDrop" || op === "libRemove") continue;
      const r = await dispatch(w.handlers, { id: 0, op, ...(args === undefined ? {} : { args }) });
      if (r.ok) ctx.reply.set(op, r.value);
    }
    const reads = Object.entries(OPS).filter(([, s]) => s.kind === "read");
    const done = Number(w.main.all<{ id: number }>("SELECT id FROM import WHERE status = 'done' ORDER BY id LIMIT 1")[0]?.id);
    const argsOf = (op: string) => (op === "batch" ? { args: { importId: done } } : Object.hasOwn(BY_OP, op) ? { args: BY_OP[op] } : {});
    let ok = 0;
    for (const [op] of reads) {
      const a = [changes(w.main), changes(w.lib)];
      const r = await dispatch(w.handlers, { id: 1, op, ...argsOf(op) });
      if (r.ok) ok++;
      expect([changes(w.main), changes(w.lib)], op).toEqual(a);
    }
    expect(ok).toBe(reads.length);
  });
});

describe("the record of writes from other tabs", () => {
  it("is not part of a backup or of what is sent to another device", () => {
    expect(plainSchema()).not.toMatch(/rpc_applied/);
  });
});

it("deletes with key checks off, so no deletion reads every value on file once per import, and turns them on again", async () => {
  const { main, lib, handlers } = world();
  const stay = "A".repeat(22);
  const weight = (value: number, ms = T - HOUR) => ({ metric: "loinc:29463-7", value, unit: "kg", at: { ms, tz_min: TZ } });
  const key = { code: "loinc:29463-7", start_ms: T - HOUR };
  const during: number[] = [];
  const keys = () => Number(main.all<{ foreign_keys: number }>("PRAGMA foreign_keys")[0]?.foreign_keys);
  const exec = main.exec;
  main.exec = (sql, params) => {
    if (sql.startsWith("UPDATE import SET status = 'erased'")) during.push(keys());
    exec(sql, params);
  };
  const steps: Step[] = [
    { op: "enterManual", args: { entries: [weight(70)] } },
    { op: "enterManual", args: { entries: [weight(71)] } },
    { op: "editManual", args: { key, entry: weight(72, T - 2 * HOUR) } },
    { op: "removeManual", args: { key: { ...key, start_ms: T - 2 * HOUR } } },
    {
      op: "importRoom",
      args: { room: "r1", name: "R1", stay, rows: [{ metric: "x:room_co2", start_ms: T - HOUR, tz_min: TZ, value: 600 }] },
    },
    { op: "eraseRoomStay", args: { stay } },
  ];
  for (const forwarded of [false, true]) {
    for (const [i, { op, args }] of steps.entries()) {
      const msg: Wire = { id: i + 1, op, args, ...(forwarded ? { from: { tab: TAB, seq: i + 1, at: T } } : {}) };
      expect(await dispatchOnce(handlers, msg, { main, lib }, T), op).toMatchObject({ ok: true });
    }
    expect(during.splice(0)).toEqual([0, 0, 0, 0]);
    expect(keys()).toBe(1);
  }
  expect(main.all("PRAGMA foreign_key_check")).toEqual([]);
});

it("every write that lifts the key checks does so in both ways it can run", () => {
  const src = readFileSync(join(import.meta.dirname, "../src/client/db/handlers.ts"), "utf8");
  const lifted = [...src.matchAll(/^ {4}(?:async )?(\w+)(?:\(|: )[\s\S]*?^ {4}\},?$/gm)]
    .filter((m) => m[0].includes("withoutKeyChecks("))
    .map((m) => m[1] as keyof typeof OPS)
    .filter((op) => OPS[op].kind !== "heavy");
  const listed = Object.entries(OPS)
    .filter(([, spec]) => "fkOff" in spec)
    .map(([op]) => op);
  expect(lifted.sort()).toEqual(listed.sort());
});
