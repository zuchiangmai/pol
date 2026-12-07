import { describe, expect, it } from "vitest";
import { readCar, writeCar } from "../src/car.ts";
import { Cid, DRISL, decodeVaultKeyring, encode, encodeVaultKeyring, toHex, type Value, type VaultKeyring } from "../src/index.ts";
import { fromJson, toJson } from "../src/json.ts";

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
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
