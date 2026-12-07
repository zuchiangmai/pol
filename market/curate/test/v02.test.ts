import { unwrapOutcome } from "@pol/app-kit";
import { reading, readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";
import type { CurateModel } from "../src/model.ts";

const CITY = "did:zu:city";
const CURATOR = "did:zu:curator";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const A = "a".repeat(64);
const OLD = `did:v02:${A}~talk`;

function archive(device: TestDevice, type: string, key: string, inner: object, id: string, listed?: boolean): void {
  device.seed(
    CITY,
    reading({
      type: type,
      key: `as-${id}`,
      to: CITY,
      as: key,
      author: A,
      body: { ...inner, v02: { id, at: NOW - 1000 } },
      from: [id],
      ...(listed === undefined ? {} : { listed }),
    }),
  );
}

test("an archived event shows as V0.2 listed it: no review or host change, but curators can delete and restore it (including offline)", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR], now: NOW });
  archive(
    device,
    "ev/event",
    "talk",
    { title: "旧版活动", start: NOW + 3_600_000, end: NOW + 7_200_000, place: "", about: "" },
    "e1",
    true,
  );
  archive(device, "ev/places", "list", { places: ["一楼客厅", "天台"] }, "p1");
  await device.settle();
  const model = device.model<CurateModel>("curate");
  const snap = model.sources.curate.getSnapshot();
  const e = snap.world.get(OLD);
  expect(e).toMatchObject({ review: "ok", everListed: true, archived: true, trash: null });
  expect(snap.city?.places).toEqual(["一楼客厅", "天台"]);
  if (!e) return;
  await expect(unwrapOutcome(model.commands.reject.run({ ids: [e.id], reason: "不行" }))).rejects.toThrow("from the old version");
  await expect(unwrapOutcome(model.commands.setHosts.run({ id: e.id, hosts: [CURATOR] }))).rejects.toThrow("from the old version");
  expect(device.records("ev/review")).toEqual([]);
  device.online(false);
  expect((await model.commands.bin.run({ id: e.id, on: true })).ok).toBe(true);
  expect(model.sources.curate.getSnapshot().world.get(OLD)?.trash?.by).toBe(CURATOR);
  expect(model.sources.curate.getSnapshot().online).toBe(false);
  expect(device.records("ev/trash").map((r) => [r.header.key, r.body])).toEqual([[OLD, { on: true }]]);
  device.online(true);
  await device.settle();
  expect(model.sources.curate.getSnapshot().online).toBe(true);
  const trashed = model.sources.curate.getSnapshot().world.get(OLD);
  expect(trashed?.trash?.by).toBe(CURATOR);
  if (!trashed) return;
  expect((await model.commands.bin.run({ id: trashed.id, on: false })).ok).toBe(true);
  expect(model.sources.curate.getSnapshot().world.get(OLD)?.trash).toBeNull();
  expect(readingsAsked(device, CITY)).toEqual(["ev/*"]);
});
