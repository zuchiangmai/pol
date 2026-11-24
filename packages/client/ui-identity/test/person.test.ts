// The person on this device (person.ts): what the pages are told about them,
// where their recovery key is, multi-account switching, frictionless sign-out
// (keeping every account in the keyring), and removing an account from this
// device. Made-up keys only.

import { base64Encode, base64urlEncode, publicKeyOf, randomRotationSecret, randomSecretKey, toHex, toMultikey } from "@pol/zu";
import { expect, test } from "vitest";
import { type Held, keysHere } from "../src/keys.ts";
import { personModel } from "../src/person.ts";
import { NOT_SAVED, recoveryText } from "../src/recovery.ts";

function device(start: Held | undefined, clock = { now: 1794528000000 }) {
  const keys = keysHere(undefined);
  const ready = start ? keys.save(start) : Promise.resolve();
  const left: (string | undefined)[] = [];
  const purged: string[] = [];
  const api = personModel({
    load: async () => {
      await ready;
      return keys.load();
    },
    get: (did) => keys.get(did),
    list: async () => {
      await ready;
      return keys.list();
    },
    save: (next, activate) => keys.save(next, activate),
    note: (did, info) => keys.note(did, info),
    activate: (did) => keys.activate(did),
    deactivate: () => keys.deactivate(),
    forget: (did) => keys.forget(did),
    purge: async (did) => void purged.push(did),
    name: async (did) => (did === "did:zu:abc" ? "试用居民" : did === "did:zu:kai" ? "kai" : null),
    handle: async (did) => (did === "did:zu:abc" ? "shiyong.city.test" : null),
    left: (to) => void left.push(to),
    now: () => clock.now,
  });
  return { api, keys, left, purged, held: () => keys.load(), clock };
}

const fresh = (did = "did:zu:abc"): Held => ({
  did,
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
  const told = JSON.stringify(api.person.getSnapshot());
  const listed = JSON.stringify(api.accounts.getSnapshot());
  for (const spelled of [toHex(start.secret), base64Encode(start.secret), base64urlEncode(start.secret)]) {
    expect(told).not.toContain(spelled);
    expect(listed).not.toContain(spelled);
  }
  expect(heard).toBe(2);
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
  expect((await held())?.rotation).toBeDefined();
  expect(await api.confirm(recoveryText(rotation).slice(-6))).toBe("no-match");
  expect((await held())?.rotation).toBeDefined();
  expect(await api.confirm(` ${recoveryText(rotation)}\n`)).toBe("saved");
  const current = await held();
  expect(current?.rotation).toEqual(rotation);
  expect(current?.saved).toBe(1794528000000);
  expect(current?.checked).toBe(1794528000000);
  expect(current?.secret).toEqual(start.secret);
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
  await api.later();
  expect(api.person.getSnapshot()).toMatchObject({ due: false, snooze: false });
  await api.later();
  expect((await held())?.later).toBe(t0 + 14 * DAY);
  expect(await due(t0 + 21 * DAY - 1)).toBe(false);
  expect(await due(t0 + 21 * DAY)).toBe(true);
  expect(await api.confirm(recoveryText(rotation))).toBe("saved");
  expect((await held())?.later).toBeUndefined();
  expect(api.person.getSnapshot()?.snooze).toBe(true);
  expect((await held())?.saved).toBe(t0);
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

test("signing out never asks for the recovery key and keeps every account in the keyring; switching restores it; removing purges it without re-entering a saved key", async () => {
  const first = fresh("did:zu:abc");
  const second = fresh("did:zu:kai");
  const rotation = first.rotation as NonNullable<Held["rotation"]>;
  const { api, keys, left, purged, held, clock } = device(first);
  await api.refresh();

  // Even while unsaved, signing out to visitor mode works immediately because the account stays in the keyring.
  expect(await api.signOut()).toBeUndefined();
  expect(await held()).toBeUndefined();
  expect(api.person.getSnapshot()).toBeUndefined();
  expect(api.accounts.getSnapshot()).toMatchObject([{ did: "did:zu:abc", name: "试用居民", current: false }]);
  expect(left).toEqual([undefined]);

  // One-tap sign-in back to the saved account, then save its recovery key and add a second account alongside it.
  expect(await api.switchAccount("did:zu:abc")).toBe(true);
  expect(api.person.getSnapshot()?.did).toBe("did:zu:abc");
  expect(await api.confirm(recoveryText(rotation))).toBe("saved");
  await keys.save(second, true);
  await api.refresh();
  expect(api.accounts.getSnapshot().map((a) => [a.did, a.current])).toEqual([
    ["did:zu:kai", true],
    ["did:zu:abc", false],
  ]);

  // Removing an unsaved account warns unless forced; forcing discards it and purges its local stores.
  expect(api.removeRefusal()).toBe(NOT_SAVED);
  expect(await api.removeAccount()).toBe(NOT_SAVED);
  expect(await api.removeAccount(undefined, true)).toBeUndefined();
  expect(purged).toEqual(["did:zu:kai"]);
  expect(api.person.getSnapshot()).toBeUndefined();
  expect(api.accounts.getSnapshot().map((a) => a.did)).toEqual(["did:zu:abc"]);

  // Switch back to abc long after 10 minutes: removing a kept account never asks to re-enter the recovery key.
  clock.now += 30 * 86_400_000;
  await api.switchAccount("did:zu:abc");
  expect(api.removeRefusal()).toBeUndefined();
  expect(await api.removeAccount()).toBeUndefined();
  expect(purged).toEqual(["did:zu:kai", "did:zu:abc"]);
  expect(api.accounts.getSnapshot()).toEqual([]);
});
