import { describe, expect, test } from "vitest";
import {
  bodyMatches,
  Cid,
  decode,
  decodeHeader,
  encode,
  fromHex,
  fromJson,
  type Header,
  type Held,
  HOLD_BACK_MS,
  isHeldBack,
  nextAt,
  recordCid,
  resolvePath,
  toHex,
  type VerifyContext,
} from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("record.json");
const keys = v.keys as Record<string, string[]>;

function header(hex: string): Header {
  const h = decodeHeader(fromHex(hex));
  if (typeof h === "string") throw new Error(h);
  return h;
}

// The records one holds, for the at rule: the valid ones of the vectors.
const heldAt = new Map<string, number | bigint>();
for (const c of v.valid) heldAt.set(c.cid, header(c.hex).at);

const ctx: VerifyContext = {
  isKeyOf: (by, pub) => (keys[by] ?? []).includes(pub),
  atOf: (cid) => heldAt.get(cid.toString()),
};

async function check(hex: string) {
  const value = decode(fromHex(hex));
  const { verifyRecord } = await import("../src/index.ts");
  return verifyRecord(value, ctx);
}

describe("vectors/record.json: valid records", () => {
  for (const c of v.valid) {
    test(c.name, async () => {
      const verdict = await check(c.hex);
      expect(verdict).toMatchObject({ ok: true });
      if (verdict.ok) expect(verdict.cid.toString()).toBe(c.cid);
      // the JSON form encodes to exactly the signed bytes
      expect(toHex(encode(fromJson(c.json)))).toBe(c.hex);
      expect(recordCid(header(c.hex)).toString()).toBe(c.cid);
    });
  }

  test("a field this version does not define survives decoding and re-encoding", () => {
    const c = v.valid.find((x: { name: string }) => x.name.includes("does not define"));
    const h = header(c.hex);
    expect(h["x-later"]).toBe("a field this version does not define");
    expect(toHex(encode(h))).toBe(c.hex);
  });
});

describe("vectors/record.json: invalid records", () => {
  for (const c of v.invalid) {
    test(`${c.name} → ${c.invalid}`, async () => {
      expect(await check(c.hex)).toMatchObject({ ok: false, invalid: c.invalid });
    });
  }

  test("a header with a float is not DRISL", () => {
    const valid = fromHex(v.valid[0].hex);
    // replace the integer at (1b 0000 01a1 d27c 4800) with a float of the same length (fb ...)
    const i = toHex(valid).indexOf("1b000001");
    const bad = valid.slice();
    bad[i / 2] = 0xfb;
    expect(decodeHeader(bad)).toMatch(/^not DRISL/);
  });
});

describe("bodies", () => {
  for (const b of v.bodies) {
    test(`body ${b.cid}`, () => {
      expect(Cid.of(0x71, fromHex(b.hex)).toString()).toBe(b.cid);
      expect(toHex(encode(fromJson(b.json)))).toBe(b.hex);
    });
  }

  test("the first record's body matches it, the second's does not", () => {
    const h = header(v.valid[0].hex);
    expect(bodyMatches(h, fromHex(v.bodies[0].hex))).toBe(true);
    expect(bodyMatches(h, fromHex(v.bodies[1].hex))).toBe(false);
  });
});

describe("vectors/record.json: which record a path refers to", () => {
  const records = v.resolve.records as Record<string, { cid: string; hex: string }>;
  const { by, type, key } = v.resolve.path;
  for (const c of v.resolve.cases) {
    test(c.name, () => {
      const held = new Map<string, Held>();
      for (const name of c.held as string[]) {
        const r = records[name] as { cid: string; hex: string };
        held.set(r.cid, { cid: Cid.parse(r.cid), header: header(r.hex) });
      }
      const atPath = [...held.values()].filter((r) => r.header.by === by && r.header.type === type && r.header.key === key);
      const state = resolvePath(atPath, (id) => held.get(id)?.header);
      const nameOf = (h: Held) => Object.keys(records).find((n) => records[n]?.cid === h.cid.toString());
      expect(state.current.map(nameOf)).toEqual(c.current);
      expect(state.refersTo ? nameOf(state.refersTo) : null).toBe(c.refers_to);
    });
  }
});

describe("time", () => {
  test("at is not below the clock, and after prev and after the last record signed", () => {
    expect(nextAt(1000, [])).toBe(1000);
    expect(nextAt(1000, [1500, 900])).toBe(1501);
    expect(nextAt(1000, [900], 2000)).toBe(2001);
  });

  test("a record more than 5 minutes ahead is held back", () => {
    expect(isHeldBack(1000 + HOLD_BACK_MS, 1000)).toBe(false);
    expect(isHeldBack(1001 + HOLD_BACK_MS, 1000)).toBe(true);
  });
});
