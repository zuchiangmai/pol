// @vitest-environment happy-dom
//
// The two pages, given made-up sources and actions as their registrations
// would give them (kit.tsx): 日志 follows its notes without being told, its
// box is the store's, its button reaches `write` and what that throws is said
// under it; with nobody here it goes to the desktop. The page for an address
// that leads nowhere says why, gives a way on, and follows the wait at an old
// app's address. Both bars go back the layout's way.

import { cell } from "@pol/app-kit/source";
import { appId } from "@pol/device";
import { applyLanguages, domain } from "@pol/locale/words";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AppWait } from "../src/missing.ts";
import type { NoteRow, Notes } from "../src/notes.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { at, drawMissing, drawNotes } = await import("./kit.tsx");

afterEach(() => document.body.replaceChildren());

const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const note = (key: string, text: string, over: Partial<NoteRow> = {}): NoteRow => ({
  key,
  text,
  at: Date.now(),
  pending: false,
  unkept: false,
  ...over,
});
const texts = (box: HTMLElement): string[] => [...box.querySelectorAll(".records li > div:first-child")].map((d) => d.textContent ?? "");
const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
function type(box: HTMLElement, text: string): void {
  const area = box.querySelector("textarea") as HTMLTextAreaElement;
  act(() => {
    setValue?.call(area, text);
    area.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

test("日志 follows its notes; one on its way says so, one the city would not keep says so", () => {
  const notes = cell<Notes>({ by: ME, ready: false, list: [] });
  const { box } = drawNotes({ notes });
  // Before the notes are read there is nothing under 我写的, not even the line that says there are none.
  expect(box.querySelector(".records")).toBeNull();
  expect(box.querySelector(".body")?.textContent).not.toContain("暂无记录");
  act(() => notes.set({ by: ME, ready: true, list: [] }));
  expect(box.querySelector(".body > p.muted:last-child")?.textContent).toBe("暂无记录");
  act(() => notes.set({ by: ME, ready: true, list: [note("b", "第二条", { pending: true }), note("a", "第一条", { unkept: true })] }));
  expect(texts(box)).toEqual(["第二条", "第一条"]);
  expect([...box.querySelectorAll(".records li")].map((li) => li.querySelector(".unsent, .unkept")?.className)).toEqual([
    "unsent",
    "unkept",
  ]);
  expect(box.querySelector(".body")?.textContent).not.toContain("暂无记录");
});

test("the box is the store's; 发送 writes what it says and empties it once the note is signed", async () => {
  const draft = cell({ draft: "" });
  const written: string[] = [];
  let done!: (signed: boolean) => void;
  const { box } = drawNotes({
    notes: { by: ME, ready: true, list: [] },
    draft,
    write: (text) => {
      written.push(text);
      return new Promise((resolve) => {
        done = resolve;
      });
    },
  });
  type(box, "明天集市照常");
  expect(draft.getSnapshot()).toEqual({ draft: "明天集市照常" });
  const send = box.querySelector(".acts button") as HTMLButtonElement;
  act(() => send.click());
  // While the note is being signed the button is not pressed twice.
  expect(send.disabled).toBe(true);
  await act(async () => done(true));
  expect(written).toEqual(["明天集市照常"]);
  expect(send.disabled).toBe(false);
  expect(draft.getSnapshot()).toEqual({ draft: "" });
  expect((box.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
});

test("what the write throws is said under the box, and what was typed stays; nothing but space stays too", async () => {
  const draft = cell({ draft: "" });
  let refuse = true;
  const { box } = drawNotes({
    notes: { by: ME, ready: true, list: [] },
    draft,
    write: async (text) => {
      if (refuse) throw new Error("本城不接受这一条。");
      return text.trim() !== "";
    },
  });
  type(box, "城不收");
  await act(async () => (box.querySelector(".acts button") as HTMLButtonElement).click());
  expect(box.querySelector(".acts + p.muted")?.textContent).toBe("本城不接受这一条。");
  expect(draft.getSnapshot().draft).toBe("城不收");
  refuse = false;
  type(box, "   ");
  await act(async () => (box.querySelector(".acts button") as HTMLButtonElement).click());
  expect(box.querySelector(".acts + p.muted")?.textContent).toBe("");
  expect(draft.getSnapshot().draft).toBe("   ");
});

test("with nobody on this device 日志 is no page: it goes to the desktop", () => {
  const { box, went } = drawNotes({ notes: { by: undefined, ready: true, list: [] } });
  expect(box.innerHTML).toBe("");
  expect(went).toEqual(["/"]);
});

test("the bar's way back says where it goes and goes the layout's way, and a missing page from another subpage goes back first", () => {
  const straight = drawNotes({ notes: { by: ME, ready: true, list: [] } });
  expect(straight.factories).toEqual([
    ["city.bar", { title: "日志", picture: { art: "stele" }, goBack: true }],
    ["city.line", {}],
  ]);
  const back = straight.box.querySelector(".v2bar > button") as HTMLButtonElement;
  expect(back.getAttribute("aria-label")).toBe("返回桌面");
  act(() => back.click());
  expect(straight.backs()).toBe(1);
  const opened = drawMissing(at({ path: "/nowhere", from: "/notes", missing: { kind: "none" } }), {
    name: undefined,
    installed: false,
    coming: false,
    waited: false,
  });
  expect(opened.factories).toEqual([]);
  expect(opened.box.querySelector(".v2bar")).toBeNull();
  const buttons = [...opened.box.querySelectorAll(".ms-acts button")];
  expect(buttons.map((b) => b.textContent)).toEqual(["返回上一页", "返回桌面"]);
  act(() => (buttons[0] as HTMLButtonElement).click());
  expect(opened.backs()).toBe(1);
});

test("an address nothing answers to draws on the canvas with no top bar and leads to the desktop or workshop; one of V0.2's says what became of it", () => {
  const none: AppWait = { name: undefined, installed: false, coming: false, waited: false };
  const lost = drawMissing(at({ path: "/nowhere", missing: { kind: "none" } }), none);
  expect(lost.box.querySelector(".v2bar")).toBeNull();
  expect(lost.box.querySelector(".ms-path")?.textContent).toBe("/nowhere");
  expect(lost.box.querySelector("h1")?.textContent).toBe("找不到这个页面");
  expect(lost.box.querySelector(".ms-desc")?.textContent).toBe("地址可能输入有误，或该页面已移除。");
  const acts = [...lost.box.querySelectorAll(".ms-acts button")] as HTMLButtonElement[];
  expect(acts.map((b) => b.textContent)).toEqual(["返回桌面", "前往工坊"]);
  act(() => acts[0]?.click());
  act(() => acts[1]?.click());
  expect(lost.went).toEqual(["/", "/workshop"]);
  const gone = drawMissing(at({ path: "/invite/x", missing: { kind: "gone" } }), none);
  expect(gone.box.querySelector(".v2bar")).toBeNull();
  expect(gone.box.querySelector(".ms-path")?.textContent).toBe("/invite/x");
  expect(gone.box.querySelector("h1")?.textContent).toBe("旧版的地址");
  expect(gone.box.querySelectorAll(".ms-desc")).toHaveLength(2);
});

test("an old app's address opens while the app may still come; once waited for, it is missing, with the way to its card in the workshop", () => {
  const wait = cell<AppWait>({ name: "events", installed: false, coming: true, waited: false });
  const { box, went, factories } = drawMissing(at({ path: "/events", missing: { kind: "app", name: "events", title: "活动" } }), wait);
  expect(factories).toEqual([
    ["city.bar", { title: "活动", picture: { art: "tholos" }, goBack: true }],
    ["city.line", {}],
  ]);
  expect(box.querySelector("h1")?.textContent).toBe("活动");
  expect(box.querySelector(".body .ui-skel")).not.toBeNull();
  factories.length = 0;
  act(() => wait.set({ ...wait.getSnapshot(), waited: true }));
  expect(factories).toEqual([]);
  expect(box.querySelector(".v2bar")).toBeNull();
  expect(box.querySelector("h1")?.textContent).toBe("活动");
  expect(box.querySelector(".ms-desc")?.textContent).toBe("未安装此应用");
  act(() => (box.querySelector(".ms-acts button") as HTMLButtonElement).click());
  expect(went).toEqual([`/workshop/app/${appId("pol", "events")}`]);
  // Here after all: it is opening, and the layout draws it in this page's place.
  act(() => wait.set({ ...wait.getSnapshot(), installed: true }));
  expect(box.querySelector(".body .ui-skel")).not.toBeNull();
});

test("an app that will not come by itself is missing at once; the words are the person's", async () => {
  const wait: AppWait = { name: "spaces", installed: false, coming: false, waited: false };
  const info = at({ path: "/spaces", missing: { kind: "app", name: "spaces", title: "空间" } });
  expect(drawMissing(info, wait).box.querySelector(".ms-desc")?.textContent).toBe("未安装此应用");
  try {
    await applyLanguages(["en"]);
    const english = domain("os")("未安装此应用");
    expect(english).not.toBe("未安装此应用");
    const drawn = drawMissing(info, wait);
    expect(drawn.box.querySelector("h1")?.textContent).toBe("Spaces");
    expect(drawn.box.querySelector(".ms-desc")?.textContent).toBe(english);
  } finally {
    await applyLanguages(["zh-Hans"]);
  }
});
