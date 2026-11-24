// One page, several cities (zumind 0157), end to end: two cities, each on a
// host booted from the dev profile, one did:zu directory, and a device booted
// from its own profile. The device knows a city by its DID and finds the
// city's host in the directory; it keeps the cities the person lives in in
// line in the background, each with its own sync; a record written to a city
// reaches that city's host and no other, and a person's own record reaches
// the page's own city. With no network at all the device still starts with
// every city it kept. A city that moves to another host is followed there.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { findCity } from "@pol/contract/places";
import type { RecordClient } from "@pol/device";
import type { PlacesService } from "@pol/places";
import {
  createGenesis,
  decode,
  fromHex,
  type Header,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
  updateOperation,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

let dir: string;
let directory: string;
let dirPort: number;
const apps: App[] = [];
/** The host that runs the directory now; the next city started runs it when none does. */
let directoryHost: App | undefined;
let n = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

interface City {
  readonly did: string;
  readonly origin: string;
  readonly data: string;
  app: App;
}

/** A city on a host of its own; the first one also runs the directory. */
async function city(name: string, port?: number, data?: string): Promise<City> {
  const at = port ?? (await freePort());
  const folder = data ?? join(dir, `city-${n++}`);
  const origin = `http://127.0.0.1:${at}`;
  const runsDirectory = directoryHost === undefined || !apps.includes(directoryHost);
  const app = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        runsDirectory
          ? { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } }
          : { op: "disabled", id: "devdir", disabled: true },
        { op: "config", id: "http", config: { port: at, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: folder, directory, dev: true } },
        { op: "config", id: "records", config: { data: folder } },
        { op: "config", id: "cities", config: { keyFile: join(folder, "city.json"), create: true, endpoint: origin, name, admit: "open" } },
      ],
    },
  ]);
  apps.push(app);
  if (runsDirectory) directoryHost = app;
  return { did: app.ctx.get("cities")?.city() as string, origin, data: folder, app };
}

type Person = { did: string; signer: ReturnType<typeof secretKeySigner> };

/** A person: a did:zu DID in the directory, with one signing key. */
async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

/** A device showing `shown`, whose own city is `own`, with the person unlocked. */
async function device(own: City, shown: City, me: Person, more: object = {}, extra: Layer["patches"] = []): Promise<App> {
  const app = await boot(
    profiles.device,
    [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "disabled", id: "confirm", disabled: true },
          { op: "disabled", id: "host", disabled: true },
          { op: "disabled", id: "near", disabled: true },
          { op: "config", id: "link", config: { origin: shown.origin } },
          { op: "config", id: "garden", config: { origin: shown.origin, city: shown.did, label: "" } },
          { op: "config", id: "city", config: { city: shown.did, label: "" } },
          { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name: `device-${n++}` } },
          { op: "config", id: "places", config: { home: own.did, current: shown.did, directory, dev: true, findMs: 0, ...more } },
          ...extra,
        ],
      },
    ],
    { modules: deviceModules },
  );
  apps.push(app);
  app.ctx.get("keys")?.load({ did: me.did, signer: me.signer });
  return app;
}

const places = (app: App): PlacesService => app.ctx.get("places") as PlacesService;

/** Writes a record as a plugin granted its type (`name` names the plugin, as a row would). */
async function write(
  app: App,
  input: { type: string; key: string; to?: string; body: Record<string, string> },
  name = "tester",
): Promise<Header> {
  let out!: Promise<Header>;
  await app.ctx.intercept("keys", { types: [input.type] }).plugin({
    name,
    inject: ["store"],
    apply(ctx) {
      out = (ctx.store as RecordClient).write(input);
    },
  });
  return out;
}

/** The keys of the records a host holds of this person and type. */
async function held(at: City, by: string, type: string): Promise<string[]> {
  const res = await fetch(`${at.origin}/.well-known/zu-recs?${new URLSearchParams({ by, type })}`).catch(() => undefined);
  if (!res?.ok) return [];
  const answer = decode(new Uint8Array(await res.arrayBuffer())) as { recs?: Header[] };
  return (answer.recs ?? []).map((h) => h.key).sort();
}

beforeEach(async () => {
  directoryHost = undefined;
  dir = mkdtempSync(join(tmpdir(), "pol-places-"));
  dirPort = await freePort();
  directory = `http://127.0.0.1:${dirPort}`;
});

afterEach(async () => {
  for (const app of apps.splice(0).reverse()) await app.dispose().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
});

test("a city is found by its DID in the directory: its host, and its name from the host, which says the same DID", async () => {
  const a = await city("甲城");
  const found = await findCity(a.did, { directory, dev: true });
  expect(found).toMatchObject({ did: a.did, host: a.origin, name: "甲城", checked: true });
  // A DID that names no city's host is none.
  const me = await person();
  expect(await findCity(me.did, { directory, dev: true })).toBeUndefined();
}, 60_000);

test("each record reaches its own city's host: the shown city's, another city's through its own sync, a person's own the page's own city's", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const app = await device(a, a, me);
  // The person lives in 乙城 too, as the page noted: it keeps it in line in the background.
  places(app).add({ did: b.did, host: b.origin, standing: "resident" });
  await vi.waitFor(() => expect(places(app).syncOf(b.did)).toBeDefined(), { timeout: 10_000 });

  await write(app, { type: "pol/note", key: "to-a", to: a.did, body: { text: "甲" } });
  await write(app, { type: "pol/note", key: "to-b", to: b.did, body: { text: "乙" } });
  await write(app, { type: "pol/mine", key: "mine", body: { text: "我" } });

  await vi.waitFor(
    async () => {
      expect(await held(a, me.did, "pol/note")).toEqual(["to-a"]);
      expect(await held(b, me.did, "pol/note")).toEqual(["to-b"]);
      expect(await held(a, me.did, "pol/mine")).toEqual(["mine"]);
    },
    { timeout: 15_000, interval: 200 },
  );
  expect(await held(b, me.did, "pol/mine")).toEqual([]);
  const list = places(app).list();
  expect(list.find((p) => p.did === a.did)).toMatchObject({ own: true, shown: true });
  expect(list.find((p) => p.did === b.did)).toMatchObject({ own: false, shown: false, pending: 0 });
}, 60_000);

test("showing another city: its rows are the page's, and the person's own records still go to the page's own city", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const app = await device(a, b, me);
  await vi.waitFor(() => expect(places(app).syncOf(a.did)).toBeDefined(), { timeout: 10_000 });
  expect(places(app).addressOf(b.did, "/plaza")).toBe(`/${b.did}/plaza`);
  expect(places(app).addressOf(a.did, "/plaza")).toBe("/plaza");

  await write(app, { type: "pol/note", key: "here", to: b.did, body: { text: "乙" } });
  await write(app, { type: "pol/mine", key: "mine", body: { text: "我" } });
  await vi.waitFor(
    async () => {
      expect(await held(b, me.did, "pol/note")).toEqual(["here"]);
      expect(await held(a, me.did, "pol/mine")).toEqual(["mine"]);
    },
    { timeout: 15_000, interval: 200 },
  );
  expect(await held(b, me.did, "pol/mine")).toEqual([]);
}, 60_000);

test("an installed app writes only to the city it runs in", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const app = await device(a, a, me);
  await expect(write(app, { type: "pol/note", key: "x", to: b.did, body: { text: "乙" } }, "@app/elsewhere")).rejects.toMatchObject({
    word: "deny",
  });
  // In its own city it writes as before.
  await expect(write(app, { type: "pol/note", key: "y", to: a.did, body: { text: "甲" } }, "@app/here")).resolves.toBeDefined();
}, 60_000);

test("someone else's record arriving in a city the person is not looking at lights its dot", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const other = await person();
  const app = await device(a, a, me);
  places(app).add({ did: b.did, host: b.origin, standing: "resident" });
  await vi.waitFor(() => expect(places(app).syncOf(b.did)).toBeDefined(), { timeout: 10_000 });
  // The background sync keeps a set of 乙城 in line, as one the person read there before would be.
  await (app.ctx.get("store") as RecordClient).query({ to: b.did, type: "pol/note" });
  expect(places(app).get(b.did)?.fresh).toBe(false);

  // Someone else writes to 乙城, from a device of their own.
  const theirs = await device(b, b, other);
  await write(theirs, { type: "pol/note", key: "news", to: b.did, body: { text: "新" } });
  await vi.waitFor(() => expect(places(app).get(b.did)?.fresh).toBe(true), { timeout: 20_000, interval: 200 });
  // Muted, it does not light.
  places(app).note(b.did, { quiet: true });
  expect(places(app).get(b.did)?.fresh).toBe(false);
}, 60_000);

test("with no network at all, the device starts with the cities it kept; once the hosts are back, what waited is sent", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const key = `pol.places.test-${n++}`;
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  try {
    // The page saw both cities once.
    const first = await device(a, a, me, { key });
    places(first).add({ did: b.did, host: b.origin, standing: "resident" });
    await first.dispose();
    apps.splice(apps.indexOf(first), 1);

    // Everything is gone: the directory and both hosts.
    for (const app of apps.splice(0).reverse()) await app.dispose();
    const started = Date.now();
    const app = await device(a, a, me, { key });
    expect(Date.now() - started).toBeLessThan(5_000);
    await vi.waitFor(() => expect(places(app).syncOf(b.did)).toBeDefined(), { timeout: 10_000 });
    expect(
      places(app)
        .list()
        .map((p) => p.did)
        .sort(),
    ).toEqual([a.did, b.did].sort());
    // Written with no network: it waits on this device.
    await write(app, { type: "pol/note", key: "later", to: b.did, body: { text: "乙" } });
    expect(places(app).get(b.did)?.pending).toBe(1);

    // The directory and both hosts come back on their own ports and data (甲城's host runs the directory again): what
    // waited reaches 乙城.
    const a2 = await city("甲城", Number(new URL(a.origin).port), a.data);
    const b2 = await city("乙城", Number(new URL(b.origin).port), b.data);
    expect([a2.did, b2.did]).toEqual([a.did, b.did]);
    // The link asks again further and further apart while its host is gone (up to retryMaxMs, 30 s by default).
    await vi.waitFor(async () => expect(await held(b2, me.did, "pol/note")).toEqual(["later"]), { timeout: 60_000, interval: 500 });
  } finally {
    vi.unstubAllGlobals();
  }
}, 120_000);

test("a city that moves to another host is followed: the directory names the new host, and its records go there", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const app = await device(a, a, me);
  places(app).add({ did: b.did, host: b.origin, standing: "resident" });
  await vi.waitFor(() => expect(places(app).syncOf(b.did)).toBeDefined(), { timeout: 10_000 });

  // 乙城's operator moves it: the same data on another port, and the city's DID document names the new host.
  const port = await freePort();
  const moved = `http://127.0.0.1:${port}`;
  await b.app.dispose();
  apps.splice(apps.indexOf(b.app), 1);
  const keys = JSON.parse(readFileSync(join(b.data, "city.json"), "utf8")) as { rotation: { secret: string } };
  const log = (await (await fetch(`${directory}/${b.did}/log/audit`)).json()) as { operation: Parameters<typeof updateOperation>[0] }[];
  const last = log.at(-1)?.operation;
  if (!last) throw new Error("no operation");
  await submitOperation(
    directory,
    b.did,
    await updateOperation(
      last,
      { services: { pol: { type: "city", endpoint: moved } } },
      rotationKey("p256", fromHex(keys.rotation.secret)),
    ),
  );
  const b2 = await city("乙城", port, b.data);
  expect(b2.did).toBe(b.did);

  await places(app).find(b.did);
  expect(places(app).get(b.did)?.host).toBe(moved);
  await write(app, { type: "pol/note", key: "after-move", to: b.did, body: { text: "乙" } });
  await vi.waitFor(async () => expect(await held(b2, me.did, "pol/note")).toEqual(["after-move"]), { timeout: 15_000, interval: 200 });
}, 60_000);

test("the shown city's records are read from its host however late its city service comes: a new visitor sees them at once", async () => {
  const a = await city("甲城");
  const me = await person();
  const other = await person();
  // Someone else's records in 甲城, on its host.
  const theirs = await device(a, a, other);
  await write(theirs, { type: "pol/note", key: "there", to: a.did, body: { text: "甲" } });
  await vi.waitFor(async () => expect(await held(a, other.did, "pol/note")).toEqual(["there"]), { timeout: 15_000 });
  // A new device whose city service is not up when its sync starts (in a browser the modules load in any order):
  // the query still reads the shown city's host the first time.
  const app = await device(a, a, me, {}, [{ op: "disabled", id: "city", disabled: true }]);
  const got = await (app.ctx.get("store") as RecordClient).query({ to: a.did, type: "pol/note" });
  expect(got.map((r) => r.header.key)).toEqual(["there"]);
}, 60_000);

test("a batch of arriving records writes the kept cities once, not once a record", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const other = await person();
  const key = `pol.places.test-${n++}`;
  const kept = new Map<string, string>();
  let writes = 0;
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (k === key) writes += 1;
      kept.set(k, v);
    },
  });
  try {
    const app = await device(a, a, me, { key });
    places(app).add({ did: b.did, host: b.origin, standing: "resident" });
    const before = writes;
    const at = Date.now();
    const headers = Array.from({ length: 50 }, (_, i) => ({ by: other.did, to: i % 2 === 0 ? a.did : b.did, at: at + i }));
    app.ctx.emit("store/batch", headers as never);
    expect(writes - before).toBe(1);
    expect(places(app).get(b.did)?.fresh).toBe(true);
    // My own records in another city light nothing and write nothing.
    const still = writes;
    app.ctx.emit("store/batch", [{ by: me.did, to: b.did, at: at + 100 }] as never);
    expect(writes).toBe(still);
  } finally {
    vi.unstubAllGlobals();
  }
}, 60_000);
