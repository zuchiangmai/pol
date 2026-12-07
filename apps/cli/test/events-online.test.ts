import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ActionOutcome, unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { appId, codeCid, type Listing, manifestOf, type RecordClient, readCity } from "@pol/device";
import { createGenesis, ROLE_TYPE, randomRotationSecret, randomSecretKey, rotationKey, secretKeySigner, submitOperation } from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { buildApp } from "../../../scripts/build-market.ts";
import { profiles } from "../src/profiles.ts";

const MARKET = join(import.meta.dirname, "..", "..", "..", "market");
const HOUR = 3_600_000;
const APPS = ["events", "poap", "live", "archive"] as const;
const CAPABILITIES = ["live"] as const;

let dir: string;
let host: App;
let device: App;
let city: string;
let down = false;
let tried = 0;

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

const GATE = {
  name: "gate",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => {
      if (!down) return undefined;
      tried += 1;
      return Promise.reject(new TypeError("Failed to fetch"));
    });
  },
};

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

async function listing(name: string): Promise<Listing> {
  const built = await buildApp(join(MARKET, name));
  const manifest = manifestOf(built.code);
  return {
    id: appId("pol", built.name),
    cid: codeCid(built.code),
    publisher: "pol",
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
    for: [],
    desk: built.desk,
    at: Date.now(),
  };
}

beforeEach(async () => {
  down = false;
  tried = 0;
  dir = mkdtempSync(join(tmpdir(), "pol-events-online-"));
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
      { op: "insert", row: { id: "gate", name: "test-gate" } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-push", disabled: true },
      { op: "disabled", id: "app-passport", disabled: true },
      { op: "config", id: "link", config: { origin, retryBaseMs: 20, retryMaxMs: 100, downAfterMs: 0, deadlineMs: 2_000 } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "city", config: { city, label: "本城" } },
      { op: "config", id: "app-workshop", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: {
      ...deviceModules,
      "test-gate": async () => GATE,
      "@pol/app-workshop": () => import("@pol/app-workshop"),
      "@pol/app-services": () => import("@pol/app-services"),
      "@pol/garden/device": () => import("@pol/garden/device"),
    },
  });
  await device.ctx.use(Dialog);
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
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
  const store = device.ctx.get("store") as RecordClient;
  await vi.waitFor(async () => expect((await readCity(store, city)).state.residents.has(did)).toBe(true));
}, 60_000);

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

interface SyncedEvent {
  readonly pending: boolean;
  readonly capabilities: Readonly<Record<string, { readonly enabled: boolean }>>;
}
interface Events {
  readonly sources: { readonly events: { getSnapshot(): { readonly world: ReadonlyMap<string, SyncedEvent> } } };
  readonly commands: {
    readonly create: {
      run(args: {
        readonly title: string;
        readonly start: number;
        readonly end: number;
        readonly place: string;
      }): Promise<ActionOutcome<{ readonly id: string }>>;
    };
    readonly setCapability: {
      run(args: { readonly event: string; readonly capability: string; readonly enabled: boolean }): Promise<ActionOutcome<unknown>>;
    };
  };
}
const onHost = (type: string): number => host.ctx.get("records")?.storage.holders({ type, to: city }).length ?? -1;

const isEvents = (x: unknown): x is Events => typeof x === "object" && x !== null && "commands" in x && "sources" in x;

test("an event made with its capabilities while the host is out of reach is kept here, and reaches the city when the host is back", async () => {
  const apps = device.ctx.get("apps");
  for (const name of APPS) {
    const l = await listing(name);
    await apps?.install(l, city, l.grants);
    expect(apps?.installed(l.id)?.error, name).toBeUndefined();
  }
  await device.loader.await();
  const model = device.ctx.get("model.events");
  if (!isEvents(model)) throw new Error("no events model");

  down = true;
  const now = Date.now();
  const { id } = await unwrapOutcome(
    model.commands.create.run({ title: "断网时办的读书会", start: now + 2 * HOUR, end: now + 4 * HOUR, place: "天台" }),
  );
  for (const capability of CAPABILITIES) {
    expect(await model.commands.setCapability.run({ event: id, capability, enabled: true }), capability).toMatchObject({ ok: true });
  }
  const here = (): SyncedEvent | undefined => model.sources.events.getSnapshot().world.get(id);
  await vi.waitFor(() => expect(here()?.capabilities.live?.enabled).toBe(true));
  await vi.waitFor(() => expect(tried).toBeGreaterThan(0));
  expect(here()?.pending).toBe(true);
  expect(onHost("ev/event")).toBe(0);
  for (const capability of CAPABILITIES) expect(here()?.capabilities[capability]?.enabled, capability).toBe(true);

  down = false;
  await vi.waitFor(() => expect(here()?.pending).toBe(false), { timeout: 20_000 });
  const store = device.ctx.get("store") as RecordClient;
  await vi.waitFor(async () => expect((await store.query({ to: city, type: "ev/capability" })).every((r) => !r.pending)).toBe(true), {
    timeout: 20_000,
  });
  expect(await store.query({ to: city, type: "ev/capability" })).toHaveLength(CAPABILITIES.length);
  for (const capability of CAPABILITIES) expect(here()?.capabilities[capability]?.enabled, capability).toBe(true);
  expect(onHost("ev/event")).toBe(1);
  expect(onHost("ev/capability")).toBe(1);
}, 120_000);
