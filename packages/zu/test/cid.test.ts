import { describe, expect, test } from "vitest";
import {
  blobRefProblem,
  bodyMatches,
  Cid,
  DRISL,
  decode,
  encode,
  findBlobRefs,
  fromHex,
  isValue,
  isValueMap,
  RAW,
  randomSecretKey,
  secretKeySigner,
  signRecord,
  toHex,
  toJson,
  valueProblem,
  verifyRecord,
  writeCar,
} from "../src/index.ts";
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

describe("cross-compartment and duplicate-bundle Cid compatibility", () => {
  /** Simulates a second bundled copy of `class Cid` evaluated inside an app compartment (without Symbol brand). */
  function makeForeignCid(source: Cid, branded: boolean): Cid {
    // Named `Cid` like a pre-0.1.14 unminified Vite/Rollup workshop bundle, or branded like >=0.1.14.
    const LegacyCid = (() =>
      class Cid {
        readonly bytes: Uint8Array;
        constructor(bytes: Uint8Array) {
          this.bytes = bytes.slice();
        }
        toString(): string {
          return source.toString();
        }
        toJSON(): { $link: string } {
          return { $link: this.toString() };
        }
      })();
    class MinifiedCid {
      readonly bytes: Uint8Array;
      constructor(bytes: Uint8Array) {
        this.bytes = bytes.slice();
      }
      toString(): string {
        return source.toString();
      }
      toJSON(): { $link: string } {
        return { $link: this.toString() };
      }
    }
    if (branded) Object.defineProperty(MinifiedCid.prototype, Symbol.for("pol.zu.cid"), { value: true });
    const inst: unknown = branded ? new MinifiedCid(source.bytes) : new LegacyCid(source.bytes);
    if (!Cid.isCid(inst)) throw new Error("expected Cid.isCid to accept foreign Cid");
    return inst;
  }

  for (const branded of [true, false]) {
    test(`accepts ${branded ? "branded" : "legacy unbranded"} foreign Cid across DRISL, blob, record, car, json, and svc`, async () => {
      const payload = new Uint8Array([1, 2, 3, 4]);
      const realRaw = Cid.of(RAW, payload);
      const foreignRaw = makeForeignCid(realRaw, branded);

      expect(Cid.isCid(foreignRaw)).toBe(true);
      expect(foreignRaw instanceof Cid).toBe(true);

      const blob = { $type: "blob" as const, ref: foreignRaw, mime: "image/png", size: payload.length };
      const recordBody = { title: "photo", file: blob, link: foreignRaw };

      expect(isValue(foreignRaw)).toBe(true);
      expect(isValueMap(recordBody)).toBe(true);
      expect(blobRefProblem(blob)).toBeUndefined();
      expect(findBlobRefs(recordBody)).toHaveLength(1);
      expect(valueProblem({ type: "link" }, foreignRaw)).toBeUndefined();
      expect(valueProblem({ type: "blob" }, blob)).toBeUndefined();
      expect(toJson(foreignRaw)).toEqual({ $link: realRaw.toString() });

      const encoded = encode(recordBody);
      const decoded = decode(encoded);
      expect(isValueMap(decoded)).toBe(true);
      expect(toJson(decoded)).toEqual(toJson(recordBody));

      const bodyHash = makeForeignCid(Cid.of(DRISL, encoded), branded);
      const prevHash = makeForeignCid(Cid.of(DRISL, encode({ step: 0 })), branded);
      const signer = secretKeySigner(randomSecretKey());
      const header = await signRecord(
        {
          by: "did:web:localhost",
          type: "arc/block",
          key: "k1",
          at: 1_700_000_000_000,
          prev: [prevHash],
          body: bodyHash,
        },
        signer,
      );
      expect(bodyMatches({ ...header, body: bodyHash }, encoded)).toBe(true);
      const verdict = await verifyRecord({ ...header, prev: [prevHash], body: bodyHash }, { dev: true, isKeyOf: () => true });
      expect(verdict.ok).toBe(true);

      const carBytes = writeCar([foreignRaw], [{ cid: foreignRaw, bytes: payload }]);
      expect(carBytes.byteLength).toBeGreaterThan(payload.byteLength);
    });
  }

  test("rejects spoofed or malformed foreign Cid-like objects", () => {
    const valid = Cid.of(RAW, new Uint8Array([9]));
    const badLength = {
      [Symbol.for("pol.zu.cid")]: true,
      bytes: valid.bytes.slice(0, 10),
      toString: () => "b",
      toJSON: () => ({ $link: "b" }),
    };
    const badCodec = new Uint8Array(valid.bytes);
    badCodec[1] = 0x70; // dag-pb, forbidden in DASL
    const badCodecObj = { [Symbol.for("pol.zu.cid")]: true, bytes: badCodec, toString: () => "b", toJSON: () => ({ $link: "b" }) };
    const plainObject = { bytes: valid.bytes, toString: () => valid.toString(), toJSON: () => ({ $link: valid.toString() }) };

    expect(Cid.isCid(badLength)).toBe(false);
    expect(badLength instanceof Cid).toBe(false);
    expect(Cid.isCid(badCodecObj)).toBe(false);
    expect(Cid.isCid(plainObject)).toBe(false);
    expect(isValueMap({ ref: badCodecObj })).toBe(false);
  });
});
