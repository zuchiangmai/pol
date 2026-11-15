import { describe, expect, test } from "vitest";
import { Cid, DRISL, fromHex, RAW, toHex } from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("cid.json");

describe("vectors/cid.json (written by an independent Python implementation)", () => {
  for (const c of v.valid) {
    test(`valid: ${c.name}`, () => {
      const cid = Cid.parse(c.string);
      expect(toHex(cid.bytes)).toBe(c.hex);
      expect(cid.toString()).toBe(c.string);
      expect(cid.codec).toBe(c.codec === "raw" ? RAW : DRISL);
      if (c.data_hex !== undefined) {
        expect(Cid.of(cid.codec, fromHex(c.data_hex)).toString()).toBe(c.string);
        expect(cid.matches(fromHex(c.data_hex))).toBe(true);
      }
    });
  }
  for (const c of v.invalid) {
    test(`invalid: ${c.name}`, () => {
      expect(() => Cid.parse(c.string)).toThrow();
    });
  }
});

test("CIDs order by their binary form", () => {
  const a = Cid.of(RAW, fromHex("00"));
  const b = Cid.of(DRISL, fromHex("a0"));
  expect(a.compare(b)).toBeLessThan(0); // codec 0x55 before 0x71
  expect(a.equals(Cid.parse(a.toString()))).toBe(true);
});
