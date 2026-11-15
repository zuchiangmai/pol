import { createPublicKey, generateKeyPairSync, sign as osslSign, verify as osslVerify } from "node:crypto";
import { describe, expect, test } from "vitest";
import { fromHex, fromMultikey, publicKeyOf, randomSecretKey, signBytes, toHex, toMultikey, verify } from "../src/index.ts";
import { vector } from "./vectors.ts";

const v = vector("ed25519.json");
const m = vector("multikey.json");

describe("vectors/ed25519.json: signing", () => {
  for (const c of v.sign) {
    test(c.name, () => {
      const sk = fromHex(c.secret_key_hex);
      expect(toHex(publicKeyOf(sk))).toBe(c.public_key_hex);
      expect(toHex(signBytes(sk, fromHex(c.message_hex)))).toBe(c.signature_hex);
    });
  }
});

describe("vectors/ed25519.json: verifying by the rules of specs/cryptography.md", () => {
  for (const c of v.verify) {
    test(`${c.name}: ${c.valid ? "valid" : "invalid"} (${c.why})`, () => {
      expect(verify(fromHex(c.public_key_hex), fromHex(c.message_hex), fromHex(c.signature_hex))).toBe(c.valid);
    });
  }
});

describe("vectors/multikey.json (written by an independent Python implementation)", () => {
  for (const c of m.valid) {
    test(`valid: ${c.name}`, () => {
      expect(toHex(fromMultikey(c.multikey))).toBe(c.public_key_hex);
      expect(toMultikey(fromHex(c.public_key_hex))).toBe(c.multikey);
      expect(c.multikey.startsWith("z6Mk")).toBe(true);
    });
  }
  for (const c of m.invalid) {
    test(`invalid: ${c.name}`, () => {
      expect(() => fromMultikey(c.multikey)).toThrow();
    });
  }
});

describe("agrees with OpenSSL on honest signatures", () => {
  const raw = (key: ReturnType<typeof createPublicKey>) => key.export({ format: "der", type: "spki" }).subarray(12);

  test("ours signs, OpenSSL verifies", () => {
    for (let i = 0; i < 20; i++) {
      const sk = randomSecretKey();
      const msg = crypto.getRandomValues(new Uint8Array(i * 7));
      const spki = Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), publicKeyOf(sk)]);
      const key = createPublicKey({ key: spki, format: "der", type: "spki" });
      expect(osslVerify(null, msg, key, signBytes(sk, msg))).toBe(true);
    }
  });

  test("OpenSSL signs, ours verifies", () => {
    for (let i = 0; i < 20; i++) {
      const { publicKey, privateKey } = generateKeyPairSync("ed25519");
      const msg = crypto.getRandomValues(new Uint8Array(i * 7));
      const sig = osslSign(null, msg, privateKey);
      expect(verify(new Uint8Array(raw(publicKey)), msg, new Uint8Array(sig))).toBe(true);
    }
  });
});
