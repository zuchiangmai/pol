// The person on this device (person.ts): what the pages are told about them,
// where their recovery key is, the key filled back before the device drops its
// copy, and signing out. Keys held in memory here stand for IndexedDB.
// Made-up keys only.

import { base64Encode, base64urlEncode, publicKeyOf, randomRotationSecret, randomSecretKey, toHex, toMultikey } from "@pol/zu";
import { expect, test } from "vitest";
import type { Held } from "../src/keys.ts";
import { personModel } from "../src/person.ts";
import { recoveryText } from "../src/recovery.ts";

function device(start: Held | undefined) {
  let held = start;
  const left: string[] = [];
  const api = personModel({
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

test("the pages are told the identity number, the name, the public key and where the key is, never the signing key", async () => {
  const start = fresh();
  const { api } = device(start);
  expect(api.person.getSnapshot()).toBeUndefined();
  let heard = 0;
  api.person.subscribe(() => heard++);
  await api.refresh();
  expect(api.person.getSnapshot()).toEqual({
    did: "did:zu:abc",
    name: "试用居民",
    publicKey: toMultikey(publicKeyOf(start.secret)),
    recovery: "unsaved",
  });
  // The signing key in none of its usual spellings (its first byte alone, as the test once checked, is a number that
  // the public key's text often holds by chance).
  const told = JSON.stringify(api.person.getSnapshot());
  for (const spelled of [toHex(start.secret), base64Encode(start.secret), base64urlEncode(start.secret)])
    expect(told).not.toContain(spelled);
  expect(heard).toBe(2);
  // Read again with nothing changed: the same snapshot, and no one is told.
  const before = api.person.getSnapshot();
  await api.refresh();
  expect(api.person.getSnapshot()).toBe(before);
  expect(heard).toBe(2);
});

test("while the key is only here it is unsaved and can be read; filled back, it is saved and the copy is gone", async () => {
  const start = fresh();
  const rotation = start.rotation as NonNullable<Held["rotation"]>;
  const { api, held } = device(start);
  await api.refresh();
  expect(api.person.getSnapshot()?.recovery).toBe("unsaved");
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
  expect(api.person.getSnapshot()?.recovery).toBe("saved");
  expect(api.recoveryKey()).toBeUndefined();
});

test("a device logged in from another never held the key: it is elsewhere, and there is nothing to check", async () => {
  const { api } = device({ did: "did:zu:abc", secret: randomSecretKey() });
  await api.refresh();
  expect(api.person.getSnapshot()?.recovery).toBe("elsewhere");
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
  expect(api.person.getSnapshot()).toBeUndefined();
  expect(left).toEqual(["left"]);
});
