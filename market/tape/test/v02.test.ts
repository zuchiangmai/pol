// A take the city keeps from V0.2 (kinds/v02.ts) in 录制: it is listed with
// its marks, marked 旧版, nobody ends it or marks it, and it gives way when its
// recorder signs it again.

import { reading, readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as tape from "../src/index.ts";

const CITY = "did:zu:city";
const ME = "did:zu:ada";
const RECORDER = "did:zu:rec";
const A = "a".repeat(64);
const HOST = "b".repeat(64);
const OLD_TAKE = `did:v02:${A}~v02-t1`;
const OLD_EVENT = `did:v02:${HOST}~v02-e1`;

function kept(device: TestDevice, type: string, key: string, author: string, inner: object, id: string): void {
  device.seed(
    CITY,
    reading({ type: type, key: `as-${id}`, to: CITY, as: key, author, body: { ...inner, v02: { id, at: 1000 } }, from: [id] }),
  );
}

test("an archived take shows read-only with its marks, and gives way when its recorder signs it again", async () => {
  const device = start(tape, { me: ME, residents: [ME, RECORDER] });
  device.seed(
    CITY,
    reading({
      type: "ev/event",
      key: "as-e1",
      to: CITY,
      as: "v02-e1",
      author: HOST,
      listed: true,
      body: { title: "开幕夜", start: 1, end: 2, place: "广场", about: "", tz: "UTC", v02: { id: "e1", at: 1000 } },
      from: ["e1"],
    }),
  );
  kept(device, "tape/take", "v02-t1", A, { event: OLD_EVENT, title: "开幕夜", start: 0, end: 125_000 }, "t1");
  kept(device, "tape/mark", "v02-m1", A, { take: OLD_TAKE, at: 65_000 }, "m1");
  await device.open();
  const home = await device.text();
  expect(home).toContain("其他人的");
  // It shows as any recording does: nothing marks it as kept from V0.2 (zumind 0165).
  expect(home).not.toContain("旧版");
  expect(home).toContain("02:05");
  expect(home).toContain("1 次录制");

  await device.click("开幕夜");
  const page = await device.text();
  expect(page).not.toContain("旧版");
  expect(page).toContain("01:05 重点");
  expect(page).not.toContain("结束");
  expect(page).not.toContain("此刻的重点");
  expect(page).not.toContain("收入档案馆");

  // The recorder upgrades and signs it again: one take, theirs, with its mark.
  device.seed(CITY, { type: "v02/link", key: A, to: CITY, body: { id: A, did: RECORDER } });
  device.seed(RECORDER, {
    type: "tape/take",
    key: "v02-t1",
    to: CITY,
    body: { event: OLD_EVENT, title: "开幕夜", start: 0, end: 125_000, v02: { id: "t1", at: 1000 } },
  });
  device.seed(RECORDER, {
    type: "tape/mark",
    key: "v02-m1",
    to: CITY,
    body: { take: `${RECORDER}~v02-t1`, at: 65_000, v02: { id: "m1", at: 1000 } },
  });
  // The records arrive as from the city's host: the page reads again.
  device.online(false);
  device.online(true);
  await device.open("");
  const after = await device.text();
  expect(after).not.toContain("旧版");
  expect(after).toContain("1 次录制");
  await device.click("开幕夜");
  expect(await device.text()).toContain("01:05 重点");
  // Of what the city keeps from V0.2, 录制 asks for the events, the takes and their marks: no part, no transcript.
  expect(readingsAsked(device, CITY)).toEqual(["ev/*", "tape/mark", "tape/take"]);
});
