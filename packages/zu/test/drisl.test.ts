import { describe, expect, test } from "vitest";
import { Cid, decode, encode, fromHex, fromJson, MAX_DEPTH, toHex, toJson } from "../src/index.ts";
import { vector, vectorDir } from "./vectors.ts";

type Fixture = { type: "roundtrip" | "invalid_in" | "invalid_out"; data: string; name: string; tags: string[] };

// The DASL test suite tags each case with the specifications it applies to.
// DRISL is DAG-CBOR with DASL CIDs, under the rules of RFC 8949.
const DRISL_TAGS = new Set(["basic", "dag-cbor", "dasl-cid", "rfc8949"]);

// Valid DRISL that Zu does not allow: integers beyond signed 64 bits, CIDs that
// are not sha-256 (specs/data-model.md), and every float (floats.json).
const ZU_REJECTS = new Set(["largest CBOR integer, 2^64-1", "smallest CBOR integer, -(2^64)", "Big DASL CID"]);

describe("upstream DASL fixtures (hyphacoop/dasl-testing a747efb)", () => {
  for (const file of vectorDir("upstream/dasl-testing/")) {
    const fixtures = vector<Fixture[]>(`upstream/dasl-testing/${file}`).filter((f) => f.tags.some((t) => DRISL_TAGS.has(t)));
    for (const f of fixtures) {
      const zuRejects = file === "floats.json" || ZU_REJECTS.has(f.name);
      const expectRoundtrip = f.type === "roundtrip" && !zuRejects;
      test(`${file} ${f.type} ${f.name}${zuRejects ? " (Zu rejects)" : ""}`, () => {
        const bytes = fromHex(f.data);
        if (expectRoundtrip) {
          expect(toHex(encode(decode(bytes)))).toBe(f.data);
        } else {
          // invalid_out values cannot even be built in Zu's data model, so decoding them fails too
          expect(() => decode(bytes)).toThrow();
        }
      });
    }
  }
});

describe("vectors/drisl.json", () => {
  const v = vector("drisl.json");
  for (const c of v.valid) {
    test(`valid: ${c.name}`, () => {
      const decoded = decode(fromHex(c.hex));
      const expected = c.value_bigint !== undefined ? BigInt(c.value_bigint) : fromJson(c.value);
      expect(decoded).toEqual(expected);
      expect(toHex(encode(expected))).toBe(c.hex);
    });
  }
  for (const c of v.invalid) {
    test(`invalid: ${c.name}`, () => {
      expect(() => decode(fromHex(c.hex))).toThrow();
    });
  }
  for (const c of v.json.valid) {
    test(`json valid: ${c.name}`, () => {
      expect(toHex(encode(fromJson(c.json)))).toBe(c.hex);
    });
  }
  for (const c of v.json.invalid) {
    test(`json invalid: ${c.name}`, () => {
      expect(() => fromJson(c.json)).toThrow();
    });
  }
});

describe("encoder refuses what has no DRISL form", () => {
  test.each([
    ["a float", 1.5],
    ["NaN", Number.NaN],
    ["an integer beyond 2^53 as a number", 2 ** 53],
    ["a bigint beyond signed 64 bits", 2n ** 63n],
    ["undefined", undefined],
    ["a lone surrogate", "\ud800"],
    ["a Date", new Date(0)],
    ["a map value that is undefined", { a: undefined }],
  ])("%s", (_name, value) => {
    expect(() => encode(value as never)).toThrow();
  });

  test("-0 is the integer 0", () => {
    expect(toHex(encode(-0))).toBe("00");
  });
});

describe("decoder guards", () => {
  test(`nesting up to ${MAX_DEPTH} levels decodes, one more does not`, () => {
    expect(() => decode(fromHex(`${"81".repeat(MAX_DEPTH)}00`))).not.toThrow();
    expect(() => decode(fromHex(`${"81".repeat(MAX_DEPTH + 1)}00`))).toThrow(/deeply/);
  });

  test("decoded maps keep __proto__ as data and have no prototype pollution", () => {
    const value = decode(fromHex("a1695f5f70726f746f5f5f01")) as Record<string, unknown>;
    expect(Object.keys(value)).toEqual(["__proto__"]);
    expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  test("links round-trip through JSON", () => {
    const cid = Cid.parse("bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq");
    expect(fromJson(toJson({ src: cid }))).toEqual({ src: cid });
  });
});

test("a value of more parts than a call takes as arguments is encoded, and reads back the same", () => {
  // A page of large records (a recording's transcript is thousands of sentences) is hundreds of thousands of parts.
  const many = Array.from({ length: 300_000 }, (_, i) => i % 1000);
  const bytes = encode({ list: many, text: "一句话".repeat(10) });
  expect(decode(bytes)).toEqual({ list: many, text: "一句话".repeat(10) });
});
