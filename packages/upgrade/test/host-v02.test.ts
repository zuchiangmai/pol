// The host's upgrade on a city V0.2's own code made (fixtures/v02-city):
// everyone's records verify and are archived, the did:webvh people's version
// 3 records with them; people who moved to did:webvh are linked from the
// did:webvh logs V0.2 kept and admitted; a device left behind on a rotated
// key is refused, and says why; once the person is linked, that device is
// told their old identity is taken, and a link it signs all the same is not
// kept (one old identity, one did:zu).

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
import { choose, continueAs, type UpgradeService, zuPubOf } from "../src/device.ts";
import type { Report } from "../src/host.ts";
import { ARCHIVE_TYPE, FROM_TYPE, fromBody, isReadingBody, readArchive, successorStatement } from "../src/records.ts";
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
  // The city's readings of events: of the type ev/event, each v02 naming its author (zumind 0165).
  const events = (store?.select({ type: "ev/event" }) ?? [])
    .filter(({ header }) => header.by === cityDid() && header.body !== null)
    .map(({ header }) => decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap)
    .filter((b) => isReadingBody(b))
    .map((b) => b.v02 as ValueMap);
  const listed = events.filter((v) => v.listed === true).map((v) => (v.from as string[])[0]);
  expect(listed.sort()).toEqual([...(roster().listed as string[])].sort());
  // The event still waiting for a reviewer in V0.2 is in the reading, not on the calendar.
  expect(events.find((v) => (v.from as string[])[0] === ids["event-waiting"])?.listed).toBe(false);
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
  // With the key that signed the link, so a device can tell its own link from another's.
  expect(await linkOf(people["webvh-a"])).toEqual({ state: "linked", did: a, key: signerOf("webvh-a").pub });
  expect(await linkOf(people["webvh-b"])).toEqual({ state: "linked", did: b, key: signerOf("webvh-b").pub });
  expect(await linkOf(people["coordinator-a"])).toEqual({ state: "none" });
}, 30_000);

/** A person's device, as the device bundle boots it, its upgrade row reading the V0.2 city from the roster. */
async function device(name: string): Promise<{ app: App; upgrade: UpgradeService }> {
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
  const upgrade = app.ctx.get("upgrade") as UpgradeService;
  await vi.waitFor(async () => expect(await upgrade.v02CityOf(cityDid())).toBe(v02City()), { timeout: 15_000, interval: 100 });
  return { app, upgrade };
}

test("once the person is linked: the device on the current key takes the same did:zu and signs their records; one left behind on a rotated key is told it is taken, and a link it signs is not kept", async () => {
  await report();
  const linked = (await linkOf(people["webvh-b"])) as { did: string };

  // The device on the current key asks the city first, as the shell does: a checked link with this key, so the same DID again.
  const current = await device("current");
  const now = await oldIdentityOf("webvh-b");
  const found = await current.upgrade.find(cityDid(), now.id, await zuPubOf(now));
  expect(found).toMatchObject({ reached: true, linked: { did: linked.did, key: signerOf("webvh-b").pub } });
  expect(choose(now.id, await zuPubOf(now), found)).toEqual({ kind: "same", did: linked.did });
  const again = await continueAs(now, found.verified);
  expect(again).toMatchObject({ did: linked.did });
  expect(again.genesis).toBeUndefined();
  current.app.ctx.get("keys")?.load({ did: again.did, signer: secretKeySigner(again.secret) });
  // Its link is the one the city holds already: nothing new is signed for it.
  expect(await current.upgrade.link(now, cityDid())).toBe(false);
  const carried = await current.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(carried.refused).toBeUndefined();
  expect(carried.written).toBeGreaterThan(0);
  expect(new Set(carried.plan.done.map((c) => c.type))).toContain("arc/item");

  // The device left behind asks too: the city links the old identity to a DID its key did not sign for. Nothing is made.
  const stale = await device("stale");
  const before = await oldIdentityOf("webvh-b-before-rotation");
  const theirs = await stale.upgrade.find(cityDid(), before.id, await zuPubOf(before));
  expect(choose(before.id, await zuPubOf(before), theirs)).toEqual({ kind: "taken", did: linked.did });

  // Were it to make a did:zu all the same, the host keeps no second DID's link for the old identity: "deny" at delivery.
  const made = await continueAs(before);
  await submitOperation(directory, made.did, made.genesis as never);
  stale.app.ctx.get("keys")?.load({ did: made.did, signer: secretKeySigner(made.secret) });
  await expect(stale.upgrade.link(before, cityDid())).rejects.toMatchObject({ name: "RecordError", word: "deny" });
  // Nothing of the person's is signed under it, and the city's word is still the first DID.
  expect(await stale.upgrade.carryOver(people["webvh-b"], cityDid(), lines())).toMatchObject({ written: 0, refused: "not-a-link" });
  expect(await stale.upgrade.linkStatus(people["webvh-b"])).toEqual({ state: "linked", did: linked.did, key: signerOf("webvh-b").pub });
  expect(host?.ctx.get("records")?.storage.existing(made.did)?.atPath(FROM_TYPE, people["webvh-b"]) ?? []).toEqual([]);
}, 60_000);
