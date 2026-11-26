// A city's first coordinator (zumind 0141), end to end on a host booted from
// the dev profile. The operator lists a person in the city's config; when
// that person asks to join, the city admits them and makes them coordinator,
// also under manual admission, where nobody else could. The city signs for a
// person once: a role given up afterwards stays given up. The operator's
// name for a city that has none is signed by the city too, a record in the
// city's log that a device reads and checks; after that, a coordinator
// renames the city in 大使馆 (pol/card) and the city signs its card again,
// or takes the city off the public list (zumind 0153), or closes it (zumind
// 0184): then its host keeps nothing new written to it but the city's own, a
// coordinator's word for its card, and what it holds already.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient, readCityName } from "@pol/device";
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
async function role(who: Person, body: ValueMap, acts: Cid[] = [], at = Date.now()): Promise<{ word: string; header: Header }> {
  const latest = chain().at(-1)?.cid;
  const header = await signRecord(
    {
      by: who.did,
      to: city,
      type: ROLE_TYPE,
      key: `k${n++}`,
      at,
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

const join_ = (who: Person, at?: number) => role(who, { who: who.did, kind: "resident", ok: true }, [], at);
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

test("a join signed by a clock ahead of the host's: the city's admission and appointment come after it", async () => {
  await setUp();
  const ana = await person();
  await start({ admit: "manual", appoint: [ana.did] });
  await ana.publish();

  const asked = await join_(ana, Date.now() + 5000);
  expect(asked.word).toBe("ok");
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  expect(chain().map((r) => Number(r.header.at))).toEqual([0, 1, 2].map((later) => Number(asked.header.at) + later));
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

/** The city's name records as the host holds them, oldest first: every naming, each signed by the city. */
async function namings(): Promise<{ by: string; name: unknown; at: number; body: ValueMap | undefined }[]> {
  const res = await fetch(`${origin}/.well-known/zu-recs?by=${encodeURIComponent(city)}&type=pol/city&all`);
  const { recs, blocks = {} } = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
  return recs
    .map((h) => {
      const body = h.body === null ? undefined : blocks[h.body.toString()];
      return { by: h.by, name: body?.name, at: Number(h.at), body };
    })
    .sort((a, b) => a.at - b.at);
}

/** The name as a device reads it: a device booted from its profile, which checks the city's signature itself. */
async function nameOnDevice(): Promise<string | undefined> {
  const device = await boot(
    profiles.device,
    [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "disabled", id: "host", disabled: true },
          { op: "config", id: "link", config: { origin } },
          { op: "config", id: "store", config: { directory, dev: true, keep: "memory" } },
        ],
      },
    ],
    { modules: deviceModules },
  );
  try {
    return await readCityName(device.ctx.get("store") as RecordClient, city);
  } finally {
    await device.dispose();
  }
}

const polCity = async (): Promise<unknown> => (await fetch(`${origin}/.well-known/pol-city`)).json();

test("the operator's name for the city is signed by the city: a record a device reads and checks, and pol-city says the same", async () => {
  await setUp();
  await start({ name: "polis" });
  await vi.waitFor(async () => expect(await polCity()).toEqual({ did: city, name: "polis", listed: true }));
  expect(await namings()).toMatchObject([{ by: city, name: "polis" }]);
  expect(await nameOnDevice()).toBe("polis");
});

test("a named city keeps its name when the config says another: the config only names a city that has none", async () => {
  await setUp();
  await start({ name: "polis" });
  await vi.waitFor(async () => expect(await nameOnDevice()).toBe("polis"));
  await host?.dispose();

  await start({ name: "zutest" });
  await host?.ctx.get("cities")?.settled();
  expect((await namings()).map((r) => [r.by, r.name])).toEqual([[city, "polis"]]);
  expect(await polCity()).toEqual({ did: city, name: "polis", listed: true });
});

/** Signs a pol/card to the city (a word for its card) and hands it to the host, as 大使馆 does. */
async function card(who: Person, body: ValueMap, at = Date.now()): Promise<string> {
  const header = await signRecord({ by: who.did, to: city, type: "pol/card", key: `c${n++}`, at, body: bodyCid(body) }, who.signer);
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  return stat[recordCid(header).toString()] as string;
}

const cardNow = () => host?.ctx.get("cities")?.card();
const LOGO = "data:image/webp;base64,UklGRhYAAABXRUJQVlA4";

test("a coordinator changes the city's card in 大使馆: the city signs it again, and pol-city and a device say the new name", async () => {
  await setUp();
  const [ana, ben] = [await person(), await person()];
  await start({ admit: "open", name: "polis", appoint: [ana.did] });
  await Promise.all([ana.publish(), ben.publish()]);
  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  // Once the city has signed for Ana: a join written meanwhile would not follow the chain's latest record.
  await host?.ctx.get("cities")?.settled();
  expect((await join_(ben)).word).toBe("ok");
  await vi.waitFor(() => expect(state().residents.has(ben.did)).toBe(true));

  // A resident who holds no coordinator's office has no word on the card: the host does not keep it.
  expect(await card(ben, { name: "Ben's city" })).toBe("deny");

  expect(await card(ana, { name: " Zuzalu ChiangMai " })).toBe("ok");
  await vi.waitFor(async () => expect(await polCity()).toEqual({ did: city, name: "Zuzalu ChiangMai", listed: true }));
  expect(await nameOnDevice()).toBe("Zuzalu ChiangMai");
  // One field at a time: the name stays when the description and the logo come.
  expect(await card(ana, { about: "A city of builders", logo: LOGO })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()).toMatchObject({ name: "Zuzalu ChiangMai", about: "A city of builders", logo: LOGO }));
  // pol-city says the description too, never the logo.
  expect(await polCity()).toEqual({ did: city, name: "Zuzalu ChiangMai", about: "A city of builders", listed: true });
  // An empty field removes it.
  expect(await card(ana, { logo: "" })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()?.logo).toBeUndefined());
  expect(cardNow()).toMatchObject({ name: "Zuzalu ChiangMai", about: "A city of builders" });
  // A tagline (zumind 0180): pol-city says it while the card has one; an empty one removes it.
  expect(await card(ana, { tagline: " A lasting hub " })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()?.tagline).toBe("A lasting hub"));
  expect(await polCity()).toEqual({
    did: city,
    name: "Zuzalu ChiangMai",
    tagline: "A lasting hub",
    about: "A city of builders",
    listed: true,
  });
  expect(await card(ana, { tagline: "" })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()?.tagline).toBeUndefined());
  expect(await polCity()).toEqual({ did: city, name: "Zuzalu ChiangMai", about: "A city of builders", listed: true });
  // Every card stays in the city's log.
  expect((await namings()).map((r) => r.name)).toEqual([
    "polis",
    "Zuzalu ChiangMai",
    "Zuzalu ChiangMai",
    "Zuzalu ChiangMai",
    "Zuzalu ChiangMai",
    "Zuzalu ChiangMai",
  ]);
});

test("a card written before the one the city last took changes nothing, and one that asks for nothing a card takes is not taken", async () => {
  await setUp();
  const ana = await person();
  await start({ admit: "open", name: "polis", appoint: [ana.did] });
  await ana.publish();
  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));

  const t = Date.now();
  expect(await card(ana, { name: "Second" }, t)).toBe("ok");
  await vi.waitFor(() => expect(cardNow()?.name).toBe("Second"));
  // Written offline a moment earlier, delivered later.
  expect(await card(ana, { name: "First" }, t - 1000)).toBe("ok");
  for (const bad of [{ name: "" }, { name: "x".repeat(41) }, { logo: "https://example.com/logo.png" }, { other: "x" }])
    expect(await card(ana, bad)).toBe("ok");
  await host?.ctx.get("cities")?.settled();
  await new Promise((r) => setTimeout(r, 50));
  await host?.ctx.get("cities")?.settled();
  expect(cardNow()?.name).toBe("Second");
  expect(await polCity()).toEqual({ did: city, name: "Second", listed: true });
});

test("starting again with the same name signs nothing; with no name in the config, the signed name stands", async () => {
  await setUp();
  await start({ name: "polis" });
  await vi.waitFor(async () => expect(await nameOnDevice()).toBe("polis"));
  await host?.dispose();

  await start({ name: "polis" });
  await host?.ctx.get("cities")?.settled();
  expect(await namings()).toHaveLength(1);
  await host?.dispose();

  // The name is in the records now, not in the config: a host that is told nothing still knows it.
  await start({});
  expect(await polCity()).toEqual({ did: city, name: "polis", listed: true });
  expect(await namings()).toHaveLength(1);
});

test("a city no one named has no name record, and pol-city says so", async () => {
  await setUp();
  await start({});
  expect(await polCity()).toEqual({ did: city, name: "", listed: true });
  expect(await namings()).toEqual([]);
  expect(await nameOnDevice()).toBeUndefined();
});

test("the card says how joins are admitted: the config's at first, then a coordinator opens it and the joins that wait are admitted", async () => {
  await setUp();
  const [ana, ben, cy] = [await person(), await person(), await person()];
  await start({ admit: "manual", name: "polis", appoint: [ana.did] });
  await Promise.all([ana.publish(), ben.publish(), cy.publish()]);
  await vi.waitFor(() => expect(cardNow()).toMatchObject({ name: "polis", admit: "manual" }));
  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  await host?.ctx.get("cities")?.settled();
  expect((await join_(ben)).word).toBe("ok");
  await new Promise((r) => setTimeout(r, 100));
  expect(state().residents.has(ben.did)).toBe(false);

  // Ana opens the city: Ben, who waited, is let in, and so is the next one at once.
  expect(await card(ana, { admit: "open" })).toBe("ok");
  await vi.waitFor(() => expect(state().residents.has(ben.did)).toBe(true));
  expect(cardNow()).toMatchObject({ name: "polis", admit: "open" });
  await host?.ctx.get("cities")?.settled();
  expect((await join_(cy)).word).toBe("ok");
  await vi.waitFor(() => expect(state().residents.has(cy.did)).toBe(true));
  expect(await card(ana, { admit: "sometimes" })).toBe("ok");
  await host?.ctx.get("cities")?.settled();
  expect(cardNow()?.admit).toBe("open");

  // The card's word stands over the config's when the host starts again.
  await host?.dispose();
  await start({ admit: "manual", name: "polis" });
  await host?.ctx.get("cities")?.settled();
  expect(cardNow()?.admit).toBe("open");
});

test("a coordinator takes the city off the public list and puts it back: the card says listed: false, then nothing, and pol-city says so", async () => {
  await setUp();
  const ana = await person();
  await start({ admit: "open", name: "polis", appoint: [ana.did] });
  await ana.publish();
  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  // Listed by default, as V0.2's cities were.
  expect(await polCity()).toEqual({ did: city, name: "polis", listed: true });

  expect(await card(ana, { listed: false })).toBe("ok");
  await vi.waitFor(async () => expect(await polCity()).toEqual({ did: city, name: "polis", listed: false }));
  expect(cardNow()).toMatchObject({ name: "polis", listed: false });
  expect((await namings()).at(-1)?.body).toMatchObject({ name: "polis", listed: false });
  // A change of another field leaves it off the list.
  expect(await card(ana, { about: "A city of builders" })).toBe("ok");
  await vi.waitFor(async () => expect(await polCity()).toEqual({ did: city, name: "polis", about: "A city of builders", listed: false }));

  // Back on the list: the field is dropped, not signed as true.
  expect(await card(ana, { listed: true })).toBe("ok");
  await vi.waitFor(async () => expect(await polCity()).toEqual({ did: city, name: "polis", about: "A city of builders", listed: true }));
  expect(cardNow()?.listed).toBeUndefined();
  expect((await namings()).at(-1)?.body).not.toHaveProperty("listed");

  // A listed that is not a boolean: the whole word is refused, the name it came with too.
  for (const bad of [{ listed: "no" }, { listed: 0 }, { name: "Elsewhere", listed: null }]) expect(await card(ana, bad)).toBe("ok");
  await host?.ctx.get("cities")?.settled();
  await new Promise((r) => setTimeout(r, 50));
  await host?.ctx.get("cities")?.settled();
  expect(await polCity()).toEqual({ did: city, name: "polis", about: "A city of builders", listed: true });
});

/** Signs a record of any type to the city and hands it to the host, as a device does: the host's word for it. */
async function send(who: Person, type: string, body: ValueMap, key = `r${n++}`): Promise<{ word: string; again: () => Promise<string> }> {
  const header = await signRecord({ by: who.did, to: city, type, key, at: Date.now(), body: bodyCid(body) }, who.signer);
  const post = async (): Promise<string> => {
    const res = await fetch(`${origin}/.well-known/zu-recs`, {
      method: "POST",
      headers: { "content-type": "application/cbor" },
      body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
    });
    const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
    return stat[recordCid(header).toString()] as string;
  };
  return { word: await post(), again: post };
}

test("a closed city's host keeps nothing new written to it but the city's own, a coordinator's card word, and what it holds", async () => {
  await setUp();
  const [ana, ben] = [await person(), await person()];
  await start({ admit: "open", name: "polis", appoint: [ana.did] });
  await Promise.all([ana.publish(), ben.publish()]);
  await join_(ana);
  await vi.waitFor(() => expect(hasRole(state(), ana.did, "coordinator")).toBe(true));
  await host?.ctx.get("cities")?.settled();
  const before = await send(ben, "pol/note", { text: "before" });
  expect(before.word).toBe("ok");

  // Closed by a coordinator (zumind 0184): the card has the time of the word, and pol-city says it.
  expect(await card(ana, { closed: true })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()?.closed).toBeTypeOf("number"));
  const closed = cardNow()?.closed as number;
  expect(await polCity()).toEqual({ did: city, name: "polis", listed: true, closed });

  // Refused: anything else written to it, a governance record too.
  expect((await send(ben, "pol/note", { text: "after" })).word).toBe("deny");
  expect((await join_(ben)).word).toBe("deny");
  // Kept: the same record delivered again, which it holds already.
  expect(await before.again()).toBe("ok");
  // Kept: what the city signs itself.
  expect(await host?.ctx.get("cities")?.put("pol/test", "own", { text: "the city's" })).toBe("ok");
  // Kept: a coordinator's word for the card, which changes the card only to open the city again; not someone else's.
  expect(await card(ben, { closed: false })).toBe("deny");
  expect(await card(ana, { name: "Elsewhere" })).toBe("ok");
  await host?.ctx.get("cities")?.settled();
  await new Promise((r) => setTimeout(r, 50));
  await host?.ctx.get("cities")?.settled();
  expect(cardNow()).toMatchObject({ name: "polis", closed });
  // Closed again, the first time stays.
  expect(await card(ana, { closed: true })).toBe("ok");
  await host?.ctx.get("cities")?.settled();
  await new Promise((r) => setTimeout(r, 50));
  await host?.ctx.get("cities")?.settled();
  expect(cardNow()?.closed).toBe(closed);

  // Opened again, with what else the word asks: the field is dropped, and records are kept as before.
  expect(await card(ana, { closed: false, about: "Open again" })).toBe("ok");
  await vi.waitFor(() => expect(cardNow()).toMatchObject({ name: "polis", about: "Open again" }));
  expect(cardNow()).not.toHaveProperty("closed");
  expect(await polCity()).toEqual({ did: city, name: "polis", about: "Open again", listed: true });
  expect((await send(ben, "pol/note", { text: "again" })).word).toBe("ok");
});
