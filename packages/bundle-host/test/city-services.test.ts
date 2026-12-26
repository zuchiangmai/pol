import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, audit, boot, type Patch } from "@pol/boot";
import { profiles } from "@pol/profiles";
import { currentRecords } from "@pol/svc-sola";
import {
  authorize,
  bodyCid,
  Cid,
  callService,
  createGenesis,
  encode,
  fromHex,
  listServices,
  publicKeyOf,
  RAW,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  signBytes,
  signRecord,
  submitOperation,
  toMultikey,
} from "@pol/zu";
import { blindFinalize, blindStart } from "@pol/zu/blind";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";

let dir: string;
let host: App | undefined;
let origin: string;

function canBind(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolve(true));
    });
  });
}

async function freePort(exclude?: number): Promise<number> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const candidate = 18000 + Math.floor(Math.random() * 14000);
    if (candidate !== exclude && (await canBind(candidate))) return candidate;
  }
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(patches: Patch[]): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "pol-city-svc-"));
  const hostPort = await freePort();
  const dirPort = await freePort(hostPort);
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
  delete process.env.POL_TEST_ART_KEY;
});

test("the default event inbox allows anonymous calls only for upload lookup and submission", async () => {
  const city = await start([]);
  expect(
    host?.ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name)
      .sort(),
  ).toEqual(["eventinbox", "quota"]);
  const { svcs } = await listServices(origin);
  expect(Object.keys(svcs)).toEqual(["eventinbox"]);
  const calls = host?.ctx.get("svc")?.services.get(city, "eventinbox")?.description.calls ?? {};
  expect(
    Object.keys(calls)
      .filter((name) => calls[name]?.anon)
      .sort(),
  ).toEqual(["resolve", "submit"]);
  await expect(callService(origin, "eventinbox", "list", { event: "unknown" })).rejects.toMatchObject({ status: 403 });
});

test("a statement signed as a DID the directory does not know is refused with 401, as one that does not pass", async () => {
  const city = await start([{ op: "disabled", id: "geo", disabled: false }]);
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
      .map((p) => p.description.name)
      .sort(),
  ).toEqual(["ai", "eventinbox", "quota"]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["ai", "eventinbox"]);
  await expect(callService(origin, "ai", "state", {})).rejects.toMatchObject({ err: "deny", status: 403 });
});

test("ai without a key: not listed for anyone but coordinators", async () => {
  await start([
    { op: "disabled", id: "ai", disabled: false },
    { op: "config", id: "ai", config: { keyEnv: "POL_TEST_AI_KEY", probeMs: 0 } },
  ]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox"]);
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
    await new Promise<void>((r) => provider.close(() => r()));
  }
});

test("art through the loader: a round drawn by a stand-in for OpenRouter, each picture read back at rasl; the row turned off takes it away", async () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 7]);
  const asked: string[] = [];
  const openrouter = createHttpServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.setHeader("content-type", "application/json");
    if (req.url === "/api/v1/key") res.end(JSON.stringify({ data: { limit: 10, limit_remaining: 4.25, usage: 5.75 } }));
    else res.end(JSON.stringify({ created: 1, data: [{ b64_json: png.toString("base64"), media_type: "image/png" }] }));
  });
  await new Promise<void>((r) => openrouter.listen(0, "127.0.0.1", r));
  try {
    const address = openrouter.address();
    const base = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}/api/v1`;
    process.env.POL_TEST_ART_KEY = "or-test-not-real";
    const city = await start([
      { op: "disabled", id: "art", disabled: false },
      { op: "config", id: "art", config: { keyEnv: "POL_TEST_ART_KEY", who: "anyone", base } },
    ]);
    expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["art", "eventinbox"]);
    await vi.waitFor(() => expect(asked).toContain("GET /api/v1/key"));
    const { job } = await callService(origin, "art", "start", { prompt: "a lighthouse", n: 2 });
    let got: Record<string, unknown> = {};
    await vi.waitFor(async () => {
      got = await callService(origin, "art", "get", { job: String(job) });
      expect(got.done).toBe(true);
    });
    expect(got).toMatchObject({ drawn: 2, model: "openai/gpt-image-2.5-sunburst" });
    const [first] = got.pictures as { ref: Cid; mime: string }[];
    const res = await fetch(`${origin}/.well-known/rasl/${first?.ref}`);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(png);
    expect(asked.filter((a) => a === "POST /api/v1/images")).toHaveLength(2);

    await host?.loader.update("art", { disabled: true });
    expect(host?.ctx.get("svc")?.services.get(city, "art")).toBeUndefined();
  } finally {
    await new Promise<void>((r) => openrouter.close(() => r()));
  }
});

test("stt reads blobs from the host's own store: one it does not hold is gone", async () => {
  process.env.POL_TEST_STT_KEY = "snx-test-not-real";
  await start([
    { op: "disabled", id: "stt", disabled: false },
    { op: "config", id: "stt", config: { keyEnv: "POL_TEST_STT_KEY", who: "anyone", probeMs: 0 } },
  ]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox", "stt"]);
  const ref = Cid.of(RAW, new TextEncoder().encode("not held"));
  await expect(callService(origin, "stt", "start", { ref })).rejects.toMatchObject({ err: "gone", status: 400 });
  delete process.env.POL_TEST_STT_KEY;
});

test("link and geo need no key: listed for whom their rows allow", async () => {
  await start([
    { op: "disabled", id: "link", disabled: false },
    { op: "disabled", id: "geo", disabled: false },
  ]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox", "geo"]);
  await expect(callService(origin, "geo", "find", { q: "x" })).rejects.toMatchObject({ err: "bad", status: 400 });
});

test("shot: on without a browser it fails at load and says what to set; with one it is listed for residents", async () => {
  await start([{ op: "disabled", id: "shot", disabled: false }]);
  const failures = await audit((host as unknown as App).loader, []);
  expect(failures.map((f) => [f.id, f.reason])).toEqual([["shot", expect.stringMatching(/set browser to the path/)]]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox"]);
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  const bin = mkdtempSync(join(tmpdir(), "pol-shot-bin-"));
  onTestFinished(() => rmSync(bin, { recursive: true, force: true }));
  const browser = join(bin, "browser");
  writeFileSync(browser, '#!/bin/sh\necho "<html><head></head><body></body></html>"\n');
  chmodSync(browser, 0o755);
  const city = await start([
    { op: "config", id: "shot", config: { browser } },
    { op: "disabled", id: "shot", disabled: false },
  ]);
  expect(await audit((host as unknown as App).loader, [])).toEqual([]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox"]);
  expect(
    (host as unknown as App).ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name)
      .sort(),
  ).toEqual(["eventinbox", "quota", "shot"]);
  await expect(callService(origin, "shot", "start", { url: "http://10.0.0.1/" })).rejects.toMatchObject({ status: 401 });
});

test("sola: residents and coordinators see it; with auto on, the intake runs as the city and stops with the host", async () => {
  await start([{ op: "disabled", id: "sola", disabled: false }]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox"]);
  await expect(callService(origin, "sola", "state", {})).rejects.toMatchObject({ status: 401 });
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
  const city = await start([
    { op: "disabled", id: "sola", disabled: false },
    { op: "config", id: "sola", config: { auto: true, pullMs: 60_000 } },
  ]);
  expect(await audit((host as unknown as App).loader, [])).toEqual([]);
  const cities = (host as unknown as App).ctx.get("cities");
  const records = (host as unknown as App).ctx.get("records");
  if (!cities || !records) throw new Error("no cities or records");
  expect(await cities.put("sola/host", "host", { broken: false })).toBe("ok");
  expect(await cities.put("sola/host", "host", { broken: true })).toBe("ok");
  expect(currentRecords(records.storage, city, "sola/host").map((r) => [r.by, r.key, r.body])).toEqual([[city, "host", { broken: true }]]);
  await expect(cities.put("city/role", "x", {})).rejects.toThrow("through the chain");
});

test("echo: off until turned on; when enabled, exposes public read state and snapshot while gating mutations", async () => {
  const city = await start([{ op: "disabled", id: "echo", disabled: false }]);
  expect(
    (host as unknown as App).ctx
      .get("svc")
      ?.services.of(city)
      .map((p) => p.description.name)
      .sort(),
  ).toEqual(["echo", "eventinbox", "quota"]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["echo", "eventinbox"]);
  const st = await callService(origin, "echo", "state", {});
  expect(st).toBeDefined();
  const snap = (await callService(origin, "echo", "snapshot", {})) as { snapshot?: string };
  expect(typeof snap.snapshot).toBe("string");
  expect(JSON.parse(snap.snapshot ?? "{}").echo?.viewerRole).toBe("visitor");
  await expect(callService(origin, "echo", "key", { provider: "bocha", key: "k" })).rejects.toMatchObject({ status: 403 });
  await expect(callService(origin, "echo", "putlink", { target: "w1", url: "https://example.com" })).rejects.toMatchObject({ status: 403 });
});

test("live: issues blind POPRF pass to resident and relays unauthenticated anonymous say and like as city records", async () => {
  const city = await start([{ op: "disabled", id: "live", disabled: false }]);
  expect(Object.keys((await listServices(origin)).svcs).sort()).toEqual(["eventinbox", "live"]);

  const didSvc = (host as unknown as App).ctx.get("did");
  const recordsSvc = (host as unknown as App).ctx.get("records");
  const citiesSvc = (host as unknown as App).ctx.get("cities");
  if (!didSvc || !recordsSvc || !citiesSvc) throw new Error("missing host services");

  const secret = randomSecretKey();
  const signer = secretKeySigner(secret);
  const { did: resident, op } = await createGenesis({
    rotation: rotationKey("p256", randomRotationSecret("p256")),
    zuKeys: [signer.pub],
    handles: [],
    services: {},
  });
  await submitOperation(didSvc.directory, resident, op);

  const joinBody = { who: resident, kind: "resident", ok: true };
  const joinRec = await signRecord(
    { by: resident, to: city, type: ROLE_TYPE, key: "join-1", at: Date.now(), body: bodyCid(joinBody) },
    signer,
  );
  await recordsSvc.deliver({ recs: [joinRec], blocks: { [bodyCid(joinBody).toString()]: joinBody } });
  await vi.waitFor(() => expect(citiesSvc.state(city).residents.has(resident)).toBe(true));

  const evBody = { title: "Town Hall", start: Date.now() - 1000, end: Date.now() + 3_600_000, place: "Hall", about: "", live: true };
  const evRec = await signRecord({ by: resident, to: city, type: "ev/event", key: "ev1", at: Date.now(), body: bodyCid(evBody) }, signer);
  await recordsSvc.deliver({ recs: [evRec], blocks: { [bodyCid(evBody).toString()]: evBody } });
  const eventRef = `${resident}~ev1`;

  const { pk } = (await callService(origin, "live", "key", {})) as { pk: Uint8Array };
  const aliasSk = randomSecretKey();
  const aliasPub = publicKeyOf(aliasSk);
  const req = blindStart(eventRef, aliasPub, pk);
  const auth = await authorize(resident, origin, signer);
  const issued = (await callService(origin, "live", "issue", { event: eventRef, blinded: req.blinded }, { authorization: auth })) as {
    evaluated: Uint8Array;
    proof: Uint8Array;
    pk: Uint8Array;
  };
  const token = blindFinalize(eventRef, aliasPub, req, issued);

  const key = "anonthought0001";
  const text = "Blind-signed anonymous thought";
  const saySig = signBytes(aliasSk, encode({ $type: "live/anon-say", event: eventRef, key, text }));
  const posted = await callService(origin, "live", "say", { event: eventRef, key, text, pub: aliasPub, token, sig: saySig });
  expect(posted).toEqual({ ref: `${city}~${key}`, key });

  const says = currentRecords(recordsSvc.storage, city, "live/say");
  expect(says.map((r) => [r.by, r.key, r.body])).toEqual([[city, key, { event: eventRef, text, anon: true, seat: toMultikey(aliasPub) }]]);

  const likeAt = Date.now();
  const thought = `${city}~${key}`;
  const likeSig = signBytes(aliasSk, encode({ $type: "live/anon-lean", event: eventRef, thought, on: true, at: likeAt }));
  await expect(
    callService(origin, "live", "like", { event: eventRef, thought, on: true, at: likeAt, pub: aliasPub, token, sig: likeSig }),
  ).resolves.toEqual({ ok: true });
  const leans = currentRecords(recordsSvc.storage, city, "live/lean");
  expect(leans).toHaveLength(1);
  expect(leans[0]?.by).toBe(city);
});
