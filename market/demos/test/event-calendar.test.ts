import { checkUnit, type Happening, type HeldRecord } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { type Header, recordCid } from "@pol/zu";
import { expect, test } from "vitest";
import { agentEvents, calendarAt } from "../src/event-calendar.ts";
import * as demos from "../src/index.ts";
import type { DemosModel } from "../src/model.ts";
import { demosEventsUnit } from "../src/units.ts";

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 4, 12, 0);
const ME = "did:zu:me";

function event(
  key: string,
  start: number,
  end: number,
  more: Omit<Partial<Happening>, "body"> & { readonly body?: Partial<Happening["body"]> } = {},
): Happening {
  const { body, ...rest } = more;
  return {
    ref: `did:zu:host~${key}`,
    host: "did:zu:host",
    key,
    at: 0,
    body: { title: key, start, end, place: "中庭", about: "", ...body },
    standing: "on",
    why: undefined,
    joined: [],
    seen: [],
    hosts: ["did:zu:host"],
    ...rest,
  };
}

test("Agent receives only the current person's relation and canonical links, including recent past events", () => {
  const talk = event("talk", NOW - H, NOW, {
    joined: [ME, "other"],
    approved: [ME],
    pending: ["other"],
    seen: [ME],
    body: { about: "Notes", checkinCode: "secret" },
  });
  const options = { me: ME, resident: true, archive: true };
  expect(calendarAt(NOW, agentEvents([talk], options))).toEqual({
    at: NOW,
    ready: true,
    events: [
      {
        ref: talk.ref,
        title: "talk",
        place: "中庭",
        start: NOW - H,
        end: NOW,
        relation: "going",
        ended: true,
        href: "/events/talk-talk",
        archive: "/archive/e/talk-f9ac91fc1f",
      },
    ],
  });
  expect(calendarAt(NOW, agentEvents([talk], { ...options, archive: false })).events[0]).not.toHaveProperty("archive");
  expect(calendarAt(NOW, null)).toEqual({ at: NOW, ready: false, events: [] });
});

test("each tick advances the end state of ongoing and open-ended events without rebuilding routes", () => {
  const rows = agentEvents([event("ongoing", NOW - H, NOW, { body: { state: "live" } }), event("open", NOW, 0)], {
    me: ME,
    resident: true,
    archive: true,
  });
  expect(calendarAt(NOW, rows).events.map((e) => e.ended)).toEqual([false, false]);
  expect(calendarAt(NOW + 4 * H, rows).events.map((e) => e.ended)).toEqual([false, true]);
  expect(calendarAt(NOW + 24 * H, rows).events.map((e) => e.ended)).toEqual([true, true]);
});

test("Agent respects membership, link visibility, approval and manual closing", () => {
  const source = [
    event("local", NOW, NOW + H, { body: { scope: "polis" } }),
    event("hidden", NOW, NOW + H, { body: { scope: "link" } }),
    event("mine", NOW, NOW + H, { hosts: [ME], body: { scope: "link", state: "ended" } }),
    event("waiting", NOW, NOW + H, { joined: [ME], pending: [ME], approved: [], body: { scope: "link" } }),
    event("denied", NOW, NOW + H, { joined: [ME], approved: [], body: { scope: "link" } }),
    event("cancelled", NOW, NOW + H, { standing: "cancelled" }),
    event("declined", NOW, NOW + H, { standing: "declined" }),
    event("archived", NOW, NOW + H, { archived: true }),
    event("review", NOW, NOW + H, { standing: "pending" }),
  ];
  const options = { me: ME, resident: true, archive: true };
  const { events } = calendarAt(NOW, agentEvents(source, options));
  expect(events.map((e) => [e.title, e.relation, e.ended])).toEqual([
    ["local", "public", false],
    ["mine", "host", true],
    ["waiting", "pending", false],
  ]);
  expect(events.every((e) => !e.archive)).toBe(true);
  expect(agentEvents(source, { ...options, resident: false, me: "visitor" })).toEqual([]);
});

test("Demos reads only event records in this city before Events opens", () => {
  const city = "did:zu:city";
  const held = (to: string, type: string): HeldRecord => {
    const header: Header = {
      $type: "record",
      v: 1,
      by: ME,
      to,
      type,
      key: "talk",
      at: NOW,
      prev: [],
      body: null,
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body: { title: "Garden", start: NOW, end: NOW + H, place: "Room", about: "" } };
  };
  const talk = held(city, "ev/event");
  const view = checkUnit(demosEventsUnit(city), [talk], [held("did:zu:elsewhere", "ev/event"), held(city, "pod/show")]);
  expect(view.map((r) => r.cid)).toEqual([talk.cid]);
});

test("direct Demos startup gets a hosted event without a mounted calendar and drops it when access changes", async () => {
  const city = "did:zu:city";
  const device = start(demos, { me: ME, city, roles: ["coordinator"], residents: [ME], now: NOW });
  try {
    const source = device.model<DemosModel>("demos").sources.calendar;
    device.seed(ME, {
      type: "ev/event",
      key: "talk",
      to: city,
      body: { title: "Garden", start: NOW - H, end: NOW, place: "Room", about: "" },
      at: NOW - 2 * H,
    });
    device.seed(ME, { type: "ev/review", key: `${ME}~talk`, body: { ok: true }, to: city, at: NOW - H });
    await device.settle();
    const snap = calendarAt(NOW, source.getSnapshot());
    expect(snap.ready).toBe(true);
    expect(snap.events).toMatchObject([{ ref: `${ME}~talk`, relation: "host", title: "Garden", ended: true }]);
    device.as(ME, []);
    await device.settle();
    expect(source.getSnapshot()).toBeNull();
  } finally {
    device.dispose();
  }
});
