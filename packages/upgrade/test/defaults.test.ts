// The upgrade's reading of the archive and its default apps, through the
// shipped profiles: the host (dev) with the upgrade row on, over a small
// made-up V0.2 city with fresh keys, and a device with the workshop. The city
// signs its reading (ev/event…, zumind 0165) once and again only what changed; it sets V0.2's
// default apps that pol ships as app/default, and a device whose person has
// installed nothing gets them through the workshop's applyDefaults. A path
// someone else has set a default install at is left to them.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as httpServer, type Server } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/bundle-device/modules";
import { appId, type RecordClient } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import {
  createGenesis,
  decode,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { Report } from "../src/host.ts";
import { asKey, isReadingBody } from "../src/records.ts";
import { type OldCity, oldCity, writeKeep } from "./city.ts";

let dir: string;
let host: App | undefined;
let device: App | undefined;
let catalog: Server;
let old: OldCity;
let origin: string;
let directory: string;
let ports: [number, number, number];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/**
 * What the page serves at /market/: an index and each app's bundle, as npm run build:market makes them (here, empty
 * plugins). 现场 comes with pol as a default install (its package says `default`), as V0.2's manifest said.
 */
const SHIPPED = ["events", "archive", "bulletin", "plaza", "live"];
const SHIPPED_DEFAULT = new Set(["live"]);
function serveCatalog(port: number): Promise<Server> {
  const server = httpServer((req, res) => {
    const path = req.url ?? "";
    if (path === "/market/index.json") {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify(
          SHIPPED.map((name) => ({
            name,
            title: name,
            summary: name,
            version: "0.1.0",
            category: "工具",
            icon: "a-sheet",
            color: "blue",
            ...(SHIPPED_DEFAULT.has(name) ? { default: true } : {}),
          })),
        ),
      );
      return;
    }
    const name = /^\/market\/([a-z-]+)\.js$/.exec(path)?.[1];
    if (name && SHIPPED.includes(name)) {
      res.end("(require) => ({ inject: [], grants: {}, apply(ctx) {} })");
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

beforeAll(async () => {
  old = await oldCity();
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-defaults-"));
  ports = [await freePort(), await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  catalog = await serveCatalog(ports[2]);
});

afterAll(async () => {
  await device?.dispose();
  await host?.dispose();
  await new Promise((r) => catalog.close(r));
  rmSync(dir, { recursive: true, force: true });
});

async function startHost(roster: Record<string, unknown>): Promise<void> {
  writeFileSync(join(dir, "roster.json"), JSON.stringify(roster));
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, "data") } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        {
          op: "config",
          id: "upgrade",
          config: { from: join(dir, "KEEP"), city: old.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
        },
        { op: "disabled", id: "upgrade", disabled: false },
      ],
    },
  ]);
}

async function report(): Promise<Report> {
  let got: Report | undefined;
  await vi.waitFor(
    async () => {
      const res = await fetch(`${origin}/.well-known/pol-upgrade/report`);
      expect(res.status).toBe(200);
      got = (await res.json()) as Report;
    },
    { timeout: 15_000, interval: 50 },
  );
  return got as Report;
}

const cityDid = (): string => (host?.ctx.get("cities") as CitiesService | undefined)?.city() as string;

/**
 * The city's own records of a type, or its readings of every type (zumind 0165: of the record's own type, its v02
 * naming the author), newest first, with their bodies.
 */
function cityRecords(type: string | "readings"): { type: string; key: string; body: ValueMap }[] {
  const store = host?.ctx.get("records")?.storage.existing(cityDid());
  const all = (type === "readings" ? store?.select({}) : store?.select({ type })) ?? [];
  const held = all
    .filter(({ header }) => header.body !== null)
    .map(({ header }) => ({
      type: header.type,
      key: header.key,
      body: decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap,
    }));
  return type === "readings" ? held.filter((r) => isReadingBody(r.body)) : held;
}
const v02Of = (r: { body: ValueMap } | undefined): ValueMap | undefined => r?.body.v02 as ValueMap | undefined;

async function startDevice(): Promise<string> {
  const city = cityDid();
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
      {
        op: "config",
        id: "app-workshop",
        config: { city, label: "本城", catalog: `http://127.0.0.1:${ports[2]}/market/index.json`, followAfterMs: 50 },
      },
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
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  device.ctx.get("keys")?.load({ did, signer });
  return did;
}

/** Writes as the device's person, from a kernel-side plugin granted these record types. */
async function write(types: readonly string[], fn: (store: RecordClient) => Promise<unknown>): Promise<void> {
  let out!: Promise<unknown>;
  await device?.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  await out;
}

const DEFAULTS = { builtin: ["events", "archive", "hall"], city: ["bulletin", "x0123456789ab"] };

test("the city's reading and V0.2's default apps: signed once, a person with no installs gets the apps, others' choices stand", async () => {
  // A roster exported before it said which events V0.2 listed.
  const unlisted = old.roster as Record<string, unknown>;
  await startHost({ ...unlisted, defaults: DEFAULTS });
  const first = await report();
  expect(first.as).toMatchObject({ failed: 0, stale: 0, same: 0, listed: 0, listedKnown: false });
  expect(first.as.signed).toBeGreaterThan(0);
  // The public event and the resident's link-only one (zumind 0166: it comes over with its scope).
  expect(first.as.byType["ev/event"]).toBe(2);
  expect(first.defaults).toEqual(["events", "archive", "bulletin"]);
  expect(first.defaultsNone).toEqual(["hall", "x0123456789ab"]);
  expect(first.cityNotCarried).toEqual([]);

  // The reading: people by stand-ins, the event unlisted while the roster does not say.
  const reading = cityRecords("readings");
  expect(reading).toHaveLength(first.as.signed);
  // Each of the record's own type, and none of the types readings had before.
  for (const r of reading) expect(r.type.startsWith("v02")).toBe(false);
  expect(cityRecords("v02/as")).toEqual([]);
  expect(cityRecords("v02-ev/event")).toEqual([]);
  expect(first.as.old).toEqual({ removed: 0, gone: 0, carried: 0, failed: 0 });
  const curator = old.people.curator.id;
  const event = reading.find((r) => r.type === "ev/event" && v02Of(r)?.by === curator);
  expect(event?.key).toBe(asKey(curator, "ev/event", `v02-${old.ids.event}`));
  expect(v02Of(event)).toMatchObject({ by: curator, key: `v02-${old.ids.event}`, from: [old.ids.event], listed: false });
  const join = reading.find((r) => r.type === "ev/join");
  expect(v02Of(join)).toMatchObject({ by: old.people.resident.id, key: `did:v02:${curator}~v02-${old.ids.event}` });
  // Everyone's card with a name, member or not.
  expect(reading.filter((r) => r.type === "site/card").map((r) => v02Of(r)?.by)).toEqual([curator]);

  // V0.2's defaults that pol ships, as the city's default installs.
  const ids = (names: string[]) => names.map((n) => appId("pol", n)).sort();
  expect(
    cityRecords("app/default")
      .map((r) => r.key)
      .sort(),
  ).toEqual(ids(first.defaults));

  // A person who has installed nothing gets them on their device, and nothing else.
  await startDevice();
  const apps = () => device?.ctx.get("apps");
  await vi.waitFor(() => expect(ids(first.defaults).every((id) => apps()?.installed(id))).toBe(true), { timeout: 10_000 });
  expect(apps()?.installed(appId("pol", "plaza"))).toBeUndefined();
  // One that comes with pol as a default is installed too, with nothing signed for it.
  await vi.waitFor(() => expect(apps()?.installed(appId("pol", "live"))?.byDefault).toBe(true), { timeout: 10_000 });
  expect(cityRecords("app/default").map((r) => r.key)).not.toContain(appId("pol", "live"));

  // Someone sets plaza's default install themselves (to off); the next run, now also asked for plaza, leaves it to them.
  const plaza = appId("pol", "plaza");
  await write(["app/default"], (s) => s.write({ type: "app/default", key: plaza, to: cityDid(), body: { app: plaza, ok: false } }));
  await host?.dispose();
  host = undefined;
  await startHost({ ...unlisted, listed: [old.ids.event], defaults: { ...DEFAULTS, builtin: [...DEFAULTS.builtin, "plaza"] } });
  const second = await report();
  // Only the event's entry changed: now listed, at the same key.
  expect(second.as).toMatchObject({ signed: 1, same: first.as.signed - 1, failed: 0, stale: 0, listed: 1, listedKnown: true });
  expect(v02Of(cityRecords("ev/event").find((r) => r.key === event?.key))?.listed).toBe(true);
  expect(second.defaultsSkipped).toEqual(["plaza"]);
  expect(cityRecords("app/default")).toHaveLength(3);
}, 60_000);
