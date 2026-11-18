// The V0.2 → Zu upgrade: which seed signs in Zu, and the did:zu it makes.

import { didOfGenesis, fromHex, secretKeySigner, toHex } from "@pol/zu";
import { expect, test } from "vitest";
import { type OldIdentity, signingSeedOf, upgrade } from "../src/upgrade.ts";

const S = fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60");

async function hkdfSign1(seed: Uint8Array): Promise<string> {
  const base = await crypto.subtle.importKey("raw", seed.slice(), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new TextEncoder().encode("sibian-did-1"), info: new TextEncoder().encode("sign/1") },
    base,
    256,
  );
  return toHex(new Uint8Array(bits));
}

test("a v2 keyring keeps its signing key; a v1 keyring signs with K1 derived from S, never with S", async () => {
  const v2: OldIdentity = { id: "a", v: 2, sign: { privateKey: { type: "seed", seed: S } } };
  expect(toHex(await signingSeedOf(v2))).toBe(toHex(S));
  const v1: OldIdentity = { id: "b", privateKey: { type: "seed", seed: S } };
  const k1 = await signingSeedOf(v1);
  expect(toHex(k1)).toBe(await hkdfSign1(S));
  expect(toHex(k1)).not.toBe(toHex(S));
});

test("a CryptoKey keyring gives the same seed as the raw one", async () => {
  const head = fromHex("302e020100300506032b657004220420");
  const key = await crypto.subtle.importKey("pkcs8", new Uint8Array([...head, ...S]), { name: "Ed25519" }, true, ["sign"]);
  expect(toHex(await signingSeedOf({ id: "c", v: 2, sign: { privateKey: key } }))).toBe(toHex(S));
});

test("the upgrade makes a did:zu whose Zu key is the old signing key, with a new rotation key to save", async () => {
  const sent: string[] = [];
  const held = await upgrade(
    { id: "d", v: 2, sign: { privateKey: { type: "seed", seed: S } } },
    "https://dir.test",
    async (_dir, did, op) => {
      sent.push(did);
      expect(didOfGenesis(op)).toBe(did);
      expect(JSON.stringify(op)).toContain(secretKeySigner(S).pub.slice(-20));
    },
  );
  expect(held.did).toMatch(/^did:zu:[a-z2-7]{24}$/);
  expect(sent).toEqual([held.did]);
  expect(toHex(held.secret)).toBe(toHex(S));
  expect(held.rotation?.curve).toBe("p256");
});
