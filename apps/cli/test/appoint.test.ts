// A city's first coordinator (zumind 0141), end to end on a host booted from
// the dev profile. The operator lists a person in the city's config; when
// that person asks to join, the city admits them and makes them coordinator,
// also under manual admission, where nobody else could. The city signs for a
// person once: a role given up afterwards stays given up. pol-city says the
// city's name as the operator wrote it.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import {
  bodyCid,
  type Cid,
  type CityState,
  createGenesis,
  decode,
  encode,
  type Header,
  hasRole,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { profiles } from "../src/profiles.ts";

type Person = { did: string; signer: ReturnType<typeof secretKeySigner>; publish: () => Promise<void> };

let dir: string;
let host: App | undefined;
let ports: [number, number];
let origin: string;
let directory: string;
let city: string;
let n = 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** A person whose DID is known before the directory hears of it, so a config can name them. */
async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  return { did, signer, publish: () => submitOperation(directory, did, op) };
}

/** Starts the host on the same data and ports each time, with this much of the city's config. */
async function start(cities: Record<string, unknown>): Promise<void> {
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, ...cities } },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
}

async function setUp(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-appoint-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const state = (): CityState => host?.ctx.get("cities")?.state(city) as CityState;
const chain = () => host?.ctx.get("cities")?.chain(city).chain ?? [];

/** Signs a governance record after the chain's latest and hands it to the host over HTTP, as a device does. */
async function role(who: Person, body: ValueMap, acts: Cid[] = []): Promise<{ word: string; header: Header }> {
  const latest = chain().at(-1)?.cid;
  const header = await signRecord(
    {
      by: who.did,
      to: city,
      type: ROLE_TYPE,
      key: `k${n++}`,
      at: Date.now(),
      prev: [...(latest ? [latest] : []), ...acts],
      body: bodyCid(body),
    },
    who.signer,
  );
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  return { word: stat[recordCid(header).toString()] as string, header };
}

const join_ = (who: Person) => role(who, { who: who.did, kind: "resident", ok: true });
const cityAppointments = (who: Person): number =>
  chain().filter((r) => r.header.by === city && r.body?.who === who.did && r.body.kind === "coordinator" && r.body.ok).length;

test("under manual admission, the person the operator listed is admitted and made coordinator; anyone else waits for them", async () => {
  await setUp();
  const [ana, ben] = [await person(), await person()];
  await start({ admit: "manual", appoint: [ana.did] });
  await Promise.all([ana.publish(), ben.publish()]);

  expect((await join_(ana)).word).toBe("ok");
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  expect(state().residents.has(ana.did)).toBe(true);

  // Ben is not listed: his join waits until a coordinator admits it, and now there is one.
  const asked = await join_(ben);
  expect(asked.word).toBe("ok");
  await new Promise((r) => setTimeout(r, 150));
  expect(state().residents.has(ben.did)).toBe(false);
  expect((await role(ana, { who: ben.did, kind: "resident", ok: true }, [recordCid(asked.header)])).word).toBe("ok");
  expect(state().residents.has(ben.did)).toBe(true);
  expect(hasRole(state(), ben.did, "coordinator")).toBe(false);
});

test("the city appoints a person once: a coordinator who gives the role up is not made one again", async () => {
  await setUp();
  const [ana, ben] = [await person(), await person()];
  await start({ admit: "open", appoint: [ana.did] });
  await Promise.all([ana.publish(), ben.publish()]);

  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  expect((await role(ana, { who: ana.did, kind: "coordinator", ok: false })).word).toBe("ok");
  expect(hasRole(state(), ana.did, "coordinator")).toBe(false);

  // Another governance record arrives, and the city looks at its list again.
  await join_(ben);
  await vi.waitFor(() => expect(state().residents.has(ben.did)).toBe(true));
  await new Promise((r) => setTimeout(r, 150));
  expect(hasRole(state(), ana.did, "coordinator")).toBe(false);
  expect(cityAppointments(ana)).toBe(1);
});

test("someone already living in the city is made coordinator when the host starts with them listed", async () => {
  await setUp();
  const ana = await person();
  await start({ admit: "open" });
  await ana.publish();
  await join_(ana);
  await vi.waitFor(() => expect(state().residents.has(ana.did)).toBe(true));
  expect(hasRole(state(), ana.did, "coordinator")).toBe(false);

  await host?.dispose();
  await start({ admit: "open", appoint: [ana.did] });
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true), { timeout: 5000 });
  expect(cityAppointments(ana)).toBe(1);
});

test("pol-city says which city the host runs and what its operator calls it", async () => {
  await setUp();
  await start({ name: "polis" });
  const res = await fetch(`${origin}/.well-known/pol-city`);
  expect(res.headers.get("content-type")).toBe("application/json");
  expect(await res.json()).toEqual({ did: city, name: "polis" });
});
