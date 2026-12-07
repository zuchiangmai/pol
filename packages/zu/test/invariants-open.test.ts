import { describe, expect, it } from "vitest";
import { decodeVaultKeyring, encode, encodeVaultKeyring, toHex, type VaultKeyring } from "../src/index.ts";

describe("invariants that do not hold yet: each test passes while its counterexample stands and fails once it is fixed", () => {
  it.fails("decodeVaultKeyring reads only the bytes encodeVaultKeyring writes", () => {
    const secret = new Uint8Array(32);
    const bytes = encode({ $type: "keyring", v: 1, kv: 1, naming: secret, keys: { "01": secret } });
    const ring = decodeVaultKeyring(bytes);
    expect(ring === undefined || toHex(encodeVaultKeyring(ring as VaultKeyring)) === toHex(bytes)).toBe(true);
  });
});
