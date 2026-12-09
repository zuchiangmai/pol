import { cell, type DomainCalendarSnap, derive } from "@pol/app-kit";
import { readingsAsked, start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as archiveApp from "../../archive/src/index.ts";
import * as eventsApp from "../../events/src/index.ts";
import * as plazaApp from "../src/index.ts";
import type { Plaza, PlazaModel } from "../src/model.ts";
import { type ArchiveDomainSnap, CITY_CARD_KEY, CITY_CARD_TYPE } from "../src/units.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const RES = "did:zu:res";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const OLD_HOST = "a".repeat(64);
const OLD_AUTHOR = "b".repeat(64);

function seedRichCity(device: TestDevice): void {
  device.seed(CITY, { type: CITY_CARD_TYPE, key: CITY_CARD_KEY, to: CITY, body: { name: "Zuzalu ChiangMai" } });
  device.seed(HOST, {
    type: "ev/event",
    key: "opening",
    to: CITY,
    body: { title: "Opening Summit", start: NOW - DAY, end: NOW - DAY + 2 * HOUR, place: "Main Hall", about: "Kickoff", state: "ended" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "next-talk",
    to: CITY,
    body: { title: "Upcoming Salon", start: NOW + 2 * DAY, end: NOW + 2 * DAY + HOUR, place: "Tea Room", about: "" },
  });
  device.seed(CITY, {
    type: "v02/link",
    key: OLD_AUTHOR,
    to: CITY,
    at: NOW - 3 * DAY,
    body: { id: OLD_AUTHOR, did: RES },
  });
  device.seed(CITY, {
    type: "ev/event",
    key: "v02-eth",
    to: CITY,
    body: {
      title: "ETHChiangmai 2026",
      start: NOW - 3 * DAY,
      end: NOW - 3 * DAY + 2 * HOUR,
      place: "4Seas",
      about: "",
      v02: { id: "v02-ev-1", at: NOW - 3 * DAY, by: OLD_HOST, key: "eth26", from: ["v02-ev-1"], listed: true },
    },
  });

  device.seed(RES, {
    type: "arc/file",
    key: "img1",
    to: CITY,
    at: NOW - HOUR,
    body: {
      kind: "image",
      title: "Stage Shot",
      event: `${HOST}~opening`,
      file: { cid: "bafkreistage1", type: "image/webp", size: 1024 },
      w: 1200,
      h: 800,
    },
  });
  device.seed(RES, {
    type: "arc/file",
    key: "img-hidden",
    to: CITY,
    at: NOW - HOUR,
    body: {
      kind: "image",
      title: "Hidden Shot",
      event: `${HOST}~opening`,
      file: { cid: "bafkreihidden1", type: "image/webp", size: 1024 },
      w: 1200,
      h: 800,
    },
  });
  device.seed(HOST, { type: "arc/hide", key: `${RES}~img-hidden`, to: CITY, body: {} });
  device.seed(RES, {
    type: "arc/file",
    key: "img-priv",
    to: CITY,
    at: NOW - HOUR,
    body: {
      kind: "image",
      title: "Private Shot",
      event: `${HOST}~opening`,
      file: { cid: "bafkreipriv1", type: "image/webp", size: 1024 },
      w: 1200,
      h: 800,
      private: true,
    },
  });
  device.seed(RES, {
    type: "arc/file",
    key: "conn-img",
    to: CITY,
    at: NOW - 2 * DAY,
    body: {
      kind: "image",
      title: "IMG_0002",
      file: { cid: "bafkreiconn2", type: "image/jpeg", size: 1024 },
      w: 1200,
      h: 800,
    },
  });
  device.seed(HOST, {
    type: "arc/connect",
    key: `${RES}~conn-img`,
    to: CITY,
    at: NOW - 2 * DAY + 1000,
    body: { chan: `did:v02:${OLD_HOST}~eth26`, to: `${RES}~conn-img` },
  });
  device.seed(RES, {
    type: "arc/edit",
    key: `${RES}~conn-img`,
    to: CITY,
    at: NOW - 2 * DAY + 2000,
    body: { title: "ETH Keynote Stage" },
  });
  device.seed(RES, {
    type: "arc/deck",
    key: "deck1",
    to: CITY,
    at: NOW - DAY,
    body: {
      title: "Protocol Slides",
      pages: 10,
      files: [{ cid: "bafkreideckpdf", type: "application/pdf", size: 2048 }],
      cover: { cid: "bafkreideckcover", type: "image/webp", size: 512, w: 1280, h: 720 },
      event: `${HOST}~opening`,
    },
  });
  device.seed(RES, {
    type: "arc/item",
    key: "note1",
    to: CITY,
    at: NOW - DAY,
    body: { kind: "note", title: "Session Notes", text: "Key takeaways on commons.", event: `${HOST}~opening` },
  });
  device.seed(RES, {
    type: "arc/item",
    key: "link1",
    to: CITY,
    at: NOW - DAY,
    body: {
      kind: "link",
      title: "Reference Paper",
      url: "https://example.org/paper",
      event: `${HOST}~opening`,
      pic: { cid: "bafkreilinkpic", type: "image/webp", size: 99, w: 640, h: 400 },
    },
  });
  device.seed(RES, {
    type: "tape/take",
    key: "take-1",
    to: CITY,
    at: NOW - 2 * DAY,
    body: {
      event: `${HOST}~opening`,
      title: "Opening Summit",
      start: NOW - 2 * DAY,
      parts: [{ n: 0, file: "bafkreiaudio1", size: 1000, t0: 0, dur: 600_000, mime: "audio/webm", lv: "44" }],
      speakers: [{ sp: "1", name: "Ada" }],
    },
  });
  device.seed(RES, {
    type: "arc/item",
    key: "tape-take-1",
    to: CITY,
    at: NOW - 2 * DAY + 100,
    body: { kind: "note", title: "Recording · Vitalik Keynote", event: `${HOST}~opening` },
  });
  device.seed(HOST, {
    type: "live/report",
    key: `${HOST}~opening`,
    to: CITY,
    at: NOW - HOUR,
    body: {
      event: `${HOST}~opening`,
      title: "Opening Discussion",
      archivedAt: NOW - HOUR,
      people: 12,
      says: 18,
      agree: "Keep building local-first",
      pack: { file: "bafkreipack", size: 256 },
    },
  });
  device.seed(RES, {
    type: "site/card",
    key: "card",
    to: CITY,
    at: NOW - HOUR,
    body: { name: "Ada", bio: "Distributed systems researcher.", links: [] },
  });
  device.seed(RES, { type: "garden/name", key: "ada", to: CITY, at: NOW - HOUR, body: {} });
  device.seed(RES, { type: "site/index", key: "site", to: CITY, at: NOW - HOUR, body: { kind: "garden", root: "home" } });
  device.seed(RES, {
    type: "site/page",
    key: "home",
    to: CITY,
    at: NOW - HOUR,
    body: { title: "Ada", text: "Distributed systems researcher.", home: true },
  });
}

function normalizeSnap(snap: Plaza): Plaza {
  return {
    ...snap,
    events: snap.events.map((e) => ({
      ...e,
      photos: e.photos.map((p) => ({ ...p })),
      ...(e.materials ? { materials: e.materials.map((m) => ({ ...m })) } : {}),
    })),
  };
}

test("plaza composes over domain.events and domain.archive with zero duplicate queries and identical offline snapshot", async () => {
  const standalone = start(plazaApp, {
    me: HOST,
    city: CITY,
    roles: ["curator", "coordinator"],
    residents: [HOST, RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  seedRichCity(standalone);
  await standalone.settle();
  const aloneSnap = normalizeSnap(standalone.model<PlazaModel>("plaza").sources.plaza.getSnapshot());
  expect(aloneSnap.loaded).toBe(true);
  expect(aloneSnap.events.length).toBe(2);
  standalone.dispose();
  expect(standalone.activeUnits()).toBe(0);

  const composed = start(eventsApp, {
    me: HOST,
    city: CITY,
    roles: ["curator", "coordinator"],
    residents: [HOST, RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  seedRichCity(composed);
  archiveApp.apply(composed.ctx as never);
  await composed.settle();

  const evQueriesBefore = composed.queries.filter((q) => q.type?.startsWith("ev/") || q.type?.startsWith("sola/")).length;
  const arcQueriesBefore = composed.queries.filter(
    (q) => q.type?.startsWith("arc/") || q.type?.startsWith("tape/") || q.type === "live/report",
  ).length;

  plazaApp.apply(composed.ctx as never);
  await composed.settle();

  const evQueriesAfter = composed.queries.filter((q) => q.type?.startsWith("ev/") || q.type?.startsWith("sola/")).length;
  const arcQueriesAfter = composed.queries.filter(
    (q) => q.type?.startsWith("arc/") || q.type?.startsWith("tape/") || q.type === "live/report",
  ).length;
  expect(evQueriesAfter).toBe(evQueriesBefore);
  expect(arcQueriesAfter).toBe(arcQueriesBefore);

  const plazaModel = composed.model<PlazaModel>("plaza");
  const composedSnap = normalizeSnap(plazaModel.sources.plaza.getSnapshot());
  expect(composedSnap).toEqual(aloneSnap);

  const listed = await plazaModel.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.events.map((e) => e.id)).toEqual(aloneSnap.events.map((e) => e.id));
  }
  const shown = await plazaModel.commands.show.run({ id: `${HOST}~opening` });
  expect(shown.ok).toBe(true);
  if (shown.ok) {
    expect(shown.data.event?.title).toBe("Opening Summit");
  }

  composed.dispose();
  expect(composed.activeUnits()).toBe(0);

  const writable = start(
    {
      grants: plazaApp.grants,
      apply(ctx) {
        eventsApp.apply(ctx as never);
        archiveApp.apply(ctx as never);
        plazaApp.apply(ctx as never);
      },
    },
    {
      me: HOST,
      city: CITY,
      roles: ["curator", "coordinator"],
      residents: [HOST, RES],
      now: NOW,
      offline: true,
      hangHost: true,
    },
  );
  seedRichCity(writable);
  await writable.settle();
  const wModel = writable.model<PlazaModel>("plaza");
  const pinned = await wModel.commands.pin.run({ id: `${HOST}~opening`, on: true });
  expect(pinned.ok).toBe(true);
  expect(wModel.sources.plaza.getSnapshot().events[0]?.pinned).toBe(true);
  writable.dispose();
  expect(writable.activeUnits()).toBe(0);
});

test("plaza supports partial domain composition (domain.events only, or domain.archive only)", async () => {
  const onlyEvents = start(eventsApp, {
    me: HOST,
    city: CITY,
    roles: ["curator"],
    residents: [HOST, RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  seedRichCity(onlyEvents);
  await onlyEvents.settle();
  const evBefore = onlyEvents.queries.filter((q) => q.type?.startsWith("ev/")).length;
  plazaApp.apply(onlyEvents.ctx as never);
  await onlyEvents.settle();
  expect(onlyEvents.queries.filter((q) => q.type?.startsWith("ev/")).length).toBe(evBefore);
  expect(onlyEvents.model<PlazaModel>("plaza").sources.plaza.getSnapshot().events.length).toBe(2);
  onlyEvents.dispose();
  expect(onlyEvents.activeUnits()).toBe(0);

  const onlyArchive = start(archiveApp, {
    me: HOST,
    city: CITY,
    roles: ["curator"],
    residents: [HOST, RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  seedRichCity(onlyArchive);
  await onlyArchive.settle();
  const arcBefore = onlyArchive.queries.filter((q) => q.type?.startsWith("arc/") || q.type?.startsWith("tape/")).length;
  plazaApp.apply(onlyArchive.ctx as never);
  await onlyArchive.settle();
  expect(onlyArchive.queries.filter((q) => q.type?.startsWith("arc/") || q.type?.startsWith("tape/")).length).toBe(arcBefore);
  expect(readingsAsked(onlyArchive, CITY)).toContain("ev/*");
  expect(onlyArchive.model<PlazaModel>("plaza").sources.plaza.getSnapshot().events.length).toBe(2);
  onlyArchive.dispose();
  expect(onlyArchive.activeUnits()).toBe(0);
});

test("plaza commands wait for delayed domain.events/domain.archive readiness and release listeners on dispose", async () => {
  const coldCal = cell<DomainCalendarSnap>({ ready: false, happenings: [] });
  const coldArc = cell<ArchiveDomainSnap>({
    read: false,
    chans: new Map(),
    blocks: new Map(),
    tapes: new Map(),
  });

  const host = start(
    { apply() {} },
    { me: HOST, city: CITY, roles: ["curator"], residents: [HOST], now: NOW, offline: true, hangHost: true },
  );
  const provide = (host.ctx as unknown as { provide(name: string, value: object): void }).provide;
  provide("domain.events", { calendar: derive([coldCal], (s) => s) });
  provide("domain.archive", { archive: derive([coldArc], (s) => s) });
  plazaApp.apply(host.ctx as never);
  const model = host.model<PlazaModel>("plaza");

  let resolved = false;
  const pending = model.commands.list.run({}).then((res) => {
    resolved = true;
    return res;
  });
  await new Promise((r) => setTimeout(r, 10));
  expect(resolved).toBe(false);

  coldCal.set({
    ready: true,
    happenings: [
      {
        ref: `${HOST}~ev1`,
        host: HOST,
        key: "ev1",
        at: NOW - DAY,
        standing: "on",
        why: undefined,
        body: { title: "Delayed Event", start: NOW - DAY, end: NOW - DAY + HOUR, place: "Hall", about: "" },
        joined: [],
        seen: [],
      },
    ],
  });
  await new Promise((r) => setTimeout(r, 10));
  expect(resolved).toBe(false);

  coldArc.set({
    read: true,
    chans: new Map([["ch-ev1", { id: "ch-ev1", ref: `${HOST}~ev1`, kind: "event" }]]),
    blocks: new Map([
      [
        "b1",
        {
          id: "b1",
          ref: `${HOST}~n1`,
          by: HOST,
          at: NOW - HOUR,
          kind: "text",
          title: "Delayed Note",
          body: "Notes",
          url: "",
          pic: "",
          picType: "",
          desc: "",
          site: "",
          w: 0,
          h: 0,
          take: "",
          dur: 0,
          event: "ch-ev1",
          in: [{ chan: "ch-ev1", at: NOW - HOUR }],
          state: "open",
          private: false,
          pending: false,
        },
      ],
    ]),
    tapes: new Map(),
  });

  const out = await pending;
  expect(out.ok).toBe(true);
  if (out.ok) {
    expect(out.data.events.map((e) => e.title)).toEqual(["Delayed Event"]);
  }

  host.dispose();
  expect(host.activeUnits()).toBe(0);

  const coldCal2 = cell<DomainCalendarSnap>({ ready: false, happenings: [] });
  const coldArc2 = cell<ArchiveDomainSnap>({ read: false, chans: new Map(), blocks: new Map(), tapes: new Map() });
  let activeSubs = 0;
  const trackedCal = {
    getSnapshot: () => coldCal2.getSnapshot(),
    subscribe: (fn: () => void) => {
      activeSubs += 1;
      const off = coldCal2.subscribe(fn);
      return () => {
        activeSubs -= 1;
        off();
      };
    },
  };
  const trackedArc = {
    getSnapshot: () => coldArc2.getSnapshot(),
    subscribe: (fn: () => void) => {
      activeSubs += 1;
      const off = coldArc2.subscribe(fn);
      return () => {
        activeSubs -= 1;
        off();
      };
    },
  };

  const abortHost = start(
    { apply() {} },
    { me: HOST, city: CITY, roles: ["curator"], residents: [HOST], now: NOW, offline: true, hangHost: true },
  );
  const abortProvide = (abortHost.ctx as unknown as { provide(name: string, value: object): void }).provide;
  abortProvide("domain.events", { calendar: trackedCal });
  abortProvide("domain.archive", { archive: trackedArc });
  plazaApp.apply(abortHost.ctx as never);
  const abortModel = abortHost.model<PlazaModel>("plaza");
  const inflight = abortModel.commands.list.run({});
  await new Promise((r) => setTimeout(r, 10));
  expect(activeSubs).toBeGreaterThan(0);

  abortHost.dispose();
  await inflight;
  expect(activeSubs).toBe(0);
  expect(abortHost.activeUnits()).toBe(0);
});
