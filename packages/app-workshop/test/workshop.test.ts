// The workshop's model end to end, both trees booted from their shipped
// profiles: the host (dev, operating an open city that loads no services) and
// the device with the workshop loaded through the loader, its model the
// service model.workshop. An app whose newer version asks for more than the
// person agreed to keeps running the version installed, the newer one waiting
// with what more it asks for, until the person agrees. A service an app can do
// without does not stop it being installed in a city that has not loaded it.
// A change of records is read from this device alone. How the page draws all
// this is page.test.tsx's and screens.test.tsx's.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { appId, LISTING_TYPE, type Listing, listingBody, type RecordClient, readCity } from "@pol/device";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import type { Context } from "cordis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import type { Market, WorkshopModel } from "../src/model.ts";

// The page reads the person's words (@pol/ui/words); these tests read the source words, so the person reads Simplified Chinese.
vi.hoisted(() => {
  Object.defineProperty(globalThis.navigator, "languages", { value: ["zh-Hans"], configurable: true });
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let dir: string;
let host: App;
let device: App;
let city: string;
let me: string;
/** The page's catalogue of the apps that came with pol (market/dist), as the page serves it: empty unless a test fills it. */
let catalog: Server;
let served: Record<string, string | boolean | string[]>[] = [];
/** How long after the device is up its workshop first reads the market by itself; 0, the plugin's default, for never. */
let followAfterMs = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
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

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-workshop-"));
  const [hostPort, dirPort, catalogPort] = [await freePort(), await freePort(), await freePort()];
  catalog = createHttpServer((req, res) => {
    const name = /^\/market\/([a-z-]+)\.js$/.exec(req.url ?? "")?.[1];
    if (req.url === "/market/index.json") res.end(JSON.stringify(served));
    else if (name && served.some((entry) => entry.name === name)) res.end(bundle(["views"], {}));
    else res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => catalog.listen(catalogPort, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;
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
      // A city whose name is in Latin letters, as Zuzalu ChiangMai's is.
      {
        op: "config",
        id: "app-workshop",
        config: { city, label: "Zuzalu ChiangMai", catalog: `http://127.0.0.1:${catalogPort}/market/index.json`, followAfterMs },
      },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-workshop": () => import("../src/index.ts"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  me = did;
  device.ctx.get("keys")?.load({ did, signer });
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
  served = [];
  await device.dispose();
  await host.dispose();
  await new Promise((resolve) => catalog.close(resolve));
  rmSync(dir, { recursive: true, force: true });
});

// ---- the model ----

const model = (): WorkshopModel => device.ctx.get("model.workshop") as WorkshopModel;
const market = (): Market => model().sources.market.getSnapshot();
const listed = (name: string) => market().listings.filter((l) => l.name === name);

/** Opens the page as the person would, and waits for the reading it starts. */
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

// ---- the tests ----

test("a newer version that asks for more waits with what more it asks for, and agreeing updates it", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((m) => m.listings.some((l) => l.name === "aide"));
  const id = appId(me, "aide");
  await model().install(id);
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
  // A change of records is read again by itself, and the installed app follows its listing: the newer one waits.
  await vi.waitFor(() => expect(listed("aide").map((l) => l.version)).toEqual(["0.1.2"]), { timeout: 4000 });
  await vi.waitFor(() =>
    expect(
      model()
        .sources.device.getSnapshot()
        .apps.find((a) => a.id === id)?.waiting?.version,
    ).toBe("0.1.2"),
  );
  expect(apps?.installed(id)).toMatchObject({ version: "0.1.1", grants: {}, error: undefined });
  expect(apps?.installed(id)?.waiting?.grants).toEqual(thread);

  await model().update(id);
  expect(apps?.installed(id)).toMatchObject({ version: "0.1.2", grants: thread, waiting: undefined, error: undefined });
  await vi.waitFor(() =>
    expect(
      model()
        .sources.device.getSnapshot()
        .apps.find((a) => a.id === id)?.waiting,
    ).toBeUndefined(),
  );
});

test("a service the app can do without does not stop it being installed where the city has not loaded it", async () => {
  await publish("notes", "笔记", "1.0.0", bundle({ required: ["views"], optional: ["svc.llm"] }, {}), {}, ["llm"]);
  await publish("minutes", "会议纪要", "1.0.0", bundle(["views", "svc.llm"], {}), {}, ["llm"]);
  const m = await opened((x) => x.listings.length === 2);
  const [notes] = listed("notes");
  const [minutes] = listed("minutes");
  // What it can do without is read from its code; the city has loaded neither service.
  expect(m.optional.get(notes?.cid ?? "")).toEqual(["llm"]);
  expect(m.optional.get(minutes?.cid ?? "")).toEqual([]);
  expect(model().sources.device.getSnapshot().services.has("llm")).toBe(false);
  await model().install(appId(me, "notes"));
  expect(device.ctx.get("apps")?.installed(appId(me, "notes"))).toMatchObject({ version: "1.0.0", error: undefined });
});

test("the apps that came with pol stand in the home city's workshop, with no time and no publisher's name", async () => {
  served = [{ name: "events", title: "活动", summary: "城里的活动", version: "1.0.0", category: "活动", icon: "a-cal", color: "blue" }];
  const m = await opened((x) => x.listings.length > 0);
  expect(m.listings).toMatchObject([{ id: appId("pol", "events"), publisher: "pol", at: 0, summary: "城里的活动" }]);
  expect(m.names.size).toBe(0);
  expect(m.unreachable).toBe(false);
});

test("an app that comes with pol as a default is the city's default until the city says it is not", async () => {
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
    { name: "clock", title: "水钟", summary: "只存在本机", version: "1.0.0", category: "工具", icon: "a-sheet", color: "blue" },
  ];
  const events = appId("pol", "events");
  const m = await opened((x) => x.listings.length === 2);
  expect(m.defaults.has(events)).toBe(true);
  expect(m.defaults.has(appId("pol", "clock"))).toBe(false);
  // Nothing was signed for it, and the device installed it as a default.
  await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(events)?.byDefault).toBe(true), { timeout: 4000 });
  expect(await store().query({ to: city, type: "app/default" })).toEqual([]);
});

test("an app pol published that the page's catalogue no longer lists goes from the device once the workshop reads it, as no choice of the person's", async () => {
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
    code: bundle(["views"], {}),
    grants: {},
    services: [],
    category: "工具",
    icon: "a-sheet",
    color: "blue",
    for: [],
    desk: true,
    at: 0,
  });
  // Before pol stopped shipping them (zumind 0168): 睡眠 came as a default, 友人 the person installed.
  await apps?.install(shippedOnce("sleep", "睡眠"), city, {}, true);
  await apps?.install(shippedOnce("friends", "友人"), city, {});
  const choices = apps?.choices();
  served = [
    {
      name: "events",
      title: "活动",
      summary: "城里的活动",
      version: "1.0.0",
      category: "活动",
      icon: "a-cal",
      color: "blue",
      default: true,
    },
  ];
  await opened((x) => x.listings.length === 1);
  await vi.waitFor(() => expect(apps?.installed(appId("pol", "events"))).toBeDefined(), { timeout: 4000 });
  expect(apps?.installed(appId("pol", "sleep"))).toBeUndefined();
  expect(apps?.installed(appId("pol", "friends"))).toBeUndefined();
  expect(apps?.choices()).toEqual(choices);
  // 已装 lists neither: the device's source follows the roster.
  await vi.waitFor(() =>
    expect(
      model()
        .sources.device.getSnapshot()
        .apps.map((a) => a.name),
    ).toEqual(["events"]),
  );
});

test("what the person is in the city is read with the listings: the apps for the city's offices are for no one else", async () => {
  const office = { category: "工具", icon: "a-sheet", color: "blue" };
  served = [{ name: "embassy", title: "大使馆", summary: "城的职务", version: "1.0.0", ...office, for: ["coordinator", "inviter"] }];
  const m = await opened((x) => x.listings.length === 1);
  expect(m.listings[0]?.for).toEqual(["coordinator", "inviter"]);
  expect(m.standing?.resident).toBe(true);
  expect([...(m.standing?.roles ?? [])]).toEqual([]);
  // The person here holds no coordinator's office: 大使馆's 本城的应用 lets them turn nothing.
  expect(m.coordinator).toBe(false);
});

test("a publisher's name is read from their card in the city, once they have one; never a piece of their DID", async () => {
  await publish("cast", "播客", "1.0.0", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  expect(market().names.get(me)).toBeUndefined();
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿明", bio: "", links: [] } }));
  await vi.waitFor(() => expect(market().names.get(me)).toBe("阿明"), { timeout: 4000 });
});

test("a change of records is read from this device alone: the catalogue is not fetched again, and what did not change keeps its reference", async () => {
  served = [{ name: "events", title: "活动", summary: "城里的活动", version: "1.0.0", category: "活动", icon: "a-cal", color: "blue" }];
  await opened((x) => x.listings.length === 1);
  const before = market();
  expect(model().sources.market.getSnapshot()).toBe(before);
  const fetched = vi.spyOn(globalThis, "fetch");
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await vi.waitFor(() => expect(listed("aide")).toHaveLength(1), { timeout: 4000 });
  await vi.waitFor(() => expect(market().loading).toBe(false));
  expect(fetched.mock.calls.filter(([url]) => String(url).includes("/market/"))).toEqual([]);
  // The apps that came with pol are still the same objects; the city services read the same are the same set.
  expect(market().listings.find((l) => l.publisher === "pol")).toBe(before.listings[0]);
  expect(market().optional).toBe(before.optional);
  // Opened again within a while, nothing is read.
  const now = market();
  await model().open();
  expect(market()).toBe(now);
  fetched.mockRestore();
});

test("another city's workshop is read when the person goes to it, and the home city's when they come back", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  const other = "did:web:other.example";
  await model().visit(other);
  expect(model().sources.cities.getSnapshot()).toMatchObject({ home: city, shown: other, known: [city, other] });
  await vi.waitFor(() => expect(market().city).toBe(other));
  expect(market().listings).toEqual([]);
  await model().visit(city);
  await vi.waitFor(() => expect(market().city).toBe(city));
  expect(listed("aide")).toHaveLength(1);
  expect(model().sources.cities.getSnapshot().known).toEqual([city, other]);
});

test("taking an app off, and turning one off and on, reach the apps on this device", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await opened((x) => x.listings.length === 1);
  const id = appId(me, "aide");
  const apps = device.ctx.get("apps");
  await model().install(id);
  await model().setEnabled(id, false);
  expect(apps?.installed(id)?.enabled).toBe(false);
  await model().setEnabled(id, true);
  expect(apps?.installed(id)?.enabled).toBe(true);
  await model().uninstall(id);
  expect(apps?.installed(id)).toBeUndefined();
  expect(
    model()
      .sources.device.getSnapshot()
      .apps.some((a) => a.id === id),
  ).toBe(false);
});

test("an app that came with pol is installed with what it asks for, and the catalogue is read once", async () => {
  served = [{ name: "events", title: "活动", summary: "城里的活动", version: "1.0.0", category: "活动", icon: "a-cal", color: "blue" }];
  const m = await opened((x) => x.listings.length === 1);
  const events = appId("pol", "events");
  await model().install(events);
  expect(device.ctx.get("apps")?.installed(events)).toMatchObject({ publisher: "pol", grants: m.listings[0]?.grants, error: undefined });
});

test("a device that opens no page of the workshop does not read the market by itself, records changing or not", async () => {
  await publish("aide", "助手", "0.1.1", bundle(["views"], {}), {});
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(market().read).toBe(false);
  expect(market().listings).toEqual([]);
});

test("openForLink installs shipped apps offline from the local catalogue, installs keyless resident apps silently, and confirms key-signing resident apps", async () => {
  served = [
    { name: "health", title: "健康", summary: "记录健康数据", version: "1.0.0", category: "记录", icon: "p-asklepios", color: "teal" },
  ];
  // Host link is offline, while the local shipped `/market/index.json` catalogue is cached on the same origin.
  const stopOffline = device.ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  try {
    const res = await model().openForLink({ name: "health" });
    expect(res).toEqual({ status: "installed" });
    expect(device.ctx.get("apps")?.installed(appId("pol", "health"))).toMatchObject({ name: "health", publisher: "pol", error: undefined });
  } finally {
    stopOffline();
  }

  // Resident app with no `keys` grant opens silently; one asking to sign records returns `confirm` without installing yet.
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

describe("on a device whose page has the workshop follow from the start", () => {
  beforeAll(() => {
    followAfterMs = 50;
    // Served before the device is up: the first reading comes on its own.
    served = [
      {
        name: "events",
        title: "活动",
        summary: "城里的活动",
        version: "1.0.0",
        category: "活动",
        icon: "a-cal",
        color: "blue",
        default: true,
      },
    ];
  });
  afterAll(() => {
    followAfterMs = 0;
  });

  test("the market is read a moment after the device is up, with no page of the workshop opened, and installed apps follow it", async () => {
    served = [
      {
        name: "events",
        title: "活动",
        summary: "城里的活动",
        version: "1.0.0",
        category: "活动",
        icon: "a-cal",
        color: "blue",
        default: true,
      },
    ];
    await vi.waitFor(() => expect(market().listings.map((l) => l.name)).toEqual(["events"]), { timeout: 4000 });
    await vi.waitFor(() => expect(device.ctx.get("apps")?.installed(appId("pol", "events"))?.byDefault).toBe(true), { timeout: 4000 });
  });
});
