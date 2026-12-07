import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as curate from "../src/index.ts";
import type { CurateModel } from "../src/model.ts";

const CITY = "did:zu:city";
const CUR = "did:zu:cur";
const VIS = "did:zu:vis";
const BOB = "did:zu:bob";
const NOW = Date.UTC(2026, 10, 25, 10);
const HOUR = 3_600_000;

function setup(me = CUR, roles: readonly ("coordinator" | "curator")[] = ["curator"]) {
  const device = start(curate, {
    me,
    city: CITY,
    roles,
    residents: [CUR, BOB],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.office("curator", [CUR]);
  device.seed(CUR, { type: "ev/places", key: "policy", to: CITY, at: NOW - 95_000, body: { allowVisitors: false } });
  device.seed(VIS, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "Systems Design Salon", start: NOW + 2 * HOUR, end: NOW + 4 * HOUR, place: "Main Hall", about: "Deep dive" },
  });
  device.seed(VIS, {
    type: "ev/event",
    key: "music",
    to: CITY,
    at: NOW - 50_000,
    body: { title: "Acoustic Night", start: NOW + 5 * HOUR, end: NOW + 7 * HOUR, place: "Garden", about: "Live strings" },
  });
  const model = device.model<CurateModel>("curate");
  return { device, model };
}

describe("curate commands", () => {
  test("pass schema and offline dead-host checks", async () => {
    const { device, model } = setup();
    await device.settle();
    expect(checkCommandSchemas("curate", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("curate", model.commands)).toEqual([]);
    device.dispose();
  });

  test("inbox, list, show, review, approve, reject, bin, hosts, places, and policy work via short codes", async () => {
    const { device, model } = setup();
    await device.settle();

    const inbox = await model.commands.inbox.run({});
    expect(inbox.ok).toBe(true);
    if (!inbox.ok) return;
    expect(inbox.data.waiting).toBe(2);
    const [talk, music] = inbox.data.events;
    expect(talk && music).toBeTruthy();
    if (!talk || !music) return;

    const filtered = await model.commands.inbox.run({ q: "salon" });
    expect(filtered.ok).toBe(true);
    if (filtered.ok) expect(filtered.data.events.map((e) => e.id)).toEqual([talk.id]);

    const shown = await model.commands.show.run({ id: talk.code });
    expect(shown.ok).toBe(true);
    if (shown.ok) expect(shown.data.about).toBe("Deep dive");

    const approved = await model.commands.review.run({ id: talk.code, decision: "approve" });
    expect(approved.ok).toBe(true);
    await device.settle();

    const rejected = await model.commands.reject.run({ ids: [music.code], reason: "Needs venue confirmation" });
    expect(rejected.ok).toBe(true);
    await device.settle();

    const listedOk = await model.commands.list.run({ status: "ok" });
    expect(listedOk.ok).toBe(true);
    if (listedOk.ok) expect(listedOk.data.events.map((e) => e.id)).toEqual([talk.id]);

    const listedNo = await model.commands.list.run({ status: "no" });
    expect(listedNo.ok).toBe(true);
    if (listedNo.ok) expect(listedNo.data.events.map((e) => e.id)).toEqual([music.id]);

    expect((await model.commands.setHosts.run({ id: talk.code, hosts: [VIS, BOB] })).ok).toBe(true);
    expect((await model.commands.bin.run({ id: music.code, on: true })).ok).toBe(true);
    await device.settle();
    const trashed = await model.commands.list.run({ status: "trash" });
    expect(trashed.ok).toBe(true);
    if (trashed.ok) expect(trashed.data.events.map((e) => e.id)).toEqual([music.id]);

    const added = await model.commands.addPlace.run({ name: "Rooftop" });
    expect(added.ok).toBe(true);
    if (added.ok) expect(added.data.places).toContain("Rooftop");
    const removed = await model.commands.removePlace.run({ name: "Rooftop" });
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.data.places).not.toContain("Rooftop");

    const policy = await model.commands.setAllowVisitors.run({ on: true });
    expect(policy.ok).toBe(true);
    if (policy.ok) expect(policy.data.allowVisitors).toBe(true);

    device.as(BOB, [], true);
    await device.settle();
    const denied = await model.commands.review.run({ id: talk.code, decision: "decline", reason: "Not allowed" });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.nextStep).toBeTruthy();
    }
    device.dispose();
  });

  test("cold-start headless CLI review, bin, and applications work without subscribers, settle(), or prior list", async () => {
    const a = setup();
    expect((await a.model.commands.review.run({ id: `${VIS}~talk`, decision: "approve" })).ok).toBe(true);
    a.device.dispose();

    const b = setup();
    expect((await b.model.commands.bin.run({ id: `${VIS}~music`, on: true })).ok).toBe(true);
    b.device.dispose();

    const c = setup();
    expect((await c.model.commands.applications.run({})).ok).toBe(true);
    c.device.dispose();
  });
});
