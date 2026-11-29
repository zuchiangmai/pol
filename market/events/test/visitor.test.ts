import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import { modelOn, one as only } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const at = (day: number, hour: number): number => Date.UTC(2026, 10, day, hour, 0);

test("a visitor's 报名 and 新建活动 reach the store, which asks for an identity and refuses them; nothing is written", async () => {
  const device = start(events, { me: "", residents: [HOST], now: NOW });
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "读书会", start: at(20, 19), end: at(20, 21), place: "天台", about: "" },
  });
  const api = await modelOn(device);
  const one = only(api, `${HOST}~k1`);
  expect(one.title).toBe("读书会");

  await expect(api.join(one)).rejects.toMatchObject({ word: "auth" });
  expect(device.askedForIdentity).toBe(1);
  await expect(api.create({ title: "夜跑", start: at(21, 19), end: at(21, 21), place: "河边", about: "" })).rejects.toMatchObject({
    word: "auth",
  });
  expect(device.askedForIdentity).toBe(2);
  expect(device.records("ev/join")).toHaveLength(0);
  expect(device.records("ev/event")).toHaveLength(1);

  await expect(api.ticket(one)).rejects.toMatchObject({ word: "auth" });
  expect(device.askedForIdentity).toBe(3);
});
