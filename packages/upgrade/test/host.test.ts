import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import type CitiesService from "@pol/host/cities";
import { profiles } from "@pol/profiles";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  type Header,
  hasRole,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import * as corpus from "../src/corpus.ts";
import type { Report } from "../src/host.ts";
import { ARCHIVE_TYPE, asKey, FROM_TYPE, fromBody, ROSTER_TYPE, readArchive, successorStatement } from "../src/records.ts";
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

test("the host keeps serving HTTP but reports pending until its first archive pass settles", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-ready-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));

  let resume!: () => void;
  let reached!: () => void;
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  const started = new Promise<void>((resolve) => {
    reached = resolve;
  });
  const collect = corpus.collectSliced;
  const reading = vi.spyOn(corpus, "collectSliced").mockImplementationOnce(async (lines) => {
    reached();
    await gate;
    return collect(lines);
  });
  try {
    await start();
    await started;
    const response = await fetch(`${origin}/.well-known/pol-ready`);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ready: false, pending: expect.arrayContaining(["upgrade"]) });
  } finally {
    resume();
    reading.mockRestore();
    await report();
  }
  await vi.waitFor(async () => {
    expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);
  });
});

test("an optional archive failure releases its startup hold", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-failed-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  const reading = vi.spyOn(corpus, "collectSliced").mockRejectedValueOnce(new Error("Cannot read test archive"));
  try {
    await start();
    await vi.waitFor(async () => {
      expect(reading).toHaveBeenCalled();
      expect((await fetch(`${origin}/.well-known/pol-ready`)).status).toBe(200);
    });
  } finally {
    reading.mockRestore();
  }
});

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
  expect(first.files).toEqual({ stored: 7, held: 0, failed: 0, missing: 0 });
  expect(first.roster).toBe("signed");
  expect(first.name).toBe("signed");
  expect(host?.ctx.get("cities")?.card()).toMatchObject({
    name: "试验城·新",
    about: "一座做测试的城",
    admit: expect.stringMatching(/^(open|manual)$/),
  });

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

  const res = await fetch(`${origin}/.well-known/pol-upgrade/v02/${old.people.resident.id}`);
  const { recs } = (await res.json()) as { recs: { raw: string; tags: string[] }[] };
  const ids = recs.map((r) => JSON.stringify((JSON.parse(r.raw) as { e: unknown }).e));
  expect(ids.some((e) => e.includes("一个链接"))).toBe(true);
  expect(ids.some((e) => e.includes("只给自己"))).toBe(false);
  expect(ids.some((e) => e.includes("一场活动"))).toBe(true);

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

test("one old identity is one did:zu: another DID's link is refused at delivery; the city says what it knows of a person before they upgrade", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-one-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  await start();
  const first = await report();
  const { founder, curator, resident, visitor } = old.people;
  const person = async (id: string): Promise<Record<string, unknown>> =>
    (await (await fetch(`${origin}/.well-known/pol-upgrade/person/${id}`)).json()) as Record<string, unknown>;
  const linkOf = async (id: string): Promise<unknown> => (await fetch(`${origin}/.well-known/pol-upgrade/link/${id}`)).json();
  const row = (id: string) => first.people.find((p) => p.id === id);

  expect(await person(curator.id)).toEqual({
    id: curator.id,
    name: "策展人",
    member: true,
    roles: ["curator"],
    records: (row(curator.id)?.convert ?? 0) + (row(curator.id)?.waiting ?? 0),
    waiting: row(curator.id)?.waiting,
    office: 0,
    handle: { name: "curator", id: old.ids["handle-curator"], at: expect.any(Number) },
    link: { state: "none" },
  });
  expect((await person(curator.id)).records).toBeGreaterThan(3);
  expect(await person(resident.id)).toMatchObject({
    name: null,
    member: true,
    roles: [],
    handle: { name: "resident", id: old.ids["handle-resident"] },
  });
  expect(await person(founder.id)).toMatchObject({ member: true, roles: ["coordinator"], handle: null });
  expect(await person(visitor.id)).toMatchObject({ member: false, roles: [], handle: null, link: { state: "none" } });
  expect(await person("f".repeat(64))).toEqual({
    id: "f".repeat(64),
    name: null,
    member: false,
    roles: [],
    records: 0,
    waiting: 0,
    office: 0,
    handle: null,
    link: { state: "none" },
  });
  expect((await fetch(`${origin}/.well-known/pol-upgrade/person/not-an-id`)).status).toBe(404);

  const did = await upgrade(resident);
  const linked = { state: "linked", did, key: resident.signer.pub };
  await vi.waitFor(async () => expect(await linkOf(resident.id)).toEqual(linked), { timeout: 10_000, interval: 50 });
  expect((await person(resident.id)).link).toEqual(linked);

  const city = cityDid();
  const other = secretKeySigner(randomSecretKey());
  const second = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [other.pub] });
  await submitOperation(directory, second.did, second.op);
  const now = Date.now();
  const body = fromBody(resident.id, await successorStatement(resident.signer, resident.id, second.did, now));
  const header = await signRecord({ by: second.did, to: city, type: FROM_TYPE, key: resident.id, at: now, body: bodyCid(body) }, other);
  expect(await send([{ header, body }])).toEqual(["deny"]);
  const storage = host?.ctx.get("records")?.storage;
  expect(storage?.existing(second.did)?.atPath(FROM_TYPE, resident.id) ?? []).toEqual([]);
  expect(await linkOf(resident.id)).toEqual(linked);

  const [mine] = storage?.existing(did)?.atPath(FROM_TYPE, resident.id) ?? [];
  expect(mine).toBeDefined();
  const again = fromBody(resident.id, await successorStatement(resident.signer, resident.id, did, now + 1));
  const next = await signRecord(
    {
      by: did,
      to: city,
      type: FROM_TYPE,
      key: resident.id,
      at: Number(mine?.header.at) + 1,
      prev: [recordCid(mine?.header as Header)],
      body: bodyCid(again),
    },
    resident.signer,
  );
  expect(await send([{ header: next, body: again }])).toEqual(["ok"]);
  await vi.waitFor(async () => expect(await linkOf(resident.id)).toEqual(linked), { timeout: 10_000, interval: 50 });
  const visitorDid = await upgrade(visitor);
  await vi.waitFor(async () => expect(await linkOf(visitor.id)).toMatchObject({ state: "linked", did: visitorDid }), {
    timeout: 10_000,
    interval: 50,
  });
}, 60_000);

test("the links are read from every holder once per link that arrives, not once per question; a burst is looked at together", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-cache-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  await start();
  await report();
  const storage = host?.ctx.get("records")?.storage;
  if (!storage) throw new Error("no storage");
  const holders = vi.spyOn(storage, "holders");
  const readsOfLinks = (): number => holders.mock.calls.filter(([q]) => q.type === FROM_TYPE).length;
  const linkOf = async (id: string): Promise<unknown> => (await fetch(`${origin}/.well-known/pol-upgrade/link/${id}`)).json();

  for (let i = 0; i < 20; i++) expect(await linkOf(old.people.resident.id)).toEqual({ state: "none" });
  expect(readsOfLinks()).toBeLessThanOrEqual(1);

  const before = readsOfLinks();
  const dids: string[] = [];
  for (const p of [old.people.founder, old.people.curator, old.people.resident]) dids.push(await upgrade(p));
  await vi.waitFor(() => expect(dids.every((d) => cities().state(cityDid()).residents.has(d))).toBe(true), {
    timeout: 10_000,
    interval: 50,
  });
  for (let i = 0; i < 20; i++) await linkOf(old.people.resident.id);
  expect(readsOfLinks() - before).toBeLessThanOrEqual(6);
  holders.mockRestore();
}, 60_000);

test("adding a V0.2 handle and site to KEEP/dropped.jsonl tombstones their city readings and releases the handle", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-drop-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  await start();
  const first = await report();
  expect(first.as.stale).toBe(0);

  const beforeName = await fetch(`${origin}/.well-known/pol-garden/name/resident`);
  expect(beforeName.status).toBe(200);
  expect(await beforeName.text()).toBe(`did:v02:${old.people.resident.id}`);
  const beforeSite = await fetch(`${origin}/.well-known/pol-garden/site/resident/`);
  expect(beforeSite.status).toBe(200);

  const handleId = old.ids["handle-resident"] as string;
  const siteId = old.ids["tree-static"] as string;
  writeFileSync(join(dir, "KEEP", "dropped.jsonl"), `${handleId}\n${siteId}\n`);

  await stop();
  await start();
  const second = await report();
  expect(second.as.stale).toBe(0);
  expect(second.withheld.dropped).toBe(first.withheld.dropped + 2);

  expect((await fetch(`${origin}/.well-known/pol-garden/name/resident`)).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/resident/`)).status).toBe(404);

  const storage = host?.ctx.get("records")?.storage;
  const store = storage?.existing(cityDid());
  if (!storage || !store) throw new Error("no city store");
  const isTombstoned = (type: string, key: string): boolean => {
    const resolved = resolvePath(store.atPath(type, key), storage.lookup);
    return resolved.refersTo === null && resolved.current.length === 1 && resolved.current[0]?.header.body === null;
  };
  expect(isTombstoned(ARCHIVE_TYPE, handleId)).toBe(true);
  expect(isTombstoned(ARCHIVE_TYPE, siteId)).toBe(true);
  const nameKey = asKey(old.people.resident.id, "garden/name", "resident");
  const siteKey = asKey(old.people.resident.id, "site/index", "site");
  expect(isTombstoned("garden/name", nameKey)).toBe(true);
  expect(isTombstoned("site/index", siteKey)).toBe(true);

  const countAfterDrop = [...(store?.headers() ?? [])].length;
  await stop();
  await start();
  const third = await report();
  expect(third.as.stale).toBe(0);
  expect(third.as.signed).toBe(0);
  expect([...(host?.ctx.get("records")?.storage.existing(cityDid())?.headers() ?? [])].length).toBe(countAfterDrop);
}, 90_000);
