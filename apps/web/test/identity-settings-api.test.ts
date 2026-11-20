// 设置's 身份, the shell's side (identity/settings-api.ts): what the view is
// told about the person on this device, where their recovery key is, the key
// filled back before the device drops its copy, and signing out. Keys held in
// memory here stand for IndexedDB. Made-up keys only.

import { base64Encode, base64urlEncode, publicKeyOf, randomRotationSecret, randomSecretKey, toHex, toMultikey } from "@pol/zu";
import { expect, test } from "vitest";
import { recoveryText } from "../src/identity/recovery.ts";
import { identityApi } from "../src/identity/settings-api.ts";
import type { Held } from "../src/keys.ts";

function device(start: Held | undefined) {
  let held = start;
  const left: string[] = [];
  const api = identityApi({
    load: async () => held,
    save: async (next) => {
      held = next;
    },
    forget: async () => {
      held = undefined;
    },
    name: async (did) => (did === "did:zu:abc" ? "试用居民" : null),
    left: () => void left.push("left"),
    now: () => 1794528000000,
  });
  return { api, left, held: () => held };
}

const fresh = (): Held => ({
  did: "did:zu:abc",
  secret: randomSecretKey(),
  rotation: { curve: "p256", secret: randomRotationSecret("p256") },
});

test("the view is told the identity number, the name and the public key, never the signing key", async () => {
  const start = fresh();
  const { api } = device(start);
  expect(api.me()).toBeUndefined();
  let heard = 0;
  api.watch(() => heard++);
  await api.refresh();
  expect(api.me()).toEqual({ did: "did:zu:abc", name: "试用居民", publicKey: toMultikey(publicKeyOf(start.secret)) });
  // The signing key in none of its usual spellings (its first byte alone, as the test once checked, is a number that
  // the public key's text often holds by chance).
  const told = JSON.stringify(api.me());
  for (const spelled of [toHex(start.secret), base64Encode(start.secret), base64urlEncode(start.secret)])
    expect(told).not.toContain(spelled);
  expect(heard).toBeGreaterThanOrEqual(2);
});

test("while the key is only here it is unsaved and can be read; filled back, it is saved and the copy is gone", async () => {
  const start = fresh();
  const rotation = start.rotation as NonNullable<Held["rotation"]>;
  const { api, held } = device(start);
  await api.refresh();
  expect(api.recovery()).toBe("unsaved");
  expect(api.recoveryKey()).toBe(recoveryText(rotation));
  expect(await api.confirm("  ")).toBe("empty");
  expect(await api.confirm("p256:nothing")).toBe("no-match");
  expect(held()?.rotation).toBeDefined();
  expect(await api.confirm(recoveryText(rotation).slice(-6))).toBe("no-match");
  expect(held()?.rotation).toBeDefined();
  expect(await api.confirm(` ${recoveryText(rotation)}\n`)).toBe("saved");
  expect(held()?.rotation).toBeUndefined();
  expect(held()?.saved).toBe(1794528000000);
  expect(held()?.secret).toEqual(start.secret);
  expect(api.recovery()).toBe("saved");
  expect(api.recoveryKey()).toBeUndefined();
});

test("a device logged in from another never held the key: it is elsewhere, and there is nothing to check", async () => {
  const { api } = device({ did: "did:zu:abc", secret: randomSecretKey() });
  await api.refresh();
  expect(api.recovery()).toBe("elsewhere");
  expect(api.recoveryKey()).toBeUndefined();
  expect(await api.confirm("anything")).toBe("saved");
});

test("signing out is refused while the key is only here; once saved the keys leave and the shell is told", async () => {
  const start = fresh();
  const rotation = start.rotation as NonNullable<Held["rotation"]>;
  const { api, left, held } = device(start);
  await api.refresh();
  expect(api.signOutRefusal()).toBeDefined();
  expect(await api.signOut()).toBe(api.signOutRefusal());
  expect(held()).toBeDefined();
  expect(left).toEqual([]);

  await api.confirm(recoveryText(rotation));
  expect(api.signOutRefusal()).toBeUndefined();
  expect(await api.signOut()).toBeUndefined();
  expect(held()).toBeUndefined();
  expect(api.me()).toBeUndefined();
  expect(left).toEqual(["left"]);
});
