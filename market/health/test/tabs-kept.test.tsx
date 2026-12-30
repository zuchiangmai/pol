// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Topic, topicsOf } from "../src/client/db/ops.ts";
import type { Deps } from "../src/client/deps.ts";
import { flush, openApp } from "./open-app.tsx";

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  await applyLanguages(["en"]);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const SID = "0190a1b2-c3d4-7e5f-8a9b-000000000001";
const uid = (n: number) => `0190a1b2-c3d4-7e5f-8a9b-1${String(n).padStart(11, "0")}`;
const say = (d: Deps, n: number, text: string) =>
  d.db.rpc.chatAdd({ session_uid: SID, uid: uid(n), role: "user", blocks: JSON.stringify([{ type: "text", text }]) });

const able = (d: Deps) => {
  d.ai.usable = async () => ({ key: "k", model: "m" });
};

function counted(d: Deps): string[] {
  const calls: string[] = [];
  d.db = {
    ...d.db,
    rpc: new Proxy(d.db.rpc, {
      get(all, op) {
        calls.push(String(op));
        return Reflect.get(all, op);
      },
    }),
  };
  return calls;
}

const pane = (box: HTMLElement, tab: string) => box.querySelector<HTMLElement>(`[data-pane="${tab}"]`);
const seen = (box: HTMLElement) =>
  [...box.querySelectorAll<HTMLElement>(".h-body")].filter((e) => e.style.display !== "none").map((e) => e.dataset.pane ?? "page");
const button = (root: ParentNode, name: string) =>
  [...root.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent ?? "").includes(name));
const type = async (el: HTMLInputElement | HTMLTextAreaElement, text: string) =>
  act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, text);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });

test("a tab opened once is kept, and going back to it reads no health data again", async () => {
  let calls: string[] = [];
  const { box, show } = await openApp("", (d) => {
    able(d);
    calls = counted(d);
  });
  await flush(500);
  const first = pane(box, "home")?.firstElementChild;
  expect(pane(box, "more")).toBeNull();
  await show("more");
  await flush(500);
  await show("chat");
  await flush(500);
  expect(seen(box)).toEqual(["chat"]);
  const more = pane(box, "more")?.firstElementChild;
  calls.length = 0;
  for (const tab of ["", "more", "chat", "seca", ""]) {
    await show(tab);
    await flush(500);
  }
  expect(calls.filter((op) => op !== "aiKey")).toEqual([]);
  expect(pane(box, "home")?.firstElementChild).toBe(first);
  expect(pane(box, "more")?.firstElementChild).toBe(more);
  expect(seen(box)).toEqual(["home"]);
  expect(box.querySelector(".frame")?.hasAttribute("data-dash")).toBe(true);
  await show("more");
  expect(box.querySelector(".frame")?.hasAttribute("data-dash")).toBe(false);
});

test("a write made while the dashboard is hidden is read once when it comes back", async () => {
  let calls: string[] = [];
  const { deps, show } = await openApp("", (d) => {
    calls = counted(d);
  });
  await flush(500);
  await show("more");
  await flush(500);
  await deps.db.rpc.enterManual({
    entries: [{ metric: "loinc:29463-7", value: 70, unit: "kg", at: { ms: Date.now() - 3_600_000, tz_min: 0 } }],
  });
  calls.length = 0;
  await flush(3_000);
  expect(calls.filter((op) => op === "latest" || op === "sleepSummary")).toContain("latest");
  expect(calls).not.toContain("sleepSummary");
  await show("");
  await flush(500);
  expect(calls.filter((op) => op === "sleepSummary")).toHaveLength(1);
  await show("more");
  await show("");
  await flush(500);
  expect(calls.filter((op) => op === "sleepSummary")).toHaveLength(1);
});

test("a read that failed is tried again on the next visit", async () => {
  let broken = true;
  const { box, show } = await openApp("", (d) => {
    const { rpc } = d.db;
    d.db = {
      ...d.db,
      rpc: new Proxy(rpc, {
        get: (all, op) => (op === "sleepSummary" && broken ? () => Promise.reject(new Error("io")) : Reflect.get(all, op)),
      }),
    };
  });
  await flush(500);
  expect(pane(box, "home")?.textContent).toContain("Can’t read the data.");
  broken = false;
  await show("more");
  await show("");
  await flush(500);
  expect(pane(box, "home")?.textContent).not.toContain("Can’t read the data.");
});

test("a question half typed is still there after looking at another tab", async () => {
  const { box, show } = await openApp("chat", able);
  await flush(500);
  const field = () => box.querySelector<HTMLTextAreaElement>("textarea");
  const el = field();
  if (!el) throw new Error("no field");
  await type(el, "How did I sleep");
  await show("");
  await show("chat");
  expect(field()?.value).toBe("How did I sleep");
  expect(box.querySelector(".h-chat-wait")).toBeNull();
});

test("the example questions carry on typing instead of starting again", async () => {
  const { box, show } = await openApp("chat", able);
  await flush(1_000);
  const hint = () => box.querySelector("textarea")?.placeholder ?? "";
  const was = hint();
  expect(was.length).toBeGreaterThan(5);
  await show("");
  await flush(5_000);
  await show("chat");
  expect(hint().startsWith(was)).toBe(true);
});

test("a question sent just before leaving is in the conversation on return, and nobody is pulled back", async () => {
  let let_go = () => {};
  const { box, deps, went, show } = await openApp("chat", (d) => {
    able(d);
    const { rpc } = d.db;
    const gate = new Promise<void>((ok) => {
      let_go = ok;
    });
    d.db = {
      ...d.db,
      rpc: new Proxy(rpc, {
        get: (all, op) =>
          op === "chatAdd" ? (a: Parameters<typeof rpc.chatAdd>[0]) => gate.then(() => rpc.chatAdd(a)) : Reflect.get(all, op),
      }),
    };
  });
  await flush(500);
  const el = box.querySelector("textarea");
  if (!el) throw new Error("no field");
  await type(el, "Was that enough sleep?");
  await act(async () => button(box, "Send")?.click());
  await show("");
  const before = went.length;
  let_go();
  await flush(500);
  expect(went.length).toBe(before);
  await show("chat");
  await flush(500);
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toContain("Was that enough sleep?");
  expect(deps.chatOpen.session).not.toBeNull();
});

test("a question handed over with its data keeps the data when another conversation was open", async () => {
  const { box, deps, show } = await openApp(`chat/${SID}`, async (d) => {
    able(d);
    await say(d, 1, "first line");
  });
  await flush(500);
  await show("");
  deps.draft.put({ text: "Explain this", data: { label: "Sleep summary", text: "rows" } });
  await show("chat/new");
  await flush(500);
  expect(box.querySelector("textarea")?.value).toBe("Explain this");
  expect(pane(box, "chat")?.textContent).toContain("Sleep summary");
  expect(pane(box, "chat")?.textContent).not.toContain("first line");
});

test("a sleep goal changed on its own page reaches the hidden dashboard", async () => {
  let calls: string[] = [];
  const { deps, show } = await openApp("", (d) => {
    calls = counted(d);
  });
  await flush(500);
  await show("more");
  await deps.db.rpc.setSettings({ values: { "sleep.goal.min": 420 } });
  calls.length = 0;
  await show("");
  await flush(500);
  expect(calls.filter((op) => op === "sleepSummary").length).toBeGreaterThan(0);
});

test("the keyboard is let go when its tab is left", async () => {
  const { box, show } = await openApp("chat", able);
  await flush(500);
  box.querySelector("textarea")?.focus();
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
  await show("");
  expect(document.activeElement?.tagName).not.toBe("TEXTAREA");
});

test("a conversation deleted in another window is gone here, and one added to is caught up", async () => {
  let changed = (_: ReadonlySet<Topic>) => {};
  const { box, deps, show } = await openApp(`chat/${SID}`, async (d) => {
    able(d);
    d.db = {
      ...d.db,
      onChanged: (fn) => {
        changed = fn;
        return () => {};
      },
    };
    await say(d, 1, "first line");
  });
  await flush(500);
  const said = () => [...box.querySelectorAll('.h-msg[data-role="user"]')].map((e) => e.textContent);
  expect(said()).toEqual(["first line"]);
  await show("");
  await say(deps, 2, "second line");
  await act(async () => changed(new Set(["chat"])));
  await show("chat");
  await flush(500);
  expect(said()).toEqual(["first line", "second line"]);
  await deps.db.rpc.chatErase({ session: SID });
  await act(async () => changed(new Set(["chat"])));
  await flush(500);
  expect(said()).toEqual([]);
  expect(box.querySelector(".h-hello")).not.toBeNull();
});

test("the conversation leaves the page when another window takes the database, but not while it reopens", async () => {
  const { box, db, show } = await openApp(`chat/${SID}`, async (d) => {
    able(d);
    await say(d, 1, "private line");
  });
  await flush(500);
  const was = db.getSnapshot();
  await show("");
  await act(async () => db.set({ state: "opening" }));
  expect(pane(box, "chat")?.textContent).toContain("private line");
  await act(async () => db.set({ state: "away" }));
  expect(box.textContent).not.toContain("private line");
  await act(async () => db.set(was));
  await show("chat");
  await flush(500);
  expect(box.textContent).toContain("private line");
});

test("leaving More closes what was open and forgets the password", async () => {
  const { box, show } = await openApp("more", () => {});
  await flush(500);
  await act(async () => button(box, "Backup and Switching Devices")?.click());
  await act(async () => button(document, "Export Backup")?.click());
  const field = document.querySelector<HTMLInputElement>('input[type="password"]');
  if (!field) throw new Error("no field");
  await type(field, "a long password");
  await show("");
  await show("more");
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => button(box, "Backup and Switching Devices")?.click());
  await act(async () => button(document, "Export Backup")?.click());
  expect([...document.querySelectorAll<HTMLInputElement>('input[type="password"]')].map((i) => i.value)).toEqual(["", ""]);
});

test("a dashboard left overnight reads the new day when it comes back", async () => {
  const days: string[] = [];
  const { show } = await openApp("", (d) => {
    const { rpc } = d.db;
    d.db = {
      ...d.db,
      rpc: new Proxy(rpc, {
        get: (all, op) =>
          op === "sleepSummary"
            ? (a: Parameters<typeof rpc.sleepSummary>[0]) => {
                days.push(a.today);
                return rpc.sleepSummary(a);
              }
            : Reflect.get(all, op),
      }),
    };
  });
  await flush(500);
  await show("more");
  vi.setSystemTime(Date.now() + 86_400_000);
  await show("");
  await flush(500);
  expect(new Set(days).size).toBe(2);
});

test("each tab comes back where it was scrolled to", async () => {
  const { box, show } = await openApp("", () => {});
  const shell = box.querySelector(".h-shell");
  if (!shell) throw new Error("no shell");
  const scroll = async (y: number) =>
    act(async () => {
      shell.scrollTop = y;
      shell.dispatchEvent(new Event("scroll"));
    });
  await scroll(120);
  await show("more");
  expect(shell.scrollTop).toBe(0);
  await scroll(300);
  await show("");
  expect(shell.scrollTop).toBe(120);
  await show("more");
  expect(shell.scrollTop).toBe(300);
});

test("only writes that change what pages show are announced", () => {
  expect(topicsOf("latest")).toEqual([]);
  expect(topicsOf("libPackFile")).toEqual([]);
  expect(topicsOf("enterManual", { mine: true })).toEqual(["data"]);
  expect(topicsOf("importRoom", { mine: true, value: { written: 0 } })).toEqual([]);
  expect(topicsOf("importRoom", { mine: true, value: { written: 3 } })).toEqual(["data"]);
  expect(topicsOf("setSettings", { mine: true, args: { values: { "cvd.nudge.bp": 1 } } })).toEqual([]);
  expect(topicsOf("setSettings", { mine: true, args: { values: { "sleep.goal.min": 420 } } })).toEqual(["data"]);
  expect(topicsOf(undefined)).toEqual(["data", "chat"]);
});
