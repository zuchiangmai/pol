import { readInteraction, unwrapOutcome } from "@pol/app-kit";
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

  test("refusals map to exact forbidden, not_found, invalid, and conflict error codes with zero writes", async () => {
    const CHARLIE = "did:zu:charlie";
    const { device, model } = setup();
    device.seed(ADA, {
      type: "space/item",
      key: "sp-studio",
      to: CITY,
      at: NOW - 60_000,
      body: { name: "Sound Studio", kind: "room", rule: "direct" },
    });
    device.seed(BOB, {
      type: "space/hold",
      key: "h-bob",
      to: CITY,
      at: NOW - 30_000,
      body: { space: "sp-studio", start: NOW + 2 * HOUR, end: NOW + 3 * HOUR, title: "Bob Session" },
    });
    device.seed(ADA, {
      type: "id/badge",
      key: "steward",
      to: CITY,
      at: NOW - 20_000,
      body: { title: "Steward" },
    });
    await device.settle();
    const initialCount = device.records().length;

    const missingSpaceBook = await model.commands.book.run({
      space: "missing-space",
      start: NOW + 5 * HOUR,
      end: NOW + 6 * HOUR,
      title: "Valid Title",
    });
    expect(missingSpaceBook.ok).toBe(false);
    if (!missingSpaceBook.ok) {
      expect(missingSpaceBook.error.code).toBe("not_found");
      expect(missingSpaceBook.error.nextStep).toBeTruthy();
    }

    const badRangeBook = await model.commands.book.run({
      space: "sp-studio",
      start: NOW + 6 * HOUR,
      end: NOW + 6 * HOUR,
      title: "Zero Length",
    });
    expect(badRangeBook.ok).toBe(false);
    if (!badRangeBook.ok) {
      expect(badRangeBook.error.code).toBe("invalid");
      expect(badRangeBook.error.field).toBe("end");
      expect(badRangeBook.error.nextStep).toBeTruthy();
    }

    const blankTitleBook = await model.commands.book.run({
      space: "sp-studio",
      start: NOW + 5 * HOUR,
      end: NOW + 6 * HOUR,
      title: "   ",
    });
    expect(blankTitleBook.ok).toBe(false);
    if (!blankTitleBook.ok) {
      expect(blankTitleBook.error.code).toBe("invalid");
      expect(blankTitleBook.error.field).toBe("title");
      expect(blankTitleBook.error.nextStep).toBeTruthy();
    }

    const conflictBook = await model.commands.book.run({
      space: "sp-studio",
      start: NOW + 2 * HOUR,
      end: NOW + 3 * HOUR,
      title: "Overlap",
    });
    expect(conflictBook.ok).toBe(false);
    if (!conflictBook.ok) {
      expect(conflictBook.error.code).toBe("conflict");
      expect(conflictBook.error.nextStep).toBeTruthy();
    }

    const missingRemove = await model.commands.removeSpace.run({ id: "missing-space" });
    expect(missingRemove.ok).toBe(false);
    if (!missingRemove.ok) {
      expect(missingRemove.error.code).toBe("not_found");
      expect(missingRemove.error.nextStep).toBeTruthy();
    }

    const blankSpaceName = await model.commands.saveSpace.run({ name: "  ", kind: "room", rule: "direct" });
    expect(blankSpaceName.ok).toBe(false);
    if (!blankSpaceName.ok) {
      expect(blankSpaceName.error.code).toBe("invalid");
      expect(blankSpaceName.error.field).toBe("name");
    }

    const missingCancel = await model.commands.cancel.run({ id: "missing-hold" });
    expect(missingCancel.ok).toBe(false);
    if (!missingCancel.ok) {
      expect(missingCancel.error.code).toBe("not_found");
      expect(missingCancel.error.nextStep).toBeTruthy();
    }

    const missingCheckIn = await model.commands.checkIn.run({ id: "missing-hold" });
    expect(missingCheckIn.ok).toBe(false);
    if (!missingCheckIn.ok) expect(missingCheckIn.error.code).toBe("not_found");

    const badQrCheckIn = await model.commands.checkIn.run({ id: `${BOB}~h-bob`, qrToken: "not-a-valid-token" });
    expect(badQrCheckIn.ok).toBe(false);
    if (!badQrCheckIn.ok) {
      expect(badQrCheckIn.error.code).toBe("invalid");
      expect(badQrCheckIn.error.field).toBe("qrToken");
    }

    const missingQrSpace = await model.commands.venueQr.run({ space: "missing-space" });
    expect(missingQrSpace.ok).toBe(false);
    if (!missingQrSpace.ok) expect(missingQrSpace.error.code).toBe("not_found");

    const blankBadge = await model.commands.saveBadge.run({ title: "  " });
    expect(blankBadge.ok).toBe(false);
    if (!blankBadge.ok) expect(blankBadge.error.code).toBe("invalid");

    const missingBadgeGrant = await model.commands.grantBadge.run({ badge: "missing-badge", subject: BOB });
    expect(missingBadgeGrant.ok).toBe(false);
    if (!missingBadgeGrant.ok) expect(missingBadgeGrant.error.code).toBe("not_found");

    const missingBadgeRevoke = await model.commands.revokeBadge.run({ badge: "missing-badge", subject: BOB });
    expect(missingBadgeRevoke.ok).toBe(false);
    if (!missingBadgeRevoke.ok) expect(missingBadgeRevoke.error.code).toBe("not_found");

    device.as(CHARLIE, [], true);
    await device.settle();

    const forbiddenOutcomes = await Promise.all([
      model.commands.saveSpace.run({ name: "Unauthorized Room", kind: "room", rule: "direct" }),
      model.commands.removeSpace.run({ id: "sp-studio" }),
      model.commands.cancel.run({ id: `${BOB}~h-bob` }),
      model.commands.venueQr.run({ space: "sp-studio" }),
      model.commands.saveBadge.run({ title: "Unauthorized Role" }),
      model.commands.grantBadge.run({ badge: "steward", subject: BOB }),
      model.commands.revokeBadge.run({ badge: "steward", subject: BOB }),
    ]);

    for (const out of forbiddenOutcomes) {
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("forbidden");
        expect(out.error.nextStep).toBeTruthy();
      }
    }

    expect(device.records().length).toBe(initialCount);
    device.dispose();
  });

  test("spaces.list and spaces.show support deterministic limit and cursor pagination", async () => {
    const { device, model } = setup();
    await device.settle();
    const s1 = await model.commands.saveSpace.run({ name: "Room One", kind: "room", rule: "direct" });
    device.tick(1000);
    const s2 = await model.commands.saveSpace.run({ name: "Room Two", kind: "room", rule: "direct" });
    device.tick(1000);
    const s3 = await model.commands.saveSpace.run({ name: "Room Three", kind: "room", rule: "direct" });
    expect(s1.ok && s2.ok && s3.ok).toBe(true);
    if (!s1.ok) return;
    await device.settle();

    device.tick(1000);
    await model.commands.book.run({ space: s1.data.id, start: NOW + HOUR, end: NOW + 2 * HOUR, title: "Slot 1" });
    device.tick(1000);
    await model.commands.book.run({ space: s1.data.id, start: NOW + 3 * HOUR, end: NOW + 4 * HOUR, title: "Slot 2" });
    await device.settle();

    const list1 = await model.commands.list.run({ limit: 2 });
    expect(list1.ok).toBe(true);
    if (list1.ok) {
      expect(list1.data.spaces).toHaveLength(2);
      expect(list1.data.nextCursor).toBe("2");
      const list2 = await model.commands.list.run({ limit: 2, cursor: list1.data.nextCursor ?? "" });
      expect(list2.ok).toBe(true);
      if (list2.ok) {
        expect(list2.data.spaces).toHaveLength(1);
        expect(list2.data.nextCursor).toBeUndefined();
      }
    }

    const show1 = await model.commands.show.run({ id: s1.data.id, limit: 1 });
    expect(show1.ok).toBe(true);
    if (show1.ok) {
      expect(show1.data.holds).toHaveLength(1);
      expect(show1.data.nextCursor).toBeTruthy();
      const show2 = await model.commands.show.run({ id: s1.data.id, limit: 1, cursor: show1.data.nextCursor ?? "" });
      expect(show2.ok).toBe(true);
      if (show2.ok) {
        expect(show2.data.holds).toHaveLength(1);
        expect(show2.data.nextCursor).toBeUndefined();
      }
    }
    device.dispose();
  });
});

test("declared booking fields validate capacity, keep the purpose, and return the actual review state", async () => {
  const {
    device,
    model: { commands, sources },
  } = setup();
  try {
    await device.settle();
    expect(readInteraction(commands.book.args)?.fields.attendees).toMatchObject({ control: "stepper", min: 1 });
    expect(readInteraction(commands.uploadPhoto.args)?.fields.bytes).toMatchObject({ control: "file", maxBytes: 4_000_000 });
    const room = await unwrapOutcome(
      commands.saveSpace.run({ name: "Reading room", kind: "room", category: "studio", rule: "review", cap: 4, place: "Garden" }),
    );
    device.as(BOB, [], true);
    await device.settle();
    const args = { space: room.id, start: NOW + 2 * HOUR, end: NOW + 3 * HOUR, title: "Book club", note: "Bring books" };
    for (const attendees of [0, 5])
      expect(await commands.book.run({ ...args, attendees })).toMatchObject({ ok: false, error: { field: "attendees" } });
    expect((await commands.book.run({ ...args, attendees: 2, note: "A".repeat(400) })).ok).toBe(false);
    expect(sources.board.getSnapshot().holds).toHaveLength(0);
    const env = { app: "spaces", idempotencyKey: "room-1" };
    const booked = await unwrapOutcome(commands.book.run({ ...args, attendees: 4 }, env));
    expect(booked).toMatchObject({ standing: "wait", attendees: 4 });
    expect(await unwrapOutcome(commands.book.run({ ...args, attendees: 4 }, env))).toEqual(booked);
    expect(sources.board.getSnapshot().holds).toHaveLength(1);
    expect(sources.board.getSnapshot().holds[0]?.note).toContain("Bring books");
    expect(sources.board.getSnapshot().holds[0]?.note).toContain("4");
    device.as(ADA, ["coordinator"], true);
    await device.settle();
    expect((await commands.approve.run({ id: booked.id })).ok).toBe(true);
    await device.settle();
    expect(await commands.book.run(args)).toMatchObject({ ok: false, error: { code: "conflict" } });
  } finally {
    device.dispose();
  }
});

test("photo commands reject empty files and non-image attachments before writing", async () => {
  const {
    device,
    model: { commands },
  } = setup();
  try {
    await device.settle();
    expect(await commands.uploadPhoto.run({ bytes: new Uint8Array([1]), type: "application/pdf" })).toMatchObject({
      ok: false,
      error: { code: "invalid" },
    });
    expect(await commands.uploadPhoto.run({ bytes: new Uint8Array(), type: "image/png" })).toMatchObject({
      ok: false,
      error: { code: "invalid" },
    });
    expect(device.files.size).toBe(0);
  } finally {
    device.dispose();
  }
});
