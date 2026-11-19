// @vitest-environment happy-dom
//
// 回声's view, V0.2's echo, drawn from what the app hands it: the wall of
// events, one event's numbers, and the actions reaching the app's api. The
// view is drawn on its own, with an `os` made here, as the shell would give
// it (src/os.ts): the shell's own test (ui.test.tsx) covers how a view comes
// and goes with its app.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EchoApi, EchoEvent, EchoModel, EchoPref } from "@pol/app-kit/views/echo";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { OsCity, ViewOs } from "../../src/os.ts";
import { EchoPage } from "../../src/views/echo/flows.jsx";

// The words are V0.2's language packs, picked by the person's languages: these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// React's test mode: updates inside act() are applied before it returns.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: Root[] = [];
afterEach(() => {
  act(() => {
    for (const root of mounted.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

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
    aiOn: () => false,
    addLink: fails,
    canHear: () => true,
    coverOf: (e) => (e.cover ? { cid: e.cover, type: "image/png" } : null),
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

/** The shell's side, as src/os.ts gives it: a coordinator in 测试城. `went` is where os.go was asked to go. */
function shell(over: Partial<ViewOs> = {}) {
  const went: string[] = [];
  const city: OsCity = {
    id: CITY,
    name: "测试城",
    about: "",
    founder: "",
    at: 0,
    home: "",
    logo: "",
    members: new Set(["did:zu:coord"]),
    count: 1,
    pending: 0,
    founded: true,
    steward: true,
    visa: false,
    inviter: false,
    applied: false,
    declined: null,
    member: true,
    visiting: false,
    role: "coord",
    manages: true,
    delisted: new Set(),
    featured: "",
    defaults: [],
    pins: new Map(),
    apps: new Map(),
  };
  const off = () => () => {};
  const os: ViewOs = {
    app: "echo",
    manifest: { id: "echo", name: "echo", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:coord", name: "" }),
    name: (did, fallback) => fallback ?? did,
    who: (did) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "回声",
    toast: () => {},
    go: (path) => void went.push(path),
    sheet: () => () => {},
    onBatch: off,
    versionOf: () => 0,
    city: {
      now: () => city,
      list: () => [city],
      go: () => {},
      ready: () => true,
      watch: off,
      on: off,
      get: () => city,
      role: () => "coord",
      can: () => true,
      members: () => [...city.members],
      count: () => 1,
      seats: () => [],
      all: () => new Map([[CITY, city]]),
      programs: () => [],
      host: () => city,
      tag: () => CITY,
      key: () => null,
      keyNow: async () => null,
      recheck: async () => null,
      differ: () => {},
    },
    circle: { on: off },
    ...over,
  };
  return { os, went };
}

async function draw(api: EchoApi, sub: string, over: Partial<ViewOs> = {}) {
  const { os, went } = shell(over);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  mounted.push(root);
  await act(async () => root.render(<EchoPage os={os} api={api} sub={sub} renderSlot={() => null} />));
  await settle();
  return { box, went };
}

test("the wall: each event a small theatre with its date, mark and numbers; the look reaches the app", async () => {
  const { api, calls } = echo();
  const { box } = await draw(api, "");
  expect(box.querySelector(".ec-bar h1")?.textContent).toBe("回声");
  expect(box.querySelector(".ec-city")?.textContent).toBe("测试城");
  const cell = box.querySelector(".ec-cell") as HTMLElement;
  expect(cell.querySelector(".ec-cell-t")?.textContent).toBe(TALK.title);
  expect(cell.querySelector(".ec-tag")?.textContent).toBe("未统计");
  // Not counted online: the check-ins are said, and no dashes for what was never counted.
  expect([...cell.querySelectorAll(".ec-cell-n span")].map((s) => s.textContent)).toEqual(["签到人数 3"]);
  // The theatre: four seats, three taken.
  expect(cell.querySelectorAll(".ec-seat")).toHaveLength(4);
  expect(cell.querySelectorAll(".ec-seat.on")).toHaveLength(3);
  // Ended within the month and not yet heard: it waits in the to-do row.
  expect(box.querySelector(".ec-todo-c b")?.textContent).toBe(TALK.title);
  // The same step on several events: none of them is the screen's primary button.
  expect(box.querySelector(".ec-todo-c .ec-btn")?.textContent).toBe("开始统计");
  expect(box.querySelector(".ec-todo-c .ec-btn.primary")).toBeNull();

  // 表格: the look is the person's, kept by the app.
  const table = [...box.querySelectorAll(".ec-seg button")].find((b) => b.textContent === "表格") as HTMLElement;
  table.click();
  await settle();
  expect(calls).toContain("pref:view=table");
  expect(box.querySelector(".ec-table")).not.toBeNull();
  expect(box.querySelector(".ec-tr:not(.head) [role=cell]:nth-child(5)")?.textContent).toBe("67%");
});

test("an event never counted, with no seats and nothing said in the city, shows one plain 未统计 and no zeros", async () => {
  const { api } = echo();
  const none = { n: 0, fill: 0, all: 0, came: 0, walk: 0, scan: 0, manual: 0, registered: 0, rate: null, absent: 0 };
  const { box } = await draw({ ...api, model: (e, w, full) => ({ ...api.model(e, w, full), seats: none }) }, "");
  const cell = box.querySelector(".ec-cell") as HTMLElement;
  expect(cell.querySelector(".ec-th-none")?.textContent).toBe("未统计");
  expect(cell.querySelector(".ec-th")).toBeNull();
  expect(cell.querySelector(".ec-tag")).toBeNull();
  expect(cell.querySelector(".ec-cell-n")).toBeNull();
  expect(cell.textContent).not.toContain("—");
});

test("one event: its sentence and numbers, its category set through the app; its links are V0.2's addresses", async () => {
  const { api, calls } = echo();
  const { box, went } = await draw(api, `e/${TALK.id}`);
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

  // V0.2's addresses, for the shell to follow: the share card is this app's own address.
  expect(box.querySelector(".ec-up .ec-link")?.getAttribute("href")).toBe(`/echo/e/${TALK.id}/share`);
  expect(went).toEqual([]);
});

test("an event with a cover draws it through os.file, by its CID", async () => {
  const { api } = echo();
  const asked: string[] = [];
  Object.assign(TALK, { cover: "bafkreicover" });
  try {
    const { box } = await draw(api, `e/${TALK.id}`, {
      file: async (cid: string) => {
        asked.push(cid);
        return { url: "blob:cover", release: () => {} };
      },
    });
    await vi.waitFor(() => expect(box.querySelector(".ec-poster.img img")?.getAttribute("src")).toBe("blob:cover"));
    expect(asked).toEqual(["bafkreicover"]);
  } finally {
    Object.assign(TALK, { cover: "" });
  }
});

test("starting a count says the city has no echo service, on the sheet", async () => {
  const { api } = echo();
  const { box } = await draw(api, `e/${TALK.id}/listen`);
  expect(box.querySelector(".ec-sheet h2")?.textContent).toBe("开始统计");
  // Only the platforms that can be used are offered (those needing no key here); the rest are said once.
  expect([...box.querySelectorAll(".ec-sheet .ec-pill")].map((p) => p.firstChild?.textContent)).toEqual(["Hacker News", "Bluesky", "Mastodon"]);
  expect([...box.querySelectorAll(".ec-sheet-b > .ec-meta")].map((p) => p.textContent)).toContain("另有 18 个平台未配置密钥 · 前往大使馆配置 ›");
  (box.querySelector(".ec-sheet .ec-btn.primary.big") as HTMLElement).click();
  await settle();
  expect(box.querySelector(".ec-sheet-f .ec-say.bad")?.textContent).toBe("no echo service");
});

test("the table's titles, the authors and the links to keep wrap: no style cuts them with an ellipsis", () => {
  const css = readFileSync(join(import.meta.dirname, "../../src/views/echo/echo.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  for (const rule of [".ec-tr b {", ".ec-row .who {", ".ec-check .t {"]) {
    const body = css.slice(css.indexOf(rule), css.indexOf("}", css.indexOf(rule)));
    expect(body).toContain("overflow-wrap: anywhere");
    expect(body).not.toContain("nowrap");
  }
});
