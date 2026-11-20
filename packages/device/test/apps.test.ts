// The roster following its publishers (apps.ts, zumind 0108): a newer version
// is taken when what the person agreed to covers what it asks for; otherwise
// the installed one goes on running and the newer one waits, its status saying
// what more it asks for, until the person agrees. A city default takes what
// the new version asks for. Booted through the loader with the device's
// module table.

import { boot, type Profile } from "@pol/boot";
import { afterEach, expect, test } from "vitest";
import type { AppsService } from "../src/apps.ts";
import { appId, deviceModules, type Listing } from "../src/index.ts";

const PUBLISHER = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ID = appId(PUBLISHER, "aide");

const profile: Profile = {
  name: "test-device",
  kind: "device",
  layers: [{ source: "test", patches: [{ op: "insert", row: { id: "apps", name: "@pol/device/apps" } }] }],
};

/** One version of the app: its code says which version it is, so each version has its own CID. */
function version(v: string, grants: Listing["grants"] = {}, services: readonly string[] = []): Listing {
  return {
    id: ID,
    cid: `cid-${v}`,
    publisher: PUBLISHER,
    name: "aide",
    title: "助手",
    summary: "",
    version: v,
    notes: "",
    code: `(require) => ({ version: "${v}", apply() {} })`,
    grants,
    services,
    category: "AI",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  };
}

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
});

async function device(): Promise<{ apps: AppsService; intercept: () => unknown; changed: () => number }> {
  const running = await boot(profile, [], { modules: deviceModules });
  stop = running.dispose;
  await running.loader.await();
  const apps = running.ctx.get("apps") as AppsService;
  let changes = 0;
  running.ctx.on("apps/changed", () => {
    changes++;
  });
  return { apps, intercept: () => running.loader.store[`app-${ID}`]?.options.intercept, changed: () => changes };
}

const DATA = { data: { read: ["aide/thread"], write: ["aide/thread"] } };

test("a version that asks for no more is taken, keeping what was agreed to", async () => {
  const { apps, intercept } = await device();
  await apps.install(version("0.1.1", DATA, ["llm"]), CITY, DATA);
  await apps.follow([version("0.1.2", { data: { read: ["aide/thread"] } }, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", listing: "cid-0.1.2", grants: DATA, waiting: undefined, error: undefined });
  expect(intercept()).toEqual(DATA);
});

test("a version that asks for more waits: the installed one runs untouched, and its status says only what is new", async () => {
  const { apps, intercept, changed } = await device();
  await apps.install(version("0.1.1", {}, ["llm"]), CITY, {});
  const before = changed();
  await apps.follow([version("0.1.2", { keys: { types: ["aide/share"] }, ...DATA }, ["llm", "stt"])]);
  const status = apps.installed(ID);
  expect(status).toMatchObject({ version: "0.1.1", listing: "cid-0.1.1", grants: {}, error: undefined });
  expect(status?.waiting).toEqual({
    version: "0.1.2",
    listing: "cid-0.1.2",
    grants: { keys: { types: ["aide/share"] }, ...DATA },
    services: ["stt"],
  });
  expect(intercept()).toEqual({});
  expect(changed()).toBe(before + 1);

  // Reading the market again changes nothing and says nothing.
  await apps.follow([version("0.1.2", { keys: { types: ["aide/share"] }, ...DATA }, ["llm", "stt"])]);
  expect(changed()).toBe(before + 1);

  // The person agrees on the workshop's page: the new version runs with what it asks for.
  await apps.update(ID);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", waiting: undefined, services: ["llm", "stt"], error: undefined });
  expect(intercept()).toEqual({ keys: { types: ["aide/share"] }, ...DATA });
});

test("the newest version replaces the one that waits; one that asks for no more again is taken", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  await apps.follow([version("0.1.2", { ...DATA, files: { write: ["image/*"] } })]);
  expect(apps.installed(ID)?.waiting?.version).toBe("0.1.2");
  await apps.follow([version("0.1.3", { ...DATA, files: { write: ["image/png", "audio/ogg"] } })]);
  expect(apps.installed(ID)?.waiting).toMatchObject({ version: "0.1.3", grants: { files: { write: ["image/png", "audio/ogg"] } } });
  await apps.follow([version("0.1.4", DATA)]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.4", waiting: undefined });
});

test("an app installed before the services agreed to were kept is not stopped for its services", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  // As a roster written by the earlier version reads: no services.
  const kept = (apps as unknown as { roster: { apps: Array<Record<string, unknown>> } }).roster;
  delete kept.apps[0]?.services;
  await apps.follow([version("0.1.2", {}, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", services: ["llm"], waiting: undefined });
});

test("a city default follows with what the new version asks for", async () => {
  const { apps, intercept } = await device();
  await apps.applyDefaults(CITY, [version("0.1.1")], new Set([ID]));
  expect(apps.installed(ID)).toMatchObject({ byDefault: true, grants: {} });
  await apps.follow([version("0.1.2", DATA, ["llm"])]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", byDefault: true, grants: DATA, waiting: undefined });
  expect(intercept()).toEqual(DATA);
});

test("an app the person turned off stays off when it follows", async () => {
  const { apps, intercept } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  await apps.setEnabled(ID, false);
  await apps.follow([version("0.1.2")]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.2", enabled: false });
  expect(intercept()).toBeUndefined();
});

test("uninstalling forgets the version that waits", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1"), CITY, {});
  await apps.follow([version("0.1.2", DATA)]);
  await apps.uninstall(ID);
  await apps.install(version("0.1.1"), CITY, {});
  expect(apps.installed(ID)?.waiting).toBeUndefined();
});

test("what the person had on the desktop this one replaces is carried: installed when its listing is seen, and a default they took off stays off", async () => {
  const { apps } = await device();
  const OTHER = "other-app-id";
  const other: Listing = { ...version("1.0.0"), id: OTHER, name: "live", title: "现场", cid: "cid-live" };
  // The city's default came before the person's identity did.
  await apps.applyDefaults(CITY, [other], new Set([OTHER]));
  expect(apps.installed(OTHER)).toMatchObject({ byDefault: true });

  // In V0.2 they had installed 助手 themselves and taken 现场 off.
  await apps.carry([ID], [OTHER]);
  expect(apps.installed(OTHER)).toBeUndefined();
  expect(apps.installed(ID)).toBeUndefined();

  // The workshop reads its listings again: 助手 is installed as theirs, with what it asks for; 现场 does not come back.
  await apps.applyDefaults(CITY, [version("0.1.1", DATA), other], new Set([OTHER]));
  expect(apps.installed(ID)).toMatchObject({ byDefault: false, grants: DATA });
  expect(apps.installed(OTHER)).toBeUndefined();

  // Carried once: taken off afterwards, it is the person's choice and stays off.
  await apps.uninstall(ID);
  await apps.applyDefaults(CITY, [version("0.1.1", DATA), other], new Set([OTHER]));
  expect(apps.installed(ID)).toBeUndefined();
});

test("an app installed before listings said whom it is for takes that from its listing, with no new version", async () => {
  const { apps, changed } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  const before = changed();
  await apps.follow([{ ...version("0.1.1", DATA), for: ["coordinator"], desk: false }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", for: ["coordinator"], desk: false, waiting: undefined });
  // The desktop hears of it and draws its tiles again.
  expect(changed()).toBeGreaterThan(before);
});

test("whom an app is for follows its newest listing even while that version waits for the person", async () => {
  const { apps } = await device();
  await apps.install(version("0.1.1", DATA), CITY, DATA);
  // The newer version asks for more: it waits, and the installed one runs; its tile goes by what the newest listing says.
  const more = { data: { read: ["aide/thread", "aide/note"], write: ["aide/thread"] } };
  await apps.follow([{ ...version("0.1.2", more), for: ["coordinator"], desk: false }]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", for: ["coordinator"], desk: false });
  expect(apps.installed(ID)?.waiting?.version).toBe("0.1.2");
});

test("an app built for an older pol does not run and says why, instead of waiting for a service that never comes", async () => {
  const { apps } = await device();
  const old = { ...version("0.1.0"), code: `(require) => ({ inject: ["slots"], apply(ctx) { ctx.slots.show("aide", {}); } })` };
  await apps.install(old, CITY, {});
  const status = apps.installed(ID);
  expect(status?.error).toBe(
    "aide was built for an older pol: it asks for slots, which pol calls views now; its publisher has to build it again",
  );
  // Its publisher builds it again: the new version runs, and the line goes.
  await apps.follow([version("0.1.1")]);
  expect(apps.installed(ID)).toMatchObject({ version: "0.1.1", error: undefined });
});
