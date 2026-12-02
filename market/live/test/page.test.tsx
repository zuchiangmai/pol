// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Live, Thought } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { faceOf, kit, liveOf } from "./screens/face.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LivePage } = await import("../src/client/page.tsx");
const { LiveSays, LiveRecap } = await import("../src/client/boxes.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mounted: Root | undefined;
beforeEach(() => vi.setSystemTime(data.NOW));
afterEach(() => {
  if (mounted) act(() => mounted?.unmount());
  mounted = undefined;
  vi.useRealTimers();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
};

async function draw(C: unknown, sub: string, over: Record<string, unknown> = {}, shape: data.Shape = {}) {
  const asked: unknown[][] = [];
  const toasts: [string, boolean | undefined][] = [];
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  const props = {
    ...kit(),
    ...faceOf(liveOf(shape), asked),
    toast: (text: string, bad?: boolean) => void toasts.push([text, bad]),
    sub,
    t: domain("live"),
    ...over,
  };
  await act(async () => mounted?.render(createElement(C as FunctionComponent<Record<string, unknown>>, props)));
  await settle();
  return { box, asked, toasts };
}

const press = async (el: Element | null | undefined): Promise<void> => {
  if (!el) throw new Error("nothing to press");
  await act(async () => (el as HTMLElement).click());
  await settle();
};

async function type(field: HTMLTextAreaElement | HTMLInputElement, value: string): Promise<void> {
  const proto = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const submit = async (form: Element | null): Promise<void> => {
  await act(async () => void form?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
  await settle();
};

test("on a cold load the list waits for the first reading before it says nothing is on", async () => {
  const live = cell<Live>(liveOf({ read: false }));
  const { box } = await draw(LivePage, "", { useLive: hookOf(live) });
  expect(box.querySelector(".lv-empty")?.textContent).toBe("正在载入…");
  await act(async () => live.set(liveOf({ none: true })));
  expect(box.querySelector(".lv-empty")?.textContent).toBe("当前没有进行中的活动");
});

test("an event with Live disabled is omitted from /live and shows a disabled message when opened directly", async () => {
  const base = liveOf();
  const disabled = { ...data.TALK, live: false };
  const events = new Map(base.events);
  events.set(disabled.id, disabled);
  const state = cell<Live>({ ...base, events });
  const list = await draw(LivePage, "", { useLive: hookOf(state) });
  expect([...list.box.querySelectorAll(".lv-card b")].map((b) => b.textContent)).not.toContain(disabled.title);
  const direct = await draw(LivePage, disabled.id, { useLive: hookOf(state) });
  expect(direct.box.querySelector(".lv-empty")?.textContent).toBe("本场活动未开启现场");
});

test("an event's thoughts: liking one and writing one reach the model by the event's ref, and the slip is cleared", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id);
  const bob = [...box.querySelectorAll(".lv-slip")].find((s) => s.querySelector("p")?.textContent === "后半场留给提问");
  await press(bob?.querySelector(".lv-like"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.BOB}~t2bbbbbb`, true]);
  const ada = [...box.querySelectorAll(".lv-slip")].find((s) => s.querySelector("p")?.textContent === "先讲问题，再讲方案");
  await press(ada?.querySelector(".lv-like.on"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.ADA}~t1aaaaaa`, false]);

  const field = box.querySelector(".lv-tx") as HTMLTextAreaElement;
  await type(field, "后半场留给提问");
  expect(box.querySelector(".lv-dock")?.classList.contains("open")).toBe(true);
  await submit(box.querySelector(".lv-dock"));
  expect(asked).toContainEqual(["say", data.TALK.id, "后半场留给提问"]);
  expect((box.querySelector(".lv-tx") as HTMLTextAreaElement).value).toBe("");
});

test("what writing throws is said at the foot of the page, and what was written stays", async () => {
  const say = async (): Promise<never> => {
    throw new Error("仅本城居民可发表想法");
  };
  const { box, toasts } = await draw(LivePage, data.TALK.id, { say });
  await type(box.querySelector(".lv-tx") as HTMLTextAreaElement, "我也说一句");
  await submit(box.querySelector(".lv-dock"));
  expect(toasts).toEqual([["仅本城居民可发表想法", true]]);
  expect((box.querySelector(".lv-tx") as HTMLTextAreaElement).value).toBe("我也说一句");
});

test("those who moderate the event hide a thought and restore a hidden one", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  const bob = [...box.querySelectorAll(".lv-feed .lv-slip")].find((s) => s.querySelector("p")?.textContent === "后半场留给提问");
  await press([...(bob?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "隐藏"));
  expect(asked).toContainEqual(["hide", data.TALK.id, `${data.BOB}~t2bbbbbb`]);
  await press(box.querySelector(".lv-hid-h button"));
  await press([...box.querySelectorAll(".lv-hid button")].find((b) => b.textContent === "恢复"));
  expect(asked).toContainEqual(["restore", data.TALK.id, `${data.CAROL}~t5eeeeee`]);
});

test("a room shown is followed while either of its pages is open, and let go after", async () => {
  const { asked } = await draw(LivePage, `${data.TALK.id}/all`);
  expect(asked).toEqual([["follow", data.TALK.id]]);
  act(() => mounted?.unmount());
  mounted = undefined;
  expect(asked).toEqual([
    ["follow", data.TALK.id],
    ["unfollow", data.TALK.id],
  ]);
  const list = await draw(LivePage, "");
  expect(list.asked).toEqual([]);
});

test("a host writes 想法 before the event; a failed one comes back to the field; × hides one", async () => {
  const { box, asked } = await draw(LiveSays, data.SEEDED.id);
  const field = box.querySelector(".lv-seeds input") as HTMLInputElement;
  await type(field, "先听大家的");
  await submit(box.querySelector("[data-add]"));
  expect(asked).toContainEqual(["seed", data.SEEDED.id, "先听大家的"]);
  expect(field.value).toBe("");
  await press(box.querySelector('[data-drop$="s1hhhhhh"]'));
  expect(asked).toContainEqual(["hide", data.SEEDED.id, `${data.ME}~s1hhhhhh`]);

  mounted && act(() => mounted?.unmount());
  const seed = async (): Promise<never> => {
    throw new Error("仅发起人可执行此操作");
  };
  const failed = await draw(LiveSays, data.SEEDED.id, { seed });
  const again = failed.box.querySelector(".lv-seeds input") as HTMLInputElement;
  await type(again, "先听大家的");
  await submit(failed.box.querySelector("[data-add]"));
  expect(again.value).toBe("先听大家的");
  expect(failed.toasts).toEqual([["仅发起人可执行此操作", true]]);
});

test("after the event a host seals the discussion into the archive with optional AI one-line summary", async () => {
  const sealed: unknown[][] = [];
  const seal = async (...args: unknown[]): Promise<void> => {
    sealed.push(args);
  };
  const draftAbout = async (): Promise<string> => "围绕周三夜话达成共学共识。";
  const { box, toasts } = await draw(LiveRecap, data.PAST.id, { seal, draftAbout }, { me: data.HOST });
  await press(box.querySelector("[data-collect]"));
  const sheet = document.body.querySelector(".ui-sheet");
  const aiBtn = [...(sheet?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "自动拟一句");
  await press(aiBtn);
  expect(sheet?.querySelector<HTMLTextAreaElement>("textarea")?.value).toBe("围绕周三夜话达成共学共识。");
  await press([...(sheet?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "收入档案馆"));
  expect(sealed).toEqual([[data.PAST.id, { title: "现场讨论", about: "围绕周三夜话达成共学共识。" }]]);
  expect(toasts).toEqual([["已收入档案馆", undefined]]);
  expect(document.body.querySelector(".ui-sheet")).toBeNull();
});

test("the seal sheet validates empty title and surfaces errors thrown by the model", async () => {
  const sealed: unknown[][] = [];
  const seal = async (...args: unknown[]): Promise<void> => {
    sealed.push(args);
    throw new Error("仅发起人可执行此操作");
  };
  const { box } = await draw(LiveRecap, data.PAST.id, { seal }, { me: data.HOST });
  await press(box.querySelector("[data-collect]"));
  const sheet = () => document.body.querySelector(".ui-sheet");
  const titleInput = sheet()?.querySelector<HTMLInputElement>("input");
  if (!titleInput) throw new Error("missing title input");
  await type(titleInput, "   ");
  const saveBtn = () => [...(sheet()?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "收入档案馆");
  await press(saveBtn());
  expect(sheet()?.querySelector(".ui-sheet-error")?.textContent).toBe("请填写标题");
  expect(sealed).toEqual([]);
  await type(titleInput, "现场讨论");
  await press(saveBtn());
  expect(sealed).toEqual([[data.PAST.id, { title: "现场讨论", about: "" }]]);
  expect(sheet()?.querySelector(".ui-sheet-error")?.textContent).toBe("仅发起人可执行此操作");
});

test("in a closed city a room is read as one that is over: no slip to write on, likes counted not pressed, no 隐藏 or 恢复; a host's 想法 and recap lose their field, × and 收入档案馆; reopened, they are back", async () => {
  const t = domain("live");
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW - 3_600_000 });
  const useCity = hookOf(city);

  const page = await draw(LivePage, data.TALK.id, { useCity });
  expect([...page.box.querySelectorAll(".lv-feed .lv-slip p")].map((p) => p.textContent)).toContain("后半场留给提问");
  expect(page.box.querySelector(".lv-dock")).toBeNull();
  expect(page.box.querySelector(".lv-empty")?.textContent).toBe(t("这座城已关闭，不能再写想法。"));
  expect(page.box.querySelector("button.lv-like")).toBeNull();
  expect(page.box.querySelector(".lv-like.st")).not.toBeNull();
  await act(async () => city.set(open));
  expect(page.box.querySelector(".lv-dock")).not.toBeNull();
  expect(page.box.querySelector("button.lv-like")).not.toBeNull();
  act(() => mounted?.unmount());

  await act(async () => city.set({ ...open, closed: data.NOW - 3_600_000 }));
  const host = await draw(LivePage, data.TALK.id, { useCity }, { me: data.HOST });
  expect(host.box.querySelector(".lv-hid-h")).not.toBeNull();
  await press(host.box.querySelector(".lv-hid-h button"));
  const words = [...host.box.querySelectorAll("button")].map((b) => b.textContent);
  expect(words).not.toContain("隐藏");
  expect(words).not.toContain("恢复");
  expect(host.box.querySelector(".lv-hid .lv-slip p")).not.toBeNull();
  act(() => mounted?.unmount());

  const says = await draw(LiveSays, data.SEEDED.id, { useCity });
  expect(says.box.querySelector(".lv-seeds li span")).not.toBeNull();
  expect(says.box.querySelector(".lv-seeds input")).toBeNull();
  expect(says.box.querySelector("[data-drop]")).toBeNull();
  expect(says.box.querySelector(".lv-seeds .lv-sheet-meta")?.textContent).toBe(t("这座城已关闭，不能再写想法。"));
  act(() => mounted?.unmount());

  const recap = await draw(LiveRecap, data.PAST.id, { useCity }, { me: data.HOST });
  expect(recap.box.querySelector(".lv-recap-c")).not.toBeNull();
  expect(recap.box.querySelector("[data-collect]")).toBeNull();
  expect(recap.box.querySelector(".lv-recap .lv-sheet-meta")?.textContent).toBe(t("这座城已关闭，不能再收入档案馆。"));
  await act(async () => city.set(open));
  expect(recap.box.querySelector("[data-collect]")).not.toBeNull();
  expect(recap.box.querySelector(".lv-recap .lv-sheet-meta")).toBeNull();
});

test("a long room draws its first hundred thoughts, and a hundred more on asking", async () => {
  const base = liveOf();
  const many: Thought[] = Array.from({ length: 230 }, (_, i) => ({
    id: `${data.ADA}~m${String(i).padStart(6, "0")}`,
    by: data.ADA,
    at: data.NOW - (i + 1) * 1000,
    text: `想法 ${i}`,
    likes: new Set<string>(),
    ups: 0,
    state: "open",
    anon: true,
    pending: false,
  }));
  const rooms = new Map(base.rooms);
  rooms.set(data.TALK.id, roomFrom(data.TALK, many, null, data.ME, "off", 0));
  const { box } = await draw(LivePage, data.TALK.id, { useLive: hookOf(cell<Live>({ ...base, rooms })) });
  const slips = (): number => box.querySelectorAll(".lv-feed > .lv-slip").length;
  expect(slips()).toBe(100);
  expect(box.querySelector(".lv-feed > .lv-slip p")?.textContent).toBe("想法 0");
  const more = (): HTMLButtonElement | undefined => [...box.querySelectorAll<HTMLButtonElement>(".lv-shown button")][0];
  expect(more()?.textContent).toBe("再显示 100 条");
  await press(more());
  expect(slips()).toBe(200);
  expect(more()?.textContent).toBe("再显示 30 条");
  await press(more());
  expect(slips()).toBe(230);
  expect(more()).toBeUndefined();
});

test("Compose defaults to anonymous, allows switching to named for one thought, then resets back to anonymous", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id);
  const segButtons = [...box.querySelectorAll<HTMLButtonElement>(".lv-seg button")];
  expect(segButtons.map((b) => [b.textContent, b.getAttribute("aria-pressed")])).toEqual([
    ["匿名", "true"],
    ["署名", "false"],
  ]);

  const field = box.querySelector(".lv-tx") as HTMLTextAreaElement;
  await type(field, "默认匿名发布");
  await submit(box.querySelector(".lv-dock"));
  expect(asked).toContainEqual(["say", data.TALK.id, "默认匿名发布"]);

  await press(segButtons[1]);
  expect(segButtons[0]?.getAttribute("aria-pressed")).toBe("false");
  expect(segButtons[1]?.getAttribute("aria-pressed")).toBe("true");
  await type(field, "这一条署名");
  await submit(box.querySelector(".lv-dock"));
  expect(asked).toContainEqual(["say", data.TALK.id, "这一条署名", { named: true }]);

  expect(segButtons[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(segButtons[1]?.getAttribute("aria-pressed")).toBe("false");
});

test("Slips and Hidden list show 匿名 for anonymous thoughts and real names for named thoughts", async () => {
  const { box } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  const slips = [...box.querySelectorAll(".lv-feed > .lv-slip")];
  const byText = (txt: string) => slips.find((el) => el.querySelector("p")?.textContent === txt)?.querySelector(".lv-by")?.textContent;
  expect(byText("先讲问题，再讲方案")).toContain("匿名");
  expect(byText("后半场留给提问")).toContain("鲍勃");
  await press(box.querySelector(".lv-hid button"));
  const hiddenRow = box.querySelector(".lv-hid .lv-slip .lv-by span");
  expect(hiddenRow?.textContent).toBe("匿名");
});
