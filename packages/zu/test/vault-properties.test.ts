import fc from "fast-check";
import { describe, expect, test } from "vitest";
import {
  createVaultKeyring,
  encode,
  encodeVaultKeyring,
  keyMessage,
  mergeVaultKeyring,
  readKeyMessage,
  rotateVaultKeyring,
  type VaultKeyring,
} from "../src/index.ts";

const ALICE = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const REC_A = "age1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq";
const REC_B = "age1zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz";

const bytes32 = fc.uint8Array({ minLength: 32, maxLength: 32 });

function ringOf(root: Uint8Array, secrets: readonly Uint8Array[], recovery: string | undefined): VaultKeyring {
  let ring = createVaultKeyring(root, recovery);
  for (const secret of secrets) ring = rotateVaultKeyring(ring, secret);
  return ring;
}

type Tamper = "none" | "naming" | "history" | "recovery" | "forgetful";

const caseArb = fc.record({
  root: bytes32,
  held: fc.array(bytes32, { maxLength: 3 }),
  ahead: fc.array(bytes32, { maxLength: 3 }),
  behind: fc.nat({ max: 3 }),
  other: bytes32,
  heldRecovery: fc.constantFrom(undefined, REC_A),
  nextRecovery: fc.constantFrom(undefined, REC_A),
  tamper: fc.constantFrom<Tamper>("none", "none", "naming", "history", "recovery", "forgetful"),
});

describe("vault keyrings taken from another device", () => {
  test("a merge never goes back a generation, never changes the naming secret, the recovery recipient or a key already held, and keeps every generation of both; a keyring that would is refused (fix bd36c1499)", () => {
    fc.assert(
      fc.property(caseArb, ({ root, held, ahead, behind, other, heldRecovery, nextRecovery, tamper }) => {
        fc.pre(!other.every((byte, i) => byte === root[i]) && held.every((secret) => !secret.every((byte, i) => byte === other[i])));
        const current = ringOf(root, held, heldRecovery);
        const kept = held.slice(0, Math.max(0, held.length - behind));
        const honest = ringOf(root, behind > 0 ? kept : [...held, ...ahead], nextRecovery);
        const incoming: VaultKeyring =
          tamper === "naming"
            ? { ...honest, namingSecret: other }
            : tamper === "history"
              ? { ...honest, keys: { ...honest.keys, 1: other } }
              : tamper === "recovery"
                ? { ...honest, recoveryRecipient: REC_B }
                : tamper === "forgetful"
                  ? { ...honest, keys: { [honest.currentKv]: honest.keys[honest.currentKv] as Uint8Array } }
                  : honest;
        const merged = mergeVaultKeyring(current, incoming);
        const newer = incoming.currentKv > current.currentKv;
        const broken =
          tamper === "naming" ||
          (tamper === "history" && (incoming.currentKv > 1 || current.currentKv > 1)) ||
          (tamper === "recovery" && heldRecovery !== undefined);
        if (!newer || broken) {
          expect(merged).toBeUndefined();
          return;
        }
        expect(merged?.currentKv).toBe(incoming.currentKv);
        expect(merged?.namingSecret).toEqual(current.namingSecret);
        for (const [kv, secret] of Object.entries(current.keys)) expect(merged?.keys[Number(kv)]).toEqual(secret);
        for (const kv of Object.keys(incoming.keys)) expect(merged?.keys[Number(kv)]).toBeDefined();
        if (heldRecovery !== undefined) expect(merged?.recoveryRecipient).toBe(heldRecovery);
        expect(mergeVaultKeyring(merged, incoming)).toBeUndefined();
      }),
      { numRuns: 200 },
    );
  });

  test("a key message is read only when its vault bytes are a keyring and its home is empty or a DID (fix bd36c1499)", () => {
    const homeArb = fc.oneof(
      fc.constantFrom<{ home: string | undefined; good: boolean }>(
        { home: undefined, good: true },
        { home: "", good: true },
        { home: "did:zu:q4cm5j2xk7hvn3oaz6t2wplb", good: true },
        { home: "did:web:city.example", good: true },
      ),
      fc.stringMatching(/^[a-z/. ]{1,16}$/).map((home) => ({ home, good: false })),
    );
    const vaultArb = fc.oneof(
      fc.constant({ vault: undefined as Uint8Array | undefined, good: true }),
      fc
        .tuple(bytes32, fc.array(bytes32, { maxLength: 2 }))
        .map(([root, more]) => ({ vault: encodeVaultKeyring(ringOf(root, more, REC_A)), good: true })),
      bytes32.map((vault) => ({ vault, good: true })),
      fc
        .uint8Array({ minLength: 1, maxLength: 48 })
        .filter((bytes) => bytes.length !== 32)
        .map((vault) => ({ vault, good: false })),
      bytes32.map((naming) => ({ vault: encode({ $type: "keyring", v: 1, kv: 2, naming, keys: { "1": naming } }), good: false })),
    );
    fc.assert(
      fc.property(bytes32, homeArb, vaultArb, (key, home, vault) => {
        const message = encode({
          $type: "key",
          v: 1,
          did: ALICE,
          key,
          ...(home.home === undefined ? {} : { home: home.home }),
          ...(vault.vault === undefined ? {} : { vault: vault.vault }),
        });
        const read = readKeyMessage(message, ALICE);
        if (home.good && vault.good) expect(read).toMatchObject({ did: ALICE, key });
        else expect(read).toBeUndefined();
        if (home.good && vault.good && home.home !== undefined && home.home !== "")
          expect(readKeyMessage(keyMessage(ALICE, key, home.home, vault.vault), ALICE)).toEqual(read);
      }),
      { numRuns: 200 },
    );
  });
});
