// The operated city's DID document, on a host booted from the dev profile
// with a development directory beside it (zumind 0117, 0157): a new city's
// genesis claims the config's handle and gives its host's address; a change
// of either in the config is one update signed with the city's rotation key
// at the next start, and no change signs nothing; a directory that is down at
// the start does not hold the host, which updates the document once it is
// back. zu-did answers the city's DID for its handle while the row is loaded,
// so a page confirms the handle both ways.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { request, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, BootError, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { MemoryDirectory } from "@pol/devdir";
import { checkLog, confirmHandle, DidResolver, type PlcOperation } from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { documentChanges } from "../src/city-did.ts";
import { listen } from "../src/index.ts";
import type CitiesService from "../src/plugins/cities.ts";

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

/** The directory answers again, with every operation it took before. */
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

/** Starts the host on the same data and ports each time, with this much of the city's config; the directory is the test's. */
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

/** The operations the directory holds for the city, oldest first. */
const operations = (city: string): PlcOperation[] => memory.log(city).map((e) => e.operation as PlcOperation);

/** GETs a path of the host as sent to `name`: the Host header is the handle asked for, as a proxy passes it on. */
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

/** fetch as a page does it, for a handle whose domain points at this host. */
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
  // The config's handle, lowercase, as a zu:// URI carries it.
  expect(ops[0]?.alsoKnownAs).toEqual(["zu://polis.test"]);
  expect(ops[0]?.services).toEqual({ pol: { type: "city", endpoint: origin } });

  expect(await zuDid("polis.test")).toBe(city);
  expect(await zuDid("POLIS.test")).toBe(city);
  expect(await zuDid("other.test")).toBe(404);
  const identity = await new DidResolver({ directory: directoryUrl, dev: true }).identity(city);
  expect(await confirmHandle("polis.test", city, identity.handles, { fetch: viaHost, dev: true })).toBe(true);

  // Unloading the row takes the answer away.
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
  // The rest of the document is the genesis's: the same keys, the same rotation keys.
  expect(ops[1]?.verificationMethods).toEqual(ops[0]?.verificationMethods);
  expect(ops[1]?.rotationKeys).toEqual(ops[0]?.rotationKeys);
  expect(await zuDid("zutest.test")).toBe(city);
  expect(await zuDid("polis.test")).toBe(404);
  await host?.dispose();

  // The city moves to another host.
  await start({ handle: "zutest.test", endpoint: "https://zutest.test" });
  expect(await cities().documentSettled()).toBe("updated");
  ops = operations(city);
  expect(ops).toHaveLength(3);
  expect(ops[2]?.services).toEqual({ pol: { type: "city", endpoint: "https://zutest.test" } });
  expect(ops[2]?.alsoKnownAs).toEqual(["zu://zutest.test"]);
  // Each update follows the one before, signed by a rotation key of it.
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
  // The host answers, and zu-did gives the new handle at once: it does not wait for the directory.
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
  // An entry named pol of another type becomes the city's.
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
  // Refused before the city was made: no key file, nothing in the directory.
  expect(existsSync(join(dir, "city.json"))).toBe(false);
  expect(memory.exportAfter(0, 10)).toEqual([]);
});
