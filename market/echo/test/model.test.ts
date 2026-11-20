// 回声's model, driven as its interface plugin drives it: read from the
// records into one source, answered at once, read again from this device
// alone, changed only by a coordinator in office; what needs the city's echo
// service fails saying so.

import { readingsAsked, start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { NO_AI, NO_SERVICE, NOT_STEWARD } from "../src/echo.ts";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

function plant(device: ReturnType<typeof start>): void {
  const event = (key: string, title: string, at: number) => ({
    type: "ev/event",
    key,
    to: CITY,
    body: { title, start: at, end: at + 3_600_000, place: "大厅", about: "" },
  });
  device.seed(HOST, event("talk", "城邦夜谈：身份怎么带走", START));
  device.seed(HOST, event("soon", "还没开始", NOW + 86_400_000));
  // Hosted by someone out of office and never reviewed: not on the calendar.
  device.seed("did:zu:stranger", event("fake", "未审活动", START));
  for (const [who, at] of [
    ["did:zu:g1", START - 86_400_000],
    ["did:zu:g2", START - 3_600_000],
    ["did:zu:g3", START - 60_000],
    ["did:zu:late", START + 60_000],
  ] as const) {
    device.seed(who, { type: "ev/join", key: TALK, to: CITY, at, body: {} });
  }
  for (const who of ["did:zu:g1", "did:zu:g2", "did:zu:walk"]) {
    device.seed(HOST, { type: "ev/seen", key: `talk~${who}`, to: CITY, body: { who, ...(who === "did:zu:g1" ? { how: "scan" } : {}) } });
  }
  // A check-in signed by someone who is not the host does not count.
  device.seed("did:zu:stranger", { type: "ev/seen", key: "talk~did:zu:g3", to: CITY, body: { who: "did:zu:g3" } });
  device.seed("did:zu:g1", {
    type: "arc/item",
    key: "n1",
    to: CITY,
    body: { kind: "link", title: "回顾", url: "https://example.org/a", event: TALK },
  });
}

/**
 * The app on a device where the host holds the coordinator office too, with the records planted. The first reading
 * came as the app came up, before the host's office was said: the records changing (online) reads again.
 */
async function opened(roles: ("coordinator" | "curator")[] = ["coordinator"]) {
  const device = start(echo, { me: "did:zu:coord", roles, now: NOW });
  device.office("coordinator", [HOST]);
  plant(device);
  const model = device.model<EchoModel>("echo");
  await device.settle();
  device.online(true);
  await device.settle();
  return { device, model, now: () => model.sources.echo.getSnapshot() };
}

test("the city's started events, each with its first row by V0.2's definitions; nothing heard outside", async () => {
  const { device, now } = await opened();
  const echoed = now();
  expect(echoed.city).toEqual({ id: CITY, name: expect.any(String) });
  expect(echoed.steward).toBe(true);
  // Not yet started and never reviewed are not there.
  expect(echoed.events.map((e) => e.title)).toEqual(["城邦夜谈：身份怎么带走"]);
  expect(echoed.events[0]).toMatchObject({ id: TALK, polis: CITY, host: HOST, start: START, scope: "", cover: "", state: "" });
  const m = echoed.theatres.get(TALK);
  // Three signed up before the start; the host saw two of them and one who had not: a walk-in.
  expect(m?.seats).toMatchObject({ all: 4, came: 3, registered: 3, walk: 1, absent: 1, scan: 1, manual: 2 });
  expect(m?.seats.rate).toBeCloseTo(2 / 3);
  // Nothing heard outside: pol has no echo service yet.
  expect(m).toMatchObject({ heard: false, pts: [], cat: "" });
  expect(m?.sum.items).toBe(0);
  expect(m?.s7.items).toBe(0);
  expect(echoed.service).toBeNull();
  expect(echoed.jobs.size).toBe(0);
  expect(echoed.details.get(TALK)).toEqual({ note: "", items: [], runs: [], themes: [], calls: [] });
  // The event's channel in the archive, as the page reads it to leave out what is there already.
  const block = echoed.archive.chans.get(TALK)?.list[0]?.block ?? "";
  expect(echoed.archive.blocks.get(block)?.url).toBe("https://example.org/a");
  // Of what the city keeps from V0.2, 回声 asks for the events and the archive's items: no recording, no card.
  expect(readingsAsked(device, CITY)).toEqual(["arc/item", "ev/*"]);
});

test("reading again reads this device alone; what did not change keeps its reference", async () => {
  const { device, model } = await opened();
  // The first reading, as the app came up, asked the host for the city's chain; from here on none asks.
  const refresh = vi.spyOn(device.ctx.city, "refresh");
  const settled = vi.spyOn(device.ctx.city, "settled");
  const first = model.sources.echo.getSnapshot();
  expect(first.events).toHaveLength(1);

  device.online(true);
  await device.settle();
  expect(model.sources.echo.getSnapshot()).toBe(first);
  expect(refresh).not.toHaveBeenCalled();
  expect(settled).toHaveBeenCalled();

  await model.setCat(TALK, "讲座");
  const next = model.sources.echo.getSnapshot();
  expect(next).not.toBe(first);
  expect(next.theatres).not.toBe(first.theatres);
  expect(next.events).toBe(first.events);
  expect(next.archive).toBe(first.archive);
  expect(next.details).toBe(first.details);
  expect(refresh).not.toHaveBeenCalled();
});

test("a coordinator sets the category and keeps a note; the category only counts from someone in office", async () => {
  const { device, model, now } = await opened();
  await model.setCat(TALK, "  讲座 ");
  expect(device.records("echo/cat").map((r) => [r.header.key, r.body])).toEqual([[TALK, { cat: "讲座" }]]);
  expect(now().theatres.get(TALK)?.cat).toBe("讲座");

  await model.note(TALK, "下次早点发通知");
  expect(now().details.get(TALK)?.note).toBe("下次早点发通知");
  // The note stays on this device: no record.
  expect(device.records().some((r) => r.header.type === "echo/note")).toBe(false);

  // Someone out of office writes a category: it does not count.
  device.seed("did:zu:stranger", { type: "echo/cat", key: TALK, to: CITY, at: NOW + 1000, body: { cat: "冒充" } });
  await device.settle();
  expect(now().theatres.get(TALK)?.cat).toBe("讲座");

  // The look is the person's, kept on this device for this city.
  await model.setPref("view", "table");
  expect(model.sources.pref.getSnapshot()).toEqual({ view: "table", intro: false });
  expect(device.kept.get(`echo/pref\u0000${CITY}`)).toEqual({ view: "table", intro: false });
});

test("listening keeps the plan and then says the city has no echo service; the other service actions say so too", async () => {
  const { device, model, now } = await opened();
  const plan = { terms: ["身份怎么带走"], accounts: [], links: [], queries: [], sources: ["hn", "bsky"] };
  await expect(model.listen(TALK, plan)).rejects.toThrow(NO_SERVICE);
  expect(device.records("echo/plan").map((r) => r.body)).toEqual([plan]);
  expect(now().details.get(TALK)?.plan).toEqual(plan);
  // The queries come from the city's AI, which this city does not run.
  await expect(model.suggest(TALK, [])).rejects.toThrow(NO_AI);
  await expect(model.addLink(TALK, "https://example.org/b")).rejects.toThrow(NO_SERVICE);
  await expect(model.verdict(TALK, ["x"], "y")).rejects.toThrow(NO_SERVICE);
  await expect(model.stop(TALK)).rejects.toThrow(NO_SERVICE);
  await expect(model.saveSettings({ auto: true, perEvent: 40, perMonth: 300 })).rejects.toThrow(NO_SERVICE);
});

test("keeping links puts them in the event's channel, hidden when asked", async () => {
  const { device, model } = await opened();
  await model.keep(TALK, [{ id: "h1", pf: "weibo", url: "https://example.org/p", text: "说到了这一场" }], true);
  const [item] = device.records("arc/item").filter((r) => r.header.by === "did:zu:coord");
  expect(item?.body).toEqual({ kind: "link", title: "说到了这一场", url: "https://example.org/p", event: TALK });
  expect(device.records("arc/hide").map((r) => r.header.key)).toEqual([`did:zu:coord~${item?.header.key}`]);
});

test("someone who is not a coordinator is no steward and changes nothing", async () => {
  const { device, model, now } = await opened([]);
  expect(now().steward).toBe(false);
  await expect(model.setCat(TALK, "讲座")).rejects.toThrow(NOT_STEWARD);
  await expect(model.note(TALK, "x")).rejects.toThrow(NOT_STEWARD);
  expect(device.records("echo/cat")).toHaveLength(0);
});

test("with no way to the city the page has what this device holds, and a category is written and waits", async () => {
  // The host is the coordinator here: in office from the start.
  const device = start(echo, { me: HOST, roles: ["coordinator"], now: NOW, offline: true });
  plant(device);
  const model = device.model<EchoModel>("echo");
  await device.settle();
  const now = () => model.sources.echo.getSnapshot();
  expect(now().events.map((e) => e.id)).toEqual([TALK]);
  expect(now().theatres.get(TALK)?.seats.came).toBe(3);
  await model.setCat(TALK, "讲座");
  expect(now().theatres.get(TALK)?.cat).toBe("讲座");
  expect(device.records("echo/cat").map((r) => r.body)).toEqual([{ cat: "讲座" }]);
  device.online(true);
  await device.settle();
  expect(now().theatres.get(TALK)?.cat).toBe("讲座");
});

test("the city's AI writes the web queries with V0.2's prompt; the event's zone, cover and who-sees-it are read", async () => {
  const asked: { messages: { role: string; content: string }[] }[] = [];
  const device = start(echo, {
    me: "did:zu:coord",
    roles: ["coordinator"],
    now: NOW,
    services: {
      ai: async (_call, input) => {
        asked.push(input as never);
        const q = [
          { q: "城邦夜谈 身份 11月", a: "attend" },
          { q: "城邦夜谈 身份 11月", a: "host" },
          { q: "Polis night identity", a: "en" },
        ];
        return { text: `好的：${JSON.stringify({ q })}`, model: "m", tokens: 1, cut: false };
      },
    },
  });
  device.office("coordinator", [HOST]);
  plant(device);
  device.seed(HOST, {
    type: "arc/file",
    key: "pic",
    to: CITY,
    body: { kind: "image", title: "海报", file: { cid: "bafkreicover", type: "image/png", size: 10 } },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: {
      title: "城邦夜谈：身份怎么带走",
      start: START,
      end: START + 3_600_000,
      place: "大厅",
      about: "讲身份",
      tz: "Asia/Shanghai",
      cover: `${HOST}~pic`,
      agenda: [{ at: START, title: "开场", who: "主持人" }],
    },
  });
  const model = device.model<EchoModel>("echo");
  await device.settle();
  device.online(true);
  await device.settle();
  const echoed = model.sources.echo.getSnapshot();
  expect(echoed.events[0]).toMatchObject({ tz: "Asia/Shanghai", cover: "bafkreicover", scope: "" });
  expect(echoed.covers.get(TALK)).toEqual({ cid: "bafkreicover", type: "image/png" });
  expect(await model.suggest(TALK, [])).toEqual(["城邦夜谈 身份 11月", "Polis night identity"]);
  const [sys, user] = asked[0]?.messages ?? [];
  expect(sys?.content.startsWith("你替一座城邦规划去网上找某一场活动的检索词。")).toBe(true);
  // With no terms given, V0.2's: the title and its parts.
  expect(user?.content).toBe(
    "活动：城邦夜谈：身份怎么带走\n月份：2026-11\n地点：大厅\n讲者：主持人\n现有关键词：城邦夜谈：身份怎么带走、城邦夜谈、身份怎么带走\n介绍：讲身份",
  );
  // Offline, the request fails as the device says, and nothing is made up.
  device.online(false);
  await expect(model.suggest(TALK, ["夜谈"])).rejects.toMatchObject({ word: "offline" });
});
