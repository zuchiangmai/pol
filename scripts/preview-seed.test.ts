// The preview's test data (scripts/preview-seed.ts), end to end against a host booted from the dev profile, as
// apps/cli/test/appoint.test.ts boots one: one run gives the city its test people, offices and events; a second
// signs nothing; a city made anew is filled again, also after a tester signed in with a recovery key.

import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calendarFromHeld } from "@pol/app-kit/kinds";
import { type App, boot } from "@pol/boot";
import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import {
  type AuditEntry,
  base64urlDecode,
  bodyCid,
  type CityState,
  decode,
  encode,
  fromHex,
  type Header,
  hasRole,
  type PlcOperation,
  publicKeyOf,
  ROLE_TYPE,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  toMultikey,
  updateOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { profiles } from "../apps/cli/src/profiles.ts";
import { CITY_NAME, credentials, EVENTS, type Identities, makeIdentities, PEOPLE, seed } from "./preview-seed.ts";

let dir: string;
let host: App | undefined;
let ports: [number, number];
let origin: string;
let directory: string;
let city: string;
let identities: Identities;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** Starts the host with its city's data in `data`: another folder is another city, in the same directory. */
async function start(data: string, cities: Record<string, unknown>): Promise<void> {
  mkdirSync(join(dir, data), { recursive: true });
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, data), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, data) } },
        { op: "config", id: "cities", config: { keyFile: join(dir, data, "city.json"), create: true, endpoint: origin, ...cities } },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-preview-seed-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
  identities = await makeIdentities();
});

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const state = (): CityState => host?.ctx.get("cities")?.state(city) as CityState;
const run = () => seed({ origin, directory, identities });

async function held(params: string): Promise<HeldRecord[]> {
  const res = await fetch(`${origin}/.well-known/zu-recs?${params}`);
  const { recs, blocks = {} } = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
  return recs.map((header) => ({
    cid: recordCid(header),
    header,
    body: header.body === null ? undefined : blocks[header.body.toString()],
  }));
}

/** The city as an app is told of it, from the host's own reading of the chain. */
function view(): CityView {
  const holders = (role: "coordinator" | "curator" | "inviter"): string[] =>
    [...state().residents].filter((did) => hasRole(state(), did, role));
  return {
    did: city,
    label: "",
    me: undefined,
    resident: false,
    roles: [],
    residents: [...state().residents],
    holders: { coordinator: holders("coordinator"), curator: holders("curator"), inviter: holders("inviter") },
    loaded: true,
  };
}

const nameHolder = async (name: string): Promise<string> =>
  (await (await fetch(`${origin}/.well-known/pol-garden/name/${name}`)).text()).trim();

test("one run gives the city its test people, their offices and the events; a second run signs nothing", async () => {
  // As the preview's city was before: named otherwise, open to every join.
  await start("a", { admit: "open", name: "zutest", appoint: [identities.coordinator.did] });
  // Someone whose clock runs ahead of the host's joined a moment ago: the city, then this script, sign after their record.
  const stranger = (await makeIdentities()).visitor;
  await submitOperation(directory, stranger.did, stranger.op);
  const joining = { who: stranger.did, kind: "resident", ok: true };
  const ahead = await signRecord(
    { by: stranger.did, to: city, type: ROLE_TYPE, key: "join", at: Date.now() + 3000, prev: [], body: bodyCid(joining) },
    secretKeySigner(fromHex(stranger.secret)),
  );
  await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [ahead], blocks: { [bodyCid(joining).toString()]: joining } }).slice(),
  });
  const first = await run();
  expect(first).toMatchObject({ city, operations: PEOPLE.length });
  expect(first.signed).toBeGreaterThan(0);

  const { coordinator, curator, host: organiser, attendee, applicant, visitor } = identities;
  expect([...state().residents].sort()).toEqual([stranger.did, coordinator.did, curator.did, organiser.did, attendee.did].sort());
  expect(hasRole(state(), coordinator.did, "coordinator")).toBe(true);
  expect(hasRole(state(), curator.did, "curator")).toBe(true);
  // The applicant asked and waits; the visitor never asked.
  const asked = (await held(`to=${city}&type=city/role&all`)).filter((r) => r.header.by === r.body?.who).map((r) => r.header.by);
  expect(asked).toContain(applicant.did);
  expect(asked).not.toContain(visitor.did);

  expect(await (await fetch(`${origin}/.well-known/pol-city`)).json()).toEqual({ did: city, name: CITY_NAME, listed: true });
  expect(host?.ctx.get("cities")?.card()).toMatchObject({ name: CITY_NAME, admit: "manual" });
  for (const { id, handle, name } of PEOPLE) {
    expect(await nameHolder(handle)).toBe(identities[id].did);
    expect((await held(`by=${identities[id].did}&type=site/card&key=card`))[0]?.body).toMatchObject({ name });
  }

  const events = calendarFromHeld(await held(`to=${city}&type=ev/*&all`), view());
  expect(events.map((e) => [e.body.title, e.standing, e.joined])).toEqual([
    [EVENTS[0].title, "on", [attendee.did]],
    [EVENTS[1].title, "pending", []],
    [EVENTS[2].title, "declined", []],
    [EVENTS[3].title, "on", [attendee.did, curator.did]],
  ]);
  expect(events[3]?.body).toMatchObject({ approve: true });
  // The host let the attendee in; the curator's sign-up waits for the host.
  const decisions = (await held(`by=${organiser.did}&type=ev/ok`)).map((r) => [r.body?.who, r.body?.ok]);
  expect(decisions).toEqual([[attendee.did, true]]);

  const doc = credentials(identities, origin);
  for (const { id, handle } of PEOPLE) {
    expect(doc).toContain(handle);
    expect(doc).toContain(identities[id].recovery);
  }

  expect(await run()).toEqual({ city, signed: 0, operations: 0 });
}, 30_000);

test("a city made anew is filled again, also after a tester signed in with the recovery key", async () => {
  await start("a", { admit: "manual", appoint: [identities.coordinator.did] });
  await run();
  const before = city;

  // A tester signs in as the coordinator: a new signing key takes the place of every other (ui-identity recovery.ts).
  const { did, recovery } = identities.coordinator;
  const log = (await (await fetch(`${directory}/${did}/log/audit`)).json()) as AuditEntry[];
  const testers = toMultikey(publicKeyOf(randomSecretKey()));
  const rotation = rotationKey("p256", base64urlDecode(recovery.slice("p256:".length)));
  await submitOperation(directory, did, await updateOperation(log[0]?.operation as PlcOperation, { zuKeys: [testers] }, rotation));

  await host?.dispose();
  await start("b", { admit: "manual", appoint: [did] });
  expect(city).not.toBe(before);
  const again = await run();
  // The identities are in the directory already; only the coordinator's signing key is put back.
  expect(again).toMatchObject({ city, operations: 1 });
  expect(hasRole(state(), did, "coordinator")).toBe(true);
  expect(hasRole(state(), identities.curator.did, "curator")).toBe(true);
  // The tester's key still signs: theirs is kept beside this script's.
  const document = JSON.stringify(await (await fetch(`${directory}/${did}`)).json());
  expect(document).toContain(testers);
  expect(await run()).toEqual({ city, signed: 0, operations: 0 });
}, 30_000);

test("a city whose config does not list the coordinator: the run stops and says where to list them", async () => {
  await start("a", { admit: "manual" });
  await expect(seed({ origin, directory, identities, waitMs: 500 })).rejects.toThrow(/"appoint".*layer\.json/);
});
