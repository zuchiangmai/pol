import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import type { RecordClient } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import { profiles } from "@pol/profiles";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  type Header,
  ROLE_TYPE,
  randomRotationSecret,
  resolvePath,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { choose, continueAs, type UpgradeService, zuPubOf } from "../src/device.ts";
import type { Report } from "../src/host.ts";
import { ARCHIVE_TYPE, asKey, FROM_TYPE, fromBody, isReadingBody, readArchive, successorStatement } from "../src/records.ts";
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
  mkdirSync(join(dir, "prepared"));
  const garden = (owner: string, more: Record<string, unknown>) =>
    writeFileSync(
      join(dir, "prepared", `${owner}.json`),
      JSON.stringify({
        owner,
        title: "预备的花园",
        html: "<p>你好</p>",
        site: { root: "home", pages: { home: { title: "欢迎", blocks: [{ type: "paragraph", content: [{ text: "你好" }] }] } } },
        ...more,
      }),
    );
  garden(people["resident-a"], { publication: { baseline: [], revision: PREPARED_REVISION } });
  garden(people["curator-a"], {});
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
          config: {
            from: join(dir, "KEEP"),
            city: v02City(),
            roster: join(dir, "roster.json"),
            keyFile: join(dir, "city.json"),
            prepared: join(dir, "prepared"),
          },
        },
        { op: "disabled", id: "upgrade", disabled: false },
      ],
    },
  ]);
});

const PREPARED_REVISION = "e".repeat(64);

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
  const events = (store?.select({ type: "ev/event" }) ?? [])
    .filter(({ header }) => header.by === cityDid() && header.body !== null)
    .map(({ header }) => decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap)
    .filter((b) => isReadingBody(b))
    .map((b) => b.v02 as ValueMap);
  const listed = events.filter((v) => v.listed === true).map((v) => (v.from as string[])[0]);
  expect(listed.sort()).toEqual([...(roster().listed as string[])].sort());
  expect(events.find((v) => (v.from as string[])[0] === ids["event-waiting"])?.listed).toBe(false);
  expect(first.defaults).toEqual(["archive", "curate", "embassy", "events", "live", "plaza"]);
});

test("the city takes over, as its own and with no host, each event V0.2 listed whose author has not upgraded", async () => {
  const first = await report();
  const store = host?.ctx.get("records")?.storage.existing(cityDid());
  const bodies = (store?.select({ type: "ev/event" }) ?? [])
    .filter(({ header }) => header.by === cityDid() && header.body !== null)
    .map(({ header }) => ({ key: header.key, body: decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap }));
  const readings = bodies.filter((x) => isReadingBody(x.body));
  const listedHere = readings.filter((x) => (x.body.v02 as ValueMap).listed === true && x.body.src === undefined);
  const own = bodies.filter((x) => !isReadingBody(x.body) && x.body.v02 !== undefined);
  expect(listedHere.length).toBeGreaterThan(0);
  expect(own.map((x) => (x.body.v02 as ValueMap).id).sort()).toEqual(listedHere.map((x) => (x.body.v02 as ValueMap).id).sort());
  for (const x of own) {
    const v02 = x.body.v02 as ValueMap;
    expect(x.key).toBe(`v02-${v02.id as string}`);
    expect(v02.by).toBeUndefined();
    expect(x.body.hosts).toBeUndefined();
  }
  expect(first.takenOver).toEqual({ signed: own.length, same: 0, failed: 0 });
  const unlisted = readings.find((x) => (x.body.v02 as ValueMap).listed === false);
  expect(own.some((x) => (x.body.v02 as ValueMap).id === (unlisted?.body.v02 as ValueMap | undefined)?.id)).toBe(false);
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
  expect(await linkOf(people["webvh-a"])).toEqual({ state: "linked", did: a, key: signerOf("webvh-a").pub });
  expect(await linkOf(people["webvh-b"])).toEqual({ state: "linked", did: b, key: signerOf("webvh-b").pub });
  expect(await linkOf(people["coordinator-a"])).toEqual({ state: "none" });
}, 30_000);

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

  const current = await device("current");
  const now = await oldIdentityOf("webvh-b");
  const found = await current.upgrade.find(cityDid(), now.id, await zuPubOf(now));
  expect(found).toMatchObject({ reached: true, linked: { did: linked.did, key: signerOf("webvh-b").pub } });
  expect(choose(now.id, await zuPubOf(now), found)).toEqual({ kind: "same", did: linked.did });
  const again = await continueAs(now, found.verified);
  expect(again).toMatchObject({ did: linked.did });
  expect(again.genesis).toBeUndefined();
  current.app.ctx.get("keys")?.load({ did: again.did, signer: secretKeySigner(again.secret) });
  expect(await current.upgrade.link(now, cityDid())).toBe(false);
  const carried = await current.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(carried.refused).toBeUndefined();
  expect(carried.written).toBeGreaterThan(0);
  expect(new Set(carried.plan.done.map((c) => c.type))).toContain("arc/item");

  const stale = await device("stale");
  const before = await oldIdentityOf("webvh-b-before-rotation");
  const theirs = await stale.upgrade.find(cityDid(), before.id, await zuPubOf(before));
  expect(choose(before.id, await zuPubOf(before), theirs)).toEqual({ kind: "taken", did: linked.did });

  const made = await continueAs(before);
  await submitOperation(directory, made.did, made.genesis as never);
  stale.app.ctx.get("keys")?.load({ did: made.did, signer: secretKeySigner(made.secret) });
  await expect(stale.upgrade.link(before, cityDid())).rejects.toMatchObject({ name: "RecordError", word: "deny" });
  expect(await stale.upgrade.carryOver(people["webvh-b"], cityDid(), lines())).toMatchObject({ written: 0, refused: "not-a-link" });
  expect(await stale.upgrade.linkStatus(people["webvh-b"])).toEqual({ state: "linked", did: linked.did, key: signerOf("webvh-b").pub });
  expect(host?.ctx.get("records")?.storage.existing(made.did)?.atPath(FROM_TYPE, people["webvh-b"]) ?? []).toEqual([]);
}, 60_000);

test("a device in a city its host does not run signs no link: it is told to open the page again", async () => {
  await report();
  const { app, upgrade: elsewhere } = await device("elsewhere");
  const old = await oldIdentityOf("resident-a");
  const made = await continueAs(old);
  await submitOperation(directory, made.did, made.genesis as never);
  app.ctx.get("keys")?.load({ did: made.did, signer: secretKeySigner(made.secret) });
  const nobody = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
  await expect(elsewhere.link(old, nobody)).rejects.toThrow(`its host runs ${cityDid()}`);
  expect(await elsewhere.ownLink(nobody, people["resident-a"])).toBe("none");
  expect(await elsewhere.link(old, cityDid())).toBe(true);

  const carried = await elsewhere.carryOver(people["resident-a"], cityDid(), lines());
  const index = carried.plan.done.find((c) => c.type === "site/index");
  expect(index?.body).toMatchObject({ kind: "garden", root: "home", v02: { id: PREPARED_REVISION } });
  const signed = await (app.ctx.get("store") as RecordClient).query({ by: made.did, type: "site/index" });
  expect(signed.map((r) => (r.body?.v02 as { id?: string } | undefined)?.id)).toEqual([PREPARED_REVISION]);
}, 60_000);

test("V0.2's prepared gardens: the shown one is in the report and the reading and given to its person; all are kept", async () => {
  const got = await report();
  expect(got.prepared).toEqual({ read: 1, carried: 1, ownFirst: [], kept: 2, refused: 0 });
  const kept = join(dir, "data", "upgrade", "prepared");
  expect(existsSync(join(kept, `${people["resident-a"]}.json`))).toBe(true);
  expect(existsSync(join(kept, `${people["curator-a"]}.json`))).toBe(true);
  const ask = async (id: string) => (await (await fetch(`${origin}/.well-known/pol-upgrade/prepared/${id}`)).json()) as { garden: unknown };
  expect((await ask(people["resident-a"])).garden).toMatchObject({ owner: people["resident-a"], revision: PREPARED_REVISION });
  expect((await ask(people["curator-a"])).garden).toBeNull();
  const city = host?.ctx.get("records")?.storage.existing(cityDid());
  const readings = (city?.select({ type: "site/index" }) ?? []).map((r) =>
    r.header.body === null ? undefined : decode(city?.getBody(r.header.body) ?? new Uint8Array([0xf6])),
  );
  expect(readings.some((b) => (b as { v02?: { id?: string; by?: string } } | undefined)?.v02?.id === PREPARED_REVISION)).toBe(true);
});

test("records edited or deleted in V0.3 stay edited or deleted across recarry and new devices, and the city removes its reading of a deleted record", async () => {
  await report();
  const linked = (await linkOf(people["webvh-b"])) as { did: string };
  const first = await device("v03-edits-1");
  const old = await oldIdentityOf("webvh-b");
  const found = await first.upgrade.find(cityDid(), old.id, await zuPubOf(old));
  const cont = await continueAs(old, found.verified);
  first.app.ctx.get("keys")?.load({ did: linked.did, signer: secretKeySigner(cont.secret) });

  const initial = await first.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  const item = initial.plan.done.find((c) => c.type === "arc/item");
  expect(item).toBeDefined();
  if (!item) return;

  const store1 = first.app.ctx.get("store") as RecordClient;
  await first.app.ctx.intercept("keys", { types: [item.type] }).use({
    name: "archive-edit-test",
    inject: ["store"],
    async apply(ctx: Context) {
      await ctx.store.write({
        type: item.type,
        key: item.key,
        to: cityDid(),
        body: { kind: "note", title: "Edited in V0.3", text: "Updated body" },
      });
    },
  });
  const afterEdit = await first.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(afterEdit.written).toBe(0);
  const edited = await store1.query({ by: linked.did, to: cityDid(), type: item.type, key: item.key });
  expect(edited.map((r) => r.body?.title)).toEqual(["Edited in V0.3"]);

  await first.app.ctx.intercept("keys", { types: [item.type] }).use({
    name: "archive-remove-test",
    inject: ["store"],
    async apply(ctx: Context) {
      await ctx.store.remove({ type: item.type, key: item.key, to: cityDid() });
    },
  });
  const afterRemove = await first.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(afterRemove.written).toBe(0);
  expect(await store1.query({ by: linked.did, to: cityDid(), type: item.type, key: item.key })).toEqual([]);

  const readingKey = asKey(people["webvh-b"], item.type, item.key);
  const hostStorage = host?.ctx.get("records")?.storage;
  await vi.waitFor(
    () => {
      const cityAt = hostStorage?.existing(cityDid())?.atPath(item.type, readingKey) ?? [];
      expect(cityAt.length).toBeGreaterThan(0);
      expect(resolvePath(cityAt, hostStorage?.lookup ?? (() => undefined)).refersTo).toBeNull();
    },
    { timeout: 15_000, interval: 50 },
  );

  const second = await device("v03-edits-2");
  second.app.ctx.get("keys")?.load({ did: linked.did, signer: secretKeySigner(cont.secret) });
  const recarriedOnSecond = await second.upgrade.carryOver(people["webvh-b"], cityDid(), lines());
  expect(recarriedOnSecond.written).toBe(0);
  const store2 = second.app.ctx.get("store") as RecordClient;
  expect(await store2.query({ by: linked.did, to: cityDid(), type: item.type, key: item.key })).toEqual([]);
}, 60_000);
