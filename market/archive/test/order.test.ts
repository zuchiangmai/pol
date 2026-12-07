import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { rowOf } from "../src/client/lib/shelf.ts";
import { wallOf } from "../src/client/lib/wall.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { Archive, ArchiveModel, Chan } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const COORD = "did:zu:coord";
const residents = [HOST, ADA, BOB, COORD];
const now = Date.UTC(2026, 10, 18, 12, 0);
const event = { title: "开幕夜", start: now - 86_400_000, end: now - 80_000_000, place: "广场", about: "" };
const EVENT = idOf(`${HOST}~e1`);

function open(me: string, roles: ("coordinator" | "curator")[] = []) {
  const device = start(archive, { me, roles, residents, now });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "e1", to: CITY, at: now - 100_000_000, body: event });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: now - 99_000_000, body: { ok: true } });
  const model = driveArchive(device.model<ArchiveModel>("archive"));
  const world = (): Archive => model.sources.archive.getSnapshot();
  const read = async (): Promise<Archive> => {
    device.online(true);
    await device.settle();
    return world();
  };
  return { device, model, world, read };
}

const chanOf = (w: Archive, id: string): Chan => {
  const c = w.chans.get(id);
  if (!c) throw new Error(`no channel ${id}`);
  return c;
};
const listOf = (w: Archive, id: string): string[] => chanOf(w, id).list.flatMap((x) => (x.block ? [x.block] : []));
const refOf = (w: Archive, id: string): string => w.blocks.get(id)?.ref ?? "";

test("a topic's creator moves an item with no network: it stands where she put it at once, marked unsent, and what is added later stands first", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const topic = await model.newChannel("城史");
  const a = await model.addItem(topic, { kind: "text", body: "甲" });
  device.tick(1_000);
  const b = await model.addItem(topic, { kind: "text", body: "乙" });
  device.tick(1_000);
  const c = await model.addItem(topic, { kind: "text", body: "丙" });
  device.tick(1_000);
  expect(listOf(world(), topic)).toEqual([c, b, a]);
  expect(chanOf(world(), topic)).toMatchObject({ may: { order: true } });
  expect(chanOf(world(), topic).ordered).toBeUndefined();

  device.online(false);
  await model.reorder(topic, a, c);
  let w = world();
  expect(listOf(w, topic)).toEqual([a, c, b]);
  expect(chanOf(w, topic).ordered).toBe(true);
  expect(device.records("arc/order").map((r) => [r.header.key, r.body, r.pending])).toEqual([
    [chanOf(w, topic).ref, { items: [refOf(w, a), refOf(w, c), refOf(w, b)] }, true],
  ]);
  expect(wallOf(w, chanOf(w, topic)).map((x) => x.b.id)).toEqual([a, c, b]);
  expect(rowOf(w, chanOf(w, topic)).items.map((x) => x.id)).toEqual([a, c, b]);

  device.tick(1_000);
  const d = await model.addItem(topic, { kind: "text", body: "丁" });
  expect(listOf(world(), topic)).toEqual([d, a, c, b]);
  await model.reorder(topic, d, null);
  expect(listOf(world(), topic)).toEqual([a, c, b, d]);

  w = await read();
  expect(device.records("arc/order").every((r) => r.pending !== true)).toBe(true);
  expect(listOf(w, topic)).toEqual([a, c, b, d]);
});

test("only who leads a collection orders it: a resident's order is left out and the action refuses her; a set takes its coordinators' order; an event takes none", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const topic = await model.newChannel("城史");
  const a = await model.addItem(topic, { kind: "text", body: "甲" });
  device.tick(1_000);
  const b = await model.addItem(topic, { kind: "text", body: "乙" });
  device.tick(1_000);
  const note = await model.addItem(EVENT, { kind: "text", body: "开幕夜笔记" });
  const ref = chanOf(world(), topic).ref;
  device.seed(BOB, { type: "arc/order", key: ref, to: CITY, at: now + 5_000, body: { items: [refOf(world(), a), refOf(world(), b)] } });
  let w = await read();
  expect(listOf(w, topic)).toEqual([b, a]);
  expect(chanOf(w, topic).ordered).toBeUndefined();

  device.as(BOB);
  w = await read();
  expect(chanOf(w, topic).may.order).toBeUndefined();
  await expect(model.reorder(topic, a, b)).rejects.toThrow("You don’t have permission.");
  await expect(model.reorder(EVENT, note, null)).rejects.toThrow("You don’t have permission.");

  device.as(COORD, ["coordinator"]);
  w = await read();
  expect(chanOf(w, EVENT).may.order).toBeUndefined();
  await expect(model.reorder(topic, a, b)).rejects.toThrow("You don’t have permission.");
  const set = await model.newChannel("本城精选", true);
  await model.connect(set, a, true);
  device.tick(1_000);
  await model.connect(set, b, true);
  expect(listOf(world(), set)).toEqual([b, a]);
  await model.reorder(set, a, b);
  expect(listOf(world(), set)).toEqual([a, b]);

  device.as(HOST, ["coordinator"]);
  device.office("coordinator", [COORD, HOST]);
  w = await read();
  expect(chanOf(w, set).may.order).toBe(true);
  await model.reorder(set, b, a);
  expect(listOf(world(), set)).toEqual([b, a]);
});

test("the creator's order outranks the wall's own: a recording of the whole topic stands where she put it", async () => {
  const { device, model, world, read } = open(ADA);
  await read();
  const topic = await model.newChannel("城史");
  const note = await model.addItem(topic, { kind: "text", body: "甲" });
  device.tick(1_000);
  const minutes = await model.addItem(topic, { kind: "text", body: "纪要", from: [note] });
  let w = world();
  expect(wallOf(w, chanOf(w, topic)).map((x) => x.b.id)).toEqual([minutes, note]);
  await model.reorder(topic, note, minutes);
  w = world();
  expect(wallOf(w, chanOf(w, topic)).map((x) => [x.b.id, x.role])).toEqual([
    [note, "plain"],
    [minutes, "minutes"],
  ]);
});
