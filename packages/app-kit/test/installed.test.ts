// One workshop app end to end: built as 出品 takes it, installed on a device
// booted from the shipped profile, run in its compartment behind the facade,
// against a real host operating an open city. It draws its own page from the
// city the kernel worked out, reads records through ctx.store, and the
// kernel's `remove` takes a record off its path on the host.

import { mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { appId, audienceOf, codeCid, type Listing, manifestOf, type RecordClient, readCity } from "@pol/device";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Board } from "../../../market/bulletin/src/model.ts";
import { buildApp } from "../../../scripts/build-market.ts";

/** The workshop's apps come with pol: their listings are pol's (packages/app-workshop), and only pol's apps hand a model to the page. */
const POL = "pol";

let dir: string;
let host: App;
let device: App;
let city: string;
let me: { did: string; signer: ReturnType<typeof secretKeySigner> };

/** The person's dialog, in a test: it says yes. */
class Dialog extends Service {
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(): Promise<boolean> {
    return true;
  }
}

/** `n` distinct free ports: every server stays open until all have a port, so two asks can't get the same one (they
    did: the host and the directory then fought for one port, EADDRINUSE, and the setup hung until its timeout) */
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
  await device.ctx.plugin(Dialog);
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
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
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(me.did)).toBe(true));
});

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("an installed app reads the city and the records in its compartment, and hands the page its model", async () => {
  const built = await buildApp(join(import.meta.dirname, "..", "..", "..", "market", "bulletin"));
  const manifest = manifestOf(built.code);
  expect(manifest.grants).toEqual({ keys: { types: ["notice/post"] } });
  const listing: Listing = {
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
  const apps = device.ctx.get("apps");
  await apps?.install(listing, city, listing.grants);
  expect(apps?.installed(listing.id)?.error).toBeUndefined();

  // A notice signed by a resident who holds no office: on the host, and not on the board.
  await granted(["notice/post"], (s) => s.write({ type: "notice/post", key: "n1", to: city, body: { title: "不是协调者写的", text: "" } }));

  // The app's model (market/bulletin model.ts), provided for it by the door: its board, read from what is here.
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

// Every workshop app, as a device runs it: in its compartment, behind the facade, with only the grants its
// manifest asks for. What an app's own tests cannot see shows here: a service it uses and does not inject, a type
// it signs or keeps and did not ask for, something a compartment does not have.
const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const APPS = readdirSync(MARKET).filter((name) => {
  try {
    return statSync(join(MARKET, name, "package.json")).isFile();
  } catch {
    return false;
  }
});

test.each(APPS)("%s comes up in its compartment with the grants it asks for, and shows its page", async (name) => {
  const built = await buildApp(join(MARKET, name));
  const manifest = manifestOf(built.code);
  const listing: Listing = {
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
  const apps = device.ctx.get("apps");
  await apps?.install(listing, city, listing.grants);
  expect(apps?.installed(listing.id)?.error).toBeUndefined();
  const views = device.ctx.get("views");
  // The app's first reading runs after it came up: let it finish, so that what it is refused shows.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(apps?.installed(listing.id)?.error).toBeUndefined();
  const shown = views?.shown().filter((s) => s.plugin === built.name) ?? [];
  const page = views?.drawOne("app.page", built.name, { path: "", go: () => {} });
  expect(shown.length > 0 || page !== undefined).toBe(true);
});
