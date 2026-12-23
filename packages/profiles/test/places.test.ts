import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { findCity } from "@pol/contract/places";
import type { RecordClient } from "@pol/device";
import type { PlacesService } from "@pol/places";
import { profiles } from "@pol/profiles";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  fromHex,
  type Header,
  hasRole,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  updateOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

let dir: string;
let directory: string;
let dirPort: number;
const apps: App[] = [];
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

async function city(
  name: string,
  port?: number,
  data?: string,
  more: Record<string, unknown> = {},
  patches: Layer["patches"] = [],
): Promise<City> {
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
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(folder, "city.json"), create: true, endpoint: origin, name, admit: "open", ...more },
        },
        ...patches,
      ],
    },
  ]);
  apps.push(app);
  if (runsDirectory) directoryHost = app;
  return { did: app.ctx.get("cities")?.city() as string, origin, data: folder, app };
}

type Person = { did: string; signer: ReturnType<typeof secretKeySigner> };

async function person(): Promise<Person> {
  const one = await unpublished();
  await one.publish();
  return one;
}

async function unpublished(): Promise<Person & { publish(): Promise<void> }> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  return { did, signer, publish: async () => void (await submitOperation(directory, did, op)) };
}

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
    { modules: { ...deviceModules, "@pol/app-passport": () => import("@pol/app-passport") } },
  );
  apps.push(app);
  app.ctx.get("keys")?.load({ did: me.did, signer: me.signer });
  return app;
}

const soonDown = (at: City): Layer["patches"][number] => ({
  op: "config",
  id: "link",
  config: { origin: at.origin, deadlineMs: 2_000, downAfterMs: 1_000 },
});

const places = (app: App): PlacesService => app.ctx.get("places") as PlacesService;

async function write(
  app: App,
  input: { type: string; key: string; to?: string; body: Record<string, string | boolean> },
  name = "tester",
): Promise<Header> {
  let out!: Promise<Header>;
  await app.ctx.intercept("keys", { types: [input.type] }).use({
    name,
    inject: ["store"],
    apply(ctx) {
      out = (ctx.store as RecordClient).write(input);
    },
  });
  return out;
}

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
  const me = await person();
  expect(await findCity(me.did, { directory, dev: true })).toBeUndefined();
}, 60_000);

test("each record reaches its own city's host: the shown city's, another city's through its own sync, a person's own the page's own city's", async () => {
  const a = await city("甲城");
  const b = await city("乙城");
  const me = await person();
  const app = await device(a, a, me);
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
  await (app.ctx.get("store") as RecordClient).query({ to: b.did, type: "pol/note" });
  expect(places(app).get(b.did)?.fresh).toBe(false);

  const theirs = await device(b, b, other);
  await write(theirs, { type: "pol/note", key: "news", to: b.did, body: { text: "新" } });
  await vi.waitFor(() => expect(places(app).get(b.did)?.fresh).toBe(true), { timeout: 20_000, interval: 200 });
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
    const first = await device(a, a, me, { key });
    places(first).add({ did: b.did, host: b.origin, standing: "resident" });
    await first.dispose();
    apps.splice(apps.indexOf(first), 1);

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
    await write(app, { type: "pol/note", key: "later", to: b.did, body: { text: "乙" } });
    expect(places(app).get(b.did)?.pending).toBe(1);

    const a2 = await city("甲城", Number(new URL(a.origin).port), a.data);
    const b2 = await city("乙城", Number(new URL(b.origin).port), b.data);
    expect([a2.did, b2.did]).toEqual([a.did, b.did]);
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
  const theirs = await device(a, a, other);
  await write(theirs, { type: "pol/note", key: "there", to: a.did, body: { text: "甲" } });
  await vi.waitFor(async () => expect(await held(a, other.did, "pol/note")).toEqual(["there"]), { timeout: 15_000 });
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
    const still = writes;
    app.ctx.emit("store/batch", [{ by: me.did, to: b.did, at: at + 100 }] as never);
    expect(writes).toBe(still);
  } finally {
    vi.unstubAllGlobals();
  }
}, 60_000);

async function deliver(at: City, who: Person, input: { type: string; key: string; to: string; body: ValueMap }): Promise<string> {
  const header = await signRecord(
    { by: who.did, to: input.to, type: input.type, key: input.key, at: Date.now(), body: bodyCid(input.body) },
    who.signer,
  );
  const res = await fetch(`${at.origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: { [bodyCid(input.body).toString()]: input.body } }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  return stat[recordCid(header).toString()] as string;
}

const polCity = async (at: City): Promise<Record<string, unknown>> =>
  (await (await fetch(`${at.origin}/.well-known/pol-city`)).json()) as Record<string, unknown>;

const pages = (app: App): { city: string; kind: string; closed?: number; until?: number; offline: boolean }[] =>
  (app.ctx.get("model.passport")?.sources.booklet.getSnapshot().pages ?? []).map((p) => ({
    city: p.city,
    kind: p.kind,
    offline: p.offline,
    ...(p.closed === undefined ? {} : { closed: p.closed }),
    ...(p.until === undefined ? {} : { until: p.until }),
  }));

async function joined(app: App): Promise<void> {
  await app.ctx.get("passport")?.ask();
  await vi.waitFor(
    async () => {
      await app.ctx
        .get("sync")
        ?.now({ type: "city/*" })
        .catch(() => undefined);
      expect(await app.ctx.get("passport")?.standing()).toBe("resident");
    },
    { timeout: 15_000, interval: 250 },
  );
}

const cardNow = (app: App, at: City): Promise<void> =>
  app.ctx
    .get("sync")
    ?.now({ by: at.did, to: at.did, type: "pol/city" })
    .catch(() => undefined) ?? Promise.resolve();

test("a city its coordinator closes can be viewed and not changed; opened again, everything is as it was", async () => {
  const boss = await unpublished();
  const indexPort = await freePort();
  const indexFile = join(dir, "cities.json");
  const a = await city("甲城", undefined, undefined, { appoint: [boss.did] }, [
    { op: "disabled", id: "city-index", disabled: false },
    {
      op: "config",
      id: "city-index",
      config: { directory, port: indexPort, hostname: "127.0.0.1", file: indexFile, everyMs: 50, recheckMs: 0 },
    },
  ]);
  await boss.publish();
  const listed = async (): Promise<string[]> =>
    ((await (await fetch(`http://127.0.0.1:${indexPort}/cities`)).json()) as { cities: { did: string }[] }).cities.map((c) => c.did);
  const res = await person();
  const vis = await person();
  const passportOf = (at: City): Layer["patches"] => [{ op: "config", id: "app-passport", config: { city: at.did, label: "" } }];
  const bossApp = await device(a, a, boss, {}, passportOf(a));
  const resApp = await device(a, a, res, {}, passportOf(a));
  const visApp = await device(a, a, vis, {}, passportOf(a));
  await joined(bossApp);
  await joined(resApp);
  const cities = a.app.ctx.get("cities");
  await vi.waitFor(() => expect(cities && hasRole(cities.state(a.did), boss.did, "coordinator")).toBe(true), { timeout: 10_000 });
  await vi.waitFor(() => expect(pages(resApp)).toMatchObject([{ city: a.did, kind: "resident" }]), { timeout: 10_000 });
  await vi.waitFor(() => expect(pages(visApp)).toMatchObject([{ city: a.did, kind: "visit" }]), { timeout: 10_000 });
  await vi.waitFor(async () => expect(await listed()).toEqual([a.did]), { timeout: 10_000, interval: 100 });

  await write(bossApp, { type: "pol/card", key: "close", to: a.did, body: { closed: true } }, "embassy");
  await vi.waitFor(() => expect(cities?.closedAt()).toBeDefined(), { timeout: 10_000 });
  const closed = cities?.closedAt() as number;
  expect(await polCity(a)).toMatchObject({ did: a.did, name: "甲城", closed });
  await vi.waitFor(async () => expect(await listed()).toEqual([]), { timeout: 10_000, interval: 100 });

  await vi.waitFor(
    async () => {
      await cardNow(resApp, a);
      expect(pages(resApp)).toMatchObject([{ city: a.did, kind: "past", closed, until: closed }]);
    },
    { timeout: 20_000, interval: 300 },
  );
  await vi.waitFor(
    async () => {
      await cardNow(visApp, a);
      expect(pages(visApp)).toEqual([]);
    },
    { timeout: 20_000, interval: 300 },
  );
  expect(places(resApp).get(a.did)?.closed).toBe(closed);

  const store = resApp.ctx.get("store") as RecordClient;
  const before = (await store.localQuery({ to: a.did, all: true })).length;
  await expect(write(resApp, { type: "pol/note", key: "after", to: a.did, body: { text: "甲" } })).rejects.toMatchObject({
    word: "closed",
  });
  await expect(resApp.ctx.get("passport")?.leave(a.did)).rejects.toMatchObject({ word: "closed" });
  expect((await store.localQuery({ to: a.did, all: true })).length).toBe(before);
  expect(await deliver(a, res, { type: "pol/note", key: "past-device", to: a.did, body: { text: "甲" } })).toBe("deny");
  expect(await deliver(a, vis, { type: "pol/card", key: "reopen", to: a.did, body: { closed: false } })).toBe("deny");
  expect(await deliver(a, boss, { type: "pol/card", key: "rename", to: a.did, body: { name: "乙城" } })).toBe("ok");
  await new Promise((r) => setTimeout(r, 300));
  expect(cities?.card()).toMatchObject({ name: "甲城", closed });

  await write(bossApp, { type: "pol/card", key: "reopen", to: a.did, body: { closed: false } }, "embassy");
  await vi.waitFor(() => expect(cities?.closedAt()).toBeUndefined(), { timeout: 10_000 });
  expect(await polCity(a)).not.toHaveProperty("closed");
  await vi.waitFor(async () => expect(await listed()).toEqual([a.did]), { timeout: 10_000, interval: 100 });
  await vi.waitFor(
    async () => {
      await cardNow(resApp, a);
      expect(pages(resApp)).toMatchObject([{ city: a.did, kind: "resident" }]);
    },
    { timeout: 20_000, interval: 300 },
  );
  await vi.waitFor(
    async () => {
      await cardNow(visApp, a);
      expect(pages(visApp)).toMatchObject([{ city: a.did, kind: "visit" }]);
    },
    { timeout: 20_000, interval: 300 },
  );
  expect(places(resApp).get(a.did)?.closed).toBeUndefined();
  await expect(write(resApp, { type: "pol/note", key: "again", to: a.did, body: { text: "甲" } })).resolves.toBeDefined();
  expect(await deliver(a, res, { type: "pol/note", key: "again-direct", to: a.did, body: { text: "甲" } })).toBe("ok");
}, 120_000);

test("offline, a closed city is still shown closed from this device's records, and 申请加入 waits for the network", async () => {
  const boss = await unpublished();
  const a = await city("甲城", undefined, undefined, { appoint: [boss.did] });
  await boss.publish();
  const b = await city("乙城");
  const res = await person();
  const passportOf = (at: City): Layer["patches"] => [{ op: "config", id: "app-passport", config: { city: at.did, label: "" } }];
  const key = `pol.places.test-${n++}`;
  const kept = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  try {
    const bossApp = await device(a, a, boss, {}, passportOf(a));
    const resApp = await device(a, a, res, { key }, [...passportOf(a), soonDown(a)]);
    await joined(bossApp);
    await joined(resApp);
    const cities = a.app.ctx.get("cities");
    await vi.waitFor(() => expect(cities && hasRole(cities.state(a.did), boss.did, "coordinator")).toBe(true), { timeout: 10_000 });
    await write(bossApp, { type: "pol/card", key: "close", to: a.did, body: { closed: true } }, "embassy");
    await vi.waitFor(() => expect(cities?.closedAt()).toBeDefined(), { timeout: 10_000 });
    const closed = cities?.closedAt() as number;
    await vi.waitFor(
      async () => {
        await cardNow(resApp, a);
        expect(pages(resApp)).toMatchObject([{ city: a.did, kind: "past", closed }]);
      },
      { timeout: 20_000, interval: 300 },
    );

    const vis = await person();
    for (const app of [a.app, b.app]) {
      await app.dispose();
      apps.splice(apps.indexOf(app), 1);
    }
    await resApp.ctx
      .get("sync")
      ?.now()
      .catch(() => undefined);
    await vi.waitFor(() => expect(resApp.ctx.get("link")?.state).toBe("down"), { timeout: 20_000, interval: 300 });
    expect(pages(resApp)).toMatchObject([{ city: a.did, kind: "past", closed }]);
    expect(places(resApp).get(a.did)?.closed).toBe(closed);
    const again = await device(b, b, res, { key }, [soonDown(b)]);
    expect(places(again).list().at(-1)).toMatchObject({ did: a.did, closed });
    expect(places(again).syncOf(a.did)).toBeUndefined();
    again.ctx.emit("store/batch", [{ by: boss.did, to: a.did, type: "pol/note", key: "late", at: Date.now() + 1000 }] as never);
    expect(places(again).get(a.did)?.fresh).toBe(false);
    await expect(write(resApp, { type: "pol/note", key: "offline", to: a.did, body: { text: "甲" } })).rejects.toMatchObject({
      word: "closed",
    });

    const visApp = await device(b, b, vis, {}, [...passportOf(b), soonDown(b)]);
    await visApp.ctx
      .get("sync")
      ?.now()
      .catch(() => undefined);
    await vi.waitFor(() => expect(pages(visApp)).toMatchObject([{ city: b.did, kind: "visit", offline: true }]), {
      timeout: 20_000,
      interval: 300,
    });
  } finally {
    vi.unstubAllGlobals();
  }
}, 120_000);
