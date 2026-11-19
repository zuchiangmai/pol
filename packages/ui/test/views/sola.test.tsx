// @vitest-environment happy-dom
//
// Social Layer's parts, V0.2's, drawn with an api as the app hands it over
// (kept in memory here): they draw, say where an event stands on Social
// Layer, and their buttons reach the api.

import type { SolaApi, SolaBind, SolaEvent, SolaPicks, SolaRule, SolaStatus } from "@pol/app-kit/views/sola";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";

// The words are V0.2's language packs; these tests read the source words.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const ME = "did:zu:host";
const NOW = Date.now();

let root: Root | undefined;
let box: HTMLElement;

beforeEach(() => {
  // Social Layer's public interface is not reached from a test: every read of it fails, as with no network.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Promise.reject(new Error("no network in tests"))),
  );
  box = document.createElement("div");
  document.body.append(box);
});

afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

function osOf(): ViewOs & { readonly sheets: string[]; readonly said: string[] } {
  const sheets: string[] = [];
  const said: string[] = [];
  const city = { id: CITY, name: "本城" };
  const none = () => () => {};
  return {
    sheets,
    said,
    app: "sola",
    manifest: { id: "sola", name: "sola", reads: [], frame: "own" },
    me: () => ({ id: ME, name: "" }),
    name: (did) => did.slice(-4),
    who: (did) => did,
    seat: () => null,
    file: async () => undefined,
    title: () => "Social Layer",
    toast: (text) => void said.push(text),
    go: () => {},
    sheet: (html) => {
      sheets.push(html);
      return () => {};
    },
    onBatch: none,
    versionOf: () => 0,
    city: { now: () => city, get: () => city, on: none, members: () => [ME] } as unknown as ViewOs["city"],
    circle: { on: none },
  };
}

const event = (over: Partial<SolaEvent> = {}): SolaEvent => ({
  id: `${ME}~talk`,
  polis: CITY,
  host: ME,
  title: "夜谈",
  about: "",
  start: NOW + 86_400_000,
  end: NOW + 90_000_000,
  tz: "",
  place: "Hall A",
  scope: "public",
  review: "ok",
  state: "upcoming",
  stateFrom: "",
  src: null,
  srcHosts: [],
  trash: false,
  plan: null,
  image: "",
  pending: false,
  ...over,
});

const BIND: SolaBind = {
  rec: "b",
  by: ME,
  at: 0,
  group: { id: "42", name: "our-city", nickname: "Our City" },
  account: null,
  via: "",
};
const RULE: SolaRule = { rec: "", policy: "auto", kind: "other", venues: {}, names: {} };

/** An api as market/sola hands it over, in memory; `calls` lists what was asked of it. */
function apiOf(options: { status?: SolaStatus | null; manages?: boolean; bound?: boolean; picks?: SolaPicks } = {}) {
  const calls: unknown[][] = [];
  const e = event();
  const no = async (): Promise<never> => {
    throw new Error("此服务器未启用 Social Layer 发件箱");
  };
  const api: SolaApi = {
    me: ME,
    world: () => new Map([[e.id, e]]),
    bind: () => (options.bound === false ? null : BIND),
    rule: () => RULE,
    picks: () => options.picks ?? { host: null, city: null, venue: null, kind: null },
    reviews: () => true,
    manages: () => options.manages ?? true,
    follows: () => [],
    skips: () => new Set(),
    autos: () => new Map(),
    binned: () => new Map(),
    accounts: () => [],
    status: () => options.status ?? null,
    autoCovers: () => false,
    isHost: (x, who) => who === x.host,
    placeKey: (p) => p.trim().toLowerCase(),
    online: () => true,
    served: () => false,
    onChange: () => () => {},
    refresh: () => {},
    setRule: async (...args) => void calls.push(["setRule", ...args]),
    pick: async (...args) => {
      calls.push(["pick", ...args]);
      return true;
    },
    bindGroup: async () => {},
    unbindGroup: async () => {},
    follow: async () => {},
    unfollow: async () => {},
    skip: async () => {},
    take: async () => true,
    follow2: async () => {},
    autoOff: async () => {},
    linkAccount: async () => {},
    unlinkAccount: async () => {},
    restore: no,
    requestCode: no,
    login: no,
    logout: no,
    async retry(x, novenue) {
      calls.push(["retry", x.id, novenue ?? false]);
    },
    pull: no,
    autoOn: no,
  };
  return { api, calls, e };
}

const SENT: SolaStatus = {
  on: true,
  here: true,
  broken: false,
  account: null,
  host: "",
  events: { [`${ME}~talk`]: { state: "sent", url: "https://sola.day/event/detail/5", at: NOW - 60_000 } },
  auto: null,
};

async function draw(name: string, props: Record<string, unknown>): Promise<void> {
  const fills = (await import("../../src/views/sola/fills.jsx")) as Record<string, FunctionComponent<Record<string, unknown>>>;
  const C = fills[name] as FunctionComponent<Record<string, unknown>>;
  root = createRoot(box);
  await act(async () => root?.render(createElement(C, props)));
  await settle();
}

test("each part is named and goes into the place V0.2 filled", async () => {
  const { views } = await import("../../src/views/sola/index.ts");
  expect(Object.fromEntries(Object.entries(views).map(([name, v]) => [name, v.slot]))).toEqual({
    "sola.out": "events.out",
    "sola.new": "events.new",
    "sola.review": "curate.review",
    "sola.row": "curate.row",
    "sola.place": "curate.place",
    "sola.section": "curate.section",
    "sola.today": "embassy.today",
  });
  for (const v of Object.values(views)) expect(typeof (await v.load())).toBe("function");
});

test("an event not sent yet: the host sees it queued for the city's group, and 不发送 reaches the api", async () => {
  const os = osOf();
  const { api, calls, e } = apiOf();
  await draw("EventOut", { os, api, sub: e.id });
  expect(box.querySelector(".sl-out .ev-sec")?.textContent).toBe("同时发布于");
  expect(box.querySelector(".sl-name span")?.textContent).toBe("Our City");
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("排队中");
  expect(box.querySelector(".sl-open")).toBeNull();

  const off = [...box.querySelectorAll(".sl-acts button")].find((b) => b.textContent === "不发送") as HTMLElement;
  await act(async () => off.click());
  await settle();
  expect(calls).toEqual([["pick", e, false]]);
});

test("an event the city's service sent: 已发送, with its link there; a resident who is not its host sees only the link", async () => {
  const os = osOf();
  const { api, e } = apiOf({ status: SENT });
  await draw("EventOut", { os, api, sub: e.id });
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("已发送");
  expect(box.querySelector(".sl-open")?.getAttribute("href")).toBe("https://sola.day/event/detail/5");
  expect([...box.querySelectorAll(".sl-acts button")].map((b) => b.textContent)).toEqual(["从 Social Layer 撤回"]);
  act(() => root?.unmount());

  const other = { ...api, me: "did:zu:someone" };
  await draw("EventOut", { os, api: other, sub: e.id });
  expect(box.querySelector(".sl-out")).toBeNull();
  expect(box.querySelector(".sl-also")?.getAttribute("href")).toBe("https://sola.day/event/detail/5");
});

test("策展's row tag and the section's list of sent events say where each stands", async () => {
  const os = osOf();
  const { api, calls, e } = apiOf({ status: SENT });
  await draw("RowTag", { os, api, sub: e.id });
  expect(box.querySelector(".sl-tag")?.textContent).toBe("已发送");
  act(() => root?.unmount());

  await draw("Section", { os, api, sub: "sola", place: "pane", city: CITY, base: `/curate/${CITY}`, item: "" });
  expect(box.querySelector(".cu-head h1")?.textContent).toBe("Social Layer");
  expect(box.querySelector(".sl-head b")?.textContent).toBe("Our City");
  expect(box.querySelector(".sl-head .cu-tag")?.textContent).toBe("已连接");
  expect(box.querySelector(".cu-rows b")?.textContent).toBe("夜谈");
  expect(box.querySelector(".cu-rows .sl-st")?.textContent).toBe("已发送");

  // The policy goes to the api as a rule.
  const pick = [...box.querySelectorAll(".sl-policy button")].find((b) => b.textContent === "逐场选择") as HTMLElement;
  await act(async () => pick.click());
  await settle();
  expect(calls).toEqual([["setRule", expect.objectContaining({ id: CITY }), { policy: "pick" }]]);
});

test("not connected: a coordinator is offered 连接, whose sheet asks for an email; the code waits for the city's service", async () => {
  const os = osOf();
  const { api } = apiOf({ bound: false });
  await draw("Section", { os, api, sub: "sola", place: "pane", city: CITY, base: `/curate/${CITY}`, item: "" });
  expect(box.querySelector(".sl-empty .cu-quiet")?.textContent).toBe("尚未连接 Social Layer");
  const connect = [...box.querySelectorAll(".sl-coord button")].find((b) => b.textContent === "连接") as HTMLElement;
  await act(async () => connect.click());
  expect(os.sheets).toHaveLength(1);
  expect(os.sheets[0]).toContain("连接 Social Layer");
  expect(os.sheets[0]).toContain("发送验证码");
  await expect(api.requestCode({ id: CITY }, "city@example.org")).rejects.toThrow("此服务器未启用 Social Layer 发件箱");
});

test("the nav entry of 策展's section counts what failed; 大使馆's today says the login broke", async () => {
  const os = osOf();
  const broken: SolaStatus = { ...SENT, broken: true, events: { a: { state: "failed" }, b: { state: "failed" } } };
  const { api } = apiOf({ status: broken });
  await draw("Section", { os, api, sub: "", place: "nav", city: CITY, base: `/curate/${CITY}`, item: "" });
  expect(box.querySelector("a")?.getAttribute("href")).toBe(`/curate/${CITY}/sola`);
  expect(box.querySelector(".cu-badge")?.textContent).toBe("3");
  act(() => root?.unmount());

  await draw("TodayRows", { os, api, sub: CITY });
  expect(box.querySelector(".cu-today b")?.textContent).toBe("Social Layer 连接已断开");
});

test("a send that failed says why, and 立即重试 asks the app to send it again", async () => {
  const os = osOf();
  const failed: SolaStatus = { ...SENT, events: { [`${ME}~talk`]: { state: "failed", at: NOW - 60_000, said: "venue is closed" } } };
  const { api, calls, e } = apiOf({ status: failed });
  await draw("EventOut", { os, api, sub: e.id });
  expect(box.querySelector(".sl-state .ev-tag")?.textContent).toBe("发送失败");
  expect(box.querySelector(".sl-state .ev-small")?.textContent).toBe("venue is closed");
  const again = [...box.querySelectorAll(".sl-acts button")].find((b) => b.textContent === "立即重试") as HTMLElement;
  await act(async () => again.click());
  await settle();
  expect(calls).toContainEqual(["retry", e.id, false]);
});
