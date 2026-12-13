import { type PlcOperation, toDidKey, ZU_FRAGMENT, zuFragment } from "@pol/zu";

type Methods = PlcOperation["verificationMethods"];
type Addition = { kind: "present" } | { kind: "conflict"; name: string } | { kind: "append"; methods: Methods };

export function planSigningKeyAddition(methods: Readonly<Methods>, publicKey: Uint8Array): Addition {
  const value = toDidKey("ed25519", publicKey);
  if (Object.entries(methods).some(([name, key]) => ZU_FRAGMENT.test(name) && key === value)) {
    return { kind: "present" };
  }
  const name = zuFragment(publicKey);
  if (Object.hasOwn(methods, name)) return { kind: "conflict", name };
  return { kind: "append", methods: { ...methods, [name]: value } };
}
