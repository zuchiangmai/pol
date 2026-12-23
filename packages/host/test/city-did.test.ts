import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, BootError, boot } from "@pol/boot";
import { MemoryDirectory } from "@pol/devdir";
import { profiles } from "@pol/profiles";
import { checkLog, confirmHandle, DidResolver, type PlcOperation } from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, expect, test } from "vitest";
import { documentChanges } from "../src/city-did.ts";
import { listen, Storage } from "../src/index.ts";
import CitiesService from "../src/plugins/cities.ts";
import HttpService from "../src/plugins/http.ts";

let dir: string;
let host: App | undefined;
let ports: [number, number];
let origin: string;
let directoryUrl: string;
let memory: MemoryDirectory;
let directory: Server | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function up(): Promise<void> {
  directory = await listen(memory.handler, ports[1]);
}

async function down(): Promise<void> {
  const server = directory;
  directory = undefined;
  if (!server) return;
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-city-did-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directoryUrl = `http://127.0.0.1:${ports[1]}`;
  memory = new MemoryDirectory();
  await up();
});

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  await down();
  rmSync(dir, { recursive: true, force: true });
});

async function start(over: Record<string, unknown>): Promise<string> {
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "devdir", disabled: true },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: directoryUrl, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open", ...over } },
      ],
    },
  ]);
  return cities().city() as string;
}

const cities = (): CitiesService => host?.ctx.get("cities") as CitiesService;

const operations = (city: string): PlcOperation[] => memory.log(city).map((e) => e.operation as PlcOperation);

function askAs(name: string, path: string): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: ports[0], path, headers: { host: name } }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        text += chunk;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    req.end();
  });
}

const viaHost: typeof fetch = async (input) => {
  const url = new URL(String(input));
  const { status, text } = await askAs(url.host, url.pathname);
  return new Response(text, { status });
};

const zuDid = async (name: string): Promise<string | number> => {
  const { status, text } = await askAs(name, "/.well-known/zu-did");
  return status === 200 ? text : status;
};

test("a new city's genesis claims its handle and gives its host, and the handle is confirmed both ways through zu-did", async () => {
  const city = await start({ handle: "Polis.test" });
  expect(await cities().documentSettled()).toBe("same");
  const ops = operations(city);
  expect(ops).toHaveLength(1);
  expect(ops[0]?.alsoKnownAs).toEqual(["zu://polis.test"]);
  expect(ops[0]?.services).toEqual({ pol: { type: "city", endpoint: origin } });
  const card = (await (await fetch(`${origin}/.well-known/pol-city`)).json()) as { site?: string; directory?: string };
  expect(card.site).toBe(origin);
  expect(card.directory).toBe(directoryUrl);

  expect(await zuDid("polis.test")).toBe(city);
  expect(await zuDid("POLIS.test")).toBe(city);
  expect(await zuDid("other.test")).toBe(404);
  const identity = await new DidResolver({ directory: directoryUrl, dev: true }).identity(city);
  expect(await confirmHandle("polis.test", city, identity.handles, { fetch: viaHost, dev: true })).toBe(true);

  await host?.loader.update("cities", { disabled: true });
  await host?.loader.await();
  expect(await zuDid("polis.test")).toBe(404);
});

test("changing the handle or the endpoint in the config signs one update at the next start, and the directory says the new one", async () => {
  const city = await start({ handle: "polis.test" });
  expect(await cities().documentSettled()).toBe("same");
  await host?.dispose();

  await start({ handle: "zutest.test" });
  expect(await cities().documentSettled()).toBe("updated");
  let ops = operations(city);
  expect(ops).toHaveLength(2);
  expect(ops[1]?.alsoKnownAs).toEqual(["zu://zutest.test"]);
  expect(ops[1]?.services).toEqual({ pol: { type: "city", endpoint: origin } });
  expect(ops[1]?.verificationMethods).toEqual(ops[0]?.verificationMethods);
  expect(ops[1]?.rotationKeys).toEqual(ops[0]?.rotationKeys);
  expect(await zuDid("zutest.test")).toBe(city);
  expect(await zuDid("polis.test")).toBe(404);
  await host?.dispose();

  await start({ handle: "zutest.test", endpoint: "https://zutest.test" });
  expect(await cities().documentSettled()).toBe("updated");
  ops = operations(city);
  expect(ops).toHaveLength(3);
  expect(ops[2]?.services).toEqual({ pol: { type: "city", endpoint: "https://zutest.test" } });
  expect(ops[2]?.alsoKnownAs).toEqual(["zu://zutest.test"]);
  expect(checkLog(city, memory.log(city))).toEqual({ ok: true });
  const identity = await new DidResolver({ directory: directoryUrl, dev: true }).identity(city);
  expect(identity.handles).toEqual(["zutest.test"]);
});

test("starting again with nothing changed signs nothing; a config without a handle leaves the city's as it is", async () => {
  const city = await start({ handle: "polis.test" });
  expect(await cities().documentSettled()).toBe("same");
  await host?.dispose();

  await start({ handle: "polis.test" });
  expect(await cities().documentSettled()).toBe("same");
  expect(operations(city)).toHaveLength(1);
  await host?.dispose();

  await start({});
  expect(await cities().documentSettled()).toBe("same");
  expect(operations(city)).toHaveLength(1);
  expect(await zuDid("polis.test")).toBe(404);
});

test("with the directory down at the start, the host starts, answers, and updates the document once the directory is back", async () => {
  const city = await start({ handle: "polis.test" });
  await cities().documentSettled();
  await host?.dispose();

  await down();
  await start({ handle: "zutest.test" });
  expect((await fetch(`${origin}/.well-known/pol-city`)).status).toBe(200);
  expect(await zuDid("zutest.test")).toBe(city);
  const settled = cities().documentSettled();
  const early = await Promise.race([settled, new Promise((r) => setTimeout(() => r("pending"), 500))]);
  expect(early).toBe("pending");
  expect(operations(city)).toHaveLength(1);

  await up();
  expect(await settled).toBe("updated");
  const ops = operations(city);
  expect(ops).toHaveLength(2);
  expect(ops[1]?.alsoKnownAs).toEqual(["zu://zutest.test"]);
});

test("a directory that does not know the city is not asked again: the host starts, and the document is left alone", async () => {
  const city = await start({ handle: "polis.test" });
  await cities().documentSettled();
  await host?.dispose();

  await down();
  memory = new MemoryDirectory();
  await up();
  await start({ handle: "zutest.test" });
  expect(await cities().documentSettled()).toBe("refused");
  expect(operations(city)).toEqual([]);
  expect((await fetch(`${origin}/.well-known/pol-city`)).status).toBe(200);
});

test("only what the config gives is compared; the config's handle becomes the only zu:// one, other names stay after it", () => {
  const op = {
    type: "plc_operation",
    rotationKeys: [],
    verificationMethods: {},
    alsoKnownAs: ["at://polis.example", "zu://old.test", "zu://older.test"],
    services: { pol: { type: "city", endpoint: "https://polis.test" }, other: { type: "x", endpoint: "https://x.test" } },
    prev: null,
    sig: "",
  } satisfies PlcOperation;
  const none = { endpoint: undefined, handle: undefined };
  expect(documentChanges(op, none)).toBeUndefined();
  expect(documentChanges(op, { ...none, endpoint: "https://polis.test" })).toBeUndefined();
  expect(documentChanges(op, { ...none, handle: "polis.test" })).toEqual({ alsoKnownAs: ["zu://polis.test", "at://polis.example"] });
  const claimed = { ...op, alsoKnownAs: ["at://polis.example", "zu://polis.test"] };
  expect(documentChanges(claimed, { ...none, handle: "polis.test" })).toBeUndefined();
  expect(documentChanges(op, { ...none, endpoint: "https://zutest.test" })).toEqual({
    services: { pol: { type: "city", endpoint: "https://zutest.test" }, other: { type: "x", endpoint: "https://x.test" } },
  });
  const typed = { ...op, services: { pol: { type: "host", endpoint: "https://polis.test" } } };
  expect(documentChanges(typed, { ...none, endpoint: "https://polis.test" })).toEqual({
    services: { pol: { type: "city", endpoint: "https://polis.test" } },
  });
});

test("a handle that is not a handle is refused when the config is loaded", async () => {
  for (const handle of ["https://polis.test", "polis", "127.0.0.1", "polis.test.", ""]) {
    const failed = await start({ handle }).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(BootError);
    expect((failed as BootError).failures.find((f) => f.id === "cities")).toMatchObject({
      required: true,
      reason: expect.stringMatching(/is not a handle/),
    });
  }
  expect(existsSync(join(dir, "city.json"))).toBe(false);
  expect(memory.exportAfter(0, 10)).toEqual([]);
});

test("pol-city includes directory while the did service is active and omits it when did is absent", async () => {
  const city = await start({ name: "polis" });
  expect(city).toMatch(/^did:zu:/);
  const withDid = (await (await fetch(`${origin}/.well-known/pol-city`)).json()) as Record<string, unknown>;
  expect(withDid.directory).toBe(directoryUrl);

  await host?.dispose();
  host = undefined;

  class Records extends Service {
    readonly storage: Storage;
    constructor(ctx: Context, config: { readonly dir: string }) {
      super(ctx, "records");
      this.storage = new Storage(config.dir);
      ctx.effect(() => () => this.storage.close());
    }
  }

  const standalone = new Context();
  try {
    await standalone.use(HttpService, { port: ports[0], hostname: "127.0.0.1", origins: [] });
    await standalone.use(Records, { dir });
    await standalone.use(CitiesService, {
      keyFile: join(dir, "city.json"),
      create: false,
      endpoint: origin,
      handle: undefined,
      admit: "open",
      name: "",
      appoint: [],
    });
    const withoutDid = (await (await fetch(`${origin}/.well-known/pol-city`)).json()) as Record<string, unknown>;
    expect(withoutDid.did).toBe(city);
    expect(withoutDid.site).toBe(origin);
    expect("directory" in withoutDid).toBe(false);
  } finally {
    await standalone.fiber.dispose();
  }
});
