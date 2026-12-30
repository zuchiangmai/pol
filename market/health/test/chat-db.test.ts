import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHandlers } from "../src/client/db/handlers.ts";
import { findMetrics, observations, readReport, searchReports } from "../src/client/lib/health/db/ai-query.ts";
import {
  addMessage,
  dropDecidedReports,
  eraseAllSessions,
  eraseSession,
  listSessions,
  readKey,
  readSession,
  writeKey,
} from "../src/client/lib/health/db/chat.ts";
import { erase } from "../src/client/lib/health/db/erase.ts";
import { HLC_SHIFT } from "../src/client/lib/health/db/hlc.ts";
import { editManual, enterManual, removeManual } from "../src/client/lib/health/db/manual.ts";
import { exportPlain, mergeFrom, upgradeForMerge } from "../src/client/lib/health/db/merge.ts";
import { exportSubset } from "../src/client/lib/health/db/subset.ts";
import { inventory, nextAt, wants } from "../src/client/lib/health/db/sync.ts";
import { begin } from "../src/client/lib/health/db/write.ts";
import { seedMetrics } from "../src/client/lib/health/metrics/catalog.ts";
import { uuidv7 } from "../src/client/lib/health/uuidv7.ts";
import { freshDb, type NodeDb } from "./sqlite.ts";

const MEALS = ["meal_nutrient", "meal_item", "meal"];
const T = Date.now();
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const file = (name: string) => {
  if (!dirs.length) dirs.push(mkdtempSync(join(tmpdir(), "pol-chat-")));
  return join(dirs[0] as string, `${name}-${Math.random().toString(36).slice(2)}.db`);
};

function device(): NodeDb {
  const db = freshDb();
  seedMetrics(db);
  upgradeForMerge(db, T);
  return db;
}

const at = (ms: number) => BigInt(ms) << HLC_SHIFT;
const text = (s: string) => JSON.stringify([{ type: "text", text: s }]);
const ask = (db: NodeDb, sid: string, q: string) => addMessage(db, { session_uid: sid, uid: uuidv7(), role: "user", blocks: q });
const messages = (db: NodeDb) =>
  db.all<{ session_uid: string; uid: string; role: string; blocks: string }>("SELECT * FROM chat_message ORDER BY 1, 2");

function sync(from: NodeDb, to: NodeDb): void {
  const path = file("pack");
  exportSubset(from, [], false, path, true);
  mergeFrom(to, path, { now: T });
}

describe("patch 001: conversations and model keys", () => {
  it("an older database gets the three tables with the definitions a new one has, so the two still merge", () => {
    const old = freshDb();
    seedMetrics(old);
    for (const t of ["chat_message", "chat_erased", "api_key"]) old.exec(`DROP TABLE ${t}`);
    old.exec("PRAGMA user_version = 2");
    upgradeForMerge(old, T);
    expect(old.all<{ user_version: number }>("PRAGMA user_version")[0]?.user_version).toBe(7);
    const fresh = device();
    const defs = (db: NodeDb) =>
      db
        .all<{ sql: string }>("SELECT sql FROM sqlite_schema WHERE name IN ('chat_message', 'chat_erased', 'api_key') ORDER BY name")
        .map((r) => r.sql);
    expect(defs(old)).toEqual(defs(fresh));
    const sid = uuidv7();
    ask(fresh, sid, text("血糖怎么样？"));
    sync(fresh, old);
    expect(messages(old)).toEqual(messages(fresh));
  });

  it("a backup from before patch 001 still restores, its missing chat tables taken as empty", () => {
    const old = freshDb();
    seedMetrics(old);
    for (const t of ["chat_message", "chat_erased", "api_key"]) old.exec(`DROP TABLE ${t}`);
    const path = file("old");
    const plain = freshDb(path);
    for (const t of ["chat_message", "chat_erased", "api_key", "lib_sub", "setting", "sleep_night", ...MEALS])
      plain.exec(`DROP TABLE ${t}`);
    plain.close();
    const here = device();
    ask(here, uuidv7(), text("q"));
    expect(() => mergeFrom(here, path, { now: T })).not.toThrow();
    expect(messages(here)).toHaveLength(1);
  });

  it("lists conversations newest first, titled by their first question, and reads one in order", () => {
    const db = device();
    const a = uuidv7();
    ask(db, a, text("第一个问题"));
    addMessage(db, { session_uid: a, uid: uuidv7(), role: "assistant", blocks: text("回答") });
    const b = uuidv7();
    ask(db, b, text("第二个会话"));
    expect(listSessions(db).map((s) => [s.title, s.count])).toEqual([
      ["第二个会话", 1],
      ["第一个问题", 2],
    ]);
    expect(readSession(db, a).map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("refuses blocks that are not a JSON array, and messages for a deleted conversation", () => {
    const db = device();
    const sid = uuidv7();
    expect(() => ask(db, sid, "{}")).toThrow(/bad_chat/);
    expect(() => ask(db, sid, "not json")).toThrow(/bad_chat/);
    ask(db, sid, text("q"));
    eraseSession(db, sid);
    expect(listSessions(db)).toEqual([]);
    expect(() => ask(db, sid, text("again"))).toThrow(/chat_erased/);
  });

  it("erasing all deletes every conversation with a tombstone each, so a device that merges later loses them too", () => {
    const a = device();
    const b = device();
    const one = uuidv7();
    const two = uuidv7();
    ask(a, one, text("q1"));
    ask(a, two, text("q2"));
    sync(a, b);
    expect(eraseAllSessions(a)).toBe(2);
    expect(listSessions(a)).toEqual([]);
    expect(() => ask(a, one, text("again"))).toThrow(/chat_erased/);
    ask(b, two, text("from b"));
    sync(b, a);
    sync(a, b);
    expect(listSessions(a)).toEqual([]);
    expect(listSessions(b)).toEqual([]);
    expect(eraseAllSessions(a)).toBe(0);
  });

  it("merging unions messages either way, and a deleted conversation stays deleted whatever arrives first", () => {
    const a = device();
    const b = device();
    const shared = uuidv7();
    ask(a, shared, text("from a"));
    sync(a, b);
    ask(b, shared, text("from b"));
    const other = uuidv7();
    ask(b, other, text("other"));
    eraseSession(a, shared);
    sync(b, a);
    sync(a, b);
    expect(messages(a)).toEqual(messages(b));
    expect(messages(a).map((m) => m.session_uid)).toEqual([other]);
    expect(a.all("SELECT * FROM chat_erased")).toEqual(b.all("SELECT * FROM chat_erased"));
  });

  it("erasing a report deletes the answers that cite it, here and on a device that merges the tombstone", () => {
    const a = device();
    const imp = begin(a, { connector: "ocr", externalId: "photo", name: "OCR" }, "ocr-ppv5@2", "a".repeat(64), {
      uid: uuidv7({ now: () => T }),
    });
    const uid = String(a.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [imp.importId])[0]?.uid);
    const sid = uuidv7();
    ask(a, sid, text("报告说了什么？"));
    const cites = [
      { type: "text", text: "见 [r1]" },
      { type: "cites", map: { r1: { import: uid, lines: [1, 2] } } },
    ];
    addMessage(a, { session_uid: sid, uid: uuidv7(), role: "assistant", blocks: JSON.stringify(cites) });
    addMessage(a, { session_uid: sid, uid: uuidv7(), role: "assistant", blocks: text("no cites") });
    const b = device();
    sync(a, b);
    const imports = file("imp");
    exportSubset(a, [uid], false, imports);
    mergeFrom(b, imports, { now: T });
    erase(a, imp.importId, { now: T });
    expect(messages(a).map((m) => m.role)).toEqual(["user", "assistant"]);
    const tomb = file("tomb");
    exportSubset(a, [uid], false, tomb);
    mergeFrom(b, tomb, { now: T });
    expect(messages(b)).toEqual(messages(a));
  });

  it("changing a cited entry keeps the answer, here and on a device that merges it; removing it deletes the answer", () => {
    const a = device();
    const W = "loinc:29463-7";
    const AT = T - 3_600_000;
    const first = enterManual(a, [{ metric: W, value: 70, unit: "kg", at: { ms: AT, tz_min: 480 } }], { now: T });
    const uid = String(a.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [first.importId])[0]?.uid);
    const sid = uuidv7();
    ask(a, sid, text("我的体重？"));
    const cites = [
      { type: "text", text: "70 kg [r1]" },
      { type: "cites", map: { r1: { kind: "obs", import: uid, code: W, name: "体重", at: AT, value: "70", unit: "kg", source: "手动" } } },
    ];
    addMessage(a, { session_uid: sid, uid: uuidv7(), role: "assistant", blocks: JSON.stringify(cites) });
    const b = device();
    const both = (from: NodeDb, to: NodeDb) => {
      const imports = file("imp");
      exportSubset(
        from,
        from.all<{ uid: string }>("SELECT uid FROM import").map((r) => r.uid),
        false,
        imports,
      );
      mergeFrom(to, imports, { now: T });
      sync(from, to);
    };
    both(a, b);
    editManual(a, { code: W, start_ms: AT }, { metric: W, value: 70.5, unit: "kg", at: { ms: AT, tz_min: 480 } }, { now: T });
    expect(a.all("SELECT status FROM import WHERE uid = ?", [uid])).toEqual([{ status: "erased" }]);
    expect(messages(a).map((m) => m.role)).toEqual(["user", "assistant"]);
    both(a, b);
    expect(messages(b).map((m) => m.role)).toEqual(["user", "assistant"]);
    removeManual(a, { code: W, start_ms: AT }, { now: T });
    expect(messages(a).map((m) => m.role)).toEqual(["user"]);
    both(a, b);
    expect(messages(b).map((m) => m.role)).toEqual(["user"]);
  });

  it("removing one entry keeps the answers that cite the others saved with it", () => {
    const a = device();
    const W = "loinc:29463-7";
    const at = (h: number) => T - h * 3_600_000;
    const add = (h: number, value: number) => ({ metric: W, value, unit: "kg", at: { ms: at(h), tz_min: 480 } });
    const { importId } = enterManual(a, [add(1, 70), add(2, 71)], { now: T });
    const uid = String(a.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [importId])[0]?.uid);
    const sid = uuidv7();
    ask(a, sid, text("q"));
    const cites = [
      { type: "text", text: "70 kg [r1]" },
      {
        type: "cites",
        map: { r1: { kind: "obs", import: uid, code: W, name: "Weight", at: at(1), value: "70", unit: "kg", source: "Manual" } },
      },
    ];
    addMessage(a, { session_uid: sid, uid: uuidv7(), role: "assistant", blocks: JSON.stringify(cites) });
    removeManual(a, { code: W, start_ms: at(2) }, { now: T });
    expect(messages(a).map((m) => m.role)).toEqual(["user", "assistant"]);
    removeManual(a, { code: W, start_ms: at(1) }, { now: T });
    expect(messages(a).map((m) => m.role)).toEqual(["user"]);
  });

  it("an answer only the other device has survives a merge that brings the changed entry and the old one's tombstone together", () => {
    const a = device();
    const b = device();
    const W = "loinc:29463-7";
    const AT = T - 3_600_000;
    const full = (from: NodeDb, to: NodeDb) => {
      const p = file("full");
      exportSubset(
        from,
        from.all<{ uid: string }>("SELECT uid FROM import").map((r) => r.uid),
        false,
        p,
        true,
      );
      mergeFrom(to, p, { now: T });
    };
    const first = enterManual(a, [{ metric: W, value: 70, unit: "kg", at: { ms: AT, tz_min: 480 } }], { now: T });
    const uid = String(a.all<{ uid: string }>("SELECT uid FROM import WHERE id = ?", [first.importId])[0]?.uid);
    full(a, b);
    const sid = uuidv7();
    ask(b, sid, text("q"));
    const cites = [
      { type: "text", text: "70 kg [r1]" },
      { type: "cites", map: { r1: { kind: "obs", import: uid, code: W, name: "体重", at: AT, value: "70", unit: "kg", source: "手动" } } },
    ];
    addMessage(b, { session_uid: sid, uid: uuidv7(), role: "assistant", blocks: JSON.stringify(cites) });
    editManual(a, { code: W, start_ms: AT }, { metric: W, value: 70.5, unit: "kg", at: { ms: AT, tz_min: 480 } }, { now: T });
    full(a, b);
    expect(messages(b).map((m) => m.role)).toEqual(["user", "assistant"]);
    removeManual(a, { code: W, start_ms: AT }, { now: T });
    full(a, b);
    expect(messages(b).map((m) => m.role)).toEqual(["user"]);
  });

  it("a decision takes the report's rows and text out of the conversation, here and on a device that merges it", () => {
    const a = device();
    const b = device();
    const sid = uuidv7();
    const got = {
      day: { y: 2026, m: 3, d: 23 },
      text: "尿酸 512 umol/L",
      turns: [],
      items: [
        { name: "尿酸", v: 512, unit: "umol/L", flag: "H", text: "" },
        { name: "葡萄糖", v: 5.4, unit: "mmol/L", text: "" },
      ],
    };
    const rep = uuidv7();
    const again = uuidv7();
    const report = (uid: string) =>
      addMessage(a, {
        session_uid: sid,
        uid,
        role: "assistant",
        blocks: JSON.stringify([
          { type: "report", name: "r.jpg", sha: "s1", scan: true, got },
          { type: "text", text: "尿酸偏高。" },
        ]),
      });
    report(rep);
    report(again);
    sync(a, b);
    const blocksOf = (db: NodeDb, uid: string) => JSON.parse(messages(db).find((m) => m.uid === uid)?.blocks ?? "[]");
    expect(blocksOf(b, rep)[0].got.items).toHaveLength(2);
    addMessage(a, {
      session_uid: sid,
      uid: uuidv7(),
      role: "assistant",
      blocks: JSON.stringify([{ type: "report_done", sha: "s1", of: rep, saved: false }]),
    });
    const kept = {
      type: "report",
      name: "r.jpg",
      sha: "s1",
      scan: true,
      got: { day: got.day, text: "", items: [], turns: [] },
      kept: { items: 2, flagged: 1 },
    };
    expect(blocksOf(a, rep)).toEqual([kept, { type: "text", text: "尿酸偏高。" }]);
    expect(blocksOf(a, again)[0].got.items).toHaveLength(2);
    sync(b, a);
    expect(blocksOf(a, rep)[0]).toEqual(kept);
    sync(a, b);
    expect(blocksOf(b, rep)[0]).toEqual(kept);
    expect(blocksOf(b, again)[0].got.items).toHaveLength(2);
    expect(JSON.stringify(blocksOf(b, rep))).not.toMatch(/512|尿酸 512/);
  });

  it("an older decision, which names only the file, still takes out that file's report", () => {
    const a = device();
    const sid = uuidv7();
    const uid = uuidv7();
    addMessage(a, {
      session_uid: sid,
      uid,
      role: "assistant",
      blocks: JSON.stringify([
        { type: "report", name: "r.jpg", sha: "s2", scan: false, got: { day: null, text: "x", turns: [], items: [{ name: "K", v: 4 }] } },
      ]),
    });
    addMessage(a, {
      session_uid: sid,
      uid: uuidv7(),
      role: "assistant",
      blocks: JSON.stringify([{ type: "report_done", sha: "s2", saved: true }]),
    });
    expect(JSON.parse(messages(a).find((m) => m.uid === uid)?.blocks ?? "[]")[0].kept).toEqual({ items: 1, flagged: 0 });
    expect(dropDecidedReports(a)).toBe(0);
    const later = uuidv7();
    addMessage(a, {
      session_uid: sid,
      uid: later,
      role: "assistant",
      blocks: JSON.stringify([
        { type: "report", name: "r.jpg", sha: "s2", scan: false, got: { day: null, text: "x", turns: [], items: [{ name: "K", v: 4 }] } },
      ]),
    });
    expect(JSON.parse(messages(a).find((m) => m.uid === later)?.blocks ?? "[]")[0].kept).toBeUndefined();
  });

  it("the newer key wins in a merge, a key beats a removal at the same time, and the backup carries no key", () => {
    const a = device();
    const b = device();
    writeKey(a, "phala", "key-a", "m", at(T));
    writeKey(b, "phala", "key-b", "m", at(T + 1));
    sync(a, b);
    sync(b, a);
    expect([readKey(a, "phala")?.key, readKey(b, "phala")?.key]).toEqual(["key-b", "key-b"]);
    writeKey(a, "phala", null, "m", at(T + 5));
    writeKey(b, "phala", "key-c", "m", at(T + 5));
    sync(a, b);
    sync(b, a);
    expect([readKey(a, "phala")?.key, readKey(b, "phala")?.key]).toEqual(["key-c", "key-c"]);
    const backup = file("backup");
    exportPlain(a, backup);
    const restored = device();
    mergeFrom(restored, backup, { now: T });
    expect(readKey(restored, "phala")).toBeNull();
    expect(nextAt(a, T)).toBeGreaterThan(at(T + 5));
  });

  it("a key from more than a day ahead is refused", () => {
    const a = device();
    const b = device();
    writeKey(a, "phala", "future", "m", at(T + 3 * 86_400_000));
    sync(a, b);
    expect(readKey(b, "phala")).toBeNull();
  });

  it("the inventory's chat section changes with a message or a key, so the other side asks for the chat tables", () => {
    const a = device();
    const b = device();
    const none = () => false;
    expect(wants(inventory(a, none), inventory(b, none)).chat).toBe(false);
    ask(b, uuidv7(), text("q"));
    expect(wants(inventory(a, none), inventory(b, none)).chat).toBe(true);
    sync(b, a);
    expect(wants(inventory(a, none), inventory(b, none)).chat).toBe(false);
    writeKey(a, "phala", "secret-key-123", "m", at(T));
    const inv = inventory(a, none);
    expect(inv.chat.some((l) => l.startsWith("h k 5:phala "))).toBe(true);
    expect(inv.chat.join("\n")).not.toContain("secret-key-123");
    expect(wants(inventory(b, none), inv).chat).toBe(true);
  });

  it("the assistant's queries: two-character words still find reports, only confirmed reports are read", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    const text = "合成报告\n葡萄糖 6.4 mmol/L\n医生：血糖偏高";
    const r = h.ingestOcr({ sha: "d".repeat(64), source: "text", items: [], text, at: T, tz: 480, dated: true });
    expect(searchReports(db, "血糖")).toEqual([]);
    const glu = h.searchMetrics({ q: "glucose", limit: 50 }).find((m) => m.unit === "mmol/L") as { code: string };
    h.confirmReview({ importId: r.importId, rows: [{ metric: glu.code, start_ms: T, tz_min: 480, value: 6.4, unit: "mmol/L" }], text });
    const hit = searchReports(db, "血糖");
    expect(hit).toHaveLength(1);
    expect(hit[0]).toMatchObject({ line: 3, at: T });
    expect(searchReports(db, "葡萄糖")).toHaveLength(1);
    expect(searchReports(db, "MMOL")).toMatchObject([{ line: 2 }]);
    expect(readReport(db, hit[0]?.import as string, 2, 1)).toMatchObject({ total: 3, from: 2, lines: ["葡萄糖 6.4 mmol/L"] });
    expect(readReport(db, "nope")).toBeNull();
    expect(findMetrics(db, []).map((m) => m.code)).toEqual([glu.code]);
  });

  it("the assistant's rows carry what the report printed, include text results, and skip waveform pointers", () => {
    const db = device();
    const h = createHandlers(db, { now: () => T });
    const r = h.ingestOcr({ sha: "e".repeat(64), source: "text", items: [], text: "x", at: T, tz: 480, dated: true });
    const glu = { code: "loinc:15074-8" };
    const printed = (o: Record<string, string>) => ({ printed: { name: "n", text: "t", ...o } });
    h.confirmReview({
      importId: r.importId,
      rows: [
        {
          metric: glu.code,
          start_ms: T,
          tz_min: 480,
          value: 0.5,
          unit: "mmol/L",
          detail: { comparator: "<", ...printed({ ref: "3.9-6.1", unit: "mmol/L", flag: "L" }) },
        },
        {
          metric: glu.code,
          start_ms: T - 86_400_000,
          tz_min: 480,
          value: 99,
          unit: "mg/dL",
          detail: printed({ ref: "70-110", unit: "mg/dL" }),
        },
        { metric: "loinc:22322-2", start_ms: T, tz_min: 480, value: "阴性", detail: printed({ ref: "阴性" }) },
      ],
      text: "x",
    });
    db.exec(
      `INSERT INTO observation (metric_id, start_ms, source_id, tz_min, value, import_id)
       SELECT (SELECT id FROM metric WHERE code = 'loinc:5778-6'), ?, source_id, 480, ?, import_id FROM observation LIMIT 1`,
      [T, "a".repeat(64)],
    );
    db.exec(
      `INSERT INTO observation (metric_id, start_ms, source_id, tz_min, value, import_id)
       SELECT (SELECT id FROM metric WHERE code = 'x:reproductive_sexual_activity'), ?, source_id, 480, 'yes', import_id FROM observation LIMIT 1`,
      [T],
    );
    expect(observations(db, ["x:reproductive_sexual_activity"], 0, T + 1, 10)).toEqual([]);
    const rows = observations(db, [glu.code, "loinc:22322-2", "loinc:5778-6"], 0, T + 1, 10);
    expect(rows.map((x) => [x.code, x.value, x.cmp, x.flag, x.ref, x.ref_unit])).toEqual([
      [glu.code, 0.5, "<", "L", "3.9-6.1", undefined],
      ["loinc:22322-2", "阴性", undefined, undefined, "阴性", undefined],
      [glu.code, expect.closeTo(5.5, 1), undefined, undefined, "70-110", "mg/dL"],
    ]);
    expect(
      findMetrics(db, [])
        .map((m) => m.code)
        .sort(),
    ).toEqual([glu.code, "loinc:22322-2"].sort());
    expect(findMetrics(db, ["urine"]).map((m) => m.code)).not.toContain("loinc:5778-6");
    expect(findMetrics(db, ["乙肝"], 12, ["loinc:22322-2"]).map((m) => m.code)).toEqual(["loinc:22322-2"]);
    expect(observations(db, [glu.code, "loinc:22322-2"], 0, T + 1, 1).map((x) => x.code)).toEqual([glu.code, "loinc:22322-2"]);
  });
});
