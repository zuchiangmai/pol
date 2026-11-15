// Writes vectors/ed25519.json. Uses only node:crypto (OpenSSL), never packages/zu,
// so the core's verify() is checked against vectors it did not produce.
//
// Run: node scripts/vectors/ed25519.mjs
import { createPrivateKey, createPublicKey, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../../", import.meta.url);

// RFC 8032 section 7.1, TEST 1-3 (plain Ed25519).
const rfc = [
  {
    name: "RFC 8032 7.1 TEST 1",
    secret_key_hex: "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
    public_key_hex: "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
    message_hex: "",
    signature_hex:
      "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
  },
  {
    name: "RFC 8032 7.1 TEST 2",
    secret_key_hex: "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
    public_key_hex: "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
    message_hex: "72",
    signature_hex:
      "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
  },
  {
    name: "RFC 8032 7.1 TEST 3",
    secret_key_hex: "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
    public_key_hex: "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
    message_hex: "af82",
    signature_hex:
      "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
  },
];

const spki = (pub) =>
  createPublicKey({
    key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), Buffer.from(pub, "hex")]),
    format: "der",
    type: "spki",
  });
const pkcs8 = (sk) =>
  createPrivateKey({
    key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.from(sk, "hex")]),
    format: "der",
    type: "pkcs8",
  });

for (const v of rfc) {
  const derived = createPublicKey(pkcs8(v.secret_key_hex)).export({ format: "der", type: "spki" }).subarray(12).toString("hex");
  if (derived !== v.public_key_hex) throw new Error(`${v.name}: public key does not follow from the secret key`);
  if (!verify(null, Buffer.from(v.message_hex, "hex"), spki(v.public_key_hex), Buffer.from(v.signature_hex, "hex"))) {
    throw new Error(`${v.name}: OpenSSL does not verify the signature`);
  }
}

// ed25519-speccheck (Chalkias et al., "Taming the many EdDSAs"), commit 6551933.
// Under the five rules of specs/cryptography.md only case 3 holds. The same row
// appears for "Dalek strict", "LibSodium" and "libra-crypto" in its results.md.
const why = [
  "A and R are of small order",
  "A is of small order",
  "R is of small order",
  "valid: A and R are mixed-order, canonical, and the equation holds without the cofactor",
  "the equation holds only with the cofactor",
  "the equation holds only with the cofactor",
  "S is not below L",
  "S is far above L",
  "R is not a canonical encoding",
  "R is not a canonical encoding",
  "A is not a canonical encoding",
  "A is not a canonical encoding",
];
const cases = JSON.parse(readFileSync(new URL("vectors/upstream/ed25519-speccheck/cases.json", root), "utf8"));
const speccheck = cases.map((c, i) => ({
  name: `ed25519-speccheck case ${i}`,
  public_key_hex: c.pub_key,
  message_hex: c.message,
  signature_hex: c.signature,
  valid: i === 3,
  why: why[i],
}));

const t1 = rfc[0];
const sizes = [
  {
    name: "public key of 31 bytes",
    public_key_hex: t1.public_key_hex.slice(2),
    message_hex: "",
    signature_hex: t1.signature_hex,
    valid: false,
    why: "a public key is 32 bytes",
  },
  {
    name: "signature of 63 bytes",
    public_key_hex: t1.public_key_hex,
    message_hex: "",
    signature_hex: t1.signature_hex.slice(2),
    valid: false,
    why: "a signature is 64 bytes",
  },
  {
    name: "message changed",
    public_key_hex: t1.public_key_hex,
    message_hex: "00",
    signature_hex: t1.signature_hex,
    valid: false,
    why: "the signature is over the empty message",
  },
];

writeFileSync(
  new URL("vectors/ed25519.json", root),
  `${JSON.stringify(
    {
      about:
        "Ed25519 verification under the rules of specs/cryptography.md. Written by scripts/vectors/ed25519.mjs; the RFC 8032 cases are checked with OpenSSL there.",
      sign: rfc,
      verify: [...rfc.map(({ secret_key_hex: _sk, ...v }) => ({ ...v, valid: true, why: "RFC 8032 test vector" })), ...speccheck, ...sizes],
    },
    null,
    2,
  )}\n`,
);
console.log("wrote vectors/ed25519.json");
