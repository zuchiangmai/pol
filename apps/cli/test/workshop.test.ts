// The workshop end to end, both trees booted from their shipped profiles: the
// host (dev, operating an open city) and the device, talking over HTTP. A
// person joins the city and is admitted; as a resident they list an app; the
// device installs it, runs it in its own SES compartment, follows its next
// version and uninstalls it. A listing by someone who is not a resident does
// not show, and an app that fails says so on its own line.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { v } from "@pol/contract/view";
import {
  appId,
  type Confirmer,
  LISTING_TYPE,
  type Listing,
  listingBody,
  marketOf,
  parseListing,
  type RecordClient,
  readCity,
} from "@pol/device";
import {
  createGenesis,
  type Header,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

let dir: string;
let host: App;
let device: App;
let city: string;
let deviceLayer: () => Layer;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** The record types the dialog was asked about, in order. */
let asked: string[] = [];

/** Says yes to every sensitive signature: the person's dialog, in a test. */
class Yes extends Service implements Confirmer {
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(request: Parameters<Confirmer["confirm"]>[0]): Promise<boolean> {
    asked.push(request.record.type);
    return true;
  }
}

/** A person with a did:zu in the dev directory, unlocked on a device. */
async function person(directory: string): Promise<{ did: string; signer: ReturnType<typeof secretKeySigner> }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

/** Runs `fn` as a kernel-side plugin whose row grants it these record types. */
async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

async function listings(): Promise<readonly Listing[]> {
  const store = device.ctx.get("store") as RecordClient;
  const [records, c] = await Promise.all([store.query({ to: city, type: "app/*" }), readCity(store, city)]);
  return marketOf(city, records, c.state).listings;
}

beforeEach(async () => {
  asked = [];
  dir = mkdtempSync(join(tmpdir(), "pol-workshop-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;
  const hostLayer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
      { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
      { op: "config", id: "did", config: { data: dir, directory, dev: true } },
      { op: "config", id: "records", config: { data: dir } },
      { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
    ],
  };
  host = await boot(profiles.dev, [hostLayer]);
  city = host.ctx.get("cities")?.city() as string;

  deviceLayer = (): Layer => ({
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
    ],
  });
  device = await boot(profiles.device, [deviceLayer()], { modules: deviceModules });
  await device.ctx.plugin(Yes);
  const me = await person(directory);
  device.ctx.get("keys")?.load(me);

  // Join the city; the open city admits at once.
  await granted([ROLE_TYPE], async (store) => {
    const latest = (await readCity(store, city)).chain.at(-1)?.cid;
    return store.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: me.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () =>
    expect((await readCity(device.ctx.get("store") as RecordClient, city)).state.residents.has(me.did)).toBe(true),
  );
});

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const hello = (word: string): string =>
  `(require) => { const { v } = require("@pol/view"); return { inject: ["views"], apply(ctx) { ctx.views.register("home.apps", () => v("p", {}, "${word} " + typeof fetch)); } }; }`;

async function publish(name: string, version: string, code: string): Promise<Header> {
  return granted([LISTING_TYPE], (store) =>
    store.write({
      type: LISTING_TYPE,
      key: name,
      to: city,
      body: listingBody({ name, title: "你好", summary: "说一声你好", version, code, grants: {} }),
    }),
  );
}

test("joining a city and publishing an app ask nothing in a dialog", async () => {
  // The join in beforeEach was a city/role signature (zumind 0142).
  expect(asked).toEqual([]);
  await publish("hello", "1", hello("hello"));
  expect(asked).toEqual([]);
});

test("a resident lists an app; the device installs it, runs it in a compartment, follows its next version, and uninstalls it", async () => {
  const me = device.ctx.get("keys")?.did() as string;
  await publish("hello", "1", hello("hello"));
  const [listing] = await listings();
  expect(listing).toMatchObject({ id: appId(me, "hello"), name: "hello", version: "1", publisher: me });

  const apps = device.ctx.get("apps");
  await apps?.install(listing as Listing, city, {});
  // Inside its compartment the app has no fetch.
  expect(device.ctx.get("views")?.draw("home.apps")).toEqual([{ plugin: "hello", view: v("p", {}, "hello undefined") }]);

  await publish("hello", "2", hello("hello again"));
  await apps?.follow(await listings());
  expect(apps?.installed(appId(me, "hello"))).toMatchObject({ version: "2", error: undefined });
  expect(device.ctx.get("views")?.draw("home.apps")).toEqual([{ plugin: "hello", view: v("p", {}, "hello again undefined") }]);

  await apps?.uninstall(appId(me, "hello"));
  expect(apps?.list()).toEqual([]);
  expect(device.ctx.get("views")?.draw("home.apps")).toEqual([]);
});

test("an installed app comes back when the device boots again", async () => {
  // The roster is kept in localStorage; this test gives the device one.
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, value: string) => void kept.set(k, value),
  });
  try {
    await publish("hello", "1", hello("hello"));
    const [listing] = await listings();
    await device.ctx.get("apps")?.install(listing as Listing, city, {});
    await device.dispose();

    device = await boot(profiles.device, [deviceLayer()], { modules: deviceModules });
    expect(device.ctx.get("apps")?.list()).toMatchObject([{ name: "hello", error: undefined }]);
    expect(device.ctx.get("views")?.draw("home.apps")).toEqual([{ plugin: "hello", view: v("p", {}, "hello undefined") }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("an app that cannot load says so on its own line", async () => {
  await publish("broken", "1", "(require) => { require('node:fs'); }");
  const listing = (await listings()).find((l) => l.name === "broken") as Listing;
  await device.ctx.get("apps")?.install(listing, city, {});
  expect(device.ctx.get("apps")?.installed(listing.id)?.error).toMatch(/may not import node:fs/);
});

test("a listing by someone who is not a resident is not in the city's workshop", async () => {
  const store = device.ctx.get("store") as RecordClient;
  const records = await store.query({ to: city, type: "app/*" });
  const outsider = { ...(records[0] ?? {}) };
  expect(outsider).toEqual({});
  await publish("hello", "1", hello("hello"));
  const c = await readCity(store, city);
  const all = await store.query({ to: city, type: "app/*" });
  const market = marketOf(city, all, { ...c.state, residents: new Set() });
  expect(market.listings).toEqual([]);
  expect(all.map(parseListing).filter(Boolean)).toHaveLength(1);
});
