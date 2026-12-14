import { publicKeyOf, randomSecretKey, toDidKey, zuFragment } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import { planSigningKeyAddition } from "../src/recovery.ts";

test("adding a signer preserves every method regardless of size and iteration order", () => {
  const entries = Array.from({ length: 32 }, (_, i) => {
    const key = publicKeyOf(randomSecretKey());
    return [i === 0 ? "zu" : zuFragment(key), toDidKey("ed25519", key)];
  });
  const next = publicKeyOf(randomSecretKey());
  const value = toDidKey("ed25519", next);
  entries.push(["external", value], ["other", value]);
  fc.assert(
    fc.property(fc.shuffledSubarray(entries), (sample) => {
      const before = Object.freeze(Object.fromEntries(sample));
      const methods = { ...before, [zuFragment(next)]: value };
      expect(planSigningKeyAddition(before, next)).toEqual({ kind: "append", methods });
      expect(planSigningKeyAddition(methods, next)).toEqual({ kind: "present" });
    }),
  );
});
