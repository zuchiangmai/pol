import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import PodService from "@pol/pod";
import { bodyCid, fromHex, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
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

  await ctx.use(PodService, { anchor: CITY_A });

  const placesMap = new Map<
    string,
    {
      did: string;
      name?: string;
      handle?: string;
      host?: string;
      standing?: "resident" | "visitor";
      own: boolean;
      shown: boolean;
      quiet?: boolean;
      closed?: number;
    }
  >([
    [CITY_A, { did: CITY_A, name: "ZuChiangMai", handle: "zuchiangmai.com", standing: "resident", own: true, shown: true }],
    [CITY_B, { did: CITY_B, name: "Creek", handle: "creek.example", standing: "resident", own: false, shown: false }],
  ]);

  ctx.provide("places");
  ctx.set("places", {
    list: () => [...placesMap.values()],
    get: (did: string) => placesMap.get(did),
    cityOf: () => undefined,
    syncOf: () => undefined,
    setAnchor: () => {},
    note: (did: string, patch: Record<string, unknown>) => {
      const prev = placesMap.get(did) ?? { did, own: false, shown: false };
      placesMap.set(did, { ...prev, ...patch });
    },
    remove: (did: string) => placesMap.delete(did),
  } as never);

  await ctx.use(hall);
  const model = ctx.get("model.hall") as HallModel;
  return { ctx, model, placesMap, getAnchor: () => ctx.get("pod")?.anchor() ?? "" };
}

test("hall commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup();
  expect(checkCommandSchemas("hall", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("hall", model.commands)).toEqual([]);
});

test("hall commands list cities, switch sync city, add/quiet/forget/export/remove cities, and return nextStep on errors", async () => {
  const { model, placesMap, getAnchor } = await setup();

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

  const added = await model.commands.addCity.run({ did: "did:zu:newcity", name: "New City" });
  expect(added).toEqual({ ok: true, data: { did: "did:zu:newcity" } });
  expect(placesMap.has("did:zu:newcity")).toBe(true);

  const badAdd = await model.commands.addCity.run({ did: "not-a-did" });
  expect(badAdd.ok).toBe(false);
  if (!badAdd.ok) {
    expect(badAdd.error.code).toBe("invalid");
    expect(badAdd.error.nextStep).toBeTruthy();
  }

  const muted = await model.commands.quiet.run({ city: CITY_B, on: true });
  expect(muted).toEqual({ ok: true, data: { city: CITY_B, quiet: true } });

  const forgot = await model.commands.forgetCity.run({ city: "did:zu:newcity" });
  expect(forgot).toEqual({ ok: true, data: { city: "did:zu:newcity", removed: true } });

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

  placesMap.set(CITY_A, { ...(placesMap.get(CITY_A) as NonNullable<ReturnType<typeof placesMap.get>>), closed: 1700000000000 });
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
