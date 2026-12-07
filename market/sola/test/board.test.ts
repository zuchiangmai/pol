import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import * as sola from "../src/index.ts";
import { NOT_IN_OFFICE, type SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
type Device = ReturnType<typeof start>;

const event = (key: string, title: string, start: number, extra: object = {}) => ({
  type: "ev/event",
  key,
  to: CITY,
  body: { title, start, end: start + 3_600_000, place: "", about: "", ...extra },
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};
const boardOn = async (device: Device): Promise<SolaModel> => {
  const model = device.model<SolaModel>("sola");
  await model.refresh();
  await settle();
  return model;
};
const board = (model: SolaModel) => model.sources.board.getSnapshot();

test("a coordinator saves the connection and picks an upcoming event to send", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  device.seed("did:zu:ada", event("past", "上周的课", NOW - 7 * 86_400_000));
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  device.seed("did:zu:mallory", event("fake", "未审活动", NOW + 86_400_000));
  device.seed("did:zu:ada", { type: "ev/review", key: "did:zu:mallory~fake", to: CITY, body: { ok: false } });
  const model = await boardOn(device);
  expect(board(model)).toEqual({
    may: true,
    served: false,
    read: { group: "", on: false, events: [{ id: "did:zu:ada~talk", title: "夜谈", start: NOW + 86_400_000, tz: "", send: false }] },
  });

  await unwrapOutcome(model.commands.saveBoard.run({ group: "  our-city ", on: true }));
  const bind = device.records("sola/bind");
  expect(bind).toHaveLength(1);
  expect(bind[0]?.header).toMatchObject({ key: "bind", to: CITY, by: "did:zu:ada" });
  expect(bind[0]?.body).toEqual({ group: "our-city", on: true });
  expect(board(model).read).toMatchObject({ group: "our-city", on: true });

  await unwrapOutcome(model.commands.choose.run({ event: "did:zu:ada~talk", send: true }));
  const picks = device.records("sola/pick");
  expect(picks).toHaveLength(1);
  expect(picks[0]?.header.key).toBe("did:zu:ada~talk");
  expect(picks[0]?.body).toEqual({ send: true });
  expect(board(model).read?.events.map((e) => e.send)).toEqual([true]);

  await unwrapOutcome(model.commands.choose.run({ event: "did:zu:ada~talk", send: false }));
  expect(device.records("sola/pick")[0]?.body).toEqual({ send: false });
  expect(board(model).read?.events.map((e) => e.send)).toEqual([false]);
});

test("a bind and a pick signed by a plain resident are not honoured", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["curator"], now: NOW });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000, { tz: "Asia/Bangkok" }));
  device.seed("did:zu:mallory", { type: "sola/bind", key: "bind", to: CITY, body: { group: "mallory-group", on: true } });
  device.seed("did:zu:mallory", { type: "sola/pick", key: "did:zu:ada~talk", to: CITY, body: { send: true } });
  const model = await boardOn(device);
  expect(board(model).read).toEqual({
    group: "",
    on: false,
    events: [{ id: "did:zu:ada~talk", title: "夜谈", start: NOW + 86_400_000, tz: "Asia/Bangkok", send: false }],
  });
});

test("someone out of office reads nothing, and a change is refused where it is made", async () => {
  const device = start(sola, { me: "did:zu:bob", now: NOW });
  const model = await boardOn(device);
  expect(board(model)).toEqual({ may: false, served: false, read: null });
  await expect(unwrapOutcome(model.commands.saveBoard.run({ group: "theirs", on: true }))).rejects.toThrow(NOT_IN_OFFICE);
  await expect(unwrapOutcome(model.commands.choose.run({ event: "did:zu:ada~talk", send: false }))).rejects.toThrow(NOT_IN_OFFICE);
  expect(device.records("sola/bind")).toEqual([]);

  device.as("did:zu:ada", ["coordinator"]);
  await model.refresh();
  await settle();
  expect(board(model)).toEqual({ may: true, served: false, read: { group: "", on: false, events: [] } });
});

test("the board is read again from this device alone, and keeps its reference while nothing changed", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW });
  const model = await boardOn(device);
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const was = board(model);
  await unwrapOutcome(model.commands.saveBoard.run({ group: "our-city", on: true }));
  expect(refresh).not.toHaveBeenCalled();
  const saved = board(model);
  expect(saved).not.toBe(was);
  await model.refresh();
  await settle();
  expect(board(model)).toBe(saved);
});

test("with no way to the city the page still reads and writes; what it wrote waits", async () => {
  const device = start(sola, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true });
  device.seed("did:zu:ada", event("talk", "夜谈", NOW + 86_400_000));
  const model = await boardOn(device);
  expect(board(model).read?.events.map((e) => e.title)).toEqual(["夜谈"]);
  await unwrapOutcome(model.commands.saveBoard.run({ group: "our-city", on: true }));
  expect(board(model).read).toMatchObject({ group: "our-city", on: true });
  device.online(true);
  await settle();
  expect(device.records("sola/bind")[0]?.body).toEqual({ group: "our-city", on: true });
});
