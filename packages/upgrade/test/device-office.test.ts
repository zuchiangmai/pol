// A Social Layer grant and the follow it rests on count only from someone who
// is a curator or coordinator when signing them (zumind 0152), so a person's
// device signs them again only once the city has given that person the office
// back. Here the coordinators upgrade with no host to reach: the grant and the
// follow wait on their devices. The host comes up with the upgrade and the
// intake on; they join, the city gives their roles back, their devices sign
// the two by themselves, and the city's intake takes the group in again with
// no one turning it on by hand. A device that signed one before the office
// came back (as the upgrade did before) signs it again; someone the city does
// not give the office back to leaves theirs unsigned, and the report says so.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { type AddressInfo, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient, readCity } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import {
  createGenesis,
  heldAt,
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
import type { Report } from "../src/host.ts";
import { FROM_TYPE } from "../src/records.ts";
import { type SolaCity, solaCity } from "./sola-city.ts";

const apps: App[] = [];
const closers: (() => Promise<void>)[] = [];
let dir: string;

afterEach(async () => {
  for (const app of apps.reverse()) await app.dispose();
  apps.length = 0;
  for (const close of closers.splice(0)) await close();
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
const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const wait = { timeout: 30_000, interval: 100 };

/** Social Layer's API as the city's intake reads it (packages/host sola.ts solaApi): group g77 has one coming event, e1. */
async function fakeSola(): Promise<{ base: string; asked: string[] }> {
  const start = Date.now() + 2 * 86_400_000;
  const event = {
    id: "e1",
    title: "Builders night",
    content: "Come and build",
    start_time: iso(start),
    end_time: iso(start + 2 * 3_600_000),
    timezone: "UTC",
    status: "published",
    group: { id: "g77", name: "builders", nickname: "Builders" },
    owner: { id: 5, nickname: "Maker" },
    venue: { name: "Hall" },
    recurring_id: null,
    event_roles: [],
  };
  const asked: string[] = [];
  const server = createHttpServer((req, res) => {
    asked.push(req.url ?? "");
    const path = new URL(req.url ?? "/", "http://sola.test").pathname;
    res.setHeader("content-type", "application/json");
    if (path === "/events") res.end(JSON.stringify({ data: [event], meta: {} }));
    else if (path === "/events/e1") res.end(JSON.stringify({ data: event }));
    else {
      res.statusCode = 404;
      res.end("{}");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  closers.push(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked };
}

interface Person {
  readonly app: App;
  readonly did: string;
  readonly store: RecordClient;
  readonly upgrade: UpgradeService;
  /** Carries the person's V0.2 records over, as the shell does on each opening. */
  carry(): ReturnType<UpgradeService["carryOver"]>;
  /** Asks to join the city, as the passport does. */
  join(): Promise<void>;
}

/** The directory, the city's keys, and V0.2's KEEP folder and roster; the host and the devices start when asked. */
async function setUp(rosterOf: (made: SolaCity) => Record<string, unknown>) {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-office-"));
  const made = await solaCity();
  mkdirSync(join(dir, "KEEP"), { recursive: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "KEEP", "polis.jsonl"), made.lines.map((l) => `${l.raw}\n`).join(""));
  writeFileSync(join(dir, "roster.json"), JSON.stringify(rosterOf(made)));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${hostPort}`;
  const directory = `http://127.0.0.1:${dirPort}`;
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
  // The city's keys, made as the cities row makes them, so a device knows the city before its host runs.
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

  /** The city's host with the upgrade on, and with the Social Layer intake on when `sola` names its API. */
  const host = async (sola?: string): Promise<App> => {
    const app = await boot(profiles.dev, [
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
            config: { from: join(dir, "KEEP"), city: made.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
          },
          { op: "disabled", id: "upgrade", disabled: false },
          ...(sola === undefined
            ? []
            : [
                { op: "config" as const, id: "sola", config: { base: sola, web: "https://sola.day", auto: true } },
                { op: "disabled" as const, id: "sola", disabled: false },
              ]),
        ],
      },
    ]);
    apps.push(app);
    return app;
  };

  /** A V0.2 person's device, as the device bundle boots it: the did:zu made there, and the two-way link signed. */
  const device = async (role: "a" | "b"): Promise<Person> => {
    const layer: Layer = {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        ...["host", "confirm", "app-push", "app-workshop", "app-services", "app-passport", "garden"].map((id) => ({
          op: "disabled" as const,
          id,
          disabled: true,
        })),
        { op: "config", id: "link", config: { origin, deadlineMs: 300, downAfterMs: 300, retryBaseMs: 50, retryMaxMs: 200 } },
        { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name: `phone-${role}` } },
        { op: "config", id: "city", config: { city, label: "本城" } },
        { op: "config", id: "upgrade", config: { v02City: made.city } },
      ],
    };
    const app = await boot(profiles.device, [layer], {
      modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
    });
    apps.push(app);
    const old: OldIdentity = { id: made.who[role], privateKey: { type: "seed", seed: made.seeds[role] } };
    const me = await continueAs(old);
    await submitOperation(directory, me.did, me.genesis as never);
    app.ctx.get("keys")?.load({ did: me.did, signer: secretKeySigner(me.secret) });
    const upgrade = app.ctx.get("upgrade") as UpgradeService;
    expect(await upgrade.link(old, city)).toBe(true);
    // The passport's store: granted the city's governance records.
    let passport: RecordClient | undefined;
    await app.ctx.intercept("keys", { types: [ROLE_TYPE] }).plugin({
      name: "passport",
      inject: ["store"],
      apply(ctx: Context) {
        passport = ctx.store;
      },
    });
    return {
      app,
      did: me.did,
      store: app.ctx.get("store") as RecordClient,
      upgrade,
      carry: () => upgrade.carryOver(made.who[role], city, made.lines),
      // After the chain as the device last read it; read again and asked again while the city's chain moves on.
      join: () =>
        vi.waitFor(async () => {
          const store = passport as RecordClient;
          await app.ctx.get("sync")?.now({ to: city, type: "city/*" });
          const latest = (await readCity(store, city)).chain.at(-1)?.cid;
          await store.write({
            type: ROLE_TYPE,
            key: "join",
            to: city,
            body: { who: me.did, kind: "resident", ok: true },
            prev: latest ? [latest] : [],
          });
        }, wait),
    };
  };

  /** The host's report's row for a V0.2 person, once the report is there. */
  const row = async (role: "a" | "b"): Promise<Report["people"][number] | undefined> => {
    const res = await fetch(`${origin}/.well-known/pol-upgrade/report`);
    expect(res.status).toBe(200);
    return ((await res.json()) as Report).people.find((p) => p.id === made.who[role]);
  };

  return { made, city, host, device, row };
}

test("coordinators who upgrade offline: grant and follow wait, are signed once the city gives the office back, and the intake runs again", async () => {
  const w = await setUp((made) => made.roster);
  const sola = await fakeSola();

  // b granted the intake and a followed the group. Both upgrade with no host to reach.
  const b = await w.device("b");
  const a = await w.device("a");
  const firstB = await b.carry();
  expect(firstB.forOffice.map((c) => [c.type, c.key])).toEqual([["sola/auto", "g77"]]);
  const firstA = await a.carry();
  expect(firstA.forOffice.map((c) => [c.type, c.key])).toEqual([["sola/follow", "g77"]]);
  // The rest of their settings are signed; these two are not.
  expect(await b.store.query({ by: b.did, type: "sola/auto" })).toEqual([]);
  expect(await b.store.query({ by: b.did, type: "sola/rule" })).toHaveLength(1);
  expect(await a.store.query({ by: a.did, type: "sola/follow" })).toEqual([]);
  expect(await a.store.query({ by: a.did, type: "sola/bind" })).toHaveLength(1);
  // Opened again, still offline: nothing new, the grant still waits.
  const again = await b.carry();
  expect(again.written).toBe(0);
  expect(again.forOffice).toHaveLength(1);

  // The host comes up; what the devices signed reaches it by itself.
  const host = await w.host(sola.base);
  const storage = host.ctx.get("records")?.storage;
  const cities = host.ctx.get("cities") as CitiesService;
  await vi.waitFor(() => {
    expect(storage?.existing(a.did)?.atPath(FROM_TYPE, w.made.who.a)).toHaveLength(1);
    expect(storage?.existing(b.did)?.atPath(FROM_TYPE, w.made.who.b)).toHaveLength(1);
  }, wait);
  // The report lists what waits for each of them to be a coordinator again.
  await vi.waitFor(async () => {
    expect(await w.row("a")).toMatchObject({ did: a.did, office: 1 });
    expect(await w.row("b")).toMatchObject({ did: b.did, office: 1 });
  }, wait);
  // No grant counts, so the intake has asked Social Layer nothing.
  expect(sola.asked).toEqual([]);

  // b joins; the city admits them and gives them the coordinator back, and b's device signs the grant by itself.
  await b.join();
  await vi.waitFor(async () => {
    const [grant] = await b.store.query({ by: b.did, to: w.city, type: "sola/auto", key: "g77" });
    expect(grant?.pending).toBeUndefined();
    expect(heldAt(cities.terms(w.city), b.did, "coordinator", Number(grant?.header.at))).toBe(true);
  }, wait);
  expect(storage?.existing(b.did)?.atPath("sola/auto", "g77")).toHaveLength(1);
  // The follow it rests on is not there yet: nothing is taken in.
  expect(storage?.existing(w.city)?.atPath("ev/event", "sola-e1") ?? []).toEqual([]);

  // a joins likewise; their follow is signed, and the city takes the group's event in.
  await a.join();
  await vi.waitFor(() => expect(storage?.existing(w.city)?.atPath("ev/event", "sola-e1")).toHaveLength(1), wait);
  const [follow] = await a.store.query({ by: a.did, to: w.city, type: "sola/follow", key: "g77" });
  expect(heldAt(cities.terms(w.city), a.did, "coordinator", Number(follow?.header.at))).toBe(true);
  await vi.waitFor(async () => {
    expect(await w.row("a")).toMatchObject({ office: 0 });
    expect(await w.row("b")).toMatchObject({ office: 0 });
  }, wait);
  // Opened again: nothing new to sign, nothing waiting.
  expect(await b.carry()).toMatchObject({ written: 0, forOffice: [] });
  expect(await a.carry()).toMatchObject({ written: 0, forOffice: [] });
}, 120_000);

test("a grant signed before the office came back is signed again; a follow whose signer gets no office back stays unsigned, listed", async () => {
  // At the cut-over a was no longer a coordinator: V0.2's roster gives them no office.
  const w = await setUp((made) => ({
    ...made.roster,
    members: (made.roster.members as { id: string; roles: string[] }[]).map((m) => (m.id === made.who.a ? { ...m, roles: [] } : m)),
  }));
  const host = await w.host();
  const cities = host.ctx.get("cities") as CitiesService;
  const b = await w.device("b");
  const a = await w.device("a");

  const first = await b.carry();
  const grant = first.forOffice.find((c) => c.type === "sola/auto");
  expect(grant?.key).toBe("g77");
  // As the upgrade did before: the grant signed at once, while b holds no office.
  await b.app.ctx.intercept("keys", { types: ["sola/auto"] }).plugin({
    name: "an-earlier-upgrade",
    inject: ["store"],
    async apply(ctx: Context) {
      if (grant) await ctx.store.write({ type: grant.type, key: grant.key, to: grant.to, body: grant.body });
    },
  });
  const [early] = await b.store.query({ by: b.did, type: "sola/auto", key: "g77" });
  expect(early).toBeDefined();
  // It does not count, so running again does not take the same body there for done: the grant still waits.
  expect((await b.carry()).forOffice.map((c) => c.type)).toEqual(["sola/auto"]);

  // b is given the coordinator back: the device signs the grant again, and this time it counts.
  await b.join();
  await vi.waitFor(async () => {
    const [now] = await b.store.query({ by: b.did, to: w.city, type: "sola/auto", key: "g77" });
    expect(now?.cid.equals(early?.cid as never)).toBe(false);
    expect(now?.body).toEqual(early?.body);
    expect(heldAt(cities.terms(w.city), b.did, "coordinator", Number(now?.header.at))).toBe(true);
  }, wait);
  expect(heldAt(cities.terms(w.city), b.did, "coordinator", Number(early?.header.at))).toBe(false);
  expect(await b.carry()).toMatchObject({ written: 0, forOffice: [] });

  // a joins and is admitted, with no office: the follow is not signed, on any run.
  const firstA = await a.carry();
  expect(firstA.forOffice.map((c) => [c.type, c.key])).toEqual([["sola/follow", "g77"]]);
  await a.join();
  await vi.waitFor(() => expect(cities.state(w.city).residents.has(a.did)).toBe(true), wait);
  await vi.waitFor(async () => {
    const view = await (a.app.ctx.get("city") as { refresh(): Promise<{ resident: boolean }> }).refresh();
    expect(view.resident).toBe(true);
  }, wait);
  expect((await a.carry()).forOffice.map((c) => c.type)).toEqual(["sola/follow"]);
  expect(await a.store.query({ by: a.did, type: "sola/follow" })).toEqual([]);
  // The report says so: a is linked, and one record of theirs waits for an office they do not hold.
  await vi.waitFor(async () => {
    expect(await w.row("a")).toMatchObject({ did: a.did, office: 1 });
    expect(await w.row("b")).toMatchObject({ did: b.did, office: 0 });
  }, wait);
}, 120_000);
