import { identityToRecipient } from "age-encryption";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  createVaultKeyring,
  decodeVaultKeyring,
  deriveRecoveryAgeIdentity,
  deriveVaultKey,
  encodeVaultKeyring,
  fromHex,
  keyMessage,
  openAgeBlob,
  openVaultKeychain,
  publicKeyOf,
  randomRotationSecret,
  randomSecretKey,
  readKeyMessage,
  rotateVaultKeyring,
  sealAgeBlob,
  sealVaultKeychain,
  toMultikey,
  zuPubToAgeRecipient,
  zuSecretToAgeIdentity,
} from "../src/index.ts";

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ROTATION = fromHex("0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20");

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function streamOfChunks(bytes: Uint8Array, chunkSize: number): ReadableStream<Uint8Array> {
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.byteLength) {
        controller.close();
        return;
      }
      const next = bytes.subarray(offset, Math.min(bytes.byteLength, offset + chunkSize));
      offset += next.byteLength;
      controller.enqueue(next);
    },
  });
}

describe("vault key derivation, Ed25519-to-age bridge, keyring rotation, and age streaming blobs", () => {
  it("derives deterministic domain-separated vaultKey and recovery age identity per DID", async () => {
    const v1 = deriveVaultKey(ALICE, ROTATION);
    const v2 = deriveVaultKey(ALICE, ROTATION);
    const vBob = deriveVaultKey(BOB, ROTATION);
    expect(v1).toHaveLength(32);
    expect(v1).toEqual(v2);
    expect(v1).not.toEqual(vBob);
    expect(v1).not.toEqual(ROTATION);

    const recId1 = deriveRecoveryAgeIdentity(ALICE, ROTATION);
    const recId2 = deriveRecoveryAgeIdentity(ALICE, ROTATION);
    const recBob = deriveRecoveryAgeIdentity(BOB, ROTATION);
    expect(recId1.startsWith("AGE-SECRET-KEY-1")).toBe(true);
    expect(recId1).toBe(recId2);
    expect(recId1).not.toBe(recBob);

    const recPub = await identityToRecipient(recId1);
    expect(recPub.startsWith("age1")).toBe(true);
  });

  it("maps Zu Ed25519 signing keys birationally to matching age X25519 identities and recipients", async () => {
    for (let i = 0; i < 8; i++) {
      const secret = randomSecretKey();
      const multikey = toMultikey(publicKeyOf(secret));
      const ageId = zuSecretToAgeIdentity(secret);
      const agePubFromPub = zuPubToAgeRecipient(multikey);
      const agePubFromId = await identityToRecipient(ageId);
      expect(agePubFromPub).toBe(agePubFromId);
    }
  });

  it("seals and rotates VaultKeyring across multiple device keys and recovery key while locking out revoked devices", async () => {
    const dev1 = randomSecretKey();
    const dev2 = randomSecretKey();
    const rot = randomRotationSecret("p256");
    const vaultRoot = deriveVaultKey(ALICE, rot);
    const recId = deriveRecoveryAgeIdentity(ALICE, rot);
    const recPub = await identityToRecipient(recId);

    const ring1 = createVaultKeyring(vaultRoot, recPub);
    const encoded1 = encodeVaultKeyring(ring1);
    expect(decodeVaultKeyring(encoded1)).toEqual(ring1);

    const pub1 = zuPubToAgeRecipient(toMultikey(publicKeyOf(dev1)));
    const pub2 = zuPubToAgeRecipient(toMultikey(publicKeyOf(dev2)));
    const sealed1 = await sealVaultKeychain(ring1, [pub1, pub2, recPub]);

    expect(await openVaultKeychain(sealed1, [zuSecretToAgeIdentity(dev1)])).toEqual(ring1);
    expect(await openVaultKeychain(sealed1, [zuSecretToAgeIdentity(dev2)])).toEqual(ring1);
    expect(await openVaultKeychain(sealed1, [recId])).toEqual(ring1);

    const ring2 = rotateVaultKeyring(ring1);
    expect(ring2.currentKv).toBe(2);
    expect(ring2.namingSecret).toEqual(ring1.namingSecret);
    expect(ring2.keys[1]).toEqual(vaultRoot);
    expect(ring2.keys[2]).toHaveLength(32);

    const sealed2 = await sealVaultKeychain(ring2, [pub1, recPub]);
    expect(await openVaultKeychain(sealed2, [zuSecretToAgeIdentity(dev1)])).toEqual(ring2);
    expect(await openVaultKeychain(sealed2, [recId])).toEqual(ring2);
    expect(await openVaultKeychain(sealed2, [zuSecretToAgeIdentity(dev2)])).toBeUndefined();
  });

  it("encrypts and decrypts multi-chunk streaming blobs with age STREAM and rejects truncation", async () => {
    const plain = new Uint8Array(150_000);
    for (let i = 0; i < plain.length; i++) plain[i] = (i * 31 + 7) & 0xff;

    const { fileIdentity, cipher } = await sealAgeBlob(streamOfChunks(plain, 16_384));
    const cipherBytes = await readStreamBytes(cipher);
    expect(cipherBytes.byteLength).toBeGreaterThan(plain.byteLength);

    const openedStream = await openAgeBlob(streamOfChunks(cipherBytes, 12_000), fileIdentity);
    const restored = await readStreamBytes(openedStream);
    expect(restored).toEqual(plain);

    const truncated = cipherBytes.subarray(0, cipherBytes.byteLength - 65_552);
    const truncatedStream = await openAgeBlob(streamOfChunks(truncated, 16_384), fileIdentity);
    await expect(readStreamBytes(truncatedStream)).rejects.toThrow();
  });

  it("carries optional vault bytes inside KeyMessage while staying byte-compatible when omitted", () => {
    const secret = randomSecretKey();
    const vault = deriveVaultKey(ALICE, ROTATION);

    const plainLegacy = keyMessage(ALICE, secret, CITY);
    expect(readKeyMessage(plainLegacy)).toEqual({ $type: "key", v: 1, did: ALICE, key: secret, home: CITY });

    const withVault = keyMessage(ALICE, secret, CITY, vault);
    expect(readKeyMessage(withVault)).toEqual({
      $type: "key",
      v: 1,
      did: ALICE,
      key: secret,
      home: CITY,
      vault,
    });

    const garbageVault = keyMessage(ALICE, secret, CITY, new Uint8Array([1, 2, 3, 4]));
    expect(readKeyMessage(garbageVault)).toBeUndefined();

    const nonDidHome = keyMessage(ALICE, secret, "javascript:alert(1)", vault);
    expect(readKeyMessage(nonDidHome)).toBeUndefined();

    const maxSafeRing = {
      currentKv: Number.MAX_SAFE_INTEGER,
      namingSecret: vault,
      keys: { [Number.MAX_SAFE_INTEGER]: vault },
    };
    expect(() => rotateVaultKeyring(maxSafeRing)).toThrow(RangeError);
  });

  it("property: arbitrary 1..6 Ed25519 device keys + rotations preserve namingSecret, historical kv keys, and strict recipient isolation", async () => {
    const bytes32Arb = fc.uint8Array({ minLength: 32, maxLength: 32 });
    await fc.assert(
      fc.asyncProperty(
        fc.array(bytes32Arb, { minLength: 1, maxLength: 6 }),
        bytes32Arb,
        bytes32Arb,
        fc.integer({ min: 0, max: 4 }),
        async (deviceSecrets, outsiderSecret, rotSeed, rotations) => {
          const vaultRoot = deriveVaultKey(ALICE, rotSeed);
          const recId = deriveRecoveryAgeIdentity(ALICE, rotSeed);
          const recPub = await identityToRecipient(recId);

          let ring = createVaultKeyring(vaultRoot, recPub);
          for (let r = 0; r < rotations; r++) {
            ring = rotateVaultKeyring(ring);
          }
          expect(ring.currentKv).toBe(1 + rotations);
          expect(ring.namingSecret).toEqual(vaultRoot);
          for (let g = 1; g <= ring.currentKv; g++) {
            expect(ring.keys[g]).toHaveLength(32);
          }

          const roundtripped = decodeVaultKeyring(encodeVaultKeyring(ring));
          expect(roundtripped).toEqual(ring);

          const pubs = deviceSecrets.map((s) => toMultikey(publicKeyOf(s)));
          const outsiderPub = toMultikey(publicKeyOf(outsiderSecret));
          const recipients = [...new Set([...pubs.map((p) => zuPubToAgeRecipient(p)), recPub])];
          const cipher = await sealVaultKeychain(ring, recipients);

          for (const s of deviceSecrets) {
            const opened = await openVaultKeychain(cipher, [zuSecretToAgeIdentity(s)]);
            expect(opened).toEqual(ring);
          }
          expect(await openVaultKeychain(cipher, [recId])).toEqual(ring);

          if (!pubs.includes(outsiderPub)) {
            const rejected = await openVaultKeychain(cipher, [zuSecretToAgeIdentity(outsiderSecret)]);
            expect(rejected).toBeUndefined();
          }
        },
      ),
      { numRuns: 18 },
    );
  }, 20_000);

  it("property: age STREAM blobs roundtrip across exact 64 KiB chunk boundaries and reject bit-flipped ciphertexts", async () => {
    const boundaryLenArb = fc.constantFrom(0, 1, 17, 1024, 65_535, 65_536, 65_537, 131_072);
    await fc.assert(
      fc.asyncProperty(
        boundaryLenArb,
        fc.integer({ min: 1, max: 255 }),
        fc.double({ min: 0.25, max: 0.99, noNaN: true }),
        async (len, seed, posFrac) => {
          const plain = new Uint8Array(len);
          for (let i = 0; i < len; i++) plain[i] = (i * seed + 13) & 0xff;

          const { fileIdentity, cipher } = await sealAgeBlob(plain);
          const restored = await openAgeBlob(cipher, fileIdentity);
          expect(restored).toEqual(plain);

          const tampered = cipher.slice();
          const targetIdx = Math.min(tampered.length - 1, Math.max(tampered.length - 16, Math.floor(tampered.length * posFrac)));
          tampered[targetIdx] = (tampered[targetIdx] ?? 0) ^ 0x01;
          await expect(openAgeBlob(tampered, fileIdentity)).rejects.toThrow();
        },
      ),
      { numRuns: 16 },
    );
  }, 20_000);
});
