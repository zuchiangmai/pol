import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient, readCity } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import { profiles } from "@pol/profiles";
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
        ...(v02City === undefined ? [] : [{ op: "config" as const, id: "upgrade", config: { v02City } }]),
      ],
    };
    const app = await boot(profiles.device, [layer], {
      modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
    });
    apps.push(app);
    return app;
  };

  const phone = await device("phone");
  const { resident } = old.people;
  const oldIdentity: OldIdentity = { id: resident.id, privateKey: { type: "seed", seed: resident.seed } };
  const continued = await continueAs(oldIdentity);
  expect(continued.genesis).toBeDefined();
  await submitOperation(directory, continued.did, continued.genesis as never);
  phone.ctx.get("keys")?.load({ did: continued.did, signer: secretKeySigner(continued.secret) });
  const upgrade = phone.ctx.get("upgrade") as UpgradeService;
  expect(await upgrade.link(oldIdentity, city)).toBe(true);
  const lines = [...old.tags].flatMap(([tag, list]) => list.map((raw) => ({ tag, raw })));
  const first = await upgrade.carryOver(resident.id, city, lines);
  expect(first.written).toBe(3);
  expect(first.plan.waiting.map((w) => w.type)).toEqual(["ev/join"]);
  const store = phone.ctx.get("store") as RecordClient;
  const mine = await store.query({ by: continued.did });
  expect(mine.map((r) => r.header.type).sort()).toEqual([FROM_TYPE, "arc/item", "ev/event", "garden/name"].sort());
  expect(mine.every((r) => r.pending)).toBe(true);
  expect(await upgrade.link(oldIdentity, city)).toBe(false);
  expect((await upgrade.carryOver(resident.id, city, lines)).written).toBe(0);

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
  await vi.waitFor(() => expect(theirs().filter((type) => type !== "garden/name")).toEqual([FROM_TYPE, "arc/item", "ev/event"].sort()), {
    timeout: 20_000,
    interval: 100,
  });

  await vi.waitFor(async () => expect((await fetch(`${origin}/.well-known/pol-upgrade/report`)).status).toBe(200), {
    timeout: 20_000,
    interval: 100,
  });
  const fromHost = await upgrade.fromHost(resident.id);
  expect(fromHost.length).toBeGreaterThan(0);
  await vi.waitFor(
    () => expect((storage?.existing(city)?.atPath(LINK_TYPE, oldIdentity.id) ?? []).map((r) => r.header.by)).toEqual([city]),
    {
      timeout: 20_000,
      interval: 100,
    },
  );
  await vi.waitFor(async () => expect((await store.query({ by: continued.did, type: "garden/name" })).some((r) => r.pending)).toBe(false), {
    timeout: 20_000,
    interval: 100,
  });
  const nameEarly = theirs().includes("garden/name");
  const later = await upgrade.carryOver(resident.id, city, fromHost);
  expect(later.turnedDown).toBeUndefined();
  expect(later.written).toBe(nameEarly ? 1 : 2);
  await vi.waitFor(() => expect(theirs()).toEqual(expect.arrayContaining(["garden/name", "site/index"])), {
    timeout: 20_000,
    interval: 100,
  });

  await phone.ctx.intercept("keys", { types: [ROLE_TYPE] }).use({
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

  const vouched = host.ctx.get("records")?.storage.existing(city)?.atPath(LINK_TYPE, oldIdentity.id) ?? [];
  expect(vouched.map((r) => r.header.by)).toEqual([city]);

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
