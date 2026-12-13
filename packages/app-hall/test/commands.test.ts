import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { PlacesService } from "@pol/places";
import PodService from "@pol/pod";
import { bodyCid, fromHex, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { hallCommands } from "../src/commands.ts";
import * as hall from "../src/index.ts";
import type { HallModel } from "../src/model.ts";

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY_A = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const CITY_B = "did:zu:citybbbbbbbbbbbbbbbbbbbb";
const aliceSigner = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function setup() {
  const ctx = new Context();
  contexts.push(ctx);
  await ctx.use(KeyService);
  ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);

  await ctx.use(PlacesService, {
    key: "",
    home: "",
    current: "",
    directory: "https://directory.test",
    dev: false,
    background: false,
    findMs: 0,
    lostMs: 0,
  });
  ctx.places.add({ did: CITY_A, name: "ZuChiangMai", handle: "zuchiangmai.com", standing: "resident", host: "https://city.test" });
  ctx.places.add({ did: CITY_B, name: "Creek", handle: "creek.example", standing: "resident", host: "https://creek.example" });
  await ctx.use(PodService, { anchor: CITY_A });
  await ctx.use(hall);
  const model = ctx.get("model.hall") as HallModel;
  return { ctx, model, places: ctx.places, getAnchor: () => ctx.get("pod")?.anchor() ?? "" };
}

test("hall commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup();
  expect(checkCommandSchemas("hall", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("hall", model.commands)).toEqual([]);
});

test("city bookmarks reject malformed identifiers, handles and hosts without changing Places", async () => {
  const { model, places } = await setup();
  const did = "did:web:new.example";
  for (const [field, value] of [
    ["did", "did:zu:short"],
    ["handle", "not a domain"],
    ["host", "invalid"],
    ["host", "https://example.org/path"],
    ["host", "http://example.org"],
  ] as const) {
    expect(await model.commands.addCity.run({ did, [field]: value })).toMatchObject({ ok: false, error: { code: "invalid", field } });
  }
  expect(places.list().map((c) => c.did)).toEqual([CITY_A, CITY_B]);
});

test("hall commands list cities, switch sync city, add/quiet/forget/export/remove cities, and return nextStep on errors", async () => {
  const { model, places, getAnchor } = await setup();

  const listRes = await model.commands.cities.run({});
  expect(listRes.ok).toBe(true);
  if (listRes.ok) {
    expect(listRes.data.cities.map((c) => c.did)).toEqual([CITY_A, CITY_B]);
    expect(listRes.data.syncCity).toBe(CITY_A);
  }

  const cur = await model.commands.current.run({});
  expect(cur.ok).toBe(true);
  if (cur.ok) expect(cur.data.syncCity).toBe(CITY_A);

  const switched = await model.commands.switch.run({ city: "creek.example" });
  expect(switched).toEqual({ ok: true, data: { syncCity: CITY_B } });
  expect(getAnchor()).toBe(CITY_B);

  const added = await model.commands.addCity.run({ did: "did:web:new.example", name: "New City" });
  expect(added).toEqual({ ok: true, data: { did: "did:web:new.example" } });
  expect(places.get("did:web:new.example")?.name).toBe("New City");

  const badAdd = await model.commands.addCity.run({ did: "not-a-did" });
  expect(badAdd.ok).toBe(false);
  if (!badAdd.ok) {
    expect(badAdd.error.code).toBe("invalid");
    expect(badAdd.error.nextStep).toBeTruthy();
  }

  const muted = await model.commands.quiet.run({ city: CITY_B, on: true });
  expect(muted).toEqual({ ok: true, data: { city: CITY_B, quiet: true } });

  const forgot = await model.commands.forgetCity.run({ city: "did:web:new.example" });
  expect(forgot).toEqual({ ok: true, data: { city: "did:web:new.example", removed: true } });

  const openRemove = await model.commands.removeCity.run({ city: CITY_A });
  expect(openRemove.ok).toBe(false);
  if (!openRemove.ok) {
    expect(openRemove.error).toEqual({
      code: "conflict",
      messageKey: expect.any(String),
      nextStep: expect.any(String),
      retryable: false,
      field: "city",
    });
  }

  places.note(CITY_A, { closed: 1700000000000 });
  const exported = await model.commands.exportCity.run({ city: CITY_A });
  expect(exported.ok).toBe(true);
  if (exported.ok) {
    expect(exported.data.bytes).toBeGreaterThan(0);
    expect(exported.data.car).toBeInstanceOf(Uint8Array);
  }

  expect(model.commands.removeCity.confirm).toBe(true);
  const removed = await model.commands.removeCity.run({ city: CITY_A });
  expect(removed).toEqual({ ok: true, data: { city: CITY_A, removed: 0 } });

  const offlineRecover = await model.commands.recover.run({});
  expect(offlineRecover.ok).toBe(false);
  if (!offlineRecover.ok) {
    expect(offlineRecover.error.code).toBe("offline");
    expect(offlineRecover.error.nextStep).toBeTruthy();
  }
});

test("cold headless hall commands hydrate local counts and skip hung garden.mine when link is down", async () => {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === aliceSigner.pub);
  await ctx.use(KeyService);
  ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  const now = Date.now() - 10_000;
  for (const [key, to] of [
    ["a", CITY_A],
    ["b", CITY_B],
  ] as const) {
    const body = { text: key };
    const header = await signRecord({ by: ALICE, to, type: "note/text", key, at: now, body: bodyCid(body) }, aliceSigner);
    await ctx.store.accept(header, body);
  }
  ctx.store.want = () => new Promise<void>(() => {});
  await ctx.use(ProjectionService);
  await ctx.use(PodService, { anchor: CITY_A });

  const placesMap = new Map([
    [CITY_A, { did: CITY_A, name: "ZuChiangMai", handle: "zuchiangmai.com", standing: "resident" as const, own: true, shown: true }],
    [CITY_B, { did: CITY_B, name: "Creek", handle: "creek.example", standing: "resident" as const, own: false, shown: false }],
  ]);
  ctx.provide("places");
  ctx.set("places", {
    list: () => [...placesMap.values()],
    get: (did: string) => placesMap.get(did),
    cityOf: () => undefined,
    syncOf: () => undefined,
    setAnchor: () => {},
    note: () => {},
    remove: () => false,
  } as never);
  ctx.provide("link");
  ctx.set("link", { state: "down", origin: "https://dead.test" } as never);
  const mine = vi.fn(() => new Promise<never>(() => {}));
  ctx.provide("garden");
  ctx.set("garden", { mine } as never);

  await ctx.use(hall);
  const model = ctx.get("model.hall") as HallModel;

  const cur = await model.commands.current.run({});
  expect(cur.ok).toBe(true);
  if (cur.ok) {
    expect(cur.data.settled).toBe(true);
    expect(cur.data.data.records).toBe(2);
    expect(cur.data.data.mine).toBe(2);
  }

  const cities = await model.commands.cities.run({});
  expect(cities.ok).toBe(true);
  if (cities.ok) {
    expect(cities.data.cities.map((c) => ({ did: c.did, records: c.records }))).toEqual([
      { did: CITY_A, records: 1 },
      { did: CITY_B, records: 1 },
    ]);
  }

  const space = await model.commands.readSpace.run({});
  expect(space).toEqual({ ok: true, data: {} });
  expect(mine).not.toHaveBeenCalled();
});

test("hall commands declare ret schemas, enforce runtime ret validation, and paginate cities and current services", async () => {
  const { ctx, model } = await setup();
  for (const spec of Object.values(model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  await model.commands.addCity.run({ did: "did:zu:citycccccccccccccccccccc", name: "River" });

  const page1 = await model.commands.cities.run({ limit: 2 });
  expect(page1.ok).toBe(true);
  if (!page1.ok) return;
  expect(page1.data.cities.map((c) => c.did)).toEqual([CITY_A, CITY_B]);
  expect(page1.data.nextCursor).toBe(CITY_B);

  const page2 = await model.commands.cities.run({ limit: 2, cursor: page1.data.nextCursor ?? "" });
  expect(page2.ok).toBe(true);
  if (!page2.ok) return;
  expect(page2.data.cities.map((c) => c.did)).toEqual(["did:zu:citycccccccccccccccccccc"]);
  expect(page2.data.nextCursor).toBeUndefined();

  const offsetPage = await model.commands.cities.run({ limit: 1, cursor: "offset:1" });
  expect(offsetPage.ok && offsetPage.data.cities.map((c) => c.did)).toEqual([CITY_B]);

  ctx.provide("services");
  Reflect.apply(ctx.set, ctx, [
    "services",
    {
      list: () => [
        { name: "ai", active: { id: "city" } },
        { name: "link", active: { id: "city" } },
        { name: "stt", active: { id: "city" } },
      ],
    },
  ]);
  await model.commands.addCity.run({ did: "did:zu:citydddddddddddddddddddd", name: "Peak" });

  const cur1 = await model.commands.current.run({ limit: 2 });
  expect(cur1.ok).toBe(true);
  if (!cur1.ok) return;
  expect(cur1.data.services).toEqual(["ai", "link"]);
  expect(cur1.data.nextCursor).toBe("link");

  const cur2 = await model.commands.current.run({ limit: 2, cursor: cur1.data.nextCursor ?? "" });
  expect(cur2.ok).toBe(true);
  if (!cur2.ok) return;
  expect(cur2.data.services).toEqual(["stt"]);
  expect(cur2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof hallCommands> = Reflect.apply(hallCommands, undefined, [
    {
      snapshot: () => JSON.parse('{"cities":"not-a-list"}'),
    },
  ]);
  const rejected = await broken.cities.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
