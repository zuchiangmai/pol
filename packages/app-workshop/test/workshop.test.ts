import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import type { ShippedEntry } from "@pol/contract/market";
import { appId, LISTING_TYPE, type Listing, listingBody, type RecordClient, readCity } from "@pol/device";
import { profiles } from "@pol/profiles";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Market, WorkshopModel } from "../src/model.ts";

vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let dir: string;
let host: App;
let device: App;
let city: string;
let me: string;
let meSigner: ReturnType<typeof secretKeySigner>;
let origin: string;
let directory: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

function shippedEntry(name: string, title: string, summary: string, extra: Partial<ShippedEntry> = {}): ShippedEntry {
  return {
    name,
    title,
    summary,
    version: "1.0.0",
    category: "活动",
    icon: "a-cal",
    color: "blue",
    default: false,
    for: [],
    desk: true,
    cid: `cid-${name}-100`,
    grants: {},
    services: [],
    ...extra,
  };
}

async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).use({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

async function startDevice(shipped: readonly ShippedEntry[] = []): Promise<App> {
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-push", disabled: true },
      { op: "disabled", id: "app-passport", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "apps", config: { shipped } },
      { op: "config", id: "app-workshop", config: { city, label: "Zuzalu ChiangMai" } },
    ],
  };
  return boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-workshop": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
}

async function restartWithShipped(shipped: readonly ShippedEntry[]): Promise<void> {
  await device.dispose();
  device = await startDevice(shipped);
  device.ctx.get("keys")?.load({ did: me, signer: meSigner });
  await device.ctx.get("city")?.refresh();
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(me)).toBe(true));
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-workshop-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
  device = await startDevice([]);
  meSigner = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [meSigner.pub] });
  await submitOperation(directory, did, op);
  me = did;
  device.ctx.get("keys")?.load({ did, signer: meSigner });
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(did)).toBe(true));
});

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const model = (): WorkshopModel => device.ctx.get("model.workshop") as WorkshopModel;
const market = (): Market => model().sources.market.getSnapshot();
const listed = (name: string) => market().listings.filter((l) => l.name === name);

async function opened(wanted: (m: Market) => boolean = (m) => m.read && !m.loading): Promise<Market> {
  await model().open();
  await vi.waitFor(() => expect(wanted(market())).toBe(true), { timeout: 4000 });
  return market();
}

const bundle = (inject: unknown, grants: object): string =>
  `(require) => ({ inject: ${JSON.stringify(inject)}, grants: ${JSON.stringify(grants)}, apply(ctx) {} })`;

async function publish(name: string, title: string, version: string, code: string, grants: object, services: string[] = []): Promise<void> {
  await granted([LISTING_TYPE], (s) =>
    s.write({
      type: LISTING_TYPE,
      key: name,
      to: city,
      body: listingBody({ name, title, summary: `${title}的简介`, version, code, grants: grants as Record<string, unknown>, services }),
    }),
  );
}

test("a newer version that asks for more auto-updates directly without waiting", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((m) => m.listings.some((l) => l.name === "aide"));
  const id = appId(me, "aide");
  await unwrapOutcome(model().commands.install.run({ app: id }));
  const apps = device.ctx.get("apps");
  expect(apps?.installed(id)).toMatchObject({ version: "0.1.1", error: undefined });
  expect(market().error).toBeUndefined();
  expect(
    model()
      .sources.device.getSnapshot()
      .apps.map((a) => a.id),
  ).toContain(id);

  const thread = { data: { read: ["aide/thread"], write: ["aide/thread"] }, keys: { types: ["aide/share"] } };
  await publish("aide", "助手", "0.1.2", bundle(["views"], thread), thread);
  await vi.waitFor(() => expect(listed("aide").map((l) => l.version)).toEqual(["0.1.2"]), { timeout: 4000 });
  await vi.waitFor(() =>
    expect(apps?.installed(id)).toMatchObject({ version: "0.1.2", grants: thread, waiting: undefined, error: undefined }),
  );
  expect(
    model()
      .sources.device.getSnapshot()
      .apps.find((a) => a.id === id)?.waiting,
  ).toBeUndefined();
});

test("a service the app can do without does not stop it being installed where the city has not loaded it", async () => {
  await publish("notes", "笔记", "1.0.0", bundle({ required: ["views"], optional: ["svc.llm"] }, {}), {}, ["llm"]);
  await publish("minutes", "会议纪要", "1.0.0", bundle(["views", "svc.llm"], {}), {}, ["llm"]);
  const m = await opened((x) => x.listings.length === 2);
  const [notes] = listed("notes");
  const [minutes] = listed("minutes");
  expect(m.optional.get(notes?.cid ?? "")).toEqual(["llm"]);
  expect(m.optional.get(minutes?.cid ?? "")).toEqual([]);
  expect(model().sources.device.getSnapshot().services.has("llm")).toBe(false);
  await unwrapOutcome(model().commands.install.run({ app: appId(me, "notes") }));
  expect(device.ctx.get("apps")?.installed(appId(me, "notes"))).toMatchObject({ version: "1.0.0", error: undefined });
});

test("the apps that came with pol stand in the home city's workshop from memory with zero HTTP requests", async () => {
  await restartWithShipped([shippedEntry("events", "活动", "城里的活动")]);
  const m = await opened((x) => x.listings.length > 0);
  expect(m.listings).toMatchObject([{ id: appId("pol", "events"), publisher: "pol", at: 0, summary: "城里的活动" }]);
  expect(m.names.size).toBe(0);
});

test("an app that comes with pol as a default installs immediately offline without timers or HTTP", async () => {
  await device.dispose();
  const stopFetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new TypeError("Failed to fetch"));
  try {
    device = await startDevice([
      shippedEntry("events", "活动", "城里的活动", { default: true }),
      shippedEntry("clock", "水钟", "只存在本机", { category: "工具", icon: "a-sheet" }),
    ]);
    const events = appId("pol", "events");
    await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(events)?.byDefault).toBe(true), { timeout: 4000 });
    expect(device.ctx.get("apps")?.installed(appId("pol", "clock"))).toBeUndefined();
    expect(market().defaults.has(events)).toBe(true);
    expect(market().defaults.has(appId("pol", "clock"))).toBe(false);
    expect(await store().localQuery({ to: city, type: "app/default" })).toEqual([]);
    expect(stopFetch.mock.calls.filter(([url]) => String(url).includes("/market/"))).toEqual([]);
  } finally {
    stopFetch.mockRestore();
  }
});

test("an app pol published that the build's shipped catalogue no longer lists is retired without touching choices", async () => {
  const apps = device.ctx.get("apps");
  const shippedOnce = (name: string, title: string): Listing => ({
    id: appId("pol", name),
    cid: `cid-${name}`,
    publisher: "pol",
    name,
    title,
    summary: "",
    version: "0.1.0",
    notes: "",
    code: "",
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  });
  await apps?.install(shippedOnce("sleep", "睡眠"), city, {}, true);
  await apps?.install(shippedOnce("friends", "友人"), city, {});
  const choices = apps?.choices();

  const events = shippedEntry("events", "活动", "城里的活动", { default: true });
  await restartWithShipped([events]);
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(appId("pol", "events"))).toBeDefined(), { timeout: 4000 });
  expect(device.ctx.get("apps")?.installed(appId("pol", "sleep"))).toBeUndefined();
  expect(device.ctx.get("apps")?.installed(appId("pol", "friends"))).toBeUndefined();
  expect(choices).toBeDefined();
});

test("what the person is in the city is read with the listings: the apps for the city's offices are for no one else", async () => {
  await restartWithShipped([
    shippedEntry("embassy", "大使馆", "城的职务", {
      category: "工具",
      icon: "a-sheet",
      for: ["coordinator", "inviter"],
    }),
  ]);
  const m = await opened((x) => x.listings.length === 1);
  expect(m.listings[0]?.for).toEqual(["coordinator", "inviter"]);
  expect(m.standing?.resident).toBe(true);
  expect([...(m.standing?.roles ?? [])]).toEqual([]);
  expect(m.coordinator).toBe(false);
});

test("a publisher's name is read from their card in the city, once they have one; never a piece of their DID", async () => {
  await publish("cast", "播客", "1.0.0", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  expect(market().names.get(me)).toBeUndefined();
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿明", bio: "", links: [] } }));
  await vi.waitFor(() => expect(market().names.get(me)).toBe("阿明"), { timeout: 4000 });
});

test("a change of records is read from this device alone and what did not change keeps its reference", async () => {
  await restartWithShipped([shippedEntry("events", "活动", "城里的活动")]);
  await opened((x) => x.listings.length === 1);
  const before = market();
  expect(model().sources.market.getSnapshot()).toBe(before);
  const fetched = vi.spyOn(globalThis, "fetch");
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await vi.waitFor(() => expect(listed("aide")).toHaveLength(1), { timeout: 4000 });
  await vi.waitFor(() => expect(market().loading).toBe(false));
  expect(fetched.mock.calls.filter(([url]) => String(url).includes("/market/"))).toEqual([]);
  expect(market().listings.find((l) => l.publisher === "pol")).toBe(before.listings[0]);
  expect(market().optional).toBe(before.optional);
  const now = market();
  await model().open();
  expect(market()).toBe(now);
  fetched.mockRestore();
});

test("another city's workshop is read when the person goes to it, and the home city's when they come back", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  const other = "did:web:other.example";
  await unwrapOutcome(model().commands.visit.run({ city: other }));
  expect(model().sources.cities.getSnapshot()).toMatchObject({ home: city, shown: other, known: [city, other] });
  await vi.waitFor(() => expect(market().city).toBe(other));
  expect(market().listings).toEqual([]);
  await unwrapOutcome(model().commands.visit.run({ city }));
  await vi.waitFor(() => expect(market().city).toBe(city));
  expect(listed("aide")).toHaveLength(1);
  expect(model().sources.cities.getSnapshot().known).toEqual([city, other]);
});

test("taking an app off, and turning one off and on, reach the apps on this device", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  const id = appId(me, "aide");
  const apps = device.ctx.get("apps");
  await unwrapOutcome(model().commands.install.run({ app: id }));
  await unwrapOutcome(model().commands.disable.run({ app: id }));
  expect(apps?.installed(id)?.enabled).toBe(false);
  await unwrapOutcome(model().commands.enable.run({ app: id }));
  expect(apps?.installed(id)?.enabled).toBe(true);
  await unwrapOutcome(model().commands.remove.run({ app: id }));
  expect(apps?.installed(id)).toBeUndefined();
  expect(
    model()
      .sources.device.getSnapshot()
      .apps.some((a) => a.id === id),
  ).toBe(false);
});

test("an app that came with pol is installed with what it asks for from the in-memory catalogue", async () => {
  await restartWithShipped([shippedEntry("events", "活动", "城里的活动")]);
  const m = await opened((x) => x.listings.length === 1);
  const events = appId("pol", "events");
  await unwrapOutcome(model().commands.install.run({ app: events }));
  expect(device.ctx.get("apps")?.installed(events)).toMatchObject({ publisher: "pol", grants: m.listings[0]?.grants, error: undefined });
});

test("a device with no shipped catalogue that opens no page of the workshop does not read the market by itself", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(market().read).toBe(false);
  expect(market().listings).toEqual([]);
});

test("openForLink installs shipped apps offline from the local catalogue, installs keyless resident apps silently, and confirms key-signing resident apps", async () => {
  await restartWithShipped([shippedEntry("health", "健康", "记录健康数据", { category: "记录", icon: "p-asklepios", color: "teal" })]);
  const stopOffline = device.ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  try {
    const res = await model().openForLink({ name: "health" });
    expect(res).toEqual({ status: "installed" });
    expect(device.ctx.get("apps")?.installed(appId("pol", "health"))).toMatchObject({ name: "health", publisher: "pol", error: undefined });
  } finally {
    stopOffline();
  }

  await publish("viewer", "看板", "0.1.0", bundle(["views"], {}), {});
  await publish("signer", "签发器", "0.1.0", bundle(["views"], { keys: { types: ["custom/post"] } }), {
    keys: { types: ["custom/post"] },
  });
  const viewerId = appId(me, "viewer");
  const signerId = appId(me, "signer");
  expect(await model().openForLink({ id: viewerId })).toEqual({ status: "installed" });
  expect(device.ctx.get("apps")?.installed(viewerId)).toMatchObject({ name: "viewer", error: undefined });

  const confirm = await model().openForLink({ id: signerId });
  expect(confirm.status).toBe("confirm");
  expect(device.ctx.get("apps")?.installed(signerId)).toBeUndefined();
});

test("openForLink preserves byDefault on city default apps so subsequent updates auto-follow", async () => {
  await restartWithShipped([shippedEntry("events", "活动", "城里的活动", { default: true })]);
  const stopOffline = device.ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  try {
    const res = await model().openForLink({ name: "events" });
    expect(res).toEqual({ status: "installed" });
    expect(device.ctx.get("apps")?.installed(appId("pol", "events"))).toMatchObject({
      name: "events",
      publisher: "pol",
      byDefault: true,
      error: undefined,
    });
  } finally {
    stopOffline();
  }
});
