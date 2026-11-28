import { identityToRecipient } from "age-encryption";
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
  });
});
