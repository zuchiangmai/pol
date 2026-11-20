// The host's upgrade on a city V0.2's own code made (fixtures/v02-city):
// everyone's records verify and are archived, the did:webvh people's version
// 3 records with them; people who moved to did:webvh are linked from the
// did:webvh logs V0.2 kept and admitted; a device left behind on a rotated
// key is refused, and says why.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  type Header,
  ROLE_TYPE,
  randomRotationSecret,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { continueAs, type UpgradeService } from "../src/device.ts";
import type { Report } from "../src/host.ts";
import { ARCHIVE_TYPE, FROM_TYPE, fromBody, readArchive, successorStatement } from "../src/records.ts";
import { copyKeep, ids, type KeyringRole, keyrings, lines, oldIdentityOf, people, roster, signerOf, v02City } from "./v02city.ts";

let dir: string;
let host: App | undefined;
let origin: string;
let directory: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-v02-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  copyKeep(join(dir, "KEEP"));
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(roster()));
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, "data") } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual" } },
        {
          op: "config",
          id: "upgrade",
          config: { from: join(dir, "KEEP"), city: v02City(), roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
        },
        { op: "disabled", id: "upgrade", disabled: false },
      ],
    },
  ]);
});

const devices: App[] = [];

afterAll(async () => {
  for (const app of devices) await app.dispose();
  await host?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const cities = (): CitiesService => host?.ctx.get("cities") as CitiesService;
const cityDid = (): string => cities().city() as string;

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

async function send(recs: { header: Header; body: ValueMap }[]): Promise<string[]> {
  const blocks: ValueMap = {};
  for (const r of recs) blocks[bodyCid(r.body).toString()] = r.body;
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    body: encode({ recs: recs.map((r) => r.header), blocks }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  return Object.values(stat);
}

/** A person upgrades on a device holding this keyring: a did:zu with its key, the two-way link, and their join. */
async function upgrade(role: KeyringRole): Promise<string> {
  const signer: Signer = signerOf(role);
  const id = keyrings[role].id;
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  const city = cityDid();
  const now = Date.now();
  const link = fromBody(id, await successorStatement(signer, id, did, now));
  const linkHeader = await signRecord({ by: did, to: city, type: FROM_TYPE, key: id, at: now, body: bodyCid(link) }, signer);
  expect(await send([{ header: linkHeader, body: link }])).toEqual(["ok"]);
  const latest = cities().chain(city).chain.at(-1)?.cid;
  const join: ValueMap = { who: did, kind: "resident", ok: true };
  const joinHeader = await signRecord(
    { by: did, to: city, type: ROLE_TYPE, key: "join", at: Date.now(), prev: latest ? [latest] : [], body: bodyCid(join) },
    signer,
  );
  expect(await send([{ header: joinHeader, body: join }])).toEqual(["ok"]);
  return did;
}

const linkOf = async (id: string): Promise<unknown> => (await fetch(`${origin}/.well-known/pol-upgrade/link/${id}`)).json();

test("every record V0.2 kept verifies; the did:webvh people's version 3 records are archived with the rest", async () => {
  const first = await report();
  expect(first.refused).toEqual([]);
  expect(first.records).toBe(64);
  expect(first.archived.failed).toBe(0);
  // Archive items not carried over are counted and listed, with why (V0.2's verdicts came with the roster).
  expect(first.itemVerdicts).toBe(true);
  expect(first.leftOut).toEqual({ hidden: 1, private: 1, dropped: 0, undecided: 0 });
  expect(first.left.map((l) => l.why).sort()).toEqual(["hidden", "private"]);
  expect(await (await fetch(`${origin}/.well-known/pol-upgrade/items`)).json()).toMatchObject({ items: expect.any(Array) });
  const storage = host?.ctx.get("records")?.storage;
  const store = storage?.existing(cityDid());
  const webvh: string[] = [];
  for (const { header } of store?.select({ type: ARCHIVE_TYPE }) ?? []) {
    const got = readArchive(header, decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap);
    if (typeof got === "string") throw new Error(got);
    const vm = String((got.record.rec.proof?.[0] as { verificationMethod?: unknown } | undefined)?.verificationMethod ?? "");
    if (vm.startsWith("did:webvh:")) webvh.push(got.record.author as string);
  }
  expect(webvh.length).toBe(13);
  expect(new Set(webvh)).toEqual(new Set([people["webvh-a"], people["webvh-b"]]));
});

test("the city's reading lists the events V0.2's own calendar showed, and sets V0.2's default apps that pol ships", async () => {
  const first = await report();
  expect(first.as).toMatchObject({ failed: 0, listedKnown: true, listed: (roster().listed as string[]).length });
  const store = host?.ctx.get("records")?.storage.existing(cityDid());
  const events = (store?.select({ type: "v02-ev/event" }) ?? []).map(
    ({ header }) => decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap,
  );
  expect(events.every((b) => b.type === "ev/event")).toBe(true);
  const listed = events.filter((b) => b.listed === true).map((b) => (b.from as string[])[0]);
  expect(listed.sort()).toEqual([...(roster().listed as string[])].sort());
  // The event still waiting for a reviewer in V0.2 is in the reading, not on the calendar.
  expect(events.find((b) => (b.from as string[])[0] === ids["event-waiting"])?.listed).toBe(false);
  expect(first.defaults).toEqual(["archive", "curate", "embassy", "events", "live", "plaza"]);
});

test("people on did:webvh are linked from V0.2's logs and admitted; a device on a rotated key is refused, and says why", async () => {
  await report();
  const stale = await upgrade("webvh-b-before-rotation");
  await vi.waitFor(async () => expect(await linkOf(people["webvh-b"])).toMatchObject({ state: "refused", code: "key-not-current" }), {
    timeout: 10_000,
    interval: 50,
  });
  const a = await upgrade("webvh-a");
  const b = await upgrade("webvh-b");
  await vi.waitFor(
    () => {
      const state = cities().state(cityDid());
      expect(state.residents.has(a)).toBe(true);
      expect(state.residents.has(b)).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
  expect(cities().state(cityDid()).residents.has(stale)).toBe(false);
  expect(await linkOf(people["webvh-a"])).toEqual({ state: "linked", did: a });
  expect(await linkOf(people["webvh-b"])).toEqual({ state: "linked", did: b });
  expect(await linkOf(people["coordinator-a"])).toEqual({ state: "none" });
}, 30_000);

/** A person's device, as the device bundle boots it, its upgrade row reading the V0.2 city from the roster. */
async function device(name: string, role: KeyringRole): Promise<{ upgrade: UpgradeService; did: string }> {
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      ...["host", "confirm", "app-push", "app-workshop", "app-services", "app-passport", "garden"].map((id) => ({
        op: "disabled" as const,
        id,
        disabled: true,
      })),
      { op: "config", id: "link", config: { origin, deadlineMs: 2000, downAfterMs: 2000, retryBaseMs: 50, retryMaxMs: 200 } },
      { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name } },
      { op: "config", id: "city", config: { city: cityDid(), label: "本城" } },
    ],
  };
  const app = await boot(profiles.device, [layer], {
    modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
  });
  devices.push(app);
  const old = await oldIdentityOf(role);
  const c = await continueAs(old);
  if (c.genesis) await submitOperation(directory, c.did, c.genesis);
  app.ctx.get("keys")?.load({ did: c.did, signer: secretKeySigner(c.secret) });
  const upgrade = app.ctx.get("upgrade") as UpgradeService;
  await upgrade.link(old, cityDid());
  await vi.waitFor(async () => expect(await upgrade.v02CityOf(cityDid())).toBe(v02City()), { timeout: 15_000, interval: 100 });
  return { upgrade, did: c.did };
}

test("a device left behind on a rotated key signs none of the person's V0.2 records; the device on the current key does", async () => {
  await report();
  const stale = await device("stale", "webvh-b-before-rotation");
  const refused = await stale.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(refused).toMatchObject({ written: 0, refused: "key-not-current" });
  // The city's word on the person's links: refused for this device's key (or linked, through another device of theirs).
  await vi.waitFor(async () => expect(["linked", "refused"]).toContain((await stale.upgrade.linkStatus(people["webvh-b"]))?.state), {
    timeout: 10_000,
    interval: 100,
  });
  const current = await device("current", "webvh-b");
  const carried = await current.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(carried.refused).toBeUndefined();
  expect(carried.written).toBeGreaterThan(0);
  expect(new Set(carried.plan.done.map((c) => c.type))).toContain("arc/item");
}, 60_000);
