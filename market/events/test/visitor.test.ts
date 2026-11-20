// Someone with no identity here reads the city's events, and what they do that is to be signed goes to the store,
// which asks them for an identity and refuses it (docs/前端质量标准.md 12, owner 2026-11-20 「改成需要時才問」):
// 活动 does not turn them away itself. The ticket is signed, not written, so it is 活动 that says one is needed.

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

  // A ticket is signed, never written: 活动 says itself that an identity is needed.
  await expect(api.ticket(one)).rejects.toThrow("请先登录");
  expect(device.askedForIdentity).toBe(2);
});
