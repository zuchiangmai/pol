// The events the city keeps from V0.2 (kinds/v02.ts) in 策展: as V0.2 left
// them, listed, with no review, taking off or host change.

import { start, type TestDevice, typesAsked } from "@pol/app-kit/testing";
import type { CurateDesk } from "@pol/app-kit/views/curate";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";

const CITY = "did:zu:city";
const CURATOR = "did:zu:curator";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const A = "a".repeat(64);
const OLD = `did:v02:${A}~talk`;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function archive(device: TestDevice, type: string, key: string, inner: object, id: string, listed?: boolean): void {
  device.seed(CITY, {
    type: `v02-${type}`,
    key: `as-${id}`,
    to: CITY,
    body: {
      type,
      key,
      author: A,
      at: NOW - 1000,
      body: { ...inner, v02: { id, at: NOW - 1000 } },
      from: [id],
      ...(listed === undefined ? {} : { listed }),
    },
  });
}

test("an archived event shows as V0.2 listed it, and no review, taking off or host change reaches it", async () => {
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
  const desk = device.shown()?.api as CurateDesk;
  desk.load();
  await settle();
  const e = desk.world().get(OLD);
  expect(e).toMatchObject({ review: "ok", everListed: true, archived: true, trash: null });
  const c = desk.mine()[0];
  expect(c?.places).toEqual(["一楼客厅", "天台"]);
  if (!e || !c) return;
  await expect(desk.decline(c, [e], "不行")).rejects.toThrow("旧版");
  await expect(desk.bin(c, e, true)).rejects.toThrow("旧版");
  await expect(desk.setHosts(c, e, [CURATOR])).rejects.toThrow("旧版");
  expect(device.records("ev/review")).toEqual([]);
  expect(device.records("ev/trash")).toEqual([]);
  // Of what the city keeps from V0.2, 策展 asks for the events' class alone (the usual places are of it).
  expect(typesAsked(device, "v02-")).toEqual(["v02-ev/*"]);
});
