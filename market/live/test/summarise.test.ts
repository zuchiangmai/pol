import { ref, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as live from "../src/index.ts";
import type { LiveModel, Room } from "../src/model.ts";
import { freshOf, outOf } from "../src/summary.ts";

const NOW = Date.UTC(2026, 11, 8, 12, 0);
const HOUR = 3_600_000;
const CITY = "did:zu:city";
const HOST = "did:zu:host";
const CURATOR = "did:zu:curator";
const EVENT = ref(HOST, "talk");
const PEOPLE = ["did:zu:g1", "did:zu:g2", "did:zu:g3", "did:zu:g4"];

type Said = { role: string; content: string }[];
const kindOf = (m: Said): string => {
  const head = m[0]?.content ?? "";
  return head.startsWith("你归纳") ? "whole" : head.startsWith("你把") ? "sort" : head.startsWith("你从") ? "learn" : "";
};

function crowd(answer: (kind: string) => unknown, event: Record<string, unknown> = {}) {
  const asked: string[] = [];
  const device = start(live, {
    me: HOST,
    roles: [],
    residents: [HOST, ...PEOPLE],
    now: NOW,
    services: {
      ai: async (_call, input) => {
        const kind = kindOf(input.messages as Said);
        asked.push(kind);
        return { text: JSON.stringify(answer(kind)), model: "m", tokens: 10, cut: false };
      },
    },
  });
  device.office("curator", [CURATOR]);
  const body = { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "", about: "", live: true, checkin: "host" };
  device.seed(HOST, { type: "ev/event", key: "talk", to: CITY, at: NOW - 2 * HOUR, body: { ...body, ...event } });
  PEOPLE.forEach((who, i) => {
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
    device.seed(HOST, { type: "ev/seen", key: `talk~${i}`, to: CITY, at: NOW - HOUR, body: { who, event: EVENT } });
    device.seed(who, { type: "live/say", key: `s${i + 1}`, to: CITY, at: NOW - 6000 + i, body: { event: EVENT, text: `看法${i + 1}` } });
  });
  const model = device.model<LiveModel>("live");
  const room = (): Room => {
    const r = model.sources.live.getSnapshot().rooms.get(EVENT);
    if (!r) throw new Error("the room was not read");
    return r;
  };
  return { device, model, asked, room };
}

const tail = (i: number): string => ref(PEOPLE[i] ?? "", `s${i + 1}`).slice(-8);
const FIRST = { id: 0, name: "先问题", say: "", slot: 0, of: [tail(0), tail(2)] };
const SECOND = { id: 1, name: "先方案", say: "", slot: 1, of: [tail(1), tail(3)] };
const VIEW = {
  event: EVENT,
  t: NOW - 60_000,
  n: 4,
  views: [FIRST, SECOND],
  loose: [],
  full: NOW - 60_000,
  most: 2,
};
const TWO = {
  views: [
    { name: "先问题", say: "", of: [1, 3] },
    { name: "先方案", say: "", of: [2, 4] },
  ],
  skip: [],
};

test.each([
  ["a time far past when it was signed", { t: NOW + 365 * 24 * HOUR }],
  ["a time past the dates there are", { t: 8_640_000_000_000_001 }],
  ["a time before 1970", { t: -1 }],
  ["a regrouping after it was made", { full: NOW + 1000, t: NOW }],
  ["a negative count", { n: -1 }],
  ["no views allowed", { most: 0 }],
  ["more views allowed than there may be", { most: 6 }],
  ["two views with one id", { views: [FIRST, { ...SECOND, id: 0 }] }],
  ["two views with one colour", { views: [FIRST, { ...SECOND, slot: 0 }] }],
  ["a colour there is not", { views: [FIRST, { ...SECOND, slot: 7 }] }],
])("a summary with %s is passed over, and the room keeps the latest sound one", async (_name, bad) => {
  const { device, room } = crowd(() => TWO);
  device.seed(HOST, { type: "live/view", key: EVENT, to: CITY, at: NOW - 60_000, body: VIEW });
  device.seed(CURATOR, {
    type: "live/view",
    key: EVENT,
    to: CITY,
    at: NOW - 1000,
    body: { ...VIEW, t: NOW - 1000, full: NOW - 1000, ...bad },
  });
  await device.settle();
  expect(room().view).toMatchObject({ t: NOW - 60_000, n: 4, most: 2 });
  expect(room().views.map((v) => v.name)).toEqual(["先问题", "先方案"]);
});

test("a summary signed with a time far ahead does not hold the room: with no sound summary the city's AI is asked", async () => {
  const { device, model, asked, room } = crowd(() => TWO);
  device.seed(HOST, { type: "live/view", key: EVENT, to: CITY, at: NOW - 1000, body: { ...VIEW, t: NOW + 365 * 24 * HOUR } });
  await device.settle();
  expect(room().view).toBeNull();
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(asked).toEqual(["whole"]);
  expect(room().view?.views.map((v) => v.name)).toEqual(["先问题", "先方案"]);
});

test("a summary a little ahead of its signing, within five minutes, is read", async () => {
  const { device, room } = crowd(() => TWO);
  device.seed(HOST, { type: "live/view", key: EVENT, to: CITY, at: NOW - 1000, body: { ...VIEW, t: NOW + 4 * 60_000, full: NOW } });
  await device.settle();
  expect(room().view?.t).toBe(NOW + 4 * 60_000);
});

test("past the planned end, a room summarised once and given nothing new is regrouped once more and then settled", async () => {
  const { device, model, asked, room } = crowd(() => TWO);
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
  expect(room().view?.full).toBe(room().view?.t);
  device.tick(HOUR + 60_000);
  await model.poll(EVENT);
  expect(asked).toEqual(["whole", "whole"]);
  expect(room().view?.t).toBeGreaterThan(NOW + HOUR);
  device.tick(60_000);
  await model.poll(EVENT);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(asked).toEqual(["whole", "whole"]);
});

test("a host ending the event before its planned end has the room regrouped once more, and then settled, with nothing new", async () => {
  const { device, model, asked, room } = crowd(() => TWO);
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
  device.tick(30_000);
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    at: NOW + 30_000,
    body: { title: "圆桌", start: NOW - HOUR, end: NOW + HOUR, place: "", about: "", live: true, checkin: "host", state: "ended" },
  });
  await device.settle();
  device.tick(30_000);
  await model.poll(EVENT);
  expect(asked).toEqual(["whole", "whole"]);
  const settled = room().view;
  expect(settled?.last).toBe(true);
  device.tick(5 * 60_000);
  await model.poll(EVENT);
  await unwrapOutcome(model.commands.summarize.run({ event: EVENT, poke: true }));
  expect(asked).toEqual(["whole", "whole"]);
  expect(room().view).toEqual(settled);
});

test("with fewer than four people left with a stance once the chat is set aside, only the chat is kept and no view is drawn", async () => {
  const { device, model, asked, room } = crowd(() => ({ views: [{ name: "先问题", say: "", of: [1, 3] }], skip: [2, 4] }));
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
  expect(room().view).toMatchObject({ views: [], off: [tail(1), tail(3)] });
  expect(room().views).toEqual([]);
  expect(room().voices).toBe(2);
  device.tick(5 * 60_000);
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
});

test("an unreadable answer is not retried for the same thoughts", async () => {
  const { device, model, asked } = crowd(() => "unreadable");
  await device.settle();
  for (let i = 0; i < 5; i++) {
    await model.poll(EVENT);
    device.tick(60_000);
  }
  expect(asked).toEqual(["whole"]);
});

test("new inputs wait longer after consecutive unreadable answers", async () => {
  const { device, model, asked } = crowd(() => "unreadable");
  const add = (key: string, at: number): void => {
    device.seed(PEOPLE[0] ?? HOST, { type: "live/say", key, to: CITY, at, body: { event: EVENT, text: "A new thought" } });
  };
  await device.settle();
  await model.poll(EVENT);
  device.tick(60_000);
  add("new-one", NOW + 60_000);
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toEqual(["whole", "whole"]);
  device.tick(60_000);
  add("new-two", NOW + 120_000);
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toHaveLength(2);
  device.tick(60_000);
  await model.poll(EVENT);
  expect(asked).toHaveLength(3);
});

test("a crowded room finishes reading overflow without repeating batches", async () => {
  let sorts = 0;
  const all = Array.from({ length: 200 }, (_, i) => i + 1);
  const { device, model, asked, room } = crowd((kind) => {
    if (kind === "whole") return { views: [{ name: "共同看法", of: all }], skip: [] };
    if (kind === "learn") return { views: [] };
    sorts += 1;
    return sorts === 1 ? { views: [], skip: all } : { views: [{ id: 0, of: all }], skip: [] };
  });
  for (let i = 0; i < 696; i++) {
    device.seed(PEOPLE[i % 4] ?? HOST, {
      type: "live/say",
      key: `crowd-${i}`,
      to: CITY,
      at: NOW - 5000 + i,
      body: { event: EVENT, text: "A stance" },
    });
  }
  await device.settle();
  for (let i = 0; i < 10; i++) {
    await model.poll(EVENT);
    device.tick(60_000);
  }
  expect(asked).toEqual(["whole", "sort", "sort", "learn", "sort"]);
  expect(room().view?.views[0]?.of).toHaveLength(200);
  expect(room().view?.off).toHaveLength(200);
  expect(room().view?.loose).toHaveLength(200);
});

test.each([
  [HOST, CURATOR],
  [CURATOR, HOST],
])("tied summaries settle in the same order (%s first)", async (first, second) => {
  const { device, room } = crowd(() => TWO);
  device.seed(PEOPLE[1] ?? HOST, { type: "live/lean", key: ref(PEOPLE[0] ?? HOST, "s1"), to: CITY, body: {} });
  for (const by of [first, second]) {
    device.seed(by, {
      type: "live/view",
      key: EVENT,
      to: CITY,
      at: NOW,
      body: { ...VIEW, t: NOW, agree: by === CURATOR ? tail(0) : tail(1) },
    });
  }
  await device.settle();
  expect(room().agree?.by).toBe(PEOPLE[0]);
});

test("a fresh summary from another moderator suppresses final regrouping for twenty seconds", async () => {
  const { device, model, asked } = crowd(() => TWO, { state: "ended" });
  device.seed(HOST, { type: "live/view", key: EVENT, to: CITY, at: NOW, body: { ...VIEW, t: NOW } });
  device.seed(CURATOR, { type: "live/view", key: EVENT, to: CITY, at: NOW, body: VIEW });
  await device.settle();
  await model.poll(EVENT);
  expect(asked).toEqual([]);
  device.tick(20_000);
  await model.poll(EVENT);
  expect(asked).toEqual(["whole"]);
});

test("a later forged suffix cannot take the legacy agreement or view entry", async () => {
  const { device, model, room } = crowd(() => TWO);
  const forged = `fake-${tail(0)}`;
  device.seed(PEOPLE[1] ?? HOST, { type: "live/lean", key: ref(PEOPLE[0] ?? HOST, "s1"), to: CITY, body: {} });
  device.seed(PEOPLE[1] ?? HOST, { type: "live/say", key: forged, to: CITY, at: NOW, body: { event: EVENT, text: "Forged" } });
  device.seed(HOST, { type: "live/view", key: EVENT, to: CITY, at: NOW, body: { ...VIEW, agree: tail(0) } });
  await device.settle();
  expect(room().agree?.text).toBe("看法1");
  expect(room().views[0]?.says.map((x) => x.text)).toEqual(["看法1", "看法3"]);
  expect(freshOf(room().view, outOf(room().open)).map((x) => x.text)).toEqual(["Forged"]);
  await unwrapOutcome(model.commands.hide.run({ event: EVENT, thought: ref(PEOPLE[0] ?? HOST, "s1") }));
  expect(room().agree).toBeNull();
  expect(room().views[0]?.says.map((x) => x.text)).toEqual(["看法3"]);
});
