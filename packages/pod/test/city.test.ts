// One city's data on this device, as 设置 › 城 handles a closed city
// (zumind 0184): exported as a .car holding the records written to that city
// and no others, and removed from this device at the person's word, leaving
// other cities' records, records written to no city and the city's own card.

import { KeyService, RecordClient } from "@pol/device";
import { bodyCid, fromHex, type RecordInput, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { parsePodArchive } from "../src/archive.ts";
import PodService from "../src/index.ts";

// RFC 8032 test keys: public, never for real data.
const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const city = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const SEASIDE = "did:zu:seasideseasideseasidesea";
const OTHER = "did:zu:otherotherotherotherothe";
const T = 1794528000000;

const devices: Context[] = [];
afterEach(async () => {
  for (const device of devices.splice(0)) await device.fiber.dispose();
});

async function device(): Promise<{ store: RecordClient; pod: PodService }> {
  const ctx = new Context();
  devices.push(ctx);
  const keys: Record<string, string> = { [ALICE]: alice.pub, [BOB]: bob.pub, [SEASIDE]: city.pub };
  ctx.on("store/is-key", async (by, pub) => keys[by] === pub);
  await ctx.plugin(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(PodService, { anchor: OTHER });
  return { store: ctx.store, pod: ctx.pod };
}

async function keep(store: RecordClient, signer: typeof alice, input: Omit<RecordInput, "body">, body: ValueMap): Promise<void> {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  expect(await store.accept(header, body)).toBe("kept");
}

/** Alice's and Bob's notes in the closed city and in another, a record of Alice's to no city, and the closed city's card. */
async function seeded(store: RecordClient): Promise<void> {
  await keep(store, city, { by: SEASIDE, to: SEASIDE, type: "pol/city", key: "card", at: T }, { name: "海边村", closed: T + 9 });
  await keep(store, alice, { by: ALICE, to: SEASIDE, type: "note/text", key: "a1", at: T + 1 }, { text: "海边的" });
  await keep(store, bob, { by: BOB, to: SEASIDE, type: "note/text", key: "b1", at: T + 2 }, { text: "鲍勃在海边" });
  await keep(store, alice, { by: ALICE, to: OTHER, type: "note/text", key: "a2", at: T + 3 }, { text: "别的城" });
  await keep(store, alice, { by: ALICE, type: "note/text", key: "a3", at: T + 4 }, { text: "不属于哪座城" });
}

const keys = (records: readonly { readonly header: { readonly key: string } }[]): string[] => records.map((r) => r.header.key).sort();

test("a city's export holds every record written to it on this device, and none of another city's or of no city", async () => {
  const { store, pod } = await device();
  await seeded(store);
  const chunks = await pod.exportCar({ scope: "all", city: SEASIDE });
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    bytes.set(c, at);
    at += c.length;
  }
  const archive = parsePodArchive(bytes);
  expect(archive.format).toBe("car");
  expect(keys(archive.records)).toEqual(["a1", "b1", "card"]);
  expect(archive.records.every((r) => r.header.to === SEASIDE)).toBe(true);
  // No device-only spaces in one city's export.
  expect(archive.spaces).toBeUndefined();
});

test("removing a city's data deletes only the records written to it, and keeps the city's own card", async () => {
  const { store, pod } = await device();
  await seeded(store);
  expect(await pod.removeCityData(SEASIDE)).toBe(2);
  expect(keys(await store.localQuery({ to: SEASIDE }))).toEqual(["card"]);
  expect(keys(await store.localQuery({ to: OTHER }))).toEqual(["a2"]);
  expect(keys(await store.localQuery({ by: ALICE }))).toEqual(["a2", "a3"]);
  // Something that is not a city's DID removes nothing.
  expect(await pod.removeCityData("not-a-did")).toBe(0);
});
