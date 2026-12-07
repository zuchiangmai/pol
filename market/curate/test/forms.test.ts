import { defaultHostApplyDef, formDefKey, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as curate from "../src/index.ts";
import type { CurateModel } from "../src/model.ts";

const CITY = "did:zu:city";
const CURATOR = "did:zu:curator";
const HOST = "did:zu:host";
const VISITOR = "did:zu:visitor";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 20, 14, 0);

test("curate aggregates per-event post-event feedback scores, response counts, and detailed entries", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], now: NOW });
  const evA = `${HOST}~evA`;
  const evB = `${HOST}~evB`;
  device.seed(GUEST, {
    type: "form/entry",
    key: `event-feedback:${evA}`,
    to: CITY,
    at: NOW - 10_000,
    body: {
      form: formDefKey("event-feedback", evA),
      target: evA,
      answers: { overall: 5, communication: 4, support: 5, highlights: "Great host", issues: "Room warm" },
      at: NOW - 10_000,
    },
  });
  device.seed(VISITOR, {
    type: "form/entry",
    key: `event-feedback:${evA}`,
    to: CITY,
    at: NOW - 5_000,
    body: {
      form: formDefKey("event-feedback", evA),
      target: evA,
      answers: { overall: 4, communication: 5, support: 3 },
      at: NOW - 5_000,
    },
  });
  device.seed(HOST, {
    type: "form/entry",
    key: `event-feedback:${evB}`,
    to: CITY,
    at: NOW - 2_000,
    body: {
      form: formDefKey("event-feedback", evB),
      target: evB,
      answers: { overall: 3, communication: 3, support: 4 },
      at: NOW - 2_000,
    },
  });

  await device.settle();
  const model = device.model<CurateModel>("curate");
  const forms = model.sources.forms?.getSnapshot();
  expect(forms?.loaded).toBe(true);
  expect(forms?.feedback).toHaveLength(2);

  const summaryA = forms?.feedback.find((f) => f.target === evA);
  expect(summaryA?.count).toBe(2);
  expect(summaryA?.averages).toEqual({ overall: 4.5, communication: 4.5, support: 4 });
  expect(summaryA?.entries.map((e) => e.by)).toEqual([VISITOR, GUEST]);

  const summaryB = forms?.feedback.find((f) => f.target === evB);
  expect(summaryB?.count).toBe(1);
  expect(summaryB?.averages).toEqual({ overall: 3, communication: 3, support: 4 });
});

test("curate reviews host applications with status and note, offline/hangHost safe, and rejects non-officers", async () => {
  const device = start(curate, { me: CURATOR, roles: ["curator"], residents: [CURATOR, HOST], offline: true, hangHost: true, now: NOW });
  const entryKey = "app-1";
  const entryId = `${VISITOR}~${entryKey}`;

  device.seed(VISITOR, {
    type: "form/entry",
    key: entryKey,
    to: CITY,
    at: NOW - 30_000,
    body: {
      form: formDefKey("host-apply", CITY),
      target: CITY,
      answers: {
        name: "Lin",
        contact: { channel: "WhatsApp", value: "+66812340000" },
        background: "Led 3 craft meetups",
        topic: "Natural Dye Workshop",
      },
      at: NOW - 30_000,
    },
  });
  device.seed(GUEST, {
    type: "form/review",
    key: entryId,
    to: CITY,
    at: NOW - 10_000,
    body: { entry: entryId, status: "no", note: "Ignored non-officer review" },
  });
  await device.settle();

  const model = device.model<CurateModel>("curate");
  expect(model.sources.forms?.getSnapshot().applications[0]).toMatchObject({
    id: entryId,
    status: "wait",
    note: "",
  });

  device.as(HOST);
  await expect(unwrapOutcome(model.commands.reviewApplication.run({ id: entryId, status: "ok", note: "Unauthorized" }))).rejects.toThrow(
    "Only coordinators and curators can open this.",
  );

  device.as(CURATOR, ["curator"]);
  const ok = await model.commands.reviewApplication.run({ id: entryId, status: "ok", note: "Verified on WhatsApp call" });
  expect(ok.ok).toBe(true);
  expect(model.sources.forms?.getSnapshot().online).toBe(false);
  expect(model.sources.forms?.getSnapshot().applications[0]).toMatchObject({
    id: entryId,
    status: "ok",
    note: "Verified on WhatsApp call",
    reviewBy: CURATOR,
  });

  device.online(true);
  await device.settle();
  expect(model.sources.forms?.getSnapshot().online).toBe(true);

  const def = defaultHostApplyDef(CITY);
  await unwrapOutcome(
    model.commands.setFormOpen.run({ scope: def.scope, target: def.target, open: false, title: def.title, fields: def.fields }),
  );
  await device.settle();
  expect(model.sources.forms?.getSnapshot().defs.get(def.id)?.open).toBe(false);

  device.online(false);
  const evDef = {
    scope: "event-feedback" as const,
    target: `${HOST}~evOffline`,
    title: "Offline Salon",
    fields: [],
  };
  await unwrapOutcome(model.commands.setFormOpen.run({ ...evDef, open: false }));
  await device.settle();
  expect(model.sources.forms?.getSnapshot().online).toBe(false);
  expect(model.sources.forms?.getSnapshot().defs.get(formDefKey("event-feedback", evDef.target))?.open).toBe(false);
});
