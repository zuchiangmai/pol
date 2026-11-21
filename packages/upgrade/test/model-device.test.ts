// The upgrade's steps on real services (model.ts through `ctx.upgrade.model`),
// local first (zumind 0143): a person on V0.2's roster begins with the city's
// host not running, and nothing is made; the host comes up and the steps go on
// by themselves: the did:zu, the two-way link, their old short name, their
// application to enter the city (signed on the device, admitted by the city
// from the roster), their records. Running it again changes nothing. A second
// device with only their old recovery key continues as the same did:zu; one
// with another key is told the old identity is taken, and makes nothing. A
// curator's role is given back; a short name someone else took first, and no
// short name at all, wait for a name the person gives. Made-up people only.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { App } from "@pol/boot";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  createGenesis,
  decode,
  encode,
  hasRole,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
} from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { TABLE_TYPE } from "../src/device.ts";
import { type Snapshot, stepOf, type UpgradeModel } from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";
import { parseOldKey } from "../src/oldKey.ts";
import { FROM_TYPE, LINK_TYPE } from "../src/records.ts";
import { type OldCity, type OldPerson, oldCity, writeKeep } from "./city.ts";
import { keyStringOf } from "./key-text.ts";
import { type Phone, type Rig, rig } from "./steps-rig.ts";

let dir: string;
let old: OldCity;
let r: Rig;
let host: App;
/** Who took the curator's short name in V0.3 before the city kept it for them. */
let squatter: string;

const wait = { timeout: 30_000, interval: 100 };
const cities = (): CitiesService => host.ctx.get("cities") as CitiesService;
const states = (model: UpgradeModel): string[] => model.getSnapshot().steps.map((s) => `${s.id} ${s.state}`);
/** An identity of V0.2's keyring of version 1: the key whose seed is the recovery secret. */
const keyring = (p: OldPerson, name?: string): OldEntry => ({
  id: p.id,
  privateKey: { type: "seed", seed: p.seed },
  ...(name === undefined ? {} : { name }),
});
/** The types of the records the host keeps of a person, sorted. */
const typesOf = (did: string): string[] =>
  (host.ctx.get("records")?.storage.existing(did)?.select({}) ?? []).map((x) => x.header.type).sort();
const holderOf = async (name: string): Promise<string | undefined> => {
  const res = await fetch(`${r.origin}/.well-known/pol-garden/name/${name}`);
  return res.ok ? (await res.text()).trim() : undefined;
};

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-steps-"));
  old = await oldCity();
  writeKeep(join(dir, "KEEP"), old);
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  r = await rig(dir, old.city);
  // Before the city's host has read V0.2 (the upgrade's row is off), someone takes the name the curator had there.
  const first = await r.host(false);
  const signer = secretKeySigner(randomSecretKey());
  const made = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(r.directory, made.did, made.op);
  squatter = made.did;
  const header = await signRecord(
    { by: squatter, to: r.city, type: "garden/name", key: "curator", at: Date.now(), body: bodyCid({}) },
    signer,
  );
  const res = await fetch(`${r.origin}/.well-known/zu-recs`, {
    method: "POST",
    body: encode({ recs: [header], blocks: { [bodyCid({}).toString()]: {} } }).slice(),
  });
  expect(Object.values((decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> }).stat)).toEqual(["ok"]);
  await first.dispose();
}, 60_000);

afterAll(async () => {
  await r?.end();
  rmSync(dir, { recursive: true, force: true });
});

let phone: Phone;
let firstDid: string;

test("begun with no way to the city, nothing is made; the host comes up and every step is done by itself", async () => {
  const { resident } = old.people;
  phone = await r.phone("phone", [keyring(resident, "住户")]);
  // What the city knows cannot be asked now.
  expect(await phone.model.preview(resident.id)).toBeUndefined();
  await phone.model.begin(keyring(resident, "住户"));
  expect(phone.model.getSnapshot().outcome).toBe("wait");
  expect(states(phone.model)).toEqual(["identity offline", "name waiting", "standing waiting", "records waiting"]);
  expect(phone.did()).toBeUndefined();
  expect(phone.submitted).toEqual([]);
  // The table is on the device already, under the upgrade row's own grant.
  expect(phone.ownData()).toEqual([`${TABLE_TYPE} ${r.city}`]);

  // The city's host comes up, the upgrade on. No one presses anything.
  host = await r.host(true);
  await vi.waitFor(() => expect(states(phone.model)).toEqual(["identity done", "name done", "standing done", "records done"]), wait);
  const done = phone.model.getSnapshot();
  firstDid = phone.did() as string;
  expect(done.old).toEqual({ id: resident.id, name: "住户" });
  expect(done.outcome).toBe("new");
  // A new did:zu, its genesis given to the directory once, its new recovery key on the device to be saved.
  expect(stepOf(done, "identity")?.detail).toEqual({ did: firstDid, made: true, link: "linked" });
  expect(phone.submitted).toEqual([firstDid]);
  expect(phone.kept).toHaveLength(1);
  expect(phone.kept[0]?.rotation?.curve).toBe("p256");
  // The city says who continues the old identity, and the old short name is theirs again, with the V0.2 claim it comes from.
  expect(host.ctx.get("records")?.storage.existing(r.city)?.atPath(LINK_TYPE, resident.id)).toHaveLength(1);
  expect(stepOf(done, "name")?.detail).toEqual({ name: "resident", old: "resident" });
  expect(await holderOf("resident")).toBe(firstDid);
  const [name] = await phone.store.query({ by: firstDid, type: "garden/name", key: "resident" });
  expect(name?.body).toEqual({ v02: { id: old.ids["handle-resident"], at: expect.any(Number) } });
  // The join was signed on the device, by the person; the city admitted them from V0.2's roster.
  expect(stepOf(done, "standing")?.detail).toMatchObject({ member: true, expected: [], resident: true, roles: [], given: [] });
  expect(cities().state(r.city).residents.has(firstDid)).toBe(true);
  const joins = cities()
    .chain(r.city)
    .chain.filter((x) => x.header.by === firstDid);
  expect(joins.map((x) => x.body)).toEqual([{ who: firstDid, kind: "resident", ok: true }]);
  // Their link, their uploaded site and their link-only event are signed again; their sign-up waits for the event's host.
  expect(stepOf(done, "records")?.detail).toMatchObject({ written: 3, total: 4, waiting: 1 });
  await vi.waitFor(
    () => expect(typesOf(firstDid)).toEqual([ROLE_TYPE, FROM_TYPE, "arc/item", "ev/event", "garden/name", "site/index"].sort()),
    wait,
  );
}, 90_000);

/**
 * A snapshot without what looking again changes: how many records the last pass signed, how many the city had not
 * kept yet when it was looked at, and when those last moved.
 */
function settled(s: Snapshot): unknown {
  return {
    old: s.old,
    outcome: s.outcome,
    steps: s.steps.map((x) => {
      if (x.id !== "records") return x;
      const { sending: _left, ...detail } = x.detail;
      return { ...x, at: 0, detail: { ...detail, last: 0 } };
    }),
  };
}

test("running it again changes nothing: on the device, on the host, in the table", async () => {
  const before = settled(phone.model.getSnapshot());
  const held = host.ctx.get("records")?.storage.existing(firstDid)?.select({}).length;
  const chain = cities().chain(r.city).chain.length;
  await phone.model.resume();
  await phone.model.begin(keyring(old.people.resident, "住户"));
  await phone.model.resume();
  expect(settled(phone.model.getSnapshot())).toEqual(before);
  expect(stepOf(phone.model.getSnapshot(), "records")?.detail.last).toBe(0);
  expect(phone.submitted).toHaveLength(1);
  expect(phone.kept).toHaveLength(1);
  expect(host.ctx.get("records")?.storage.existing(firstDid)?.select({}).length).toBe(held);
  expect(cities().chain(r.city).chain.length).toBe(chain);
  expect(phone.ownData()).toEqual([`${TABLE_TYPE} ${r.city}`]);
}, 60_000);

test("what the city knows of an old identity, asked by a visitor's device", async () => {
  const visitor = await r.phone("looker");
  const { resident, curator, founder } = old.people;
  expect(await visitor.model.preview(resident.id)).toEqual({
    id: resident.id,
    member: true,
    roles: [],
    records: expect.any(Number),
    waiting: 1,
    office: 0,
    handle: { name: "resident", id: old.ids["handle-resident"], at: expect.any(Number) },
    link: { state: "linked", did: firstDid, key: expect.any(String) },
  });
  expect(await visitor.model.preview(curator.id)).toMatchObject({
    name: "策展人",
    member: true,
    roles: ["curator"],
    handle: { name: "curator" },
    link: { state: "none" },
  });
  expect(await visitor.model.preview(founder.id)).toMatchObject({ member: true, roles: ["coordinator"], link: { state: "none" } });
  expect(await visitor.model.preview(founder.id)).not.toHaveProperty("handle");
  // A visitor's device has nothing to go on with.
  await visitor.model.resume();
  expect(visitor.model.getSnapshot().steps).toEqual([]);
  expect(visitor.ownData()).toEqual([]);
}, 60_000);

test("a second device with only the old recovery key continues as the same did:zu, as the keyring did", async () => {
  const laptop = await r.phone("laptop");
  const parsed = parseOldKey(keyStringOf(old.people.resident.seed));
  if (!("old" in parsed)) throw new Error(parsed.reason);
  expect(parsed.old.id).toBe(old.people.resident.id);
  const held = host.ctx.get("records")?.storage.existing(firstDid)?.select({}).length;
  await laptop.model.begin(parsed.old);
  const s = laptop.model.getSnapshot();
  // The same person: no second did:zu, no genesis, no new recovery key on this device.
  expect(s.outcome).toBe("same");
  expect(laptop.did()).toBe(firstDid);
  expect(laptop.submitted).toEqual([]);
  expect(laptop.kept).toEqual([{ did: firstDid, secret: phone.kept[0]?.secret }]);
  expect(stepOf(s, "identity")?.detail).toEqual({ did: firstDid, made: false, link: "linked" });
  // Everything else stands as the first device left it: nothing is signed a second time.
  expect(states(laptop.model)).toEqual(["identity done", "name done", "standing done", "records done"]);
  expect(stepOf(s, "name")?.detail).toMatchObject({ name: "resident" });
  expect(stepOf(s, "records")?.detail).toMatchObject({ written: 3, total: 4, waiting: 1, last: 0 });
  expect(host.ctx.get("records")?.storage.existing(firstDid)?.select({}).length).toBe(held);
  // The typed key is nowhere on the device.
  expect(laptop.ownData()).toEqual([`${TABLE_TYPE} ${r.city}`]);
}, 60_000);

test("a device whose key did not sign the link is told the old identity is taken: no did:zu, no keys, nothing signed", async () => {
  const tablet = await r.phone("tablet");
  // V0.2's keyring of version 2 holds a signing key; this one is not the key the person's did:zu signs with.
  const other: OldEntry = { id: old.people.resident.id, v: 2, sign: { privateKey: { type: "seed", seed: randomSecretKey() } } };
  await tablet.model.begin(other);
  const s = tablet.model.getSnapshot();
  expect(s.outcome).toBe("taken");
  expect(stepOf(s, "identity")).toMatchObject({ state: "failed", detail: { did: firstDid, why: "other-key" } });
  expect(states(tablet.model)).toEqual(["identity failed", "name waiting", "standing waiting", "records waiting"]);
  expect(tablet.did()).toBeUndefined();
  expect(tablet.submitted).toEqual([]);
  expect(tablet.kept).toEqual([]);
}, 60_000);

test("a curator: the role is given back by itself; the short name someone took first waits for a name they give", async () => {
  const { curator } = old.people;
  const desk = await r.phone("desk", [keyring(curator)]);
  await desk.model.begin(keyring(curator));
  await vi.waitFor(() => expect(states(desk.model)).toEqual(["identity done", "name waiting", "standing done", "records done"]), wait);
  const did = desk.did() as string;
  const s = desk.model.getSnapshot();
  // No name came with the keyring: the one V0.2 knew them by is the city's word.
  expect(s.old).toEqual({ id: curator.id, name: "策展人" });
  // Admitted from the roster and a curator again, with no visit to 护照.
  expect(stepOf(s, "standing")?.detail).toMatchObject({
    member: true,
    expected: ["curator"],
    resident: true,
    roles: ["curator"],
    given: ["curator"],
  });
  expect(hasRole(cities().state(r.city), did, "curator")).toBe(true);
  // Their old short name went to someone else in V0.3 first: it stays that person's, and nothing was asked of the city for it.
  expect(stepOf(s, "name")?.detail).toEqual({ old: "curator", why: "taken" });
  expect(await holderOf("curator")).toBe(squatter);
  // A name someone holds is refused with a sentence; a free one is theirs.
  await expect(desk.model.setName("resident")).rejects.toThrow("这个句柄已被使用，请换一个。");
  expect(stepOf(desk.model.getSnapshot(), "name")).toMatchObject({ state: "waiting", detail: { why: "taken", tried: "resident" } });
  await desk.model.setName("curator-2");
  expect(stepOf(desk.model.getSnapshot(), "name")).toMatchObject({ state: "done", detail: { name: "curator-2" } });
  expect(await holderOf("curator-2")).toBe(did);
  expect(await holderOf("resident")).toBe(firstDid);
}, 90_000);

test("a coordinator with no short name, and a visitor V0.2's roster does not list", async () => {
  const { founder, visitor } = old.people;
  const a = await r.phone("founder", [keyring(founder)]);
  await a.model.begin(keyring(founder));
  await vi.waitFor(() => expect(states(a.model)).toEqual(["identity done", "name waiting", "standing done", "records done"]), wait);
  // They gave their short name back in V0.2: the step waits for one.
  expect(stepOf(a.model.getSnapshot(), "name")?.detail).toEqual({ why: "none" });
  expect(stepOf(a.model.getSnapshot(), "standing")?.detail).toMatchObject({
    resident: true,
    roles: ["coordinator"],
    given: ["coordinator"],
  });
  expect(hasRole(cities().state(r.city), a.did() as string, "coordinator")).toBe(true);

  const b = await r.phone("visitor", [keyring(visitor)]);
  await b.model.begin(keyring(visitor));
  await vi.waitFor(() => expect(stepOf(b.model.getSnapshot(), "identity")?.detail.link).toBe("linked"), wait);
  await vi.waitFor(() => expect(stepOf(b.model.getSnapshot(), "standing")?.state).toBe("done"), wait);
  // Linked, and not entered: someone the roster does not list asks in 护照 like anyone.
  expect(stepOf(b.model.getSnapshot(), "standing")?.detail).toMatchObject({ member: false, resident: false });
  expect(
    cities()
      .state(r.city)
      .residents.has(b.did() as string),
  ).toBe(false);
  expect(
    cities()
      .chain(r.city)
      .chain.some((x) => x.header.by === b.did()),
  ).toBe(false);
}, 90_000);

test("the steps end with their row: once the device's tree is disposed nothing runs and no one is told", async () => {
  const before = phone.model.getSnapshot();
  let heard = 0;
  phone.model.subscribe(() => heard++);
  await phone.app.dispose();
  phone.model.wake("link");
  phone.model.wake("city");
  await phone.model.resume();
  await phone.model.begin(keyring(old.people.resident, "住户"));
  expect(heard).toBe(0);
  expect(phone.model.getSnapshot()).toBe(before);
  expect(phone.submitted).toHaveLength(1);
}, 60_000);
