import type { KeyResolver } from "@pol/host";
import { createGenesis, type PlcOperation, randomRotationSecret, rotationKey } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { againIn, NO_MATCH, NO_PLC, type RecoveryKey, RegistrationService, type RegistrationState } from "../src/index.ts";
import { ALICE, alice, CITY, type Rig, type RigOptions, rig } from "./rig.ts";

const POST = "test/post";
const RECOVERY: RecoveryKey = { curve: "p256", secret: randomRotationSecret("p256") };
const OTHER: RecoveryKey = { curve: "p256", secret: randomRotationSecret("p256") };

interface Directory {
  readonly known: Set<string>;
  up: boolean;
  asked: number;
  readonly submitted: PlcOperation[];
}

let r: Rig | undefined;
afterEach(async () => {
  await r?.stop();
  r = undefined;
});

async function start(
  options: RigOptions & { readonly known?: boolean; readonly lends?: RecoveryKey; readonly down?: boolean } = {},
): Promise<{
  r: Rig;
  device: Context;
  did: string;
  genesis: PlcOperation;
  directory: Directory;
  state: () => RegistrationState;
  unload: () => Promise<void>;
}> {
  const made = await createGenesis({ rotation: rotationKey(RECOVERY.curve, RECOVERY.secret), zuKeys: [alice.pub] });
  const directory: Directory = { known: new Set(options.known ? [made.did] : []), up: !options.down, asked: 0, submitted: [] };
  const rigged = await rig(options);
  const has = (by: string, pub: string): boolean => directory.known.has(by) && pub === alice.pub;
  (rigged.opts as { keys: KeyResolver }).keys = { isKeyOf: has, isCurrentKey: has };
  const device = rigged.device;
  device.on("registration/ask", async (did) => {
    directory.asked++;
    if (!directory.up) throw new Error("the directory does not answer");
    return directory.known.has(did) ? "there" : "missing";
  });
  device.on("registration/submit", async (did, genesis) => {
    if (!directory.up) throw new Error("the directory does not answer");
    directory.submitted.push(genesis);
    directory.known.add(did);
  });
  const { lends } = options;
  if (lends) device.on("registration/recovery-key", async () => lends);
  device.keys.load({ did: made.did, signer: alice });
  const row = device.plugin(RegistrationService, { recheckMs: 0 });
  await row;
  return {
    r: rigged,
    device,
    did: made.did,
    genesis: made.op,
    directory,
    state: () => device.registration.status().state,
    unload: async () => void (await row.dispose()),
  };
}

const write = async (rigged: Rig, key: string, confirmed = false): Promise<void> => {
  await rigged.granted([POST], (store) => store.write({ type: POST, key, to: CITY, body: { text: key }, confirmed }));
};
const kept = (rigged: Rig, did: string, key: string): number => rigged.storage.existing(did)?.atPath(POST, key).length ?? 0;
const deliveries = (rigged: Rig): number => rigged.calls.filter((c) => c === "POST zu-recs").length;

test("an identity the directory has: nothing is held and what is written is kept", async () => {
  const s = await start({ known: true });
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("registered"));
  expect(s.device.sync.status().held).toBeUndefined();
  await write(s.r, "a");
  await vi.waitFor(() => expect(kept(s.r, s.did, "a")).toBe(1));
  expect(s.directory.submitted).toHaveLength(0);
});

test("missing, and the device still holds the recovery key: it registers again by itself, with the same genesis", async () => {
  const s = await start({ lends: RECOVERY });
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("registered"));
  expect(s.directory.submitted).toEqual([s.genesis]);
  expect(s.device.sync.status().held).toBeUndefined();
  await write(s.r, "a");
  await vi.waitFor(() => expect(kept(s.r, s.did, "a")).toBe(1));
});

test("missing, and no recovery key here: the queue waits and nothing is refused, until the person gives the key", async () => {
  const s = await start();
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("unregistered"));
  expect(s.device.sync.status().held).toBe("unregistered");

  const before = deliveries(s.r);
  await write(s.r, "a");
  await new Promise((resolve) => setTimeout(resolve, 150));
  expect(deliveries(s.r)).toBe(before);
  expect(s.device.sync.status()).toMatchObject({ pending: 1, refused: [] });
  await expect(write(s.r, "must", true)).rejects.toMatchObject({
    word: "unregistered",
    message: "This identity isn’t registered. Register it again first.",
  });
  expect(s.device.sync.status().pending).toBe(1);

  await expect(s.device.registration.register(OTHER)).rejects.toThrow(NO_MATCH);
  s.directory.up = false;
  await expect(s.device.registration.register(RECOVERY)).rejects.toThrow(NO_PLC);
  expect(s.state()).toBe("unregistered");
  s.directory.up = true;
  await s.device.registration.register(RECOVERY);
  expect(s.state()).toBe("registered");
  expect(s.directory.submitted).toEqual([s.genesis]);
  await vi.waitFor(() => expect(kept(s.r, s.did, "a")).toBe(1));
  expect(s.device.sync.status()).toMatchObject({ pending: 0, held: undefined, refused: [] });
});

test("what the host turned down before the device knew waits again, and goes out once registered", async () => {
  const s = await start({ offline: true, down: true });
  r = s.r;
  await s.device.registration.check();
  expect(s.state()).toBe("unknown");
  expect(s.device.sync.status().held).toBeUndefined();
  await write(s.r, "a");
  s.r.online(true);
  await vi.waitFor(() => expect(s.device.sync.status().refused.map((x) => x.word)).toEqual(["bad"]), { timeout: 5_000 });
  expect(s.state()).toBe("unknown");

  s.directory.up = true;
  await s.device.registration.check();
  expect(s.state()).toBe("unregistered");
  expect(s.device.sync.status()).toMatchObject({ pending: 1, refused: [], held: "unregistered" });
  await s.device.registration.register(RECOVERY);
  await vi.waitFor(() => expect(kept(s.r, s.did, "a")).toBe(1));
});

test("a host that says bad to a record of the person's has the directory asked again", async () => {
  const s = await start({ known: true, sync: { settleMs: 0 } });
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("registered"));
  s.directory.known.clear();
  await write(s.r, "a").catch(() => undefined);
  await vi.waitFor(() => expect(s.state()).toBe("unregistered"));
  await vi.waitFor(() => expect(s.device.sync.status()).toMatchObject({ refused: [], held: "unregistered" }));
});

test("with no network nothing is concluded and what is written waits; back online, the directory is asked", async () => {
  const s = await start({ offline: true, down: true, lends: RECOVERY });
  r = s.r;
  await s.device.registration.check();
  expect(s.state()).toBe("unknown");
  await write(s.r, "a");
  expect(s.device.sync.status()).toMatchObject({ pending: 1, held: undefined });

  s.directory.up = true;
  s.r.online(true);
  await vi.waitFor(() => expect(s.state()).toBe("registered"), { timeout: 5_000 });
  await vi.waitFor(() => expect(kept(s.r, s.did, "a")).toBe(1), { timeout: 5_000 });
});

test("an identity that is not a did:zu, or none at all, is not the directory's to answer for", async () => {
  r = await rig();
  let asked = 0;
  r.device.on("registration/ask", async () => {
    asked++;
    return "missing" as const;
  });
  r.device.keys.load({ did: "did:web:example.org", signer: alice });
  await r.device.plugin(RegistrationService, { recheckMs: 0 });
  await r.device.registration.check();
  expect(r.device.registration.status().state).toBe("unknown");
  expect(asked).toBe(0);
  expect(r.device.sync.status().held).toBeUndefined();
  r.device.keys.load({ did: ALICE, signer: alice });
  await vi.waitFor(() => expect(r?.device.registration.status().state).toBe("unregistered"));
});

test("the row unloaded: the queue it held goes on", async () => {
  const s = await start();
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("unregistered"));
  expect(s.device.sync.status().held).toBe("unregistered");
  await write(s.r, "a");
  await s.unload();
  expect(s.device.sync.status().held).toBeUndefined();
  await vi.waitFor(() => expect(deliveries(s.r)).toBeGreaterThan(0));
});

test("a directory that cannot be asked is asked again soon, then less and less often, and within five minutes at most", () => {
  expect(againIn(0)).toBe(5_000);
  expect(againIn(1)).toBe(10_000);
  expect(againIn(3)).toBe(40_000);
  expect(againIn(6)).toBe(300_000);
  expect(againIn(1_000)).toBe(300_000);
});

test("the status as a source: the same snapshot until it changes, and word of each change until the listener lets go", async () => {
  const s = await start();
  r = s.r;
  await vi.waitFor(() => expect(s.state()).toBe("unregistered"));
  const source = s.device.registration.source;
  expect(source.getSnapshot()).toBe(s.device.registration.status());
  expect(source.getSnapshot()).toBe(source.getSnapshot());
  let told = 0;
  const off = source.subscribe(() => told++);
  await s.device.registration.register(RECOVERY);
  expect(told).toBe(2);
  expect(source.getSnapshot()).toEqual({ state: "registered" });
  off();
  s.directory.known.clear();
  await s.device.registration.check();
  expect(s.state()).toBe("unregistered");
  expect(told).toBe(2);
});
