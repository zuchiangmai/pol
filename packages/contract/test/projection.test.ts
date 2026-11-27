// Tests for derive() and projection unit primitives (latest, entriesOf, recordMatches, checkUnit).

import { bodyCid, type Header, recordCid, resolvePath, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import {
  allUnit,
  checkUnit,
  compareCid,
  EMPTY_PATHS,
  entriesOf,
  keyedUnit,
  latest,
  type Paths,
  recordMatches,
  retractPath,
  retractRecordsAtPath,
  sliceUnit,
  type Unit,
} from "../src/projection.ts";
import type { HeldRecord } from "../src/records.ts";
import { cell, derive } from "../src/source.ts";

function rec(opts: {
  by?: string;
  to?: string;
  type: string;
  key: string;
  at: number;
  body?: ValueMap | undefined;
  pending?: true;
  salt?: string;
}): HeldRecord {
  const by = opts.by ?? "did:zu:alice";
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    ...(opts.to !== undefined ? { to: opts.to } : {}),
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: opts.salt ?? "zpub",
    sig: new Uint8Array(64),
  };
  return {
    cid: recordCid(header),
    header,
    body: opts.body,
    ...(opts.pending ? { pending: true as const } : {}),
  };
}

describe("derive", () => {
  test("memoizes by input reference and skips recompute when inputs do not change", () => {
    const a = cell(2);
    const b = cell(3);
    let runs = 0;
    const sum = derive([a, b], (x, y) => {
      runs++;
      return { total: x + y };
    });

    const first = sum.getSnapshot();
    expect(first).toEqual({ total: 5 });
    expect(runs).toBe(1);
    expect(sum.getSnapshot()).toBe(first);
    expect(runs).toBe(1);

    a.set(2);
    expect(sum.getSnapshot()).toBe(first);
    expect(runs).toBe(1);

    a.set(4);
    expect(sum.getSnapshot()).toEqual({ total: 7 });
    expect(runs).toBe(2);
  });

  test("preserves reference and skips listener calls when equality holds", () => {
    const a = cell(1);
    const parity = derive(
      [a],
      (x) => ({ even: x % 2 === 0 }),
      (p, q) => p.even === q.even,
    );
    let notified = 0;
    const stop = parity.subscribe(() => {
      notified++;
    });
    const first = parity.getSnapshot();
    a.set(3);
    expect(parity.getSnapshot()).toBe(first);
    expect(notified).toBe(0);

    a.set(4);
    expect(parity.getSnapshot()).toEqual({ even: true });
    expect(notified).toBe(1);
    stop();
  });

  test("subscribes upstream only while downstream has listeners", () => {
    let active = 0;
    const value = 0;
    const listeners = new Set<() => void>();
    const raw = {
      getSnapshot: () => value,
      subscribe(fn: () => void) {
        active++;
        listeners.add(fn);
        return () => {
          active--;
          listeners.delete(fn);
        };
      },
    };
    const doubled = derive([raw], (n) => n * 2);
    expect(active).toBe(0);
    expect(doubled.getSnapshot()).toBe(0);
    expect(active).toBe(0);

    const stop1 = doubled.subscribe(() => {});
    const stop2 = doubled.subscribe(() => {});
    expect(active).toBe(1);
    stop1();
    expect(active).toBe(1);
    stop2();
    expect(active).toBe(0);
  });
});

describe("projection primitives", () => {
  const notices: Unit<Paths<string>, readonly string[]> = {
    key: "test.notices",
    reads: [{ type: "notice/post" }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record) {
      if (record.header.type !== "notice/post") return state;
      return latest(state, record, (r) => (typeof r.body?.text === "string" ? r.body.text : undefined));
    },
    view(state) {
      return entriesOf(state)
        .slice()
        .sort((a, b) => b.at - a.at)
        .map((e) => e.value);
    },
  };

  test("latest + checkUnit holds across arrival orders, tombstones, and pending updates", () => {
    const r1 = rec({ type: "notice/post", key: "k1", at: 100, body: { text: "v1" } });
    const r1New = rec({ type: "notice/post", key: "k1", at: 200, body: { text: "v2" } });
    const r2 = rec({ type: "notice/post", key: "k2", at: 150, body: { text: "keep" } });
    const r3 = rec({ type: "notice/post", key: "k3", at: 120, body: { text: "gone" } });
    const r3Del = rec({ type: "notice/post", key: "k3", at: 180, body: undefined });
    const unrelated = rec({ type: "other/x", key: "x1", at: 300, body: { text: "ignore" } });

    const out = checkUnit(notices, [r1, r1New, r2, r3, r3Del], [unrelated]);
    expect(out).toEqual(["v2", "keep"]);

    // Pending -> sent update on the same CID updates pending flag; identical re-apply returns same ref.
    const p1 = rec({ type: "notice/post", key: "k4", at: 400, body: { text: "local" }, pending: true });
    const p1Sent: HeldRecord = { cid: p1.cid, header: p1.header, body: p1.body };
    const s1 = notices.apply(EMPTY_PATHS, p1);
    expect(entriesOf(s1)[0]?.pending).toBe(true);
    expect(notices.apply(s1, p1)).toBe(s1);
    const s2 = notices.apply(s1, p1Sent);
    expect(s2).not.toBe(s1);
    expect(entriesOf(s2)[0]?.pending).toBe(false);
  });

  test("checkUnit rejects order-dependent units and units that allocate on unrelated records", () => {
    const badOrder: Unit<readonly string[], readonly string[]> = {
      key: "bad.order",
      reads: [{ type: "notice/post" }],
      version: 1,
      init: () => [],
      apply: (s, r) => [...s, r.header.key],
      view: (s) => s,
    };
    const r1 = rec({ type: "notice/post", key: "a", at: 1, body: {} });
    const r2 = rec({ type: "notice/post", key: "b", at: 2, body: {} });
    expect(() => checkUnit(badOrder, [r1, r2])).toThrow(/order-dependent/);

    const badAlloc: Unit<Paths<string>, Paths<string>> = {
      key: "bad.alloc",
      reads: [{ type: "notice/post" }],
      version: 1,
      init: () => EMPTY_PATHS,
      apply: (s) => new Map(s),
      view: (s) => s,
    };
    const unrelated = rec({ type: "other/x", key: "x", at: 1, body: {} });
    expect(() => checkUnit(badAlloc, [r1], [unrelated])).toThrow(/unrelated record/);
  });

  test("recordMatches checks by, to, key, exact type, and wildcard class", () => {
    const h = rec({ by: "did:zu:a", to: "did:zu:city", type: "ev/event", key: "e1", at: 1 }).header;
    expect(recordMatches({}, h)).toBe(true);
    expect(recordMatches({ by: "did:zu:a", to: "did:zu:city", type: "ev/*" }, h)).toBe(true);
    expect(recordMatches({ type: "ev/event", key: "e1" }, h)).toBe(true);
    expect(recordMatches({ type: "notice/*" }, h)).toBe(false);
    expect(recordMatches({ to: "did:zu:other" }, h)).toBe(false);
  });

  test("latest, sliceUnit, allUnit, and compareCid break same-at ties by binary CID bytes (zu/specs/record.md)", () => {
    // Find two valid records at the exact same (by, type, key, at) whose binary CID order
    // is opposite to their base32 string order (base32 maps 26..31 to '2'..'7' < 'a'..'z').
    const candidates: HeldRecord[] = [];
    let binaryHigher: HeldRecord | undefined;
    let stringHigher: HeldRecord | undefined;
    for (let i = 0; i < 500 && !binaryHigher; i++) {
      const cand = rec({ type: "notice/post", key: "same", at: 1000, body: { text: `v${i}` }, salt: `zpub${i}` });
      for (const other of candidates) {
        const bin = cand.cid.compare(other.cid);
        const str = cand.cid.toString() < other.cid.toString() ? -1 : 1;
        if (bin > 0 && str < 0) {
          binaryHigher = cand;
          stringHigher = other;
          break;
        }
        if (bin < 0 && str > 0) {
          binaryHigher = other;
          stringHigher = cand;
          break;
        }
      }
      candidates.push(cand);
    }
    expect(binaryHigher).toBeDefined();
    expect(stringHigher).toBeDefined();
    const hi = binaryHigher as HeldRecord;
    const lo = stringHigher as HeldRecord;

    expect(hi.cid.compare(lo.cid)).toBeGreaterThan(0);
    expect(hi.cid.toString() < lo.cid.toString()).toBe(true);
    expect(compareCid(hi.cid, lo.cid)).toBeGreaterThan(0);
    expect(compareCid(hi.cid.toString(), lo.cid.toString())).toBeGreaterThan(0);

    // Must match zu's canonical resolvePath winner.
    const resolved = resolvePath(
      [
        { cid: hi.cid, header: hi.header },
        { cid: lo.cid, header: lo.header },
      ],
      () => undefined,
    );
    expect(resolved.refersTo?.cid.equals(hi.cid)).toBe(true);

    // latest() must pick the binary-higher CID in either arrival order.
    const ab = latest(
      latest(EMPTY_PATHS, hi, (r) => r.body?.text),
      lo,
      (r) => r.body?.text,
    );
    const ba = latest(
      latest(EMPTY_PATHS, lo, (r) => r.body?.text),
      hi,
      (r) => r.body?.text,
    );
    expect(entriesOf(ab)[0]?.cid).toBe(hi.cid.toString());
    expect(entriesOf(ba)[0]?.cid).toBe(hi.cid.toString());

    // sliceUnit() picks the same binary-higher winner.
    const slice = sliceUnit("test.tie", [{ type: "notice/post" }]);
    const winner = checkUnit(slice, [hi, lo]);
    expect(winner).toHaveLength(1);
    expect(winner[0]?.cid.equals(hi.cid)).toBe(true);

    // allUnit() orders same-at records ascending by binary CID, not base32 string.
    const all = allUnit("test.all", [{ type: "notice/post" }]);
    const ordered = checkUnit(all, [hi, lo]);
    expect(ordered.map((r) => r.cid.toString())).toEqual([lo.cid.toString(), hi.cid.toString()]);
  });

  test("keyedUnit, retractPath, retractRecordsAtPath, and checkUnit verify O(1) path retraction", () => {
    const unit = keyedUnit({
      key: "test.keyed",
      reads: [{ type: "notice/post" }],
      decode: (r) => (typeof r.body?.text === "string" ? r.body.text : undefined),
      view: (state) =>
        entriesOf(state)
          .slice()
          .sort((a, b) => a.at - b.at)
          .map((e) => `${e.key}:${e.value}:${e.pending ? "p" : "s"}`),
    });

    const a1 = rec({ type: "notice/post", key: "a", at: 10, body: { text: "v1" }, pending: true });
    const a2 = rec({ type: "notice/post", key: "a", at: 20, body: { text: "v2" } });
    const b1 = rec({ type: "notice/post", key: "b", at: 15, body: { text: "keep" } });
    const c1 = rec({ type: "notice/post", key: "c", at: 12, body: { text: "del" } });
    const cTomb = rec({ type: "notice/post", key: "c", at: 25, body: undefined });
    const unrelated = rec({ type: "other/x", key: "u", at: 30, body: { text: "no" } });

    expect(checkUnit(unit, [a1, a2, b1, c1, cTomb], [unrelated])).toEqual(["b:keep:s", "a:v2:s"]);

    // retractPath and retractRecordsAtPath return the exact input reference when the path is absent.
    const s = unit.apply(unit.apply(unit.init(), a1), b1);
    expect(retractPath(s, { by: "did:zu:alice", type: "notice/post", key: "missing" })).toBe(s);

    const cidMap = new Map<string, HeldRecord>([
      [a1.cid.toString(), a1],
      [b1.cid.toString(), b1],
    ]);
    expect(retractRecordsAtPath(cidMap, { by: "did:zu:alice", type: "notice/post", key: "missing" })).toBe(cidMap);
    const trimmed = retractRecordsAtPath(cidMap, { by: "did:zu:alice", type: "notice/post", key: "a" });
    expect([...trimmed.keys()]).toEqual([b1.cid.toString()]);

    // checkUnit catches a unit whose retract fails to remove the path or allocates on an absent path.
    const badRetract: Unit<Paths<string>, readonly string[]> = {
      ...unit,
      key: "bad.retract",
      retract: (state) => state,
    };
    expect(() => checkUnit(badRetract, [a2, b1])).toThrow(/retract\(.*\) diverged/);

    const badAbsentRetract: Unit<Paths<string>, readonly string[]> = {
      ...unit,
      key: "bad.absent",
      retract: (state, p) => new Map(retractPath(state, p)),
    };
    expect(() => checkUnit(badAbsentRetract, [a2, b1])).toThrow(/absent path/);
  });
});
