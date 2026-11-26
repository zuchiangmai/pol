// End to end: a service the city loads on its host becomes `svc.<name>` on the
// device; unloading it on the host stops the device plugins that need it,
// with nothing written to clean up on either side.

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

  // The city has not loaded echo: the plugin waits.
  await device.host.refresh();
  expect(device.host.names).toEqual([]);
  expect(log).toEqual([]);

  // A plugin on the host loads echo; the device sees it at its next refresh.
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

  // Disposing the host plugin unloads echo; the device plugin stops.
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

/** A record header as store/batch hands it on; only who, to whom and the type matter here. */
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
  // The city turns a service on (zumind 0182); nothing on the device has asked since.
  services.load(CITY, echo);
  expect(device.host.names).toEqual([]);

  // Another city's switch, and another of this city's records, read nothing again.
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
