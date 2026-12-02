// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act, createElement, type FunctionComponent } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { roomFrom } from "../src/live.ts";
import type { Live, Thought, ViewDoc } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { faceOf, kit, liveOf } from "./screens/face.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { LivePage } = await import("../src/client/page.tsx");
const { LiveTools, LiveStrip, LiveNext, LiveRecap } = await import("../src/client/boxes.tsx");

type Phase = "before" | "day" | "after" | "cancelled";
type Surface = "public" | "prepare" | "live" | "recap" | "settings" | "create";
type Role = "host" | "steward" | "crew" | "attendee" | "visitor" | "curator" | "space-admin";
const owner = (sub: string, phase: Phase, surface: Surface, role: Role = "host", from = `/events/${sub}/manage`) => ({
  key: { city: data.CITY.id, event: sub },
  sub,
  phase,
  surface,
  role,
  from,
});
const tools = (sub = data.SEEDED.id) => owner(sub, "before", "settings");
const next = (role: Role = "host") => owner(data.PAST.id, "after", "recap", role);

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

test("an event's thoughts: liking one and writing one reach the model by the event's ref, and the box is cleared", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id);
  const bob = [...box.querySelectorAll(".lv-slip")].find((s) => s.querySelector("p")?.textContent === "后半场留给提问");
  await press(bob?.querySelector(".lv-like"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.BOB}~t2bbbbbb`, true]);
  const ada = [...box.querySelectorAll(".lv-slip")].find((s) => s.querySelector("p")?.textContent === "先讲问题，再讲方案");
  await press(ada?.querySelector(".lv-like.on"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.ADA}~t1aaaaaa`, false]);

  const field = box.querySelector(".lv-tx") as HTMLTextAreaElement;
  expect(box.querySelector<HTMLButtonElement>(".lv-compose .lv-go")?.disabled).toBe(true);
  await type(field, "后半场留给提问");
  expect(box.querySelector<HTMLButtonElement>(".lv-compose .lv-go")?.disabled).toBe(false);
  await submit(box.querySelector(".lv-compose"));
  expect(asked).toContainEqual(["say", data.TALK.id, "后半场留给提问"]);
  expect((box.querySelector(".lv-tx") as HTMLTextAreaElement).value).toBe("");
});

test("what writing throws is said at the foot of the page, and what was written stays", async () => {
  const say = async (): Promise<never> => {
    throw new Error("签到后才能写想法");
  };
  const { box, toasts } = await draw(LivePage, data.TALK.id, { say });
  await type(box.querySelector(".lv-tx") as HTMLTextAreaElement, "我也说一句");
  await submit(box.querySelector(".lv-compose"));
  expect(toasts).toEqual([["签到后才能写想法", true]]);
  expect((box.querySelector(".lv-tx") as HTMLTextAreaElement).value).toBe("我也说一句");
});

test("those who moderate the event hide a thought and restore a hidden one", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  const bob = [...box.querySelectorAll(".lv-feed .lv-slip")].find((s) => s.querySelector("p")?.textContent === "后半场留给提问");
  await press([...(bob?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "隐藏"));
  expect(asked).toContainEqual(["hide", data.TALK.id, `${data.BOB}~t2bbbbbb`]);
  await press([...box.querySelectorAll(".lv-shows button")].find((b) => b.textContent?.startsWith("已隐藏")));
  await press([...box.querySelectorAll(".lv-flow .lv-slip.dim button")].find((b) => b.textContent === "恢复"));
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

test("a host writes preset topics in the settings toolbox; a failed one comes back to the field; × hides one", async () => {
  const { box, asked } = await draw(LiveTools, data.SEEDED.id, tools());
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
  const failed = await draw(LiveTools, data.SEEDED.id, { ...tools(), seed });
  const again = failed.box.querySelector(".lv-seeds input") as HTMLInputElement;
  await type(again, "先听大家的");
  await submit(failed.box.querySelector("[data-add]"));
  expect(again.value).toBe("先听大家的");
  expect(failed.toasts).toEqual([["仅发起人可执行此操作", true]]);
});

test("after the event the host's next step seals the discussion into the archive with an optional AI one-line summary", async () => {
  const sealed: unknown[][] = [];
  const seal = async (...args: unknown[]): Promise<void> => {
    sealed.push(args);
  };
  const draftAbout = async (): Promise<string> => "围绕周三夜话达成共学共识。";
  const { box, toasts } = await draw(LiveNext, data.PAST.id, { ...next(), seal, draftAbout }, { me: data.HOST });
  expect(box.querySelector("[data-collect]")?.textContent).toBe("一键封存进档案馆");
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
  const { box } = await draw(LiveNext, data.PAST.id, { ...next(), seal }, { me: data.HOST });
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

test("in a closed city a room is read as one that is over: no slip to write on, likes counted not pressed, no 隐藏 or 恢复; a host's toolbox and seal step leave while the recap stays readable; reopened, they are back", async () => {
  const t = domain("live");
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: [] };
  const city = cell<CityNow>({ ...open, closed: data.NOW - 3_600_000 });
  const useCity = hookOf(city);

  const page = await draw(LivePage, data.TALK.id, { useCity });
  expect([...page.box.querySelectorAll(".lv-feed .lv-slip p")].map((p) => p.textContent)).toContain("后半场留给提问");
  expect(page.box.querySelector(".lv-compose")).toBeNull();
  expect(page.box.querySelector(".lv-why")?.textContent).toBe(t("这座城已关闭，不能再写想法。"));
  expect(page.box.querySelector("button.lv-like")).toBeNull();
  expect(page.box.querySelector(".lv-like.st")).not.toBeNull();
  await act(async () => city.set(open));
  expect(page.box.querySelector(".lv-compose")).not.toBeNull();
  expect(page.box.querySelector("button.lv-like")).not.toBeNull();
  act(() => mounted?.unmount());

  await act(async () => city.set({ ...open, closed: data.NOW - 3_600_000 }));
  const host = await draw(LivePage, data.TALK.id, { useCity }, { me: data.HOST });
  const peek = [...host.box.querySelectorAll(".lv-shows button")].find((b) => b.textContent?.startsWith("已隐藏"));
  expect(peek).toBeDefined();
  await press(peek);
  const words = [...host.box.querySelectorAll("button")].map((b) => b.textContent);
  expect(words).not.toContain("隐藏");
  expect(words).not.toContain("恢复");
  expect(host.box.querySelector(".lv-flow .lv-slip.dim p")).not.toBeNull();
  act(() => mounted?.unmount());

  const says = await draw(LiveTools, data.SEEDED.id, { ...tools(), useCity });
  expect(says.box.innerHTML).toBe("");
  await act(async () => city.set(open));
  expect(says.box.querySelector(".lv-seeds input")).not.toBeNull();
  act(() => mounted?.unmount());

  await act(async () => city.set({ ...open, closed: data.NOW - 3_600_000 }));
  const sealing = await draw(LiveNext, data.PAST.id, { ...next(), useCity }, { me: data.HOST });
  expect(sealing.box.innerHTML).toBe("");
  const recap = await draw(LiveRecap, data.PAST.id, { ...owner(data.PAST.id, "after", "public", "visitor"), useCity }, { me: data.HOST });
  expect(recap.box.querySelector(".lv-recap-c")).not.toBeNull();
  await act(async () => city.set(open));
  expect(sealing.box.querySelector("[data-collect]")).not.toBeNull();
});

const ROLES: readonly Role[] = ["host", "steward", "crew", "attendee", "visitor", "curator", "space-admin"];
const PHASES: readonly Phase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly Surface[] = ["public", "prepare", "live", "recap", "settings", "create"];

async function drawn(C: unknown, o: ReturnType<typeof owner>, shape: data.Shape = {}): Promise<string> {
  const box = document.createElement("div");
  const root = createRoot(box);
  const props: Record<string, unknown> = { ...kit(), ...faceOf(liveOf(shape)), t: domain("live"), ...o };
  act(() => root.render(createElement(C as FunctionComponent<Record<string, unknown>>, props)));
  const html = box.innerHTML;
  act(() => root.unmount());
  return html;
}

test("each place draws only where its owner says: tools on settings for hosts, strip on the day, next after for hosts, recap after", async () => {
  const where: Record<string, string[]> = { tools: [], strip: [], next: [], recap: [] };
  for (const phase of PHASES)
    for (const surface of SURFACES)
      for (const role of ROLES) {
        const at = `${phase}/${surface}/${role}`;
        if ((await drawn(LiveTools, { ...owner(data.SEEDED.id, phase, surface, role) })) !== "") where.tools?.push(at);
        if ((await drawn(LiveStrip, owner(data.TALK.id, phase, surface, role))) !== "") where.strip?.push(at);
        if ((await drawn(LiveNext, owner(data.PAST.id, phase, surface, role), { me: data.HOST })) !== "") where.next?.push(at);
        if ((await drawn(LiveRecap, owner(data.PAST.id, phase, surface, role))) !== "") where.recap?.push(at);
      }
  const each = (phases: readonly Phase[], surfaces: readonly Surface[], roles: readonly Role[]) =>
    phases.flatMap((p) => surfaces.flatMap((s) => roles.map((r) => `${p}/${s}/${r}`)));
  expect(where.tools).toEqual(each(PHASES, ["settings"], ["host", "steward"]));
  expect(where.strip).toEqual(each(["day"], ["public", "live"], ROLES));
  expect(where.next).toEqual(each(["after"], ["recap"], ["host", "steward"]));
  expect(where.recap).toEqual(each(["after"], ["public", "recap"], ROLES));
}, 20_000);

test("the owner's role is a hint: someone who does not moderate the room gets no tools and no seal even when called a host", async () => {
  expect(await drawn(LiveTools, tools(), { me: data.ADA })).toBe("");
  expect(await drawn(LiveNext, next(), { me: data.ADA })).toBe("");
  expect(await drawn(LiveTools, tools(data.PAST.id), { me: data.HOST })).toBe("");
});

test("with the live capability off no entry is drawn, and the recap keeps what was said, without a way into the room", async () => {
  const off = { off: true } as const;
  expect(await drawn(LiveTools, tools(), off)).toBe("");
  expect(await drawn(LiveStrip, owner(data.TALK.id, "day", "public", "attendee"), off)).toBe("");
  expect(await drawn(LiveNext, next(), { ...off, me: data.HOST })).toBe("");
  const { box } = await draw(LiveRecap, data.PAST.id, owner(data.PAST.id, "after", "public", "visitor"), off);
  expect(box.querySelector(".lv-recap-agree p")?.textContent).toBe("摊位费要公开");
  expect(box.querySelector("a")).toBeNull();
});

test("a quiet room is no card: no recap, no seal, and the strip shows the way in without a count", async () => {
  const quiet = { quiet: true, me: data.HOST } as const;
  expect(await drawn(LiveRecap, owner(data.PAST.id, "after", "public", "visitor"), quiet)).toBe("");
  expect(await drawn(LiveNext, next(), quiet)).toBe("");
  const { box } = await draw(LiveStrip, data.TALK.id, owner(data.TALK.id, "day", "live"), quiet);
  expect(box.querySelector(".lv-pill")?.textContent).toBe("进入现场");
});

const link = (box: Element): { readonly path: string; readonly from: string | null } => {
  const url = new URL(box.querySelector("a")?.getAttribute("href") ?? "", "https://city.test");
  return { path: decodeURIComponent(url.pathname), from: url.searchParams.get("from") };
};

test("links out carry the page they came from, and an unsafe one is dropped", async () => {
  const day = await draw(LiveStrip, data.TALK.id, owner(data.TALK.id, "day", "live"));
  expect(link(day.box)).toEqual({ path: "/live/talk", from: `/events/${data.TALK.id}/manage` });
  expect(day.box.querySelector(".lv-pill-n")?.textContent).toBe("4 条想法");
  act(() => mounted?.unmount());
  for (const from of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/x\u0000y"]) {
    const bad = await draw(LiveStrip, data.TALK.id, owner(data.TALK.id, "day", "public", "attendee", from));
    expect(link(bad.box)).toEqual({ path: "/live/talk", from: null });
    act(() => mounted?.unmount());
  }
  const recap = await draw(LiveRecap, data.PAST.id, owner(data.PAST.id, "after", "public", "visitor", `/events/${data.PAST.id}`));
  expect(link(recap.box)).toEqual({ path: "/live/past/all", from: `/events/${data.PAST.id}` });
});

test("once sealed the next step reads the report, shows it unsent while it is only here, and the recap shows it to all", async () => {
  const { box } = await draw(LiveNext, data.PAST.id, next(), { me: data.HOST, sealed: "pending" });
  expect(box.querySelector("[data-collect]")).toBeNull();
  expect(box.querySelector("a")?.textContent).toBe("查看报告");
  expect(box.querySelector(".unsent")).not.toBeNull();
  act(() => mounted?.unmount());
  const recap = await draw(LiveRecap, data.PAST.id, owner(data.PAST.id, "after", "public", "visitor"), { sealed: "kept" });
  expect(recap.box.querySelector(".lv-recap-report b")?.textContent).toBe("早市现场讨论");
});

test("sealing works with no AI here: the sheet offers no draft, and the host's own words are kept", async () => {
  const sealed: unknown[][] = [];
  const seal = async (...args: unknown[]): Promise<void> => void sealed.push(args);
  const { box } = await draw(LiveNext, data.PAST.id, { ...next(), seal }, { me: data.HOST, ai: false });
  await press(box.querySelector("[data-collect]"));
  const sheet = document.body.querySelector(".ui-sheet");
  expect([...(sheet?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).not.toContain("自动拟一句");
  const about = sheet?.querySelector<HTMLTextAreaElement>("textarea");
  if (!about) throw new Error("no about field");
  await type(about, "我们决定周六开早市");
  await press([...(sheet?.querySelectorAll("button") ?? [])].find((b) => b.textContent === "收入档案馆"));
  expect(sealed).toEqual([[data.PAST.id, { title: "现场讨论", about: "我们决定周六开早市" }]]);
});

const texts = (box: Element, selector: string): (string | null)[] => [...box.querySelectorAll(selector)].map((x) => x.textContent);

test("全场 opens on 想法 even with no AI: the thoughts newest first, each with its time in the event's zone, its writer and its likes", async () => {
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, {}, { ai: false, bare: true });
  expect(texts(box, ".lv-tabs button[aria-pressed=true]")).toEqual(["想法"]);
  expect(texts(box, ".lv-stream .lv-slip p")).toEqual([
    "能不能把录音放进档案馆",
    "后半场留给提问",
    "先讲问题，再讲方案",
    "欢迎大家，先说说你最关心的事",
  ]);
  expect(texts(box, ".lv-stream .lv-time")).toEqual(["18:55", "18:20", "18:10", "18:02"]);
  expect(box.querySelector(".lv-stream .lv-slip:last-child .lv-by")?.textContent).toContain("主办方");
  expect(box.querySelector(".lv-stream .lv-slip:last-child .lv-chip")?.textContent).toBe("发起人");
  expect(box.querySelector(".lv-stream .lv-slip:first-child .lv-chip")).toBeNull();
  expect(box.querySelectorAll(".lv-stream .lv-slip .lv-av").length).toBe(4);
  expect(box.querySelector(".lv-tt span")?.textContent).toBe("7 人签到 · 3 人发言或点赞");
  expect(box.querySelector(".lv-arc")).toBeNull();
  expect(box.querySelector(".lv-compose .lv-tx")).not.toBeNull();
  expect([...box.querySelectorAll(".lv-side .lv-stats dd")].map((x) => x.textContent)).toEqual(["4", "3", "7"]);

  await press([...box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "观点"));
  expect(box.querySelector(".lv-stream")).toBeNull();
  expect(box.querySelector(".lv-cloud, .lv-wall, .lv-arc")).toBeNull();
  expect(box.querySelector(".lv-p2 .lv-empty")?.textContent).toBe("暂无观点");
});

test("a room with no thoughts says it is still reading until the first reading is done, then that there are none", async () => {
  const live = cell<Live>(liveOf({ quiet: true, syncing: true }));
  const all = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(live) });
  expect(all.box.querySelector(".lv-flow .lv-empty")?.textContent).toBe("正在读取…");
  await act(async () => live.set(liveOf({ quiet: true })));
  expect(all.box.querySelector(".lv-flow .lv-empty")?.textContent).toBe("暂无想法");
});

test("those who may not write see why instead of the slip, and likes only counted: not checked in, before it starts, after it ends", async () => {
  const visitor = await draw(LivePage, `${data.TALK.id}/all`, {}, { me: data.DAN });
  expect(visitor.box.querySelector(".lv-tx")).toBeNull();
  expect(visitor.box.querySelector(".lv-flow .lv-why")?.textContent).toBe("签到后可以写想法");
  expect(visitor.box.querySelector("button.lv-like")).toBeNull();
  expect(visitor.box.querySelectorAll(".lv-like.st").length).toBe(4);
  act(() => mounted?.unmount());

  const early = await draw(LivePage, data.SEEDED.id);
  expect(early.box.querySelector(".lv-tx")).toBeNull();
  expect(early.box.querySelector(".lv-why")?.textContent).toBe("活动开始后可以写想法");
  act(() => mounted?.unmount());

  const late = await draw(LivePage, data.PAST.id);
  expect(late.box.querySelector(".lv-tx")).toBeNull();
  expect(late.box.querySelector(".lv-why")?.textContent).toBe("活动已结束，不能再写想法");
  expect(late.box.querySelector("button.lv-like")).toBeNull();
  act(() => mounted?.unmount());

  const host = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  expect(host.box.querySelector(".lv-why")).toBeNull();
  expect(host.box.querySelector(".lv-tx")).not.toBeNull();
});

test("someone who may write but has neither written nor liked here reads the three most liked thoughts first, liking one or pressing 开始写 opens the box", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id, {}, { newcomer: true });
  expect(box.querySelector(".lv-compose")).toBeNull();
  expect(box.querySelector(".lv-flow > .lv-primer + .lv-shows")).not.toBeNull();
  expect(box.querySelector(".lv-primer .lv-h")?.textContent).toBe("先看看大家在说什么");
  expect(texts(box, ".lv-primer .lv-slip p")).toEqual(["欢迎大家，先说说你最关心的事", "先讲问题，再讲方案", "后半场留给提问"]);
  await press(box.querySelector(".lv-primer button.lv-like"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.HOST}~t4dddddd`, true]);
  await press([...box.querySelectorAll(".lv-primer button")].find((b) => b.textContent === "开始写"));
  expect(box.querySelector(".lv-primer")).toBeNull();
  expect(box.querySelector(".lv-flow > .lv-compose .lv-tx")).not.toBeNull();
  expect(document.activeElement).toBe(box.querySelector(".lv-tx"));
  act(() => mounted?.unmount());

  for (const shape of [{}, { me: data.HOST }, { newcomer: true, quiet: true }]) {
    const other = await draw(LivePage, data.TALK.id, {}, shape);
    expect(other.box.querySelector(".lv-primer")).toBeNull();
    expect(other.box.querySelector(".lv-compose .lv-tx")).not.toBeNull();
    act(() => mounted?.unmount());
  }
  const visitor = await draw(LivePage, data.TALK.id, {}, { me: data.DAN });
  expect(visitor.box.querySelector(".lv-primer")).toBeNull();
  expect(visitor.box.querySelector(".lv-why")).not.toBeNull();
});

test("an event's room opens on everyone's 想法 with the box to write in at its head; 我发的 keeps the person's own; 已隐藏 is for those who moderate", async () => {
  const { box } = await draw(LivePage, data.TALK.id);
  expect(box.querySelector(".lv-tt h1")?.textContent).toBe(data.TALK.title);
  expect(texts(box, ".lv-tabs button[aria-pressed=true]")).toEqual(["想法"]);
  expect(texts(box, ".lv-stream .lv-time")).toEqual(["18:55", "18:20", "18:10", "18:02"]);
  expect(box.querySelector(".lv-flow > .lv-compose + .lv-shows")).not.toBeNull();
  expect(texts(box, ".lv-shows button")).toEqual(["全部4", "我发的1"]);
  await press(box.querySelector(".lv-shows button:nth-child(2)"));
  expect(texts(box, ".lv-stream .lv-slip p")).toEqual(["能不能把录音放进档案馆"]);
  expect(box.querySelector(".lv-compose .lv-tx")).not.toBeNull();
  act(() => mounted?.unmount());

  const none = await draw(LivePage, data.TALK.id, {}, { me: data.DAN });
  expect(texts(none.box, ".lv-shows button")).toEqual(["全部4"]);
  act(() => mounted?.unmount());

  const fresh = await draw(LivePage, data.TALK.id, {}, { me: data.HOST, quiet: true });
  await press([...fresh.box.querySelectorAll(".lv-shows button")].find((b) => b.textContent?.startsWith("我发的")));
  expect(fresh.box.querySelector(".lv-flow .lv-empty")?.textContent).toBe("你还没有发过想法");
  act(() => mounted?.unmount());

  const host = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  expect(texts(host.box, ".lv-shows button")).toEqual(["全部4", "我发的1", "已隐藏1"]);
});

test("想法 takes new thoughts on top while the person is at its head; once they read down, others' new ones wait on a pill that shows them and takes them up", async () => {
  const seen: ((entries: { isIntersecting: boolean }[]) => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        seen.push(callback);
      }
      observe(): void {}
      disconnect(): void {}
    },
  );
  const scrolled = vi.fn();
  const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scrolled, configurable: true, writable: true });
  try {
    const base = liveOf({ bare: true });
    const thoughts = data.thoughtsOf(data.TALK);
    const roomWith = (extra: Thought[]) => {
      const rooms = new Map(base.rooms);
      rooms.set(data.TALK.id, roomFrom(data.TALK, [...thoughts, ...extra], null, data.ME, "off", 0));
      return { ...base, rooms };
    };
    const live = cell<Live>(roomWith([]));
    const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(live) });
    expect(scrolled).toHaveBeenCalledTimes(0);
    const one = (id: string, by: string, at: number, text: string, pending = false): Thought => ({
      id,
      by,
      at,
      text,
      likes: new Set(),
      ups: 0,
      state: "open",
      own: true,
      pending,
    });
    const a = one(`${data.ADA}~n1aaaaaa`, data.ADA, data.NOW - 60_000, "新来的一条");
    await act(async () => live.set(roomWith([a])));
    expect(scrolled).toHaveBeenCalledTimes(0);
    expect(box.querySelector(".lv-new")).toBeNull();
    expect(texts(box, ".lv-stream .lv-slip p")[0]).toBe("新来的一条");
    expect(box.querySelector(".lv-fab")).toBeNull();

    await act(async () => {
      for (const f of seen) f([{ isIntersecting: false }]);
    });
    expect(box.querySelector(".lv-fab")).not.toBeNull();
    const b = one(`${data.BOB}~n2bbbbbb`, data.BOB, data.NOW - 30_000, "又一条");
    const c = one(`${data.ADA}~n3cccccc`, data.ADA, data.NOW - 45 * 60_000, "晚到的早想法");
    await act(async () => live.set(roomWith([a, b, c])));
    expect(scrolled).toHaveBeenCalledTimes(0);
    expect(box.querySelector("[role=status] .lv-new")?.textContent).toBe("2 条新想法");
    expect(texts(box, ".lv-stream .lv-slip p")).toEqual([
      "新来的一条",
      "能不能把录音放进档案馆",
      "后半场留给提问",
      "先讲问题，再讲方案",
      "欢迎大家，先说说你最关心的事",
    ]);
    await press(box.querySelector(".lv-new"));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(box.querySelector(".lv-new")).toBeNull();
    expect(texts(box, ".lv-stream .lv-slip p")).toEqual([
      "又一条",
      "新来的一条",
      "能不能把录音放进档案馆",
      "后半场留给提问",
      "晚到的早想法",
      "先讲问题，再讲方案",
      "欢迎大家，先说说你最关心的事",
    ]);
    expect(box.querySelectorAll(".lv-stream .lv-slip.arrive").length).toBe(3);

    const mine = one(`${data.ME}~n4dddddd`, data.ME, data.NOW, "我刚写的", true);
    await act(async () => live.set(roomWith([a, b, c, mine])));
    expect(scrolled).toHaveBeenCalledTimes(2);
    expect(box.querySelector(".lv-new")).toBeNull();
    expect(texts(box, ".lv-stream .lv-slip p")[0]).toBe("我刚写的");

    await act(async () => {
      for (const f of seen) f([{ isIntersecting: true }]);
    });
    expect(box.querySelector(".lv-new")).toBeNull();
    expect(box.querySelector(".lv-fab")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    if (was) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", was);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

const longRoom = (k: number): Live => {
  const base = liveOf();
  const many: Thought[] = Array.from({ length: k }, (_, i) => ({
    id: `${data.ADA}~m${String(i).padStart(6, "0")}`,
    by: data.ADA,
    at: data.NOW - (i + 1) * 1000,
    text: `想法 ${i}`,
    likes: new Set<string>(),
    ups: 0,
    state: "open",
    own: true,
    pending: false,
  }));
  const rooms = new Map(base.rooms);
  rooms.set(data.TALK.id, roomFrom(data.TALK, many, null, data.ME, "off", 0));
  return { ...base, rooms };
};

test("a long flow shows its newest twenty on top, and earlier ones twenty at a time from the foot", async () => {
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(cell<Live>(longRoom(50))) });
  const slips = (): number => box.querySelectorAll(".lv-stream > .lv-slip").length;
  expect(slips()).toBe(20);
  expect(box.querySelector(".lv-stream > .lv-slip p")?.textContent).toBe("想法 0");
  expect(box.querySelector(".lv-stream + .lv-earlier")).not.toBeNull();
  const more = (): HTMLButtonElement | null => box.querySelector<HTMLButtonElement>(".lv-earlier button");
  expect(more()?.textContent).toBe("显示更早的 20 条");
  await press(more());
  expect(slips()).toBe(40);
  expect(more()?.textContent).toBe("显示更早的 10 条");
  await press(more());
  expect(slips()).toBe(50);
  expect(box.querySelector(".lv-stream > .lv-slip:last-child p")?.textContent).toBe("想法 49");
  expect(more()).toBeNull();
});

test("the next twenty load on their own as the person nears the foot of the flow", async () => {
  const watched: { node: Element; callback: (entries: { isIntersecting: boolean }[]) => void }[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      readonly callback: (entries: { isIntersecting: boolean }[]) => void;
      constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
        this.callback = callback;
      }
      observe(node: Element): void {
        watched.push({ node, callback: this.callback });
      }
      disconnect(): void {
        const at = watched.findIndex((w) => w.callback === this.callback);
        if (at >= 0) watched.splice(at, 1);
      }
    },
  );
  try {
    const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(cell<Live>(longRoom(50))) });
    const slips = (): number => box.querySelectorAll(".lv-stream > .lv-slip").length;
    const reach = async (): Promise<void> => {
      const foot = watched.find((w) => w.node.classList.contains("lv-earlier"));
      expect(foot).toBeDefined();
      await act(async () => foot?.callback([{ isIntersecting: true }]));
    };
    expect(slips()).toBe(20);
    await reach();
    expect(slips()).toBe(40);
    await reach();
    expect(slips()).toBe(50);
    expect(watched.some((w) => w.node.classList.contains("lv-earlier"))).toBe(false);
  } finally {
    vi.unstubAllGlobals();
  }
});

const slipOf = (box: Element, text: string): Element | undefined =>
  [...box.querySelectorAll(".lv-stream > .lv-slip")].find((s) => s.querySelector(":scope > .lv-post > p")?.textContent === text);

test("who may write has 我有不同看法 beside others' thoughts, not their own; it opens a box under the thought, and the reply reaches the model with what it answers", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id);
  expect(box.querySelectorAll(".lv-stream .lv-differ").length).toBe(3);
  expect(slipOf(box, "能不能把录音放进档案馆")?.querySelector(".lv-differ")).toBeNull();
  expect(box.textContent).not.toMatch(/踩|跳过|-\d/);
  const bob = slipOf(box, "后半场留给提问");
  expect(bob?.querySelector(".lv-differ")?.textContent).toBe("我有不同看法");
  await press(bob?.querySelector(".lv-differ"));
  const reply = slipOf(box, "后半场留给提问")?.querySelector(".lv-reply");
  expect(reply?.querySelector<HTMLTextAreaElement>(".lv-tx")?.placeholder).toBe("说说你的不同看法");
  expect(box.querySelectorAll(".lv-reply").length).toBe(1);
  await press(reply?.querySelector(".lv-quit"));
  expect(box.querySelector(".lv-reply")).toBeNull();

  await press(slipOf(box, "后半场留给提问")?.querySelector(".lv-differ"));
  await type(box.querySelector(".lv-reply .lv-tx") as HTMLTextAreaElement, "提问留到最后，先走的人就问不上了");
  await submit(box.querySelector(".lv-reply"));
  expect(asked).toContainEqual(["say", data.TALK.id, "提问留到最后，先走的人就问不上了", { re: `${data.BOB}~t2bbbbbb` }]);
  expect(box.querySelector(".lv-reply")).toBeNull();
  expect((box.querySelector(".lv-compose .lv-tx") as HTMLTextAreaElement).value).toBe("");
});

test("我有不同看法 is only for who may write, and only while the room is open", async () => {
  for (const [sub, shape] of [
    [data.TALK.id, { me: data.DAN }],
    [data.SEEDED.id, {}],
    [data.PAST.id, {}],
  ] as const) {
    const { box } = await draw(LivePage, sub, {}, shape);
    expect(box.querySelectorAll(".lv-slip").length).toBeGreaterThan(0);
    expect(box.querySelector(".lv-differ")).toBeNull();
    act(() => mounted?.unmount());
  }
  const host = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  expect(host.box.querySelectorAll(".lv-stream .lv-differ").length).toBe(3);
});

test("a reply quotes what it answers, and the quote takes the person to it; one that answers a thought no longer shown says so and goes nowhere", async () => {
  const scrolled = vi.fn();
  const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { value: scrolled, configurable: true, writable: true });
  try {
    const { box } = await draw(LivePage, data.TALK.id, {}, { replies: true });
    const carol = slipOf(box, "提问留到最后，先走的人就问不上了");
    const quote = carol?.querySelector("button.lv-re");
    expect(quote?.textContent).toBe("回应 鲍勃后半场留给提问");
    expect(slipOf(box, "后半场留给提问")?.classList.contains("hit")).toBe(false);
    await press(quote);
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(slipOf(box, "后半场留给提问")?.classList.contains("hit")).toBe(true);

    const bob = slipOf(box, "市集的事散会后再说吧");
    expect(bob?.querySelector("button.lv-re")).toBeNull();
    expect(bob?.querySelector(".lv-re.gone")?.textContent).toBe("回应的想法已不可见");
    expect(box.textContent).not.toContain("周末二手市集");
  } finally {
    if (was) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", was);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  }
});

test("a quote of a thought not yet loaded loads down to it, and one seen from 我发的 or 观点 goes back to everyone's 想法", async () => {
  const base = longRoom(50);
  const old = base.rooms.get(data.TALK.id)?.flow[0];
  if (!old) throw new Error("no oldest thought");
  const reply: Thought = { ...old, id: `${data.ME}~rrrrrrrr`, by: data.ME, at: data.NOW, text: "我不同意最早那条", own: true, re: old.id };
  const rooms = new Map(base.rooms);
  const was = base.rooms.get(data.TALK.id);
  rooms.set(data.TALK.id, roomFrom(data.TALK, [...(was?.flow ?? []), reply], null, data.ME, "off", 0));
  const { box } = await draw(LivePage, data.TALK.id, { useLive: hookOf(cell<Live>({ ...base, rooms })) });
  expect(box.querySelectorAll(".lv-stream > .lv-slip").length).toBe(20);
  expect(slipOf(box, "想法 49")).toBeUndefined();
  await press(box.querySelector(".lv-shows button:nth-child(2)"));
  expect(texts(box, ".lv-stream > .lv-slip > .lv-post > p")).toEqual(["我不同意最早那条"]);
  await press(box.querySelector("button.lv-re"));
  expect(texts(box, ".lv-shows button[aria-pressed=true]")).toEqual(["全部51"]);
  expect(box.querySelectorAll(".lv-stream > .lv-slip").length).toBe(51);
  expect(slipOf(box, "想法 49")?.classList.contains("hit")).toBe(true);
});

test("我有不同看法 on 观点 opens the box under that thought there, and the reply reaches the model with what it answers", async () => {
  const { box, asked } = await draw(LivePage, `${data.TALK.id}/all`);
  await press([...box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "观点"));
  const agree = box.querySelector(".lv-agree .lv-differ");
  expect(agree?.getAttribute("aria-label")).toBe("我有不同看法");
  await press(agree);
  expect(texts(box, ".lv-tabs button[aria-pressed=true]")).toEqual(["观点"]);
  expect(box.querySelectorAll(".lv-reply").length).toBe(1);
  await type(box.querySelector(".lv-agree .lv-reply .lv-tx") as HTMLTextAreaElement, "也想先听听方案");
  await submit(box.querySelector(".lv-agree .lv-reply"));
  expect(asked).toContainEqual(["say", data.TALK.id, "也想先听听方案", { re: `${data.HOST}~t4dddddd` }]);
  expect(box.querySelector(".lv-reply")).toBeNull();
});

const openMenu = async (slip: Element | undefined): Promise<HTMLElement[]> => {
  const more = slip?.querySelector(".lv-more-acts");
  if (!more) throw new Error("no menu on this thought");
  await act(async () => void more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
  return [...document.querySelectorAll<HTMLElement>(".ui-menu-item")];
};
const choose = async (items: readonly HTMLElement[], label: string): Promise<void> => {
  const item = items.find((x) => x.textContent === label);
  if (!item) throw new Error(`no item ${label}`);
  await act(async () => item.click());
  await settle();
};

test("those who moderate mark a thought off the point, or a repeat of another they pick, from its menu; others see no menu", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  const items = await openMenu(slipOf(box, "先讲问题，再讲方案"));
  expect(items.map((x) => x.textContent)).toEqual(["标为无关", "标为重复…"]);
  await choose(items, "标为无关");
  expect(asked).toContainEqual(["mark", data.TALK.id, `${data.ADA}~t1aaaaaa`, "off"]);

  await choose(await openMenu(slipOf(box, "后半场留给提问")), "标为重复…");
  expect(box.querySelector(".lv-picking")?.textContent).toContain("选出它重复的那条想法");
  expect(slipOf(box, "后半场留给提问")?.querySelector(".lv-pick")).toBeNull();
  await press(slipOf(box, "先讲问题，再讲方案")?.querySelector(".lv-pick"));
  expect(asked).toContainEqual(["mark", data.TALK.id, `${data.BOB}~t2bbbbbb`, "dup", `${data.ADA}~t1aaaaaa`]);
  expect(box.querySelector(".lv-picking")).toBeNull();

  await choose(await openMenu(slipOf(box, "后半场留给提问")), "标为重复…");
  await press(box.querySelector(".lv-picking button"));
  expect(box.querySelector(".lv-picking")).toBeNull();
  expect(box.querySelector(".lv-pick")).toBeNull();

  const guest = await draw(LivePage, data.TALK.id);
  expect(guest.box.querySelector(".lv-more-acts")).toBeNull();
});

test("a marked thought stays on the timeline with a quiet tag, a repeat quoting the one it repeats; those who moderate take the mark back", async () => {
  const { box, asked } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST, marked: true });
  const repeat = slipOf(box, "后半场留给提问");
  expect(repeat?.querySelector(".lv-mark")?.textContent).toBe("重复");
  expect(repeat?.querySelector(".lv-dup")?.textContent).toContain("先讲问题，再讲方案");
  expect(slipOf(box, "能不能把录音放进档案馆")?.querySelector(".lv-mark")?.textContent).toBe("无关");
  const items = await openMenu(repeat);
  expect(items.map((x) => x.textContent)).toEqual(["取消标记"]);
  await choose(items, "取消标记");
  expect(asked).toContainEqual(["unmark", data.TALK.id, `${data.BOB}~t2bbbbbb`]);

  const guest = await draw(LivePage, data.TALK.id, {}, { marked: true });
  expect(slipOf(guest.box, "后半场留给提问")?.querySelector(".lv-mark")?.textContent).toBe("重复");
});

const viewing = (view: ViewDoc): Live => {
  const state = liveOf();
  const e = state.events.get(data.TALK.id);
  if (!e) throw new Error("no such event");
  const rooms = new Map(state.rooms);
  rooms.set(e.id, roomFrom(e, data.thoughtsOf(e), view, data.ME, "idle", 0));
  return { ...state, rooms };
};

test("观点 still draws when a summary's time cannot be shown: the note leaves the time out", async () => {
  const live = cell<Live>(viewing({ ...data.TALK_VIEW, t: 8_640_000_000_000_001 }));
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(live) });
  await press([...box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "观点"));
  expect(box.querySelector(".lv-cloud")).not.toBeNull();
  expect(box.querySelector(".lv-ainote")?.textContent).toBe("AI依据 4 条想法归纳");
});

test("a summary that kept only the chat, with too few people left with a stance, says how many more are needed", async () => {
  const live = cell<Live>(viewing({ ...data.TALK_VIEW, views: [], agree: "" }));
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(live) });
  await toViews(box);
  expect(texts(box, ".lv-gather h2")).toEqual(["再有 1 人表态，就开始归纳观点"]);
  expect(box.textContent).not.toContain("目前大家看法一致");
});

test("a moderator sees hiding and marking controls after the event ends", async () => {
  const { box, asked } = await draw(LivePage, data.PAST.id, {}, { me: data.HOST });
  const hide = [...box.querySelectorAll(".lv-stream button")].find((b) => b.textContent === "隐藏");
  expect(hide).toBeDefined();
  await press(hide);
  expect(asked).toContainEqual(["hide", data.PAST.id, data.thoughtsOf(data.PAST).at(-1)?.id]);
  expect(box.querySelector(".lv-stream button.lv-more-acts")).not.toBeNull();
});

test("a visitor with enough voices in an unsummarised room sees who can start the summary", async () => {
  const base = liveOf({ bare: true, me: data.DAN });
  const room = base.rooms.get(data.TALK.id);
  if (!room) throw new Error("Missing room");
  const rooms = new Map(base.rooms);
  rooms.set(data.TALK.id, { ...room, voices: 4 });
  const { box } = await draw(LivePage, data.TALK.id, { useLive: hookOf(cell<Live>({ ...base, rooms })) }, { tab: "views" });
  await press([...box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "观点"));
  expect(box.querySelector(".lv-p2 .lv-empty")?.textContent).toBe("等发起人或审核人打开现场后开始归纳");
});

const toViews = async (box: Element): Promise<void> =>
  press([...box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "观点"));
const rich = async (shape: data.Shape = {}, over: Record<string, unknown> = {}) => {
  const drawn = await draw(LivePage, `${data.TALK.id}/all`, over, { rich: "all", ...shape });
  await toViews(drawn.box);
  return drawn;
};
const noteOf = (box: Element, text: string): Element | undefined =>
  [...box.querySelectorAll(".lv-note")].find((x) => x.querySelector(":scope > p")?.textContent === text);
const bubbleOf = (box: Element, name: string): Element | undefined =>
  [...box.querySelectorAll("button.lv-bub")].find((x) => x.querySelector("b")?.textContent === name);
const chipOf = (box: Element, selector: string, label: string): Element | undefined =>
  [...box.querySelectorAll(selector)].find((x) => x.textContent?.startsWith(label));

test("观点 opens on bubbles: one a view sized by its people, the most liked words on the largest, those still thinking as an outline, the person's own marked 我", async () => {
  const { box } = await rich();
  expect(box.querySelector(".lv")?.classList.contains("ui-tone-warm")).toBe(true);
  expect(texts(box, ".lv-vhead h2")).toEqual(["18 人，4 种观点"]);
  expect(texts(box, ".lv-vhead .lv-ainote")).toEqual(["AI依据 19 条想法归纳，18:36 更新"]);
  expect(texts(box, ".lv-seg button[aria-pressed=true]")).toEqual(["气泡"]);
  expect(texts(box, "button.lv-bub b")).toEqual(["先把场地定下来", "多办小组，少开大会", "账目先摊开", "照顾好新来的人"]);
  expect(texts(box, "button.lv-bub .lv-bub-n")).toEqual(["6人", "5人", "3人", "2人"]);
  const sizes = [...box.querySelectorAll<HTMLElement>("button.lv-bub")].map((x) => Number(x.style.getPropertyValue("--nd")));
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  expect(texts(box, ".lv-bub-q")).toEqual([
    "图书室那间每周三晚上都空着，能不能先租下来试三个月？",
    "大会上总是那几个人在说，小组里每个人都能开口。",
  ]);
  expect(bubbleOf(box, "多办小组，少开大会")?.querySelector(".lv-bub-me")?.textContent).toBe("我");
  expect(box.querySelectorAll(".lv-bub-me").length).toBe(1);
  const quiet = box.querySelector(".lv-bub.u");
  expect(quiet?.tagName).toBe("DIV");
  expect(quiet?.getAttribute("aria-label")).toBe("还在想 2 人");
  expect(quiet?.querySelector(".lv-av")).toBeNull();
  expect(Number((quiet as HTMLElement).style.getPropertyValue("--nd"))).toBeLessThan(sizes[0] ?? 0);
  expect(texts(box, ".lv-agree h3, .lv-agree-b > p")).toEqual(["大家都认同", "不管先做哪件，希望明年的活动都能提前一个月公布。"]);
  expect(texts(box, ".lv-rchip")).toEqual(["未归类1", "提问与闲聊2"]);
  expect(box.querySelector(".lv-arc, .lv-legend")).toBeNull();
});

test("a view no one leans to is a chip under the bubbles, not a bubble", async () => {
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, faceOf(liveOf({ marked: true })));
  await toViews(box);
  expect(texts(box, "button.lv-bub b")).toEqual(["先定问题"]);
  expect(texts(box, ".lv-rchip")).toEqual(["多留提问0 人", "提问与闲聊1"]);
  await press(box.querySelector(".lv-rchip"));
  expect(texts(box, ".lv-hero h2")).toEqual(["多留提问"]);
});

test("观点 has nothing that folds, no way to vote down or skip, and its 怎么算的 opens a note in the warm tone", async () => {
  const { box } = await rich();
  const plain = (): void => {
    expect(box.querySelector(".lv-vmain details, .lv-vmain summary, .lv-vmain [aria-expanded]:not([aria-haspopup])")).toBeNull();
    expect(box.querySelector(".lv-vmain")?.textContent).not.toMatch(/踩|跳过|-\d/);
  };
  plain();
  expect(box.querySelector(".lv-vmain")?.textContent).not.toContain("每人只算进一种观点");
  await press(box.querySelector(".lv-how"));
  const pop = document.querySelector(".lv-how-pop");
  expect([...(pop?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual([
    "AI 读全场的想法，把主张相同的归成一种观点：至少 4 人写下有立场的想法才开始归纳，每种观点至少有 2 人写过",
    "每人只算进一种观点：看你写的想法大多在哪一种，写得一样多再看你赞的；只赞没写的，按赞的算",
    "提问、闲聊和发起人的话题不算立场；有立场但还归不进的放在「未归类」，攒够了会归纳出新的观点",
    "「大家都认同」的那条，要有至少两种观点的人写过或赞过",
  ]);
  expect(pop?.classList.contains("ui-tone-warm")).toBe(true);
  await press(box.querySelector(".lv-how"));
  await press(box.querySelector(".lv-seg button:last-child"));
  plain();
  await press(box.querySelector("button.lv-col-hd"));
  plain();
});

test("气泡 or 便签墙 is remembered for the event: back from 想法, and when the page is opened again", async () => {
  const face = faceOf(liveOf({ rich: "all" }));
  const first = await draw(LivePage, `${data.TALK.id}/all`, face);
  await toViews(first.box);
  expect(first.box.querySelector(".lv-cloud")).not.toBeNull();
  expect(first.box.querySelector(".lv-wall")).toBeNull();
  await press(chipOf(first.box, ".lv-seg button", "便签墙"));
  expect(texts(first.box, ".lv-seg button[aria-pressed=true]")).toEqual(["便签墙"]);
  expect(first.box.querySelector(".lv-cloud")).toBeNull();
  expect(first.box.querySelector(".lv-wall")).not.toBeNull();
  await press([...first.box.querySelectorAll(".lv-tabs button")].find((b) => b.textContent === "想法"));
  await toViews(first.box);
  expect(first.box.querySelector(".lv-wall")).not.toBeNull();
  act(() => mounted?.unmount());

  const again = await draw(LivePage, `${data.TALK.id}/all`, face);
  expect(again.box.querySelector(".lv-wall")).not.toBeNull();
  const other = await draw(LivePage, `${data.PAST.id}/all`, face);
  await toViews(other.box);
  expect(other.box.querySelector(".lv-wall")).toBeNull();
  await press(chipOf(again.box, ".lv-seg button", "气泡"));
  expect(again.box.querySelector(".lv-cloud")).not.toBeNull();
});

test("便签墙 has a column a view, the most people first, and a last one for what fits no view; a note carries its replies with the view each replier leans to", async () => {
  const { box } = await rich();
  await press(chipOf(box, ".lv-seg button", "便签墙"));
  expect(texts(box, ".lv-col-hd b")).toEqual(["先把场地定下来", "多办小组，少开大会", "账目先摊开", "照顾好新来的人", "未归类 · 闲聊"]);
  expect(texts(box, ".lv-col-hd > span:last-child")).toEqual(["6 人", "5 人", "3 人", "2 人", "3 条"]);
  expect(texts(box, ".lv-col.s1 .lv-col-hd .lv-tag")).toEqual(["你"]);
  expect(texts(box, ".lv-col.s0 .lv-note > p")).toEqual([
    "图书室那间每周三晚上都空着，能不能先租下来试三个月？",
    "没有固定的地方，每次光找场地就花掉一半精力。",
    "场地定了，海报上的地址就不用每次都改了。",
    "可以先和社区中心谈个长期价，比自己租便宜。",
    "地方固定下来，也方便放共享的书和工具。",
  ]);
  expect(box.querySelector(".lv-vmain")?.textContent).not.toContain("今天想听听大家");
  const first = noteOf(box, "图书室那间每周三晚上都空着，能不能先租下来试三个月？");
  expect(texts(first ?? box, ".lv-answer-by b, .lv-answer-by .lv-vpill, .lv-answer p")).toEqual([
    "南风",
    "多办小组，少开大会",
    "场地重要，不过先有小组，人多了自然知道要多大的地方。",
  ]);
  expect(texts(box, ".lv-col.s2 .lv-answer-by .lv-vpill")).toEqual([]);
  expect(texts(box, ".lv-col.u .lv-note > p")).toHaveLength(3);
  expect(texts(box, ".lv-agree-b > p")).toEqual(["不管先做哪件，希望明年的活动都能提前一个月公布。"]);
});

test("a bubble, a column's head or a chip opens one view: its claim, who leans to it and its notes; the chips go to the others, and 全部 goes back", async () => {
  const { box } = await rich();
  await press(bubbleOf(box, "先把场地定下来"));
  expect(box.querySelector(".lv-cloud, .lv-vhead")).toBeNull();
  expect(texts(box, ".lv-strip .lv-vchip")).toEqual([
    "全部",
    "6先把场地定下来",
    "5多办小组，少开大会",
    "3账目先摊开",
    "2照顾好新来的人",
    "1未归类",
    "2提问与闲聊",
  ]);
  expect(texts(box, ".lv-strip .lv-vchip[aria-pressed=true]")).toEqual(["6先把场地定下来"]);
  expect(texts(box, ".lv-hero-k, .lv-hero h2, .lv-hero-say")).toEqual([
    "6 人 · 5 条想法 · 获赞 19",
    "先把场地定下来",
    "有个固定的地方，其他活动才排得开。",
  ]);
  expect(box.querySelector(".lv-hero-who > span:last-child")?.textContent).toBe("林溪、老陈 等 6 人");
  expect(box.querySelectorAll(".lv-hero-who .lv-faces .lv-av").length).toBe(6);
  expect(box.querySelectorAll(".lv-notes.masonry > .lv-note").length).toBe(5);
  expect(box.querySelector(".lv-vmain")?.textContent).not.toContain("今天想听听大家");

  await press(chipOf(box, ".lv-strip .lv-vchip", "5多办小组"));
  expect(texts(box, ".lv-hero-k, .lv-hero h2")).toEqual(["5 人 · 4 条想法 · 获赞 16你在这里", "多办小组，少开大会"]);
  expect(texts(box, ".lv-note .lv-re")).toHaveLength(1);
  await press(chipOf(box, ".lv-strip .lv-vchip", "全部"));
  expect(box.querySelector(".lv-hero, .lv-strip")).toBeNull();
  expect(box.querySelector(".lv-cloud")).not.toBeNull();

  await press(chipOf(box, ".lv-seg button", "便签墙"));
  await press(box.querySelector(".lv-col.s2 button.lv-col-hd"));
  expect(texts(box, ".lv-hero h2")).toEqual(["账目先摊开"]);
  await press(chipOf(box, ".lv-strip .lv-vchip", "全部"));
  expect(box.querySelector(".lv-wall")).not.toBeNull();
});

test("未归类 and 提问与闲聊 open from their chips, each with what it holds", async () => {
  const { box } = await rich();
  await press(chipOf(box, ".lv-rchip", "未归类"));
  expect(texts(box, ".lv-hero-k, .lv-hero h2")).toEqual(["1 条想法", "未归类"]);
  expect(texts(box, ".lv-strip .lv-vchip[aria-pressed=true]")).toEqual(["1未归类"]);
  expect(texts(box, ".lv-note > p")).toEqual(["要不要试试和隔壁城合办一次市集？"]);
  await press(chipOf(box, ".lv-strip .lv-vchip", "2提问与闲聊"));
  expect(texts(box, ".lv-hero-k, .lv-hero h2, .lv-hero-say")).toEqual([
    "2 条想法",
    "提问与闲聊",
    "提问、闲聊，和被标为无关的想法：不算立场",
  ]);
  expect(texts(box, ".lv-note > p")).toEqual(["后排有点听不清，麦克风能再大声一点吗？", "请问今天的茶点是谁准备的？太好吃了"]);
  await press(chipOf(box, ".lv-strip .lv-vchip", "全部"));
  expect(box.querySelector(".lv-cloud")).not.toBeNull();
});

const crowded = (k: number): Live => {
  const base = liveOf();
  const many: Thought[] = Array.from({ length: k }, (_, i) => ({
    id: `${data.ADA}~p${String(i).padStart(7, "0")}`,
    by: data.ADA,
    at: data.NOW - (i + 1) * 1000,
    text: `想法 ${i}`,
    likes: new Set<string>(),
    ups: 0,
    state: "open",
    own: true,
    pending: false,
  }));
  const other: Thought = { ...(many[0] as Thought), id: `${data.BOB}~q0000000`, by: data.BOB, text: "另一种" };
  const view: ViewDoc = {
    t: data.NOW - 60_000,
    n: k + 1,
    views: [
      { id: 0, name: "写得多的", say: "", slot: 0, of: many.map((x) => x.id.slice(-8)) },
      { id: 1, name: "写得少的", say: "", slot: 1, of: [other.id.slice(-8)] },
    ],
    agree: "",
  };
  const rooms = new Map(base.rooms);
  rooms.set(data.TALK.id, roomFrom(data.TALK, [...many, other], view, data.ME, "idle", 0));
  return { ...base, rooms };
};

test("a column and an open view show twenty notes, then twenty more at a time", async () => {
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, { useLive: hookOf(cell<Live>(crowded(45))) });
  await toViews(box);
  await press(chipOf(box, ".lv-seg button", "便签墙"));
  const notes = (): number => box.querySelectorAll(".lv-col.s0 .lv-note").length;
  expect(notes()).toBe(20);
  expect(texts(box, ".lv-col.s0 .lv-earlier button")).toEqual(["再看 20 条"]);
  expect(box.querySelector(".lv-col.s1 .lv-earlier")).toBeNull();
  await press(box.querySelector(".lv-col.s0 .lv-earlier button"));
  expect(notes()).toBe(40);
  expect(texts(box, ".lv-col.s0 .lv-earlier button")).toEqual(["再看 5 条"]);
  await press(box.querySelector(".lv-col.s0 .lv-earlier button"));
  expect(notes()).toBe(45);
  expect(box.querySelector(".lv-earlier")).toBeNull();

  await press(box.querySelector(".lv-col.s0 button.lv-col-hd"));
  expect(box.querySelectorAll(".lv-notes.masonry > .lv-note").length).toBe(20);
  await press(box.querySelector(".lv-earlier button"));
  expect(box.querySelectorAll(".lv-notes.masonry > .lv-note").length).toBe(40);
});

test("a note is liked and answered where it stands: the like and the reply reach the model, the box opens under the note, one's own has neither", async () => {
  const { box, asked } = await rich();
  await press(chipOf(box, ".lv-seg button", "便签墙"));
  const text = "图书室那间每周三晚上都空着，能不能先租下来试三个月？";
  const id = [...(liveOf({ rich: "all" }).rooms.get(data.TALK.id)?.flow ?? [])].find((x) => x.text === text)?.id;
  await press(noteOf(box, text)?.querySelector("button.lv-like"));
  expect(asked).toContainEqual(["like", data.TALK.id, id, true]);
  await press(noteOf(box, "大会上总是那几个人在说，小组里每个人都能开口。")?.querySelector("button.lv-like.on"));
  expect(asked.filter((x) => x[0] === "like").at(-1)?.[3]).toBe(false);

  const own = noteOf(box, "按兴趣分成四五个小组，每组自己定见面时间。");
  expect(own?.classList.contains("mine")).toBe(true);
  expect(own?.querySelector("button.lv-like, .lv-differ")).toBeNull();
  expect(own?.querySelector(".lv-like.st")?.textContent).toBe("4");

  await press(noteOf(box, text)?.querySelector(".lv-differ"));
  expect(box.querySelectorAll(".lv-reply").length).toBe(1);
  const field = noteOf(box, text)?.querySelector(".lv-reply .lv-tx") as HTMLTextAreaElement;
  expect(field.placeholder).toBe("说说你的不同看法");
  await type(field, "周三晚上很多人要加班");
  await submit(noteOf(box, text)?.querySelector(".lv-reply") ?? null);
  expect(asked).toContainEqual(["say", data.TALK.id, "周三晚上很多人要加班", { re: id }]);
  expect(box.querySelector(".lv-reply")).toBeNull();
  expect(texts(box, ".lv-tabs button[aria-pressed=true]")).toEqual(["观点"]);
});

test("what liking throws from a note is said at the foot of the page", async () => {
  const like = async (): Promise<never> => {
    throw new Error("签到后才能点赞");
  };
  const { box, toasts } = await rich({}, { like });
  await press(chipOf(box, ".lv-seg button", "便签墙"));
  await press(box.querySelector(".lv-note button.lv-like"));
  expect(toasts).toEqual([["签到后才能点赞", true]]);
});

test("those who moderate hide and mark a thought from its note's menu, in the warm tone; others have no menu, and no one likes or answers once they may not write", async () => {
  const { box, asked } = await rich({ me: data.HOST });
  await press(chipOf(box, ".lv-seg button", "便签墙"));
  const text = "没有固定的地方，每次光找场地就花掉一半精力。";
  const id = [...(liveOf({ rich: "all" }).rooms.get(data.TALK.id)?.flow ?? [])].find((x) => x.text === text)?.id;
  const items = await openMenu(noteOf(box, text));
  expect(items.map((x) => x.textContent)).toEqual(["隐藏", "标为无关", "标为重复…"]);
  expect(document.querySelector(".ui-menu")?.classList.contains("ui-tone-warm")).toBe(true);
  await choose(items, "隐藏");
  expect(asked).toContainEqual(["hide", data.TALK.id, id]);
  await choose(await openMenu(noteOf(box, text)), "标为无关");
  expect(asked).toContainEqual(["mark", data.TALK.id, id, "off"]);
  await choose(await openMenu(noteOf(box, text)), "标为重复…");
  expect(box.querySelector(".lv-vmain > .lv-picking")).not.toBeNull();
  expect(box.querySelector(".lv-more-acts")).toBeNull();
  const first = "图书室那间每周三晚上都空着，能不能先租下来试三个月？";
  await press(noteOf(box, first)?.querySelector(".lv-pick"));
  expect(asked.at(-1)?.slice(0, 4)).toEqual(["mark", data.TALK.id, id, "dup"]);
  expect(box.querySelector(".lv-picking")).toBeNull();
  act(() => mounted?.unmount());

  const guest = await rich();
  await press(chipOf(guest.box, ".lv-seg button", "便签墙"));
  expect(guest.box.querySelectorAll(".lv-note").length).toBeGreaterThan(0);
  expect(guest.box.querySelector(".lv-more-acts")).toBeNull();
  act(() => mounted?.unmount());

  const visitor = await rich({ me: data.DAN });
  await press(chipOf(visitor.box, ".lv-seg button", "便签墙"));
  expect(visitor.box.querySelector("button.lv-like, .lv-differ, .lv-more-acts")).toBeNull();
  expect(visitor.box.querySelectorAll(".lv-like.st").length).toBeGreaterThan(0);
});

test("before there are views 观点 says how many more people it waits for, with those who spoke and their notes, and no count of people that says otherwise", async () => {
  const { box, asked } = await draw(LivePage, `${data.TALK.id}/all`, {}, { bare: true });
  await toViews(box);
  expect(box.querySelector(".lv-vhead, .lv-cloud, .lv-wall, .lv-seg")).toBeNull();
  expect(texts(box, ".lv-gather h2")).toEqual(["再有 1 人表态，就开始归纳观点"]);
  expect(box.querySelectorAll(".lv-gather .lv-faces .lv-av").length).toBe(3);
  expect(texts(box, ".lv-gather .lv-slot")).toEqual(["+1"]);
  expect(texts(box, ".lv-gather .lv-ainote")).toEqual(["写下一条自己的想法，就算表态"]);
  expect(box.querySelector(".lv-vmain")?.textContent).not.toMatch(/种观点|看法一致/);
  expect(texts(box, ".lv-note > p")).toEqual(["能不能把录音放进档案馆", "后半场留给提问", "先讲问题，再讲方案"]);
  await press(noteOf(box, "后半场留给提问")?.querySelector("button.lv-like"));
  expect(asked).toContainEqual(["like", data.TALK.id, `${data.BOB}~t2bbbbbb`, true]);
});

test("with one view 观点 says the room agrees, how many, and shows that view's notes", async () => {
  const { box } = await rich({ rich: "one" });
  expect(texts(box, ".lv-vhead h2")).toEqual(["目前大家看法一致 · 8 人"]);
  expect(box.querySelector(".lv-seg, .lv-cloud, .lv-wall, .lv-strip")).toBeNull();
  expect(texts(box, ".lv-hero h2")).toEqual(["先把场地定下来"]);
  expect(texts(box, ".lv-also")).toEqual(["另有 2 人还在想"]);
  expect(box.querySelectorAll(".lv-notes.masonry.s0 > .lv-note").length).toBe(5);
  expect(texts(box, ".lv-rchip")).toEqual(["提问与闲聊1"]);
  await press(box.querySelector(".lv-rchip"));
  expect(texts(box, ".lv-hero h2")).toEqual(["提问与闲聊"]);
  expect(texts(box, ".lv-strip .lv-vchip")).toEqual(["全部", "1提问与闲聊"]);
  await press(box.querySelector(".lv-strip .lv-vchip"));
  expect(texts(box, ".lv-vhead h2")).toEqual(["目前大家看法一致 · 8 人"]);
});

test("with no thought yet 观点 says so and takes who may write to 想法; who may not write reads why", async () => {
  const { box } = await draw(LivePage, `${data.TALK.id}/all`, {}, { quiet: true });
  await toViews(box);
  expect(texts(box, ".lv-blank-t")).toEqual(["还没有人写想法"]);
  expect(box.querySelector(".lv-vhead, .lv-gather")).toBeNull();
  await press(chipOf(box, ".lv-blank button", "去写第一条"));
  expect(texts(box, ".lv-tabs button[aria-pressed=true]")).toEqual(["想法"]);
  expect(box.querySelector(".lv-compose .lv-tx")).not.toBeNull();
  act(() => mounted?.unmount());

  const visitor = await draw(LivePage, `${data.TALK.id}/all`, {}, { quiet: true, me: data.DAN });
  await toViews(visitor.box);
  expect(texts(visitor.box, ".lv-blank-t, .lv-blank-s")).toEqual(["还没有人写想法", "签到后可以写想法"]);
  expect(visitor.box.querySelector(".lv-blank button")).toBeNull();
  act(() => mounted?.unmount());

  const reading = await draw(LivePage, `${data.TALK.id}/all`, {}, { quiet: true, syncing: true });
  await toViews(reading.box);
  expect(texts(reading.box, ".lv-blank-t")).toEqual(["正在读取…"]);
  expect(reading.box.querySelector(".lv-blank button")).toBeNull();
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
  await submit(box.querySelector(".lv-compose"));
  expect(asked).toContainEqual(["say", data.TALK.id, "默认匿名发布"]);

  await press(segButtons[1]);
  expect(segButtons[0]?.getAttribute("aria-pressed")).toBe("false");
  expect(segButtons[1]?.getAttribute("aria-pressed")).toBe("true");
  await type(field, "这一条署名");
  await submit(box.querySelector(".lv-compose"));
  expect(asked).toContainEqual(["say", data.TALK.id, "这一条署名", { named: true }]);

  expect(segButtons[0]?.getAttribute("aria-pressed")).toBe("true");
  expect(segButtons[1]?.getAttribute("aria-pressed")).toBe("false");
});

test("Slips and the hidden list show 匿名 for anonymous thoughts and real names for named thoughts", async () => {
  const { box } = await draw(LivePage, data.TALK.id, {}, { me: data.HOST });
  const byText = (txt: string) =>
    [...box.querySelectorAll(".lv-slip")].find((el) => el.querySelector("p")?.textContent === txt)?.querySelector(".lv-who")?.textContent;
  expect(byText("先讲问题，再讲方案")).toBe("匿名");
  expect(byText("后半场留给提问")).toBe("鲍勃");
  await press([...box.querySelectorAll(".lv-shows button")].find((b) => b.textContent?.startsWith("已隐藏")));
  expect(byText("周末二手市集，欢迎来摆摊")).toBe("匿名");
});
