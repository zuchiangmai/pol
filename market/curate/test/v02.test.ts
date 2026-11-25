// The events the city keeps from V0.2 (kinds/v02.ts) in 策展: as V0.2 left
// them, listed, with no review or host change, while curators/coordinators
// can still delete (ev/trash) and restore them.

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
  await expect(model.decline([e], "不行")).rejects.toThrow("旧版");
  await expect(model.setHosts(e, [CURATOR])).rejects.toThrow("旧版");
  expect(device.records("ev/review")).toEqual([]);
  // Deleting an archived V0.2 event works locally even when offline, and restoring brings it back.
  device.online(false);
  expect(await model.bin(e, true)).toBe(true);
  expect(model.sources.curate.getSnapshot().world.get(OLD)?.trash?.by).toBe(CURATOR);
  expect(model.sources.curate.getSnapshot().online).toBe(false);
  expect(device.records("ev/trash").map((r) => [r.header.key, r.body])).toEqual([[OLD, { on: true }]]);
  device.online(true);
  await device.settle();
  expect(model.sources.curate.getSnapshot().online).toBe(true);
  const trashed = model.sources.curate.getSnapshot().world.get(OLD);
  expect(trashed?.trash?.by).toBe(CURATOR);
  if (!trashed) return;
  expect(await model.bin(trashed, false)).toBe(true);
  expect(model.sources.curate.getSnapshot().world.get(OLD)?.trash).toBeNull();
  // Of what the city keeps from V0.2, 策展 asks for the events' class alone (the usual places are of it).
  expect(readingsAsked(device, CITY)).toEqual(["ev/*"]);
});
