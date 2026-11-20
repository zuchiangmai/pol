// The upgrade on a host from the dev profile, with the row turned on: a small
// made-up V0.2 city is archived under the city's signature, what V0.2 kept
// back stays out, people on the roster who come with a two-way link are
// admitted and get their roles back, someone not on it is not, and starting
// the host again over the same data signs nothing new.

import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  type Header,
  hasRole,
  ROLE_TYPE,
  randomRotationSecret,
  rotationKey,
  type Signer,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Report } from "../src/host.ts";
import { ARCHIVE_TYPE, FROM_TYPE, fromBody, ROSTER_TYPE, readArchive, successorStatement } from "../src/records.ts";
import { type OldCity, type OldPerson, oldCity, writeKeep } from "./city.ts";

let dir: string;
let host: App | undefined;
let old: OldCity;
let origin: string;
let directory: string;
let ports: [number, number];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

beforeAll(async () => {
  old = await oldCity();
});

async function start(): Promise<void> {
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, "data") } },
        // Manual admission: whoever is admitted here, the upgrade admitted.
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual" } },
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

async function stop(): Promise<void> {
  await host?.dispose();
  host = undefined;
}

afterEach(async () => {
  await stop();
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

/** Delivers records over zu-recs, as a device would; answers the host's words. */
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

/** A person upgrades on their device: a did:zu with their V0.2 key, the two-way link, and their join. */
async function upgrade(p: OldPerson): Promise<string> {
  const signer: Signer = p.signer;
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  const city = cityDid();
  const now = Date.now();
  const link = fromBody(p.id, await successorStatement(signer, p.id, did, now));
  const linkHeader = await signRecord({ by: did, to: city, type: FROM_TYPE, key: p.id, at: now, body: bodyCid(link) }, signer);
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

test("a V0.2 city is archived, its people admitted with their roles, and a second run signs nothing", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  await start();

  const first = await report();
  expect(first.refused.map((r) => r.verdict)).toEqual(["signature"]);
  expect(first.withheld).toEqual({ self: 1, held: 1, private: 1, dropped: 1, undecided: 0 });
  expect(first.archived).toEqual({ signed: first.records - 4, same: 0, failed: 0 });
  // The archive's picture, and four of people's sites and cards (KEEP/sites): a page's picture, an avatar, two files of an uploaded site, a podcast's cover and audio.
  expect(first.files).toEqual({ stored: 7, held: 0, failed: 0, missing: 0 });
  expect(first.roster).toBe("signed");
  expect(first.name).toBe("signed");
  // The city's card carries V0.2's description with its name.
  expect(host?.ctx.get("cities")?.card()).toMatchObject({
    name: "试验城·新",
    about: "一座做测试的城",
    admit: expect.stringMatching(/^(open|manual)$/),
  });

  // Every archive entry is the city's, and reads back as the V0.2 record its key names.
  const storage = host?.ctx.get("records")?.storage;
  const store = storage?.existing(cityDid());
  const entries = store?.select({ type: ARCHIVE_TYPE }) ?? [];
  expect(entries).toHaveLength(first.archived.signed);
  for (const { header } of entries) {
    const body = decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap;
    const got = readArchive(header, body);
    if (typeof got === "string") throw new Error(got);
    expect(old.ids["item-private"]).not.toBe(got.record.id);
  }
  expect(store?.select({ type: ROSTER_TYPE })).toHaveLength(1);
  expect(cities().cityName()).toBe("试验城·新");
  expect(readdirSync(join(dir, "data", "blobs"), { recursive: true }).length).toBeGreaterThan(0);

  // What waits for a person: their public records and those they refer to, nothing kept back.
  const res = await fetch(`${origin}/.well-known/pol-upgrade/v02/${old.people.resident.id}`);
  const { recs } = (await res.json()) as { recs: { raw: string; tags: string[] }[] };
  const ids = recs.map((r) => JSON.stringify((JSON.parse(r.raw) as { e: unknown }).e));
  expect(ids.some((e) => e.includes("一个链接"))).toBe(true);
  expect(ids.some((e) => e.includes("只给自己"))).toBe(false);
  expect(ids.some((e) => e.includes("一场活动"))).toBe(true); // the event their join names

  // People on the roster come back as residents, with their roles; someone not on it does not.
  const founder = await upgrade(old.people.founder);
  const curator = await upgrade(old.people.curator);
  const resident = await upgrade(old.people.resident);
  const visitor = await upgrade(old.people.visitor);
  await vi.waitFor(
    () => {
      const state = cities().state(cityDid());
      expect([founder, curator, resident].every((d) => state.residents.has(d))).toBe(true);
      expect(hasRole(state, founder, "coordinator")).toBe(true);
      expect(hasRole(state, curator, "curator")).toBe(true);
    },
    { timeout: 10_000, interval: 50 },
  );
  expect(cities().state(cityDid()).residents.has(visitor)).toBe(false);
  const chain = cities().chain(cityDid());
  expect(chain.forks).toEqual([]);

  // The same data again: nothing new is signed, the chain is as it was.
  await stop();
  await start();
  const second = await report();
  expect(second.archived).toEqual({ signed: 0, same: first.archived.signed, failed: 0 });
  expect(second.roster).toBe("same");
  expect(second.name).toBe("kept");
  expect(second.files).toEqual({ stored: 0, held: 7, failed: 0, missing: 0 });
  expect(second.people.find((p) => p.id === old.people.resident.id)?.did).toBe(resident);
  expect(
    cities()
      .chain(cityDid())
      .chain.map((r) => r.cid.toString()),
  ).toEqual(chain.chain.map((r) => r.cid.toString()));
  expect(host?.ctx.get("records")?.storage.existing(cityDid())?.select({ type: ARCHIVE_TYPE })).toHaveLength(first.archived.signed);
}, 60_000);
