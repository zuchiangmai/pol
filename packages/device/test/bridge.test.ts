import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHandler, type Provider, type Services, Storage, SvcRegistry, staticKeys } from "@pol/host";
import type { Description, Header } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { HostLink, ServiceTable, type SvcBridge } from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";

const echoDescription: Description = {
  $type: "svc",
  v: 1,
  name: "echo",
  calls: {
    say: {
      args: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
      ret: { type: "map", req: ["text"], fields: { text: { type: "string" } } },
    },
  },
};

const echo: Provider = {
  description: echoDescription,
  async call(_call, input) {
    return { text: `echo: ${input.text}` };
  },
};

let dir: string;
let services: Services;
let host: Context;
let device: Context;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-device-"));
  host = new Context();
  await host.plugin(SvcRegistry);
  services = host.svc.services;
  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({}), services });
  const fetchHost: typeof fetch = async (input, init) => handler(new Request(input, init));

  device = new Context();
  await device.plugin(ServiceTable);
  await device.plugin(HostLink, { origin: "http://host.test", city: CITY, fetch: fetchHost });
});

afterEach(async () => {
  await device.fiber.dispose();
  await host.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("a plugin that injects svc.echo runs while the city has echo loaded, and stops when it is unloaded", async () => {
  const log: string[] = [];
  await device.plugin({
    name: "minutes",
    inject: ["svc.echo"],
    async apply(ctx: Context) {
      const out = await (ctx.get("svc.echo") as SvcBridge).call("say", { text: "hi" });
      log.push(`up: ${out.text}`);
      ctx.effect(() => () => log.push("down"));
    },
  });

  await device.host.refresh();
  expect(device.host.names).toEqual([]);
  expect(log).toEqual([]);

  const provider = host.plugin({
    name: "echo-provider",
    inject: ["svc"],
    apply(ctx: Context) {
      ctx.svc.provide(CITY, echo);
    },
  });
  await provider;
  await device.host.refresh();
  expect(device.host.names).toEqual(["echo"]);
  await vi.waitFor(() => expect(log).toEqual(["up: echo: hi"]));

  await provider.dispose();
  expect(services.get(CITY, "echo")).toBeUndefined();
  await device.host.refresh();
  expect(device.host.names).toEqual([]);
  await vi.waitFor(() => expect(log).toEqual(["up: echo: hi", "down"]));
});

test("two providers of the same service for one city are refused", () => {
  const unload = services.load(CITY, echo);
  expect(() => services.load(CITY, echo)).toThrow(/already loaded/);
  unload();
  expect(() => services.load(CITY, echo)).not.toThrow();
});

const header = (by: string, to: string, type: string): Header => ({
  $type: "record",
  v: 1,
  by,
  to,
  type,
  key: "echo",
  at: 1,
  prev: [],
  body: null,
  pub: "",
  sig: new Uint8Array(),
});

test("records other than the city's own switch do not read the list again", async () => {
  const changed: string[] = [];
  device.on("services/changed", (name) => changed.push(name));
  await device.host.refresh();
  services.load(CITY, echo);
  expect(device.host.names).toEqual([]);

  const other = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  device.emit("store/batch", [header(other, other, "pol/svc"), header(CITY, CITY, "pol/keys")]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  await device.services.settled();
  expect(device.host.names).toEqual([]);
  expect(changed).toEqual([]);
});

test("the city's switch record alone brings the service to the device, and takes it away", async () => {
  const changed: string[] = [];
  device.on("services/changed", (name) => changed.push(name));
  await device.host.refresh();
  const unload = services.load(CITY, echo);
  device.emit("store/batch", [header(CITY, CITY, "pol/svc")]);
  await vi.waitFor(() => expect(device.host.names).toEqual(["echo"]));
  await vi.waitFor(() => expect(changed).toEqual(["echo"]));
  expect(device.get("svc.echo")).toBeDefined();

  unload();
  device.emit("store/batch", [header(CITY, CITY, "pol/svc")]);
  await vi.waitFor(() => expect(device.host.names).toEqual([]));
  await vi.waitFor(() => expect(changed).toEqual(["echo", "echo"]));
  expect(device.get("svc.echo")).toBeUndefined();
});

test("a city role record refreshes the host service list whether signed by the city or a coordinator", async () => {
  const changed: string[] = [];
  device.on("services/changed", (name) => changed.push(name));
  await device.host.refresh();
  services.load(CITY, echo);
  expect(device.host.names).toEqual([]);

  const coordinator = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
  device.emit("store/batch", [header(coordinator, CITY, "city/role")]);
  await vi.waitFor(() => expect(device.host.names).toEqual(["echo"]));
  await vi.waitFor(() => expect(changed).toEqual(["echo"]));
});

test("city/changed and registration/status registered refresh the host service list", async () => {
  await device.host.refresh();
  const unload = services.load(CITY, echo);
  expect(device.host.names).toEqual([]);

  device.emit("city/changed");
  await vi.waitFor(() => expect(device.host.names).toEqual(["echo"]));

  unload();
  await device.host.refresh();
  expect(device.host.names).toEqual([]);

  let regState: "registering" | "registered" = "registering";
  device.provide("registration", { status: () => ({ state: regState }) });
  services.load(CITY, echo);
  device.emit("registration/status");
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(device.host.names).toEqual([]);

  regState = "registered";
  device.emit("registration/status");
  await vi.waitFor(() => expect(device.host.names).toEqual(["echo"]));
});

test("calling switch/set refreshes the host service list without waiting for store/batch", async () => {
  const switchDesc: Description = {
    $type: "svc",
    v: 1,
    name: "switch",
    calls: {
      set: {
        args: { type: "map", req: ["id", "on"], fields: { id: { type: "string" }, on: { type: "boolean" } } },
        ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
      },
    },
  };
  let unloadEcho: (() => void) | undefined;
  services.load(CITY, {
    description: switchDesc,
    async call(_call, input) {
      if (input.on) unloadEcho = services.load(CITY, echo);
      else unloadEcho?.();
      return { ok: true };
    },
  });
  await device.host.refresh();
  await device.services.settled();
  expect(device.host.names).toEqual(["switch"]);

  const sw = device.get("svc.switch") as SvcBridge;
  await sw.call("set", { id: "echo", on: true });
  await vi.waitFor(() => expect(device.host.names).toContain("echo"));
  await device.services.settled();
  expect(device.get("svc.echo")).toBeDefined();
});

test("a failed host service refresh retries and picks up services once the host answers", async () => {
  const handler = createHandler({ storage: new Storage(dir), keys: staticKeys({}), services });
  services.load(CITY, echo);
  let attempts = 0;
  const flakyFetch: typeof fetch = async (input, init) => {
    attempts++;
    if (attempts === 1) return new Response("busy", { status: 503 });
    return handler(new Request(input, init));
  };

  const retrying = new Context();
  await retrying.plugin(ServiceTable);
  await retrying.plugin(HostLink, { origin: "http://host.test", city: CITY, fetch: flakyFetch, retryMs: [20, 40] });
  try {
    await vi.waitFor(() => expect(retrying.host.names).toEqual(["echo"]), { timeout: 2000 });
    expect(attempts).toBeGreaterThanOrEqual(2);
  } finally {
    await retrying.fiber.dispose();
  }
});
