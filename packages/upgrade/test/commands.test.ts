import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { guideModel, upgradeGuide } from "../src/guide.ts";
import type { OldEntry } from "../src/old.ts";
import { parseOldKey } from "../src/oldKey.ts";
import { fakeGuide, LOGAN, OLD_ID } from "./client/fake.ts";
import { keyStringOf } from "./key-text.ts";

const SEED = new Uint8Array(32).fill(5);

test("upgrade commands pass checkCommandSchemas, checkCommandsOffline, and mark migrate confirm: true", async () => {
  const guide = fakeGuide({ found: [LOGAN] });
  const model = guideModel(guide);

  expect(checkCommandSchemas("upgrade", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("upgrade", model.commands)).toEqual([]);
  expect(model.commands.migrate.confirm).toBe(true);
});

test("upgrade commands execute status, inspect, readKey, migrate, checkName, setName, and return nextStep on errors", async () => {
  const started: string[] = [];
  const claimed: string[] = [];
  const key = keyStringOf(SEED);
  const parsed = parseOldKey(key);
  const keyId = "old" in parsed ? parsed.old.id : "";
  const entry: OldEntry = { id: OLD_ID, v: 2, name: "Logan", created: 1, sign: { privateKey: { type: "seed", seed: SEED } } };

  let snap = {
    old: undefined as { id: string; name?: string } | undefined,
    outcome: undefined as "new" | undefined,
    busy: false,
    steps: [],
  };
  const listeners = new Set<() => void>();
  const innerModel = {
    city: "did:zu:city",
    getSnapshot: () => snap,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    begin: async (old: { id: string; name?: string }) => {
      started.push(old.id);
      snap = { ...snap, old: { id: old.id, ...(old.name ? { name: old.name } : {}) }, outcome: "new" };
      for (const l of listeners) l();
    },
    checkName: async (name: string) => (name === "taken" ? ("taken" as const) : ("free" as const)),
    setName: async (name: string) => {
      claimed.push(name);
    },
    resume: async () => {},
    preview: async () => undefined,
    wake: () => {},
    stop: () => {},
  };

  const guide = upgradeGuide(innerModel, { olds: async () => [entry] });
  const model = guideModel(guide);

  const status0 = await model.commands.status.run({});
  expect(status0.ok).toBe(true);

  const emptyKey = await model.commands.readKey.run({ text: "   " });
  expect(emptyKey.ok).toBe(false);
  if (!emptyKey.ok) {
    expect(emptyKey.error.code).toBe("invalid");
    expect(emptyKey.error.field).toBe("text");
    expect(emptyKey.error.nextStep).toBeTruthy();
  }

  const okKey = await model.commands.readKey.run({ text: key });
  expect(okKey).toEqual({ ok: true, data: { id: keyId } });

  const inspected = await model.commands.inspect.run({ id: keyId });
  expect(inspected.ok).toBe(true);
  if (inspected.ok) expect(inspected.data.found.map((f) => f.id)).toEqual([keyId]);

  const missingMigrate = await model.commands.migrate.run({ id: "missing-id" });
  expect(missingMigrate.ok).toBe(false);
  if (!missingMigrate.ok) {
    expect(missingMigrate.error.code).toBe("not_found");
    expect(missingMigrate.error.nextStep).toBeTruthy();
  }

  const migrated = await model.commands.migrate.run({ id: OLD_ID });
  expect(migrated).toEqual({ ok: true, data: { started: true, id: OLD_ID, outcome: "new", busy: false } });
  expect(started).toEqual([OLD_ID]);

  const freeCheck = await model.commands.checkName.run({ name: "logan" });
  expect(freeCheck).toEqual({ ok: true, data: { name: "logan", status: "free" } });

  const takenCheck = await model.commands.checkName.run({ name: "taken" });
  expect(takenCheck).toEqual({ ok: true, data: { name: "taken", status: "taken" } });

  const setRes = await model.commands.setName.run({ name: "logan" });
  expect(setRes).toEqual({ ok: true, data: { name: "logan", claimed: true } });
  expect(claimed).toEqual(["logan"]);

  guide.stop();
});
