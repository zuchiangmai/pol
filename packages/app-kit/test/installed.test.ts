import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { appId, audienceOf, codeCid, type Listing, manifestOf, type RecordClient, readCity } from "@pol/device";
import { profiles } from "@pol/profiles";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { Board } from "../../../market/bulletin/src/model.ts";
import { buildApp } from "../../../scripts/build-market.ts";

const POL = "pol";

let dir: string;
let host: App;
let device: App;
let city: string;
let me: { did: string; signer: ReturnType<typeof secretKeySigner> };

class Dialog extends Service {
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(): Promise<boolean> {
    return true;
  }
}

async function freePorts(n: number): Promise<number[]> {
  const servers = await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise<Server>((resolve, reject) => {
          const server = createServer().listen(0, "127.0.0.1", () => resolve(server));
          server.on("error", reject);
        }),
    ),
  );
  const ports = servers.map((server) => {
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no port");
    return address.port;
  });
  await Promise.all(servers.map((server) => new Promise<void>((done) => server.close(() => done()))));
  return ports;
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

async function setup(coordinator = false) {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  dir = mkdtempSync(join(tmpdir(), "pol-market-"));
  const [hostPort = 0, dirPort = 0] = await freePorts(2);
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
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open", appoint: coordinator ? [did] : [] },
        },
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
      { op: "config", id: "city", config: { city, label: "本城" } },
      { op: "config", id: "app-workshop", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "@pol/app-workshop": () => import("@pol/app-workshop"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
  await device.ctx.use(Dialog);
  await submitOperation(directory, did, op);
  me = { did, signer };
  device.ctx.get("keys")?.load(me);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: me.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  const sync = device.ctx.get("sync");
  if (!sync) throw new Error("Missing device sync");
  expect(await sync.flushOutbox()).toMatchObject({ flushed: true, pending: 0 });
  await vi.waitFor(() => expect(host.ctx.get("cities")?.state(city).residents.has(me.did)).toBe(true));
  await host.ctx.get("cities")?.settled();
  await sync.now({ to: city, type: ROLE_TYPE, all: true });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(me.did)).toBe(true));
  await device.ctx.get("city")?.refresh();
  await vi.waitFor(() => {
    const view = device.ctx.get("city")?.now();
    expect(view).toMatchObject({ loaded: true, resident: true, did: city, me: did });
    expect(view?.roles.includes("coordinator")).toBe(coordinator);
  });
}

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("an installed app reads the city and the records in its compartment, and hands the page its model", async () => {
  await setup();
  const listing = await listingOf("bulletin");
  expect(listing.grants).toMatchObject({ keys: { types: expect.arrayContaining(["notice/post"]) } });
  const apps = device.ctx.get("apps");
  await apps?.install(listing, city, listing.grants);
  expect(apps?.installed(listing.id)?.error).toBeUndefined();

  await granted(["notice/post"], (s) => s.write({ type: "notice/post", key: "n1", to: city, body: { title: "不是协调者写的", text: "" } }));

  const board = (): Board | undefined =>
    (device.ctx.get("model.bulletin") as { sources: { board: { getSnapshot(): Board } } } | undefined)?.sources.board.getSnapshot();
  await vi.waitFor(() => expect(board()?.residents).toBe(1));
  expect(board()?.city?.id).toBe(city);
  expect(board()?.notices).toEqual([]);
  expect(board()?.can).toBe(false);

  await granted(["notice/post"], (s) => s.remove({ type: "notice/post", key: "n1", to: city }));
  expect(await store().query({ to: city, type: "notice/post" })).toHaveLength(0);

  await apps?.uninstall(listing.id);
  await device.loader.await();
  expect(device.ctx.get("model.bulletin")).toBeUndefined();
});

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const APPS = readdirSync(MARKET).filter((name) => {
  try {
    return statSync(join(MARKET, name, "package.json")).isFile();
  } catch {
    return false;
  }
});

async function listingOf(name: string): Promise<Listing> {
  const built = await buildApp(join(MARKET, name));
  const manifest = manifestOf(built.code);
  return {
    id: appId(POL, built.name),
    cid: codeCid(built.code),
    publisher: POL,
    name: built.name,
    title: built.title,
    summary: built.summary,
    version: built.version,
    notes: "",
    code: built.code,
    grants: manifest.grants,
    services: [],
    category: built.category,
    icon: built.icon,
    color: built.color,
    for: audienceOf(built.for),
    desk: built.desk,
    at: Date.now(),
  };
}

test("a resident cannot see or open the board even with its listing installed", async () => {
  await setup();
  const listing = await listingOf("board");
  const apps = device.ctx.get("apps");
  if (!apps) throw new Error("Missing apps service");
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)).toBeUndefined();
  expect(apps.list().some((app) => app.id === listing.id)).toBe(false);
  expect(await apps.activateTarget(listing.name, { city, withClient: true })).toBeUndefined();
  expect(device.ctx.get("model.board", false)).toBeUndefined();
});

test.each(APPS)("%s comes up in its compartment with the grants it asks for, and shows its page", async (name) => {
  await setup(name === "board");
  const listing = await listingOf(name);
  const apps = device.ctx.get("apps");
  await apps?.install(listing, city, listing.grants);
  expect(apps?.installed(listing.id)).toBeDefined();
  expect(apps?.installed(listing.id)?.error).toBeUndefined();
  const views = device.ctx.get("views");
  const model = device.ctx.get(`model.${listing.name}`, false);
  const page = views?.drawOne("app.page", listing.name, { path: "", go: () => {} });
  expect(model !== undefined || page !== undefined).toBe(true);
  if (name === "board") {
    expect(await apps?.activateTarget(name, { city, withClient: true })).toMatchObject({ id: listing.id, enabled: true });
    expect(device.ctx.get("model.board", false)?.sources.state.getSnapshot().scope).toBe(`${city}/${me.did}`);
  }
  expect(apps?.installed(listing.id)?.error).toBeUndefined();
});
