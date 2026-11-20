// What 回声 hands to the view that came with pol (V0.2's echo): read from the
// records, answered at once, changed only by a coordinator in office; what
// needs the city's echo service fails saying so.

import { start, typesAsked } from "@pol/app-kit/testing";
import type { EchoApi } from "@pol/app-kit/views/echo";
import { expect, test } from "vitest";
import { NO_AI, NO_SERVICE } from "../src/echo.ts";
import * as echo from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = (device: ReturnType<typeof start>): EchoApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("echo");
  return shown?.api as EchoApi;
};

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

async function opened(roles: ("coordinator" | "curator")[] = ["coordinator"]) {
  const device = start(echo, { me: "did:zu:coord", roles, now: NOW });
  device.office("coordinator", [HOST]);
  plant(device);
  const api = apiOn(device);
  // Before anything is read: no city, nothing to show, and no waiting.
  expect(api.here()).toBeNull();
  void api.loadCity(CITY);
  await settle();
  return { device, api };
}

test("the same api draws the echo page and its block on an event's page", async () => {
  const { device, api } = await opened();
  expect(device.allShown().map((s) => s.view)).toEqual(["echo.event", "echo"]);
  expect(device.allShown()[0]?.api).toBe(api);
  // Of what the city keeps from V0.2, 回声 asks for the events and the archive's items: no recording, no card.
  expect(typesAsked(device, "v02-")).toEqual(["v02-arc/item", "v02-ev/*"]);
});

test("the city's started events, each with its first row by V0.2's definitions", async () => {
  const { api } = await opened();
  const city = api.here();
  expect(city).toEqual({ id: CITY, name: expect.any(String) });
  expect(api.steward(CITY)).toBe(true);
  // Not yet started and never reviewed are not there.
  expect(api.eventsIn(CITY).map((e) => e.title)).toEqual(["城邦夜谈：身份怎么带走"]);
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  expect(e).toMatchObject({ id: TALK, polis: CITY, host: HOST, start: START, scope: "", cover: "", state: "" });
  const m = api.model(e);
  // Three signed up before the start; the host saw two of them and one who had not: a walk-in.
  expect(m.seats).toMatchObject({ all: 4, came: 3, registered: 3, walk: 1, absent: 1, scan: 1, manual: 2 });
  expect(m.seats.rate).toBeCloseTo(2 / 3);
  // Nothing heard outside: pol has no echo service yet.
  expect(m.heard).toBe(false);
  expect(m.pts).toEqual([]);
  expect(m.sum.items).toBe(0);
  expect(api.dayOf(NOW, e)).toBe(2);
  // The event's channel in the archive, as the view reads it to leave out what is there already.
  const w = api.arch();
  const block = w.chans.get(TALK)?.list[0]?.block ?? "";
  expect(w.blocks.get(block)?.url).toBe("https://example.org/a");
  expect(api.city(CITY)).toBeNull();
  expect(api.event(TALK)?.view).toMatchObject({ items: [], runs: [], note: "" });
});

test("a coordinator sets the category and keeps a note; the category only counts from someone in office", async () => {
  const { device, api } = await opened();
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  await api.setCat(e, "  讲座 ");
  expect(device.records("echo/cat").map((r) => [r.header.key, r.body])).toEqual([[TALK, { cat: "讲座" }]]);
  expect(api.model(e).cat).toBe("讲座");

  await api.note(e, "下次早点发通知");
  expect(api.event(TALK)?.view.note).toBe("下次早点发通知");
  // The note stays on this device: no record.
  expect(device.records().some((r) => r.header.type === "echo/note")).toBe(false);

  // Someone out of office writes a category: it does not count.
  device.seed("did:zu:stranger", { type: "echo/cat", key: TALK, to: CITY, at: NOW + 1000, body: { cat: "冒充" } });
  void api.loadEvent(e, true);
  await settle();
  expect(api.model(e).cat).toBe("讲座");

  api.setPref("view", "table");
  expect(api.pref.view).toBe("table");
});

test("listening keeps the plan and then says the city has no echo service; the other service actions say so too", async () => {
  const { device, api } = await opened();
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  const plan = { terms: ["身份怎么带走"], accounts: [], links: [], queries: [], sources: ["hn", "bsky"] };
  await expect(api.listen(e, plan)).rejects.toThrow(NO_SERVICE);
  expect(device.records("echo/plan").map((r) => r.body)).toEqual([plan]);
  expect(api.event(TALK)?.view.plan).toEqual(plan);
  // The queries come from the city's AI, which this city does not run.
  expect(api.aiOn()).toBe(false);
  await expect(api.suggest(e, { terms: [] })).rejects.toThrow(NO_AI);
  await expect(api.addLink(e, "https://example.org/b")).rejects.toThrow(NO_SERVICE);
  await expect(api.verdict(e, "x", "y")).rejects.toThrow(NO_SERVICE);
  await expect(api.stop(e)).rejects.toThrow(NO_SERVICE);
  await expect(api.saveSettings(CITY, { auto: true, perEvent: 40, perMonth: 300 })).rejects.toThrow(NO_SERVICE);
});

test("keeping links puts them in the event's channel, hidden when asked", async () => {
  const { device, api } = await opened();
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  const heard = {
    id: "h1",
    pf: "weibo",
    w: "posts",
    day: 1,
    who: "person" as const,
    size: "s" as const,
    url: "https://example.org/p",
    text: "说到了这一场",
  };
  await api.keep(e, [heard], true);
  const [item] = device.records("arc/item").filter((r) => r.header.by === "did:zu:coord");
  expect(item?.body).toEqual({ kind: "link", title: "说到了这一场", url: "https://example.org/p", event: TALK });
  expect(device.records("arc/hide").map((r) => r.header.key)).toEqual([`did:zu:coord~${item?.header.key}`]);
});

test("someone who is not a coordinator is not a steward and changes nothing", async () => {
  const { device, api } = await opened([]);
  expect(api.steward(CITY)).toBe(false);
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  await expect(api.setCat(e, "讲座")).rejects.toThrow("回声仅限本城协调者使用");
  expect(device.records("echo/cat")).toHaveLength(0);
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
  const api = apiOn(device);
  void api.loadCity(CITY);
  await settle();
  const e = api.find(TALK);
  if (!e) throw new Error("the event was not read");
  expect(e).toMatchObject({ tz: "Asia/Shanghai", cover: "bafkreicover", scope: "" });
  expect(api.coverOf(e)).toEqual({ cid: "bafkreicover", type: "image/png" });
  expect(api.aiOn()).toBe(true);
  expect(await api.suggest(e, { terms: [] })).toEqual(["城邦夜谈 身份 11月", "Polis night identity"]);
  const [sys, user] = asked[0]?.messages ?? [];
  expect(sys?.content.startsWith("你替一座城邦规划去网上找某一场活动的检索词。")).toBe(true);
  // With no terms given, V0.2's: the title and its parts.
  expect(user?.content).toBe(
    "活动：城邦夜谈：身份怎么带走\n月份：2026-11\n地点：大厅\n讲者：主持人\n现有关键词：城邦夜谈：身份怎么带走、城邦夜谈、身份怎么带走\n介绍：讲身份",
  );
  // Offline, the request fails as the device says, and nothing is made up.
  device.online(false);
  await expect(api.suggest(e, { terms: ["夜谈"] })).rejects.toMatchObject({ word: "offline" });
});
