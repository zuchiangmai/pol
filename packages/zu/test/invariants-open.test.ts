import { describe, expect, it } from "vitest";
import { readCar, writeCar } from "../src/car.ts";
import {
  Cid,
  type ClMap,
  DRISL,
  decode,
  decodeVaultKeyring,
  encode,
  encodeVaultKeyring,
  liveClEntries,
  mergeClMap,
  parseVv,
  randomSecretKey,
  secretKeySigner,
  signMap,
  tickVv,
  toHex,
  type Value,
  type VaultKeyring,
  verifyCell,
} from "../src/index.ts";
import { fromJson, toJson } from "../src/json.ts";

function ownMap(entries: readonly (readonly [string, Value])[]): Record<string, Value> {
  const out: Record<string, Value> = {};
  for (const [key, value] of entries) Object.defineProperty(out, key, { value, enumerable: true, writable: true, configurable: true });
  return out;
}

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
  it.fails("parseVv keeps every counter it is given, also one named __proto__", () => {
    const vv = parseVv(decode(encode(ownMap([["__proto__", 1]]))));
    expect(Object.keys(vv ?? {})).toEqual(["__proto__"]);
  });

  it.fails("tickVv advances any actor that is not empty, also one named __proto__", () => {
    expect(Object.keys(tickVv({}, "__proto__"))).toEqual(["__proto__"]);
  });

  it.fails("the CID verifyCell answers with is the hash of the cell's bytes", async () => {
    const signer = secretKeySigner(randomSecretKey());
    const vv = ownMap([
      [signer.pub, 1],
      ["__proto__", 7],
    ]);
    const signed = await signMap(
      { $type: "cell", v: 1, by: "did:web:alice.example", slot: "s", vv, at: 1, kv: 1, box: null, pub: signer.pub },
      signer,
    );
    const bytes = encode(signed);
    const verdict = await verifyCell(decode(bytes), { isCurrentKey: () => true });
    expect(verdict.ok && verdict.cid.toString()).toBe(Cid.of(DRISL, bytes).toString());
  });

  it.fails("mergeClMap of a map with itself is that map, also with a key named __proto__", () => {
    const map = ownMap([["__proto__", { n: 1, v: "x", at: 1, by: "a" }]]) as ClMap<string>;
    const merged = mergeClMap(map, map);
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype);
    expect(Object.keys(merged)).toEqual(["__proto__"]);
  });

  it.fails("liveClEntries lists every alive key, also one named __proto__", () => {
    const map = ownMap([["__proto__", { n: 1, v: "x", at: 1, by: "a" }]]) as ClMap<string>;
    expect(Object.keys(liveClEntries(map))).toEqual(["__proto__"]);
  });

  it.fails("a map whose only key is $bytes or $link keeps its CID through JSON", () => {
    for (const value of [{ $bytes: "QQ" }, { $bytes: 0 }, { $link: "x" }] as Value[]) {
      expect(toHex(encode(fromJson(JSON.parse(JSON.stringify(toJson(value))))))).toBe(toHex(encode(value)));
    }
  });

  it.fails("readCar reads every archive writeCar writes", () => {
    const bytes = new Uint8Array(0);
    expect(readCar(writeCar([], [{ cid: Cid.of(DRISL, bytes), bytes }])).blocks).toHaveLength(1);
  });

  it.fails("decodeVaultKeyring reads only the bytes encodeVaultKeyring writes", () => {
    const secret = new Uint8Array(32);
    const bytes = encode({ $type: "keyring", v: 1, kv: 1, naming: secret, keys: { "01": secret } });
    const ring = decodeVaultKeyring(bytes);
    expect(ring === undefined || toHex(encodeVaultKeyring(ring as VaultKeyring)) === toHex(bytes)).toBe(true);
  });
});
