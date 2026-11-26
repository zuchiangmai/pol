// The upgrade on a person's device, end to end and local first (zumind 0143):
// with the city's host not running, a person on V0.2's roster continues as
// themselves: the did:zu is worked out on the device, the two-way link and
// their converted records are signed and kept there. When the host comes up
// with the upgrade row on, the records reach it by themselves; the person
// joins and the city admits them from the roster. Running it again writes
// nothing. A second device with the same old key takes the same DID.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { type RecordClient, readCity } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import {
  createGenesis,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
  toHex,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { continueAs, type OldIdentity, type UpgradeService } from "../src/device.ts";
import { FROM_TYPE, LINK_TYPE } from "../src/records.ts";
import { oldCity, writeKeep } from "./city.ts";

const apps: App[] = [];
let dir: string;

afterEach(async () => {
  for (const app of apps.reverse()) await app.dispose();
  apps.length = 0;
  rmSync(dir, { recursive: true, force: true });
});

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

const HOST_ROWS = ["http", "did", "auth", "records", "sync", "blobs", "cities", "svc", "garden"];

test("a person continues offline; their records reach the city later and the city admits them", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-device-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;
  const old = await oldCity();
  writeKeep(join(dir, "KEEP"), old);
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  mkdirSync(join(dir, "data"), { recursive: true });

  // The directory alone: the dev profile with every host row off.
  apps.push(
    await boot(profiles.dev, [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
          ...HOST_ROWS.map((id) => ({ op: "disabled" as const, id, disabled: true })),
        ],
      },
    ]),
  );
  // The city's keys, made as the cities row makes them, so the device knows the city before its host runs.
  const citySecret = randomSecretKey();
  const cityRotation = randomRotationSecret("p256");
  const { did: city, op } = await createGenesis({
    rotation: rotationKey("p256", cityRotation),
    zuKeys: [secretKeySigner(citySecret).pub],
    services: { pol: { type: "city", endpoint: origin } },
  });
  await submitOperation(directory, city, op);
  writeFileSync(
    join(dir, "city.json"),
    JSON.stringify({ did: city, secret: toHex(citySecret), rotation: { curve: "p256", secret: toHex(cityRotation) } }),
  );

  const device = async (name: string, v02City: string | undefined = old.city): Promise<App> => {
    const layer: Layer = {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "host", disabled: true },
        { op: "disabled", id: "confirm", disabled: true },
        { op: "disabled", id: "app-push", disabled: true },
        { op: "disabled", id: "app-workshop", disabled: true },
        { op: "disabled", id: "app-services", disabled: true },
        { op: "disabled", id: "app-passport", disabled: true },
        { op: "disabled", id: "garden", disabled: true },
        { op: "config", id: "link", config: { origin, deadlineMs: 300, downAfterMs: 300, retryBaseMs: 50, retryMaxMs: 200 } },
        { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name } },
        { op: "config", id: "city", config: { city, label: "本城" } },
        // The row comes with the device bundle, granted WRITES; the test names the V0.2 city itself.
        ...(v02City === undefined ? [] : [{ op: "config" as const, id: "upgrade", config: { v02City } }]),
      ],
    };
    const app = await boot(profiles.device, [layer], {
      modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
    });
    apps.push(app);
    return app;
  };

  // On the device, with no host: V0.2's keyring of version 1 keeps the recovery secret.
  const phone = await device("phone");
  const { resident } = old.people;
  const oldIdentity: OldIdentity = { id: resident.id, privateKey: { type: "seed", seed: resident.seed } };
  const continued = await continueAs(oldIdentity);
  expect(continued.genesis).toBeDefined();
  // For now the shell gives the genesis to the directory before any record goes out (README.md "没做的").
  await submitOperation(directory, continued.did, continued.genesis as never);
  phone.ctx.get("keys")?.load({ did: continued.did, signer: secretKeySigner(continued.secret) });
  const upgrade = phone.ctx.get("upgrade") as UpgradeService;
  expect(await upgrade.link(oldIdentity, city)).toBe(true);
  const lines = [...old.tags].flatMap(([tag, list]) => list.map((raw) => ({ tag, raw })));
  const first = await upgrade.carryOver(resident.id, city, lines);
  // The link they added, their name and their link-only event; their join waits for the event's host. Their uploaded
  // site waits for the city to say whether V0.2's operator had prepared a garden for them (prepared.ts).
  expect(first.written).toBe(3);
  expect(first.plan.waiting.map((w) => w.type)).toEqual(["ev/join"]);
  const store = phone.ctx.get("store") as RecordClient;
  const mine = await store.query({ by: continued.did });
  expect(mine.map((r) => r.header.type).sort()).toEqual([FROM_TYPE, "arc/item", "ev/event", "garden/name"].sort());
  expect(mine.every((r) => r.pending)).toBe(true);
  // Again: nothing new.
  expect(await upgrade.link(oldIdentity, city)).toBe(false);
  expect((await upgrade.carryOver(resident.id, city, lines)).written).toBe(0);

  // The host comes up, with the upgrade on; the device's records reach it by themselves.
  const host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "devdir", disabled: true },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, "data") } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: false, endpoint: origin, admit: "manual" } },
        {
          op: "config",
          id: "upgrade",
          config: { from: join(dir, "KEEP"), city: old.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
        },
        { op: "disabled", id: "upgrade", disabled: false },
      ],
    },
  ]);
  apps.push(host);
  const storage = host.ctx.get("records")?.storage;
  const theirs = (): string[] =>
    (
      storage
        ?.existing(continued.did)
        ?.select({})
        .map((r) => r.header.type) ?? []
    ).sort();
  // Their name is refused while they are not admitted yet: the city's reading holds it for them (garden host.ts). The
  // host answers while it imports, so a name that arrives before the reading is signed is free, and is theirs.
  await vi.waitFor(() => expect(theirs().filter((type) => type !== "garden/name")).toEqual([FROM_TYPE, "arc/item", "ev/event"].sort()), {
    timeout: 20_000,
    interval: 100,
  });

  // What the host keeps for them is what this browser had: carrying it over again writes nothing.
  await vi.waitFor(async () => expect((await fetch(`${origin}/.well-known/pol-upgrade/report`)).status).toBe(200), {
    timeout: 20_000,
    interval: 100,
  });
  const fromHost = await upgrade.fromHost(resident.id);
  expect(fromHost.length).toBeGreaterThan(0);
  // Read only now: the name can still land while the import runs, and the report is there once the reading is signed.
  const nameEarly = theirs().includes("garden/name");
  // New now: their site, the city saying there was no prepared garden for them; and their name, when the host turned it
  // down before the city knew them, which it takes now (garden host.ts).
  expect((await upgrade.carryOver(resident.id, city, fromHost)).written).toBe(nameEarly ? 1 : 2);
  await vi.waitFor(() => expect(theirs()).toContain("site/index"), { timeout: 20_000, interval: 100 });

  // They join, as the passport does; the city admits them from the roster.
  await phone.ctx.intercept("keys", { types: [ROLE_TYPE] }).plugin({
    name: "passport",
    inject: ["store"],
    async apply(ctx: Context) {
      const latest = (await readCity(ctx.store, city)).chain.at(-1)?.cid;
      await ctx.store.write({
        type: ROLE_TYPE,
        key: "join",
        to: city,
        body: { who: continued.did, kind: "resident", ok: true },
        prev: latest ? [latest] : [],
      });
    },
  });
  const cities = host.ctx.get("cities") as CitiesService;
  await vi.waitFor(() => expect(cities.state(city).residents.has(continued.did)).toBe(true), { timeout: 20_000, interval: 100 });

  // The city says who continues the old identity, for apps, which cannot check the old key's statement themselves.
  const vouched = host.ctx.get("records")?.storage.existing(city)?.atPath(LINK_TYPE, oldIdentity.id) ?? [];
  expect(vouched.map((r) => r.header.by)).toEqual([city]);

  // A second device with the same old key finds the link and takes the same DID. Its upgrade row is the
  // bundle's, with no V0.2 city: it reads which one from the roster the city signed.
  const laptop = await device("laptop", undefined);
  await vi.waitFor(async () => expect(await (laptop.ctx.get("upgrade") as UpgradeService).v02CityOf(city)).toBe(old.city), {
    timeout: 20_000,
    interval: 200,
  });
  const known = await (laptop.ctx.get("store") as RecordClient).query({ to: city, type: FROM_TYPE });
  const again = await continueAs(oldIdentity, known);
  expect(again.did).toBe(continued.did);
  expect(again.genesis).toBeUndefined();
}, 60_000);
