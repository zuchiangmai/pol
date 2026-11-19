// @vitest-environment happy-dom
//
// 助手's view: V0.2's aide, drawn by V0.2's own code into the element the view
// gives it. It opens on today's rows from what the app hands over, a reminder
// marked done reaches the app, and the capabilities pol does not give apps
// yet (the city's model) show V0.2's own failure words instead of a crash.

import type { AideApi, AideEvent, AideReminder, AideRequest, AideThread } from "@pol/app-kit/views/aide";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { EMPTY_CITY, standInOs } from "../../src/testing.ts";
import { VIEWS } from "../../src/views/index.ts";

// These tests read the source words: the person here writes Simplified Chinese.
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ME = "did:zu:me000000000000";
const CITY = { ...EMPTY_CITY, member: true, members: new Set([ME]) };
const HOUR = 3_600_000;

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const shown = (box: HTMLElement, text: string): Promise<void> => vi.waitFor(() => expect(box.textContent).toContain(text), { timeout: 5000 });

/** An api as 助手 hands it over, kept in memory; the city runs no AI unless a test gives `policy` and `ask`. */
function app(over: Partial<AideApi> = {}) {
  const listeners = new Set<() => void>();
  let reminders: readonly AideReminder[] = [];
  const threads = new Map<string, AideThread>();
  const calls = { reminders: [] as (readonly AideReminder[])[], asked: 0, acted: [] as string[] };
  const event = (title: string, start: number, going: string[]): AideEvent => ({
    id: `did:zu:host~${title}`,
    title,
    start,
    end: start + HOUR,
    place: "大厅",
    host: "did:zu:host",
    state: "",
    review: "ok",
    polis: CITY.id,
    going,
    seen: [],
  });
  const events = [event("夜谈", Date.now() + 3 * HOUR, [ME]), event("晨跑", Date.now() + 5 * HOUR, [])];
  const api: AideApi = {
    events: () => events,
    reminders: () => reminders,
    async setReminders(list) {
      calls.reminders.push(list);
      reminders = list;
      for (const listener of listeners) listener();
    },
    ready: () => true,
    thread: (city) => threads.get(city),
    async keepThread(city, thread) {
      threads.set(city, thread);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    abilities: () => [],
    policy: async () => ({ on: false }),
    ask: async () => {
      calls.asked++;
      throw new Error("本城尚未启用助手");
    },
    act: async (name) => {
      calls.acted.push(name);
      throw new Error(`calling another app's ability (${name}) is not given to apps yet`);
    },
    ...over,
  };
  return {
    api,
    calls,
    threads,
    keep(list: AideReminder[]) {
      reminders = list;
    },
  };
}

const shell = (waiting: number[] = [], manage = false): ViewOs =>
  standInOs({
    me: () => ({ id: ME, name: "" }),
    title: () => "助手",
    waiting: (n) => void waiting.push(n),
    city: { now: () => CITY, get: () => CITY, can: () => manage },
  });

async function draw(api: AideApi, waiting: number[] = [], manage = false): Promise<HTMLElement> {
  const View = await (VIEWS.get("aide") as NonNullable<ReturnType<typeof VIEWS.get>>).load();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<View os={shell(waiting, manage)} api={api as never} sub="" renderSlot={() => null} />));
  return box;
}

test("助手 opens on today, with the joined event and the reminder due, and its dock", async () => {
  const { api, keep } = app();
  keep([{ id: "r1", at: Date.now() + HOUR, text: "交稿" }]);
  const waiting: number[] = [];
  const box = await draw(api, waiting);
  await shown(box, "交稿");
  // The 待办 count goes on the desktop tile too.
  await vi.waitFor(() => expect(waiting.at(-1)).toBe(1));
  expect(box.querySelector(".aide-top h1")?.textContent).toBe("助手");
  expect(box.querySelector(".aide-daysep")?.textContent).toContain("今天");
  const rows = [...box.querySelectorAll(".aide-thread .aide-row")].map((r) => r.textContent ?? "");
  expect(rows).toHaveLength(2);
  expect(rows[0]).toContain("交稿");
  expect(rows[1]).toContain("夜谈");
  expect(rows[1]).toContain("已报名");
  expect(box.querySelector("[data-a=todo]")?.textContent).toBe("待办1");
  expect(box.querySelector(".aide-field input")?.getAttribute("placeholder")).toBe("要办的事");
});

test("the city's model not there: V0.2's words, 本城尚未启用助手, in place of the input", async () => {
  const box = await draw(app().api);
  await shown(box, "本城尚未启用助手");
  expect((box.querySelector(".aide-comp") as HTMLElement).hidden).toBe(true);
  expect(box.querySelector(".aide-sugs")?.children).toHaveLength(0);
});

test("a coordinator is sent to 大使馆's keys only where the city's host runs the AI service", async () => {
  // The host runs none: there is no key to set, so the coordinator reads what a resident reads.
  const none = await draw(app({ policy: async () => ({ on: false, runs: false }) }).api, [], true);
  await shown(none, "本城尚未启用助手");
  expect(none.querySelector(".aide-off a, .aide-off [data-path]")).toBeNull();
  expect(none.textContent).not.toContain("DeepSeek");
  // The host runs it with no key yet: the coordinator is told so and given the way there.
  const keyless = await draw(app({ policy: async () => ({ on: false, runs: true }) }).api, [], true);
  await shown(keyless, "本城未配置 DeepSeek 密钥");
  expect(keyless.querySelector(".aide-off [data-path]")?.getAttribute("data-path")).toBe(`embassy/${CITY.id}/foundations/keys`);
});

test("a conversation kept over days heads each day by its day: 今天, 昨天, or the date", async () => {
  const DAY = 86_400_000;
  const { api, threads } = app();
  const md = (at: number) => new Intl.DateTimeFormat("zh-Hans", { month: "short", day: "numeric", weekday: "short" }).format(at);
  // A day opened yesterday, one three days ago, and one kept by the version before, which wrote its heading's words.
  threads.set(CITY.id, {
    day: `yesterday|${CITY.id}`,
    msgs: [
      { k: "m1", v: 0, kind: "day", text: "今天 · 11月17日周二" },
      { k: "m2", v: 0, kind: "day", at: Date.now() - 3 * DAY },
      { k: "m3", v: 0, kind: "day", at: Date.now() - DAY },
    ],
    hist: [],
  });
  const box = await draw(api);
  await vi.waitFor(() => expect(box.querySelectorAll(".aide-daysep")).toHaveLength(4));
  const heads = [...box.querySelectorAll(".aide-daysep")].map((x) => x.textContent);
  expect(heads).toEqual(["11月17日周二", md(Date.now() - 3 * DAY), `昨天 · ${md(Date.now() - DAY)}`, `今天 · ${md(Date.now())}`]);
});

test("完成 on a reminder reaches the app, and the 待办 sheet lists what is left", async () => {
  const { api, calls, keep } = app();
  keep([{ id: "r1", at: Date.now() + HOUR, text: "交稿" }]);
  const box = await draw(api);
  await shown(box, "交稿");
  await act(async () => (box.querySelector("[data-a=done]") as HTMLElement).click());
  await settle();
  expect(calls.reminders.at(-1)).toEqual([]);
  await act(async () => (box.querySelector("[data-a=todo]") as HTMLElement).click());
  const sheet = box.querySelector(".aide-sheet") as HTMLElement;
  expect(sheet.classList.contains("on")).toBe(true);
  expect(sheet.textContent).toContain("待办");
  expect(sheet.textContent).toContain("夜谈");
  expect(sheet.textContent).not.toContain("交稿");
});

test("asking when the model fails: the line is kept, and the note says what V0.2 said", async () => {
  const { api, calls, threads } = app({ policy: async () => ({ on: true }) });
  const box = await draw(api);
  await vi.waitFor(() => expect(box.querySelectorAll(".aide-sug")).toHaveLength(3));
  await act(async () => (box.querySelector(".aide-sug") as HTMLElement).click());
  await shown(box, "助手出错，请稍后重试");
  expect(calls.asked).toBe(1);
  expect(box.querySelector(".aide-me")?.textContent).toBe("这周的活动");
  // The conversation is handed to the app to keep on this device.
  await settle();
  const kept = threads.get(CITY.id);
  expect(kept?.msgs.some((m) => (m as { text?: string }).text === "这周的活动")).toBe(true);
});

test("asking where the city runs its AI: the request goes to the app, and the model's line is drawn", async () => {
  const asked: AideRequest[] = [];
  const { api } = app({
    policy: async () => ({ on: true }),
    ask: async (request) => {
      asked.push(request);
      return { role: "assistant", content: "未找到相关的记录" };
    },
  });
  const box = await draw(api);
  await vi.waitFor(() => expect(box.querySelectorAll(".aide-sug")).toHaveLength(3));
  await act(async () => (box.querySelector(".aide-sug") as HTMLElement).click());
  await shown(box, "未找到相关的记录");
  expect(asked).toHaveLength(1);
  expect(asked[0]?.polis).toBe(CITY.id);
  expect(asked[0]?.messages.at(-1)).toMatchObject({ role: "user", content: "这周的活动" });
  expect(asked[0]?.tools.map((x) => x.function.name)).toContain("get_my_todo");
});
