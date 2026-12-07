import { type FakeService, start, type TestDevice } from "@pol/app-kit/testing";
import type { ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import * as sola from "../src/index.ts";
import type { SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ADA = "did:zu:ada";
const CY = "did:zu:cy";
const BOB = "did:zu:vic";
const DAY = 86_400_000;
const HOUR = 3_600_000;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const titleOf = (input: ValueMap | undefined): string => String((input?.event as ValueMap | undefined)?.title);

function service() {
  const pushed: ValueMap[] = [];
  let release = (): void => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered = (): void => undefined;
  const inside = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const fake: FakeService = async (call, input) => {
    if (call === "state") return { on: true, broken: false, account: { id: "9", name: "city-account" } };
    if (call === "push") {
      pushed.push(input);
      if (pushed.length === 1) {
        entered();
        await gate;
      }
      const id = String(pushed.length + 4);
      return { id, url: `https://sola.day/event/detail/${id}`, status: "published" };
    }
    return {};
  };
  return { fake, pushed, inside, release };
}

function city(svc: FakeService): TestDevice {
  const device = start(sola, { me: CY, roles: ["curator"], residents: [ADA, CY], now: NOW, services: { sola: svc } });
  device.office("coordinator", [ADA]);
  device.office("curator", [CY]);
  device.seed(CY, { type: "ev/places", key: "policy", to: CITY, at: NOW - DAY, body: { allowVisitors: false } });
  device.seed(ADA, {
    type: "sola/bind",
    key: "bind",
    to: CITY,
    at: NOW - DAY,
    body: { group: "42", on: true, name: "c", nickname: "Our City" },
  });
  device.seed(CY, { type: "sola/rule", key: "rule", to: CITY, at: NOW - DAY, body: { policy: "auto", kind: "meetup", venues: [] } });
  return device;
}

test("events approved together go out one by one, each read again right before it goes: one declined while another is being sent never goes out, and every other one does, once (fix c239fde8f)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc
        .integer({ min: 2, max: 4 })
        .chain((count) => fc.tuple(fc.constant(count), fc.array(fc.boolean(), { minLength: count, maxLength: count }))),
      async ([count, declined]) => {
        const sl = service();
        const device = city(sl.fake);
        const titles = Array.from({ length: count }, (_, at) => `夜谈${at}`);
        titles.forEach((title, at) => {
          const start = NOW + DAY * (at + 1);
          device.seed(BOB, {
            type: "ev/event",
            key: `talk${at}`,
            to: CITY,
            at: NOW - 5000,
            body: { title, start, end: start + HOUR, place: "Hall A", about: "", tz: "Asia/Bangkok" },
          });
          device.seed(CY, { type: "ev/review", key: `${BOB}~talk${at}`, to: CITY, at: NOW - 3000, body: { ok: true } });
        });
        const api = device.model<SolaModel>("sola");
        const loading = api.refresh();
        await sl.inside;
        const first = titleOf(sl.pushed[0]);
        const gone = new Set(titles.filter((title, at) => title !== first && declined[at] === true));
        titles.forEach((title, at) => {
          if (gone.has(title))
            device.seed(CY, { type: "ev/review", key: `${BOB}~talk${at}`, to: CITY, at: NOW - 100, body: { ok: false } });
        });
        sl.release();
        await loading;
        await settle();
        await api.refresh();
        await settle();
        const sent = sl.pushed.map(titleOf);
        expect(new Set(sent).size).toBe(sent.length);
        expect([...sent].sort()).toEqual(titles.filter((title) => !gone.has(title)));
        expect(
          device
            .records("sola/sent")
            .map((r) => r.header.key)
            .sort(),
        ).toEqual(titles.flatMap((title, at) => (gone.has(title) ? [] : [`${BOB}~talk${at}`])));
      },
    ),
    { numRuns: 30 },
  );
});

test("in a directly booked space the newest space review decides, however two officers' reviews interleave and however often the layer is read: an approved event is listed unless the newest says no, then it is taken back and shows the decline (fix cc55bbac0)", async () => {
  const REF = `${BOB}~talk`;
  const start = NOW + DAY;
  const historyArb = fc.uniqueArray(fc.tuple(fc.integer({ min: 1, max: 50 }), fc.boolean()), { maxLength: 4, selector: ([at]) => at });
  await fc.assert(
    fc.asyncProperty(
      historyArb,
      historyArb,
      fc.array(fc.boolean(), { maxLength: 8 }),
      fc.boolean(),
      async (mine, theirs, order, oneByOne) => {
        fc.pre(mine.length + theirs.length > 0 && new Set([...mine, ...theirs].map(([at]) => at)).size === mine.length + theirs.length);
        const sl = service();
        sl.release();
        const device = city(sl.fake);
        device.seed(ADA, { type: "space/item", key: "room", to: CITY, at: NOW - DAY, body: { name: "Hall A", rule: "direct" } });
        device.seed(BOB, {
          type: "ev/event",
          key: "talk",
          to: CITY,
          at: NOW - 5000,
          body: { title: "夜谈", start, end: start + HOUR, place: "Hall A", about: "", tz: "Asia/Bangkok" },
        });
        device.seed(BOB, {
          type: "space/hold",
          key: "h1",
          to: CITY,
          at: NOW - 4000,
          body: { space: "room", start, end: start + HOUR, title: "夜谈", ref: REF },
        });
        device.seed(CY, { type: "ev/review", key: REF, to: CITY, at: NOW - 3000, body: { ok: true } });
        device.seed(CY, { type: "sola/pick", key: REF, to: CITY, at: NOW - 2000, body: { send: true } });
        const api = device.model<SolaModel>("sola");
        const queues: [string, [number, boolean][]][] = [
          [ADA, [...mine].sort(([a], [b]) => a - b)],
          [CY, [...theirs].sort(([a], [b]) => a - b)],
        ];
        const arrival: [string, number, boolean][] = [];
        for (const pick of [...order, ...Array.from({ length: mine.length + theirs.length }, () => false)]) {
          const queue = queues[pick ? 1 : 0]?.[1].length ? queues[pick ? 1 : 0] : queues.find(([, left]) => left.length > 0);
          const next = queue?.[1].shift();
          if (queue && next) arrival.push([queue[0], ...next]);
        }
        for (const [by, at, ok] of arrival) {
          device.seed(by, {
            type: "space/review",
            key: `${BOB}~h1`,
            to: CITY,
            at: NOW - 1000 + at,
            body: { ok, ...(ok ? {} : { why: "维修中" }), space: "room", start, end: start + HOUR },
          });
          if (oneByOne) {
            await api.refresh();
            await settle();
          }
        }
        await api.refresh();
        await settle();
        const newestOk = [...mine, ...theirs].sort(([a], [b]) => b - a)[0]?.[1] === true;
        const layer = api.sources.layer.getSnapshot();
        expect(layer.status?.events[REF]?.state === "sent").toBe(newestOk);
        expect(layer.events.get(REF)?.space ?? null).toEqual(newestOk ? null : expect.objectContaining({ standing: "no", why: "维修中" }));
      },
    ),
    { numRuns: 40 },
  );
});
