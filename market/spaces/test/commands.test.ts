import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as spacesApp from "../src/index.ts";
import type { SpacesModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const NOW = Date.UTC(2026, 10, 25, 10);
const HOUR = 3_600_000;

function setup(me = ADA, roles: readonly ("coordinator" | "curator")[] = ["coordinator"]) {
  const device = start(spacesApp, {
    me,
    city: CITY,
    roles,
    residents: [ADA, BOB],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.office("coordinator", [ADA]);
  const model = device.model<SpacesModel>("spaces");
  return { device, model };
}

describe("spaces commands", () => {
  test("pass schema and offline dead-host checks", async () => {
    const { device, model } = setup();
    await device.settle();
    expect(checkCommandSchemas("spaces", model.commands)).toEqual([]);
    expect(await checkCommandsOffline("spaces", model.commands)).toEqual([]);
    device.dispose();
  });

  test("saveSpace, list, show, availability, book, approve, reject, and cancel work via short codes", async () => {
    const { device, model } = setup();
    await device.settle();

    const created = await model.commands.saveSpace.run({
      name: "Podcast Room",
      kind: "room",
      category: "studio",
      rule: "review",
      cap: 4,
      place: "2F",
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    await device.settle();

    const listed = await model.commands.list.run({ category: "studio" });
    expect(listed.ok).toBe(true);
    if (!listed.ok) return;
    expect(listed.data.spaces).toHaveLength(1);
    const sp = listed.data.spaces[0];
    expect(sp).toBeDefined();
    if (!sp) return;

    const availBefore = await model.commands.availability.run({
      space: sp.code,
      start: NOW + 2 * HOUR,
      end: NOW + 3 * HOUR,
    });
    expect(availBefore.ok).toBe(true);
    if (availBefore.ok) expect(availBefore.data.free).toBe(true);

    device.as(BOB, [], true);
    await device.settle();
    const booked = await model.commands.book.run({
      space: sp.code,
      start: NOW + 2 * HOUR,
      end: NOW + 3 * HOUR,
      title: "Episode 1",
    });
    expect(booked.ok).toBe(true);
    if (!booked.ok) return;
    await device.settle();

    const shownHold = await model.commands.show.run({ id: booked.data.code });
    expect(shownHold.ok).toBe(true);
    if (shownHold.ok) {
      expect(shownHold.data.kind).toBe("hold");
      expect(shownHold.data.hold?.standing).toBe("wait");
    }

    const denied = await model.commands.approve.run({ id: booked.data.code });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.nextStep).toBeTruthy();
    }

    device.as(ADA, ["coordinator"], true);
    await device.settle();
    const approved = await model.commands.approve.run({ id: booked.data.code });
    expect(approved.ok).toBe(true);
    await device.settle();

    const availAfter = await model.commands.availability.run({
      space: sp.code,
      start: NOW + 2 * HOUR,
      end: NOW + 3 * HOUR,
    });
    expect(availAfter.ok).toBe(true);
    if (availAfter.ok) {
      expect(availAfter.data.free).toBe(false);
      expect(availAfter.data.conflictTitle).toBe("Episode 1");
    }

    const rejected = await model.commands.reject.run({ id: booked.data.code, reason: "Maintenance" });
    expect(rejected.ok).toBe(true);

    const badgeRes = await model.commands.saveBadge.run({ title: "Studio Steward" });
    expect(badgeRes.ok).toBe(true);
    if (badgeRes.ok) {
      await device.settle();
      expect((await model.commands.grantBadge.run({ badge: badgeRes.data.slug, subject: BOB })).ok).toBe(true);
      expect((await model.commands.revokeBadge.run({ badge: badgeRes.data.slug, subject: BOB })).ok).toBe(true);
    }

    expect((await model.commands.cancel.run({ id: booked.data.code })).ok).toBe(true);
    expect((await model.commands.removeSpace.run({ id: sp.code })).ok).toBe(true);
    device.dispose();
  });

  test("cold-start headless CLI read, approve, cancel, and removeSpace work without subscribers, settle(), or prior list", async () => {
    const seedCold = () => {
      const ctx = setup(ADA, ["coordinator"]);
      ctx.device.seed(ADA, {
        type: "space/item",
        key: "sp-cold",
        to: CITY,
        at: NOW - 60_000,
        body: { name: "Cold Studio", kind: "room", rule: "review" },
      });
      ctx.device.seed(BOB, {
        type: "space/hold",
        key: "h-cold",
        to: CITY,
        at: NOW - 30_000,
        body: { space: "sp-cold", start: NOW + 4 * HOUR, end: NOW + 5 * HOUR, title: "Cold Booking" },
      });
      return ctx;
    };

    const a = seedCold();
    expect((await a.model.commands.approve.run({ id: `${BOB}~h-cold` })).ok).toBe(true);
    a.device.dispose();

    const b = seedCold();
    expect((await b.model.commands.cancel.run({ id: `${BOB}~h-cold` })).ok).toBe(true);
    b.device.dispose();

    const c = seedCold();
    expect((await c.model.commands.removeSpace.run({ id: "sp-cold" })).ok).toBe(true);
    c.device.dispose();
  });
});
