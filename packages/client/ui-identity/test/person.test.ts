// The person on this device (person.ts): what the pages are told about them,
// where their recovery key is, the key filled back before the device drops its
// copy, and signing out. Keys held in memory here stand for IndexedDB.
// Made-up keys only.

import { base64Encode, base64urlEncode, publicKeyOf, randomRotationSecret, randomSecretKey, toHex, toMultikey } from "@pol/zu";
import { expect, test } from "vitest";
import type { Held } from "../src/keys.ts";
import { personModel } from "../src/person.ts";
import { CHECK_FIRST, recoveryText } from "../src/recovery.ts";

function device(start: Held | undefined, clock = { now: 1794528000000 }) {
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
    handle: async (did) => (did === "did:zu:abc" ? "shiyong.city.test" : null),
    left: () => void left.push("left"),
    now: () => clock.now,
  });
  return { api, left, held: () => held, clock };
}

const fresh = (): Held => ({
  did: "did:zu:abc",
  secret: randomSecretKey(),
  rotation: { curve: "p256", secret: randomRotationSecret("p256") },
});

test("the pages are told the identity number, the name, the handle, the public key and where the key is, never the signing key", async () => {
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
    due: false,
    handle: "shiyong.city.test",
    snooze: true,
    checked: null,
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

test("while the key is only here it is unsaved and can be read; filled back, it is saved and this device keeps its copy", async () => {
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
  // People forget it (owner 2026-11-21): the device that made the identity keeps the key, to show it again.
  expect(held()?.rotation).toEqual(rotation);
  expect(held()?.saved).toBe(1794528000000);
  expect(held()?.checked).toBe(1794528000000);
  expect(held()?.secret).toEqual(start.secret);
  expect(api.person.getSnapshot()).toMatchObject({ recovery: "kept", due: false });
  expect(api.recoveryKey()).toBe(recoveryText(rotation));
});

test("a kept key is asked for again two weeks after it was saved, then every half year; 稍后再说 waits a week, once", async () => {
  const DAY = 86_400_000;
  const start = fresh();
  const rotation = start.rotation as NonNullable<Held["rotation"]>;
  const { api, held, clock } = device(start);
  const t0 = clock.now;
  await api.refresh();
  await api.confirm(recoveryText(rotation));
  const due = async (at: number): Promise<boolean | undefined> => {
    clock.now = at;
    await api.refresh();
    return api.person.getSnapshot()?.due;
  };
  expect(await due(t0 + 14 * DAY - 1)).toBe(false);
  expect(await due(t0 + 14 * DAY)).toBe(true);
  // 稍后再说: not before a week has passed, and only once.
  await api.later();
  expect(api.person.getSnapshot()).toMatchObject({ due: false, snooze: false });
  await api.later();
  expect(held()?.later).toBe(t0 + 14 * DAY);
  expect(await due(t0 + 21 * DAY - 1)).toBe(false);
  expect(await due(t0 + 21 * DAY)).toBe(true);
  // Filled back: half a year from then, and 稍后 is forgotten.
  expect(await api.confirm(recoveryText(rotation))).toBe("saved");
  expect(held()?.later).toBeUndefined();
  expect(api.person.getSnapshot()?.snooze).toBe(true);
  expect(held()?.saved).toBe(t0);
  expect(api.person.getSnapshot()).toMatchObject({ recovery: "kept", due: false });
  expect(await due(t0 + 21 * DAY + 183 * DAY - 1)).toBe(false);
  expect(await due(t0 + 21 * DAY + 183 * DAY)).toBe(true);
});

test("a device that dropped its copy before keeps saying so, and is never asked", async () => {
  const { api } = device({ did: "did:zu:abc", secret: randomSecretKey(), saved: 1 });
  await api.refresh();
  expect(api.person.getSnapshot()).toMatchObject({ recovery: "saved", due: false });
  expect(api.recoveryKey()).toBeUndefined();
  await api.later();
  expect(api.person.getSnapshot()?.due).toBe(false);
});

test("a device logged in from another never held the key: it is elsewhere, and there is nothing to check", async () => {
  const { api } = device({ did: "did:zu:abc", secret: randomSecretKey() });
  await api.refresh();
  expect(api.person.getSnapshot()?.recovery).toBe("elsewhere");
  expect(api.recoveryKey()).toBeUndefined();
  expect(await api.confirm("anything")).toBe("saved");
});

test("signing out is refused while the key is only here, and while it is kept unless just filled back; then the keys leave and the shell is told", async () => {
  const start = fresh();
  const rotation = start.rotation as NonNullable<Held["rotation"]>;
  const { api, left, held, clock } = device(start);
  await api.refresh();
  expect(api.signOutRefusal()).toBeDefined();
  expect(await api.signOut()).toBe(api.signOutRefusal());
  expect(held()).toBeDefined();
  expect(left).toEqual([]);

  await api.confirm(recoveryText(rotation));
  // Kept here: signing out takes this copy, so the key is filled back first, within ten minutes.
  clock.now += 10 * 60_000 + 1;
  await api.refresh();
  expect(api.signOutRefusal()).toBe(CHECK_FIRST);
  expect(await api.signOut()).toBe(CHECK_FIRST);
  expect(held()).toBeDefined();
  await api.confirm(recoveryText(rotation));
  expect(api.signOutRefusal()).toBeUndefined();
  expect(await api.signOut()).toBeUndefined();
  expect(held()).toBeUndefined();
  expect(api.person.getSnapshot()).toBeUndefined();
  expect(left).toEqual(["left"]);
});
