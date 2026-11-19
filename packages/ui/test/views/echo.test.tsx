// @vitest-environment happy-dom
//
// 回声's view, V0.2's echo, drawn by the React layer from what the app hands
// it: the wall of events, one event's numbers, and the actions reaching the
// app's api.

import type { EchoApi, EchoEvent, EchoModel, EchoPref } from "@pol/app-kit/views/echo";
import { guarded } from "@pol/boot/sandbox";
import { SlotService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../../src/index.ts";

// The words are V0.2's language packs, picked by the person's languages: these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(SlotService);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const CITY = "did:zu:city";
const START = Date.now() - 2 * 86_400_000;
const TALK: EchoEvent = {
  id: "did:zu:host~talk",
  polis: CITY,
  host: "did:zu:host",
  title: "城邦夜谈：身份怎么带走",
  start: START,
  end: START + 3_600_000,
  tz: undefined,
  place: "大厅",
  about: "",
  scope: "",
  cover: "",
  state: "",
};

/** What 回声 would hand over, kept in memory. */
function echo() {
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  let pref: EchoPref = { view: "wall", intro: false };
  let cat = "";
  const sum = {
    authors: 0,
    items: 0,
    eng: 0,
    views: 0,
    viewsN: 0,
    orgs: [],
    platforms: 0,
    week: 0,
    own: 0,
    city: 0,
    connects: 0,
    comments: 0,
    sets: 0,
    unsure: 0,
    share: 0,
    loudest: null,
    peakDay: null,
    topWedge: null,
    upTo: 0,
  };
  const model = (e: EchoEvent): EchoModel => ({
    e,
    seats: { n: 4, fill: 3, all: 4, came: 3, walk: 1, scan: 0, manual: 3, registered: 3, rate: 2 / 3, absent: 1 },
    pts: [],
    sum,
    heard: false,
    cat,
  });
  const say = (): void => {
    for (const listener of listeners) listener();
  };
  const fails = async (): Promise<never> => {
    throw new Error("no echo service");
  };
  const api: EchoApi = {
    me: "did:zu:coord",
    get pref() {
      return pref;
    },
    setPref(key, value) {
      calls.push(`pref:${key}=${String(value)}`);
      pref = { ...pref, [key]: value };
      say();
    },
    here: () => ({ id: CITY, name: "测试城" }),
    steward: () => true,
    eventsIn: () => [TALK],
    model,
    by7: () => sum,
    arch: () => ({ chans: new Map(), blocks: new Map() }),
    dayOf: (at, e) => Math.floor(at / 86_400_000) - Math.floor(e.start / 86_400_000),
    city: () => null,
    event: (id) => (id === TALK.id ? { view: { note: "", items: [], runs: [], themes: [], calls: [] }, at: 0 } : null),
    job: () => null,
    find: (id) => (id === TALK.id ? TALK : null),
    loadCity: async () => {},
    loadEvent: async () => {},
    listen: fails,
    stop: fails,
    verdict: fails,
    suggest: fails,
    addLink: fails,
    canHear: () => true,
    coverOf: () => "",
    async note(_e, text) {
      calls.push(`note:${text}`);
    },
    async setCat(_e, next) {
      calls.push(`cat:${next}`);
      cat = next;
      say();
    },
    saveSettings: fails,
    keep: async () => {},
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return { api, calls };
}

function place(path = ""): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path, went, go: (to) => went.push(`go:${to}`), to: (to) => went.push(`to:${to}`), home: () => went.push("home") };
}

const show = (api: EchoApi) => root.plugin(guarded({ inject: ["slots"], apply: (ctx: Context) => void ctx.slots.show("echo", api) }, "echo"));

test("the wall: each event a small theatre with its date, mark and numbers; the look reaches the app", async () => {
  const { api, calls } = echo();
  await show(api);
  const box = root.ui.surface("echo", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".ec-wall");
  expect(box.querySelector(".ec-bar h1")?.textContent).toBe("echo");
  expect(box.querySelector(".ec-city")?.textContent).toBe("测试城");
  const cell = box.querySelector(".ec-cell") as HTMLElement;
  expect(cell.querySelector(".ec-cell-t")?.textContent).toBe(TALK.title);
  expect(cell.querySelector(".ec-tag")?.textContent).toBe("未统计");
  expect([...cell.querySelectorAll(".ec-cell-n span")].map((s) => s.textContent)).toEqual(["签到人数 3", "提及 —", "互动 —"]);
  // The theatre: four seats, three taken.
  expect(cell.querySelectorAll(".ec-seat")).toHaveLength(4);
  expect(cell.querySelectorAll(".ec-seat.on")).toHaveLength(3);
  // Ended within the month and not yet heard: it waits in the to-do row.
  expect(box.querySelector(".ec-todo-c b")?.textContent).toBe(TALK.title);

  // 表格: the look is the person's, kept by the app.
  const table = [...box.querySelectorAll(".ec-seg button")].find((b) => b.textContent === "表格") as HTMLElement;
  table.click();
  await settle();
  expect(calls).toContain("pref:view=table");
  expect(box.querySelector(".ec-table")).not.toBeNull();
  expect(box.querySelector(".ec-tr:not(.head) [role=cell]:nth-child(5)")?.textContent).toBe("67%");
});

test("one event: its sentence and numbers, its category set through the app, and links followed inside", async () => {
  const { api, calls } = echo();
  await show(api);
  const at = place(`e/${TALK.id}`);
  const box = root.ui.surface("echo", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".ec-nums");
  expect(box.querySelector(".ec-title")?.textContent).toBe(TALK.title);
  expect(box.querySelector(".ec-line")?.textContent).toBe("签到人数 3，签到率 67%。网上未统计。");
  const nums = [...box.querySelectorAll(".ec-nums > div")].map((d) => [d.querySelector(".k")?.textContent, d.querySelector("b")?.textContent]);
  expect(nums).toEqual([
    ["签到人数", "3"],
    ["网上提及", "—"],
    ["互动", "—"],
    ["浏览", "—"],
    ["媒体与机构", "—"],
    ["城内", "0"],
  ]);
  expect(box.querySelector(".ec-nums > div span:last-child")?.textContent).toBe("报名 3 · 签到率 67% · 临时到场 1");
  expect(box.querySelector(".ec-stage-n")?.textContent).toBe("签到人数 3 · 缺席 1");

  // The category: click, write, save; the app keeps it.
  (box.querySelector(".ec-tag.btn") as HTMLElement).click();
  await settle();
  const input = box.querySelector(".ec-cat input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, "讲座");
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await settle();
  (box.querySelector(".ec-cat .ec-btn") as HTMLElement).click();
  await settle();
  expect(calls).toContain("cat:讲座");
  expect(box.querySelector(".ec-tag.btn")?.textContent).toBe("讲座 ▾");

  // V0.2's addresses are followed inside the page: the share card is this app's own address.
  (box.querySelector(".ec-up .ec-link") as HTMLElement).click();
  expect(at.went.at(-1)).toMatch(/^to:/);
});

test("starting a count says the city has no echo service, on the sheet", async () => {
  const { api } = echo();
  await show(api);
  const box = root.ui.surface("echo", place(`e/${TALK.id}/listen`)) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".ec-sheet");
  expect(box.querySelector(".ec-sheet h2")?.textContent).toBe("开始统计");
  (box.querySelector(".ec-sheet .ec-btn.primary.big") as HTMLElement).click();
  await settle();
  expect(box.querySelector(".ec-sheet-f .ec-say.bad")?.textContent).toBe("no echo service");
});
