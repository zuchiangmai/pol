// The city's services as rows of the dev profile: turned on by a patch, each
// one is listed at zu-svc for the city the host operates, and only for whom
// it allows. Nothing here calls a provider: a provider's work is tested with
// a fake in each service's own test.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, audit, boot, type Patch } from "@pol/boot";
import { profiles } from "@pol/cli";
import { authorize, Cid, callService, fromHex, listServices, RAW, secretKeySigner } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { currentRecords } from "../src/plugins/sola-intake.ts";

let dir: string;
let host: App | undefined;
let origin: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(patches: Patch[]): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "pol-city-svc-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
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
        ...patches,
      ],
    },
  ]);
  return host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  delete process.env.POL_TEST_AI_KEY;
});

test("the rows are off in pol-host: a city turns a service on in its patch", async () => {
  const city = await start([]);
  expect(
    host?.ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name),
  ).toEqual([]);
});

test("a statement signed as a DID the directory does not know is refused with 401, as one that does not pass", async () => {
  const city = await start([{ op: "disabled", id: "geo", disabled: false }]);
  // The preview's case: a browser keeps an identity the city's directory has never held (it answers 404).
  const stranger = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
  const url = `${origin}/.well-known/zu-svc?to=${city}`;
  const res = await fetch(url, { headers: { authorization: await authorize("did:zu:ewvi7nxzyoun6zhxrhs64oiz", origin, stranger) } });
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toBe("Zu");
});

test("ai with a key, open to anyone: listed and called through zu-svc; its state is for coordinators", async () => {
  process.env.POL_TEST_AI_KEY = "sk-test-not-real";
  const city = await start([
    { op: "disabled", id: "ai", disabled: false },
    { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", who: "anyone", probeMs: 0 } },
  ]);
  expect(
    host?.ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name),
  ).toEqual(["ai"]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual(["ai"]);
  await expect(callService(origin, "ai", "state", {})).rejects.toMatchObject({ err: "deny", status: 403 });
});

test("ai without a key: not listed for anyone but coordinators", async () => {
  await start([
    { op: "disabled", id: "ai", disabled: false },
    { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", probeMs: 0 } },
  ]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual([]);
  await expect(callService(origin, "ai", "chat", { messages: [] })).rejects.toMatchObject({ status: 401 });
});

test("ai asks its provider about the key as it loads, with the key from the environment; probeMs 0 does not", async () => {
  const asked: string[] = [];
  const provider = createHttpServer((req, res) => {
    asked.push(`${req.method} ${req.url} ${req.headers.authorization === "Bearer sk-test-not-real" ? "key" : "no key"}`);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ is_available: true, balance_infos: [{ currency: "USD", total_balance: "3.50" }] }));
  });
  await new Promise<void>((r) => provider.listen(0, "127.0.0.1", r));
  try {
    const address = provider.address();
    const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    process.env.POL_TEST_AI_KEY = "sk-test-not-real";
    const city = await start([
      { op: "disabled", id: "ai", disabled: false },
      { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", base } },
    ]);
    await vi.waitFor(() => expect(asked).toEqual(["GET /user/balance key"]));
    const ai = host?.ctx.get("svc")?.services.get(city, "ai");
    // The state is for coordinators; no one here holds that office.
    await expect(ai?.call("state", {}, { to: city })).rejects.toMatchObject({ word: "deny" });
    await host?.dispose();
    host = undefined;
    rmSync(dir, { recursive: true, force: true });

    await start([
      { op: "disabled", id: "ai", disabled: false },
      { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", base, probeMs: 0 } },
    ]);
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toHaveLength(1);
  } finally {
    provider.close();
  }
});

test("stt reads blobs from the host's own store: one it does not hold is gone", async () => {
  process.env.POL_TEST_STT_KEY = "snx-test-not-real";
  await start([
    { op: "disabled", id: "stt", disabled: false },
    { op: "config", id: "stt", config: { keyEnv: "POL_TEST_STT_KEY", who: "anyone", probeMs: 0 } },
  ]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual(["stt"]);
  const ref = Cid.of(RAW, new TextEncoder().encode("not held"));
  await expect(callService(origin, "stt", "start", { ref })).rejects.toMatchObject({ err: "gone", status: 400 });
  delete process.env.POL_TEST_STT_KEY;
});

test("link and geo need no key: listed for whom their rows allow", async () => {
  await start([
    { op: "disabled", id: "link", disabled: false },
    { op: "disabled", id: "geo", disabled: false },
  ]);
  // link is for residents, geo for anyone
  expect(Object.keys((await listServices(origin)).svcs)).toEqual(["geo"]);
  await expect(callService(origin, "geo", "find", { q: "x" })).rejects.toMatchObject({ err: "bad", status: 400 });
});

test("shot: on without a browser it fails at load and says what to set; with one it is listed for residents", async () => {
  await start([{ op: "disabled", id: "shot", disabled: false }]);
  const failures = await audit((host as unknown as App).loader, []);
  expect(failures.map((f) => [f.id, f.reason])).toEqual([["shot", expect.stringMatching(/set browser to the path/)]]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual([]);
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  // Any executable file passes the load-time check; nothing here starts it.
  const city = await start([
    { op: "config", id: "shot", config: { browser: process.execPath } },
    { op: "disabled", id: "shot", disabled: false },
  ]);
  expect(await audit((host as unknown as App).loader, [])).toEqual([]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual([]);
  expect(
    (host as unknown as App).ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name),
  ).toEqual(["shot"]);
  await expect(callService(origin, "shot", "start", { url: "http://10.0.0.1/" })).rejects.toMatchObject({ status: 401 });
});

test("feed mounts its public path and lists where a show's feed is", async () => {
  const city = await start([{ op: "disabled", id: "feed", disabled: false }]);
  expect(host?.ctx.get("http")?.paths()).toContain("pol-feed/");
  expect(Object.keys((await listServices(origin)).svcs)).toEqual(["feed"]);
  const res = await fetch(`${origin}/.well-known/pol-feed/${city}~none.xml`);
  expect(res.status).toBe(404);
  expect(await callService(origin, "feed", "url", { show: `${city}~none` })).toEqual({
    path: `/.well-known/pol-feed/${city}~none.xml`,
    url: `/.well-known/pol-feed/${city}~none.xml`,
  });
});

test("sola: residents and coordinators see it; with auto on, the intake runs as the city and stops with the host", async () => {
  await start([{ op: "disabled", id: "sola", disabled: false }]);
  expect(Object.keys((await listServices(origin)).svcs)).toEqual([]);
  await expect(callService(origin, "sola", "state", {})).rejects.toMatchObject({ status: 401 });
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  const city = await start([
    { op: "disabled", id: "sola", disabled: false },
    { op: "config", id: "sola", config: { auto: true, pullMs: 60_000 } },
  ]);
  expect(await audit((host as unknown as App).loader, [])).toEqual([]);
  // The city signs at a path, and signing there again replaces it; what the intake reads is what the path refers to now.
  const cities = (host as unknown as App).ctx.get("cities");
  const records = (host as unknown as App).ctx.get("records");
  if (!cities || !records) throw new Error("no cities or records");
  expect(await cities.put("sola/host", "host", { broken: false })).toBe("ok");
  expect(await cities.put("sola/host", "host", { broken: true })).toBe("ok");
  expect(currentRecords(records.storage, city, "sola/host").map((r) => [r.by, r.key, r.body])).toEqual([[city, "host", { broken: true }]]);
  await expect(cities.put("city/role", "x", {})).rejects.toThrow("through the chain");
});
