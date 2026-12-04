import { defaultEventFeedbackDef, defaultHostApplyDef, formDefKey } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { EventsModel, SubmitEventFormOptions } from "../src/model.ts";
import { modelOn } from "./drive.ts";

const submit = (api: EventsModel, options: SubmitEventFormOptions) => {
  if (!api.submitForm) throw new Error("submitForm unavailable");
  return api.submitForm(options);
};

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const MEMBER = "did:zu:member";
const VISITOR = "did:zu:visitor";
const NOW = Date.UTC(2026, 10, 20, 14, 0);

const eventBody = (title: string) => ({
  title,
  start: NOW - 7_200_000,
  end: NOW - 3_600_000,
  place: "大草坪",
  about: "",
});

test("members and visitors submit post-event feedback offline/online and see live folded records", async () => {
  const device = start(events, { me: HOST, roles: [], residents: [COORD, HOST, MEMBER], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 90_000, body: eventBody("声景共创") });
  const api = await modelOn(device);
  const evId = `${HOST}~k1`;
  const def = defaultEventFeedbackDef(evId, "声景共创");

  device.as(VISITOR);
  const res = await submit(api, {
    def,
    answers: {
      overall: 5,
      communication: 4,
      support: 5,
      highlights: "设备齐全",
      issues: "",
    },
  });
  expect(res.id).toBe(`${VISITOR}~${formDefKey("event-feedback", evId)}`);
  const snap = api.sources.forms?.getSnapshot();
  expect(snap?.loaded).toBe(true);
  expect(snap?.entries).toHaveLength(1);
  expect(snap?.entries[0]).toMatchObject({
    by: VISITOR,
    target: evId,
    scope: "event-feedback",
    pending: false,
    answers: { overall: 5, communication: 4, support: 5, highlights: "设备齐全" },
  });

  device.online(false);
  device.as(MEMBER);
  await submit(api, {
    def,
    answers: { overall: 4, communication: 5, support: 4 },
  });
  const after = api.sources.forms?.getSnapshot();
  expect(after?.entries).toHaveLength(2);
  expect(after?.entries.find((x) => x.by === MEMBER)?.pending).toBe(true);

  device.online(true);
  await device.settle();
  expect(api.sources.forms?.getSnapshot().entries.find((x) => x.by === MEMBER)?.pending).toBe(false);
});

test("closed form/def authored by host blocks feedback while unauthorized def is ignored", async () => {
  const device = start(events, { me: VISITOR, residents: [COORD, HOST, MEMBER], now: NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 90_000, body: eventBody("城市夜聊") });
  const evId = `${HOST}~k1`;
  const def = defaultEventFeedbackDef(evId, "城市夜聊");

  const fields = def.fields.map((f) => ({
    id: f.id,
    kind: f.kind,
    label: f.label,
    ...(f.required !== undefined ? { required: f.required } : {}),
    ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
    ...(f.options !== undefined ? { options: [...f.options] } : {}),
  }));

  device.seed(VISITOR, {
    type: "form/def",
    key: def.id,
    to: CITY,
    at: NOW - 10_000,
    body: { scope: "event-feedback", target: evId, title: "篡改", open: false, fields },
  });
  const api = await modelOn(device);
  await submit(api, { def, answers: { overall: 5, communication: 5, support: 5 } });
  expect(api.sources.forms?.getSnapshot().entries).toHaveLength(1);

  device.seed(HOST, {
    type: "form/def",
    key: def.id,
    to: CITY,
    at: NOW + 1000,
    body: { scope: "event-feedback", target: evId, title: "城市夜聊", open: false, fields },
  });
  device.as(MEMBER);
  await device.settle();
  await expect(submit(api, { def, answers: { overall: 5, communication: 5, support: 5 } })).rejects.toThrow("This form is closed.");
});

test("host application submits cleanly under dead-host hangHost and reflects only valid office review", async () => {
  const device = start(events, { me: VISITOR, residents: [COORD], offline: true, hangHost: true, now: NOW });
  device.office("coordinator", [COORD]);
  const api = device.model<EventsModel>("events");
  const def = defaultHostApplyDef(CITY);

  const written = await submit(api, {
    def,
    answers: {
      name: "Vee",
      contact: { channel: "WhatsApp", value: "+66810002222" },
      background: "Hosted 4 co-living dinners",
      topic: "Chiang Mai Audio Storytelling",
      link: "https://example.org/vee",
    },
  });

  expect(api.sources.forms?.getSnapshot().entries[0]).toMatchObject({
    id: written.id,
    by: VISITOR,
    scope: "host-apply",
    status: "wait",
    pending: true,
  });

  device.seed("did:zu:stranger", {
    type: "form/review",
    key: written.id,
    to: CITY,
    at: NOW + 100,
    body: { entry: written.id, status: "no", note: "Fake rejection" },
  });
  device.seed(COORD, {
    type: "form/review",
    key: written.id,
    to: CITY,
    at: NOW + 200,
    body: { entry: written.id, status: "ok", note: "WhatsApp confirmed" },
  });
  await device.settle();

  expect(api.sources.forms?.getSnapshot().entries[0]).toMatchObject({
    status: "ok",
    note: "WhatsApp confirmed",
    reviewBy: COORD,
  });
});

test("submitting form without identity asks store for identity on demand instead of pre-blocking", async () => {
  const device = start(events, { me: "", residents: [COORD], now: NOW });
  const api = await modelOn(device);
  await expect(
    submit(api, {
      def: defaultHostApplyDef(CITY),
      answers: {
        name: "Anon",
        contact: { channel: "Email", value: "anon@example.org" },
        background: "Organized salons",
        topic: "Open Lab",
      },
    }),
  ).rejects.toMatchObject({ word: "auth" });
  expect(device.askedForIdentity).toBe(1);
});
