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

  test("enforces forbidden for non-curators across all write commands and not_found on missing targets with zero writes", async () => {
    const { device, model } = setup();
    device.seed(CUR, {
      type: "form/def",
      key: `host-apply:${CITY}`,
      to: CITY,
      at: NOW - 80_000,
      body: {
        scope: "host-apply",
        target: CITY,
        title: "Host application",
        open: true,
        fields: [{ id: "bio", kind: "text", label: "About you", required: true }],
      },
    });
    device.seed(VIS, {
      type: "form/entry",
      key: "app-1",
      to: CITY,
      at: NOW - 40_000,
      body: {
        form: `host-apply:${CITY}`,
        target: CITY,
        answers: { bio: "Hosting workshops" },
        at: NOW - 40_000,
      },
    });
    await device.settle();
    const initialCount = device.records().length;

    const missingOutcomes = await Promise.all([
      model.commands.approve.run({ ids: ["missing-ev"] }),
      model.commands.reject.run({ ids: ["missing-ev"], reason: "Missing" }),
      model.commands.bin.run({ id: "missing-ev", on: true }),
      model.commands.setHosts.run({ id: "missing-ev", hosts: [VIS] }),
      model.commands.reviewApplication.run({ id: "missing-app", status: "ok" }),
    ]);

    for (const out of missingOutcomes) {
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("not_found");
        expect(out.error.nextStep).toBeTruthy();
      }
    }
    expect(device.records().length).toBe(initialCount);

    device.as(BOB, [], true);
    await device.settle();

    const forbiddenOutcomes = await Promise.all([
      model.commands.review.run({ id: `${VIS}~talk`, decision: "approve" }),
      model.commands.approve.run({ ids: [`${VIS}~talk`] }),
      model.commands.reject.run({ ids: [`${VIS}~talk`], reason: "No" }),
      model.commands.bin.run({ id: `${VIS}~talk`, on: true }),
      model.commands.setHosts.run({ id: `${VIS}~talk`, hosts: [VIS] }),
      model.commands.addPlace.run({ name: "Annex" }),
      model.commands.removePlace.run({ name: "Annex" }),
      model.commands.setAllowVisitors.run({ on: true }),
      model.commands.reviewApplication.run({ id: `${VIS}~app-1`, status: "ok" }),
      model.commands.setFormOpen.run({ scope: "host-apply", target: CITY, open: false }),
    ]);

    for (const out of forbiddenOutcomes) {
      expect(out.ok).toBe(false);
      if (!out.ok) {
        expect(out.error.code).toBe("forbidden");
        expect(out.error.nextStep).toBeTruthy();
      }
    }
    expect(device.records().length).toBe(initialCount);

    device.as(CUR, ["curator"], true);
    await device.settle();
    const reviewedApp = await model.commands.reviewApplication.run({ id: `${VIS}~app-1`, status: "ok", note: "Welcome" });
    expect(reviewedApp.ok).toBe(true);
    device.dispose();
  });

  test("curate inbox, list, and applications paginate via limit and cursor", async () => {
    const { device, model } = setup();
    device.seed(VIS, {
      type: "ev/event",
      key: "workshop",
      to: CITY,
      at: NOW - 40_000,
      body: { title: "ZK Workshop", start: NOW + 8 * HOUR, end: NOW + 10 * HOUR, place: "Lab", about: "Circuits" },
    });
    device.seed(CUR, {
      type: "form/def",
      key: `host-apply:${CITY}`,
      to: CITY,
      at: NOW - 80_000,
      body: {
        scope: "host-apply",
        target: CITY,
        title: "Host application",
        open: true,
        fields: [{ id: "bio", kind: "text", label: "About you", required: true }],
      },
    });
    for (let i = 0; i < 3; i++) {
      device.seed(`did:zu:applicant${i}`, {
        type: "form/entry",
        key: `app-${i}`,
        to: CITY,
        at: NOW - 30_000 + i * 1_000,
        body: {
          form: `host-apply:${CITY}`,
          target: CITY,
          answers: { bio: `Applicant ${i}` },
          at: NOW - 30_000 + i * 1_000,
        },
      });
    }
    await device.settle();

    for (const spec of Object.values(model.commands)) {
      expect(spec.ret).toBeDefined();
    }

    const in1 = await model.commands.inbox.run({ limit: 2 });
    expect(in1.ok).toBe(true);
    if (!in1.ok) return;
    expect(in1.data.events).toHaveLength(2);
    expect(in1.data.nextCursor).toBeTruthy();
    const in2 = await model.commands.inbox.run({ limit: 2, cursor: in1.data.nextCursor ?? "" });
    expect(in2.ok).toBe(true);
    if (!in2.ok) return;
    expect(in2.data.events).toHaveLength(1);
    expect(in2.data.nextCursor).toBeUndefined();

    const ls1 = await model.commands.list.run({ limit: 2 });
    expect(ls1.ok).toBe(true);
    if (!ls1.ok) return;
    expect(ls1.data.events).toHaveLength(2);
    expect(ls1.data.nextCursor).toBeTruthy();
    const ls2 = await model.commands.list.run({ limit: 2, cursor: ls1.data.nextCursor ?? "" });
    expect(ls2.ok).toBe(true);
    if (!ls2.ok) return;
    expect(ls2.data.events).toHaveLength(1);
    expect(ls2.data.nextCursor).toBeUndefined();

    const ap1 = await model.commands.applications.run({ limit: 2 });
    expect(ap1.ok).toBe(true);
    if (!ap1.ok) return;
    expect(ap1.data.applications).toHaveLength(2);
    expect(ap1.data.nextCursor).toBeTruthy();
    const ap2 = await model.commands.applications.run({ limit: 2, cursor: ap1.data.nextCursor ?? "" });
    expect(ap2.ok).toBe(true);
    if (!ap2.ok) return;
    expect(ap2.data.applications).toHaveLength(1);
    expect(ap2.data.nextCursor).toBeUndefined();

    device.dispose();
  });
});
