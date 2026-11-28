// Decision 0171: when @pol/places is disabled or unloaded, the device still
// boots offline and routes records for the home city through the shown city's sync.

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import type { KeyService, RecordClient } from "@pol/device";
import { randomSecretKey, secretKeySigner } from "@pol/zu";
import { afterEach, expect, test } from "vitest";

const CITY = "did:zu:citycitycitycitycitycityci";
const ME = "did:zu:personpersonpersonpersonpe";

let device: App | undefined;
afterEach(async () => {
  await device?.dispose();
  device = undefined;
});

test("without @pol/places enabled, the device boots offline and writes/queries records for the home city", async () => {
  const nowhere = "http://127.0.0.1:1";
  const layer: Layer = {
    source: "test-no-places",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "places", disabled: true },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true, keep: "memory" } },
      { op: "config", id: "city", config: { city: CITY, label: "本城" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
      { op: "intercept", id: "store", intercept: { keys: { types: ["pol/note"] } } },
    ],
  };
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  expect(device.ctx.get("places")).toBeUndefined();
  const keys = device.ctx.get("keys") as KeyService;
  const store = device.ctx.get("store") as RecordClient;
  keys.load({ did: ME, signer: secretKeySigner(randomSecretKey()) });
  const writer = device.ctx.intercept("keys", { types: ["pol/note"] });
  await writer.store.write({ type: "pol/note", key: "hello", to: CITY, body: { text: "hi" } });
  const held = await store.query({ to: CITY, type: "pol/note" });
  expect(held).toHaveLength(1);
  expect(held[0]?.body?.text).toBe("hi");
});

test("when @pol/places is enabled and then unloaded, ctx.places comes up and disappears cleanly", async () => {
  const nowhere = "http://127.0.0.1:1";
  const layer: Layer = {
    source: "test-places-unload",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true, keep: "memory" } },
      { op: "config", id: "places", config: { directory: nowhere, dev: true } },
      { op: "config", id: "city", config: { city: CITY, label: "本城" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  expect(device.ctx.get("places")).toBeDefined();
  const entry = [...device.loader.entries()].find((e) => e.options.id === "places");
  expect(entry).toBeDefined();
  await entry?.innerFiber?.dispose();
  expect(device.ctx.get("places")).toBeUndefined();
});

test("unanchored PlacesService routes personal records nowhere, never polls closed cities, and forgets retired anchors", async () => {
  const nowhere = "http://127.0.0.1:1";
  const OTHER = "did:zu:othercityothercityotherc";
  const CLOSED = "did:zu:closedcityclosedcityclos";
  const layer: Layer = {
    source: "test-places-unanchored",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "link", config: { origin: nowhere } },
      { op: "config", id: "host", config: { origin: nowhere } },
      { op: "config", id: "garden", config: { origin: nowhere } },
      { op: "config", id: "store", config: { directory: nowhere, dev: true, keep: "memory" } },
      {
        op: "config",
        id: "places",
        config: { home: CITY, current: CITY, anchor: "none", key: "", background: true, findMs: 0, directory: nowhere, dev: true },
      },
      { op: "config", id: "city", config: { city: CITY, label: "本城" } },
      { op: "config", id: "sync", config: { city: CITY, firstReadMs: 0 } },
    ],
  };
  device = await boot(profiles.device, [layer], { modules: deviceModules });
  const places = device.ctx.places;
  expect(places.anchor).toBe("");
  expect(places.carrier(undefined, true)).toBe("");
  expect(places.carrier(undefined, false)).toBe("");

  places.add({ did: OTHER, host: "http://127.0.0.1:2", standing: "resident" });
  places.setAnchor(OTHER);
  expect(places.anchor).toBe(OTHER);
  expect(places.carrier(undefined, true)).toBe(OTHER);
  expect(places.remove(OTHER)).toBe(false);

  places.add({ did: CLOSED, host: "http://127.0.0.1:3", standing: "resident", closed: 1700000000000 });
  const closedGroup = [...device.loader.entries()].find((e) => e.options.id.includes(CLOSED.slice(-12)));
  expect(closedGroup).toBeUndefined();

  places.note(OTHER, { standing: "visitor" });
  places.setAnchor("");
  expect(places.anchor).toBe("");
  expect(places.carrier(undefined, true)).toBe("");
  const otherGroup = [...device.loader.entries()].find((e) => e.options.id.includes(OTHER.slice(-12)));
  expect(otherGroup).toBeUndefined();
  expect(places.remove(OTHER)).toBe(true);
  expect(places.remove(CLOSED)).toBe(true);
});
