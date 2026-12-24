// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { AiError } from "../src/client/ai/ai-client.ts";
import type { AiService } from "../src/client/ai/ai-flow.ts";
import { HealthApp } from "../src/client/app.tsx";
import type { ChatRun } from "../src/client/chat/chat-run.ts";
import { createDbClient, type DbStatus } from "../src/client/db/client.ts";
import { createDeps, type Deps } from "../src/client/deps.ts";
import type { Live } from "../src/client/face.ts";
import type { Step } from "../src/client/lib/ai/protocol.ts";
import { LiveCtx } from "../src/client/parts.tsx";
import type { ScanAsk } from "../src/client/scan-sheet.tsx";
import type { AppleState } from "../src/client/sources/apple-state.ts";
import type { HealthModel } from "../src/model.ts";
import { loopback } from "./loopback.ts";

vi.mock("../src/client/version.ts", () => ({ VERSION: "0.0.0" }));
vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let drawn: Root[] = [];

afterEach(async () => {
  for (const root of drawn) await act(async () => root.unmount());
  drawn = [];
  document.body.replaceChildren();
});

const SID = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b";
const hoursAgo = (h: number, n = 0) => {
  const ms = (Date.now() - h * 3600_000).toString(16).padStart(12, "0");
  return `${ms.slice(0, 8)}-${ms.slice(8)}-7000-8000-${String(n).padStart(12, "0")}`;
};
const uid = (n: number) => `0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4b${String(n).padStart(2, "0")}`;

const tick = async (n = 5) => {
  await act(async () => {
    for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 20));
  });
};

type Call = AiService["call"];
const answer = (content: string): Awaited<ReturnType<Call>> => ({
  turn: { content, reasoning: "", toolCalls: [], finish: "stop" },
  receipt: { id: "rc", ok: true, checks: [] },
});

async function open(sub: string, seed?: (d: Deps) => Promise<void>, shut = false) {
  const kept = new Map<string, string>();
  const model: HealthModel = {
    sources: {},
    secret: async () => new Uint8Array(32).fill(5),
    scratch: { get: async (k) => kept.get(k), set: async (k, json) => void (json === undefined ? kept.delete(k) : kept.set(k, json)) },
  };
  const went: string[] = [];
  const runs = cell<ChatRun | null>(null);
  const deps = createDeps(
    { go: (p) => void went.push(p), toast: () => {} },
    model,
    { scan: cell<ScanAsk | null>(null), apple: cell<AppleState>({ s: "idle" }), chat: runs },
    { base: "https://b.test", aud: "b.test", fetch: async () => new Response("{}") },
  );
  deps.db = createDbClient({ os: deps.shell, spawn: () => loopback().w, storage: {}, hold: () => () => {} });
  await deps.db.open();
  deps.ai.usable = async () => ({ key: "k", model: "m" });
  deps.ai.map = async (asks) => asks.map((x) => x.choices[0]?.code ?? null);
  deps.ai.check = async (asks) => asks.map(() => false);
  await seed?.(deps);
  if (shut) await deps.db.close();
  const db = cell<DbStatus>(deps.db.status());
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  drawn.push(root);
  const live = {
    useDb: hookOf(db),
    useInbox: hookOf(deps.inbox.state()),
    useScan: hookOf<ScanAsk | null>(null),
    useTake: hookOf("idle" as const),
    useApple: hookOf(deps.apple.getSnapshot()),
    useLan: hookOf(deps.lan.live()),
    useChat: hookOf(runs),
    useRooms: hookOf(0),
  } as unknown as Live;
  const draw = (at: string) =>
    act(async () =>
      root.render(
        <LiveCtx.Provider value={live}>
          <HealthApp sub={at} deps={deps} live={live} take={() => {}} />
        </LiveCtx.Provider>,
      ),
    );
  await draw(sub);
  await tick();
  return { box, deps, went, draw, db };
}

const type = async (box: HTMLElement, text: string) => {
  const ta = box.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(ta, text);
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const submit = async (box: HTMLElement) => {
  await act(async () => (box.querySelector("form.h-compose") as HTMLFormElement).requestSubmit());
  await tick();
};
const until = async (ok: () => boolean, rounds = 50): Promise<void> => {
  for (let i = 0; i < rounds && !ok(); i++) await tick();
  expect(ok()).toBe(true);
};
const button = (box: HTMLElement, text: string) => [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

test("an empty conversation offers what it can do; a suggestion fills the box and sends nothing", async () => {
  const { box, deps } = await open("chat");
  expect(box.querySelector(".h-hello h2")?.textContent).toBe("帮你理解你的身体数据");
  expect((box.querySelector(".h-send") as HTMLButtonElement).disabled).toBe(true);
  await act(async () => button(box, "记一下今天的体重")?.click());
  expect((box.querySelector("textarea") as HTMLTextAreaElement).value).toBe("记一下今天的体重 ");
  expect((box.querySelector(".h-send") as HTMLButtonElement).disabled).toBe(false);
  expect(await deps.db.rpc.chatSessions()).toEqual([]);
});

test("on a phone the return key makes a new line; on a computer it sends", async () => {
  const { box, deps } = await open("chat/new");
  deps.ai.call = async () => answer("好");
  const enter = (init: KeyboardEventInit = {}) =>
    act(async () => {
      (box.querySelector("textarea") as HTMLTextAreaElement).dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true, ...init }),
      );
    });
  vi.stubGlobal("matchMedia", (q: string) => ({ matches: q === "(pointer: coarse)", addEventListener() {}, removeEventListener() {} }));
  try {
    await type(box, "第一行");
    await enter();
    await tick();
    expect(await deps.db.rpc.chatSessions()).toEqual([]);
    await enter({ shiftKey: true });
    await tick();
    expect(await deps.db.rpc.chatSessions()).toEqual([]);
  } finally {
    vi.unstubAllGlobals();
  }
  await enter({ shiftKey: true });
  await tick();
  expect(await deps.db.rpc.chatSessions()).toEqual([]);
  await enter();
  await tick();
  expect(await deps.db.rpc.chatSessions()).toHaveLength(1);
});

test("the answer streaming in draws as markdown: a done paragraph keeps its node, and an open bold mark never shows", async () => {
  const { box, deps } = await open("chat");
  let say: ((t: string) => void) | undefined;
  deps.ai.call = (_req, o) =>
    new Promise(() => {
      say = (text) => o?.onDelta?.({ kind: "text", text });
    });
  await type(box, "我最近的血糖怎么样？");
  await submit(box);
  await until(() => !!say);
  await act(async () => say?.("## 结果\n\n空腹血糖**偏"));
  await until(() => box.querySelector(".h-md-live strong")?.textContent === "偏");
  const md = box.querySelector(".h-md-live");
  expect(md?.querySelector("h3")?.textContent).toBe("结果");
  expect(md?.textContent).not.toContain("*");
  const head = md?.querySelector("h3");
  await act(async () => say?.("高**。\n\n- 第一项"));
  await until(() => box.querySelector(".h-md-live li")?.textContent === "第一项");
  expect(box.querySelector(".h-md-live h3")).toBe(head);
  expect(box.querySelector(".h-md-live strong")?.textContent).toBe("偏高");
});

test("after a tool ran, the line saying what it looked at sits right above the verification card at the bottom of the live answer", async () => {
  const { box, deps } = await open("chat");
  let step: ((s: Step) => void) | undefined;
  let n = 0;
  deps.ai.call = (_req, o) => {
    step = o?.onStep;
    n++;
    return n === 1
      ? Promise.resolve({
          turn: {
            content: "",
            reasoning: "",
            toolCalls: [{ id: "c1", name: "query_health_indicators", args: JSON.stringify({ keywords: ["glucose"] }) }],
            finish: "tool_calls" as const,
          },
          receipt: { id: "rc", ok: true, checks: [] },
        })
      : new Promise(() => {});
  };
  await type(box, "我最近的血糖怎么样？");
  await submit(box);
  await until(() => n === 2 && !!box.querySelector('.h-msg[aria-busy="true"] .h-did'));
  await act(async () => step?.({ id: "up-0", status: "run", node: "a" }));
  const kids = [...(box.querySelector('.h-msg[aria-busy="true"]')?.children ?? [])];
  expect(kids.at(-1)?.matches("section.h-seal")).toBe(true);
  expect(kids.at(-2)?.matches(".h-did")).toBe(true);
});

test("回到最新 while the answer streams follows the newest text again, not just where the end was when tapped", async () => {
  const seen: ((e: { isIntersecting: boolean }[]) => void)[] = [];
  const grew: (() => void)[] = [];
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(cb: (e: { isIntersecting: boolean }[]) => void) {
        seen.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        grew.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    const { box, deps } = await open("chat");
    let say: ((t: string) => void) | undefined;
    deps.ai.call = (_req, o) =>
      new Promise(() => {
        say = (text) => o?.onDelta?.({ kind: "text", text });
      });
    await type(box, "我最近的血糖怎么样？");
    await submit(box);
    await until(() => !!say);
    await act(async () => seen.at(-1)?.([{ isIntersecting: false }]));
    const jump = box.querySelector<HTMLButtonElement>(".h-jump");
    expect(jump).not.toBeNull();
    const shell = (box.querySelector(".h-page")?.closest(".h-shell") ?? document.scrollingElement) as Element;
    const tops: number[] = [];
    let height = 5000;
    Object.defineProperty(shell, "scrollHeight", { configurable: true, get: () => height });
    Object.defineProperty(shell, "clientHeight", { configurable: true, get: () => 800 });
    Object.defineProperty(shell, "scrollTop", { configurable: true, get: () => 1000, set: (v: number) => tops.push(v) });
    try {
      await act(async () => jump?.click());
      expect(box.querySelector(".h-jump")).toBeNull();
      height = 6000;
      await act(async () => say?.("更多的字"));
      await act(async () => grew.at(-1)?.());
      expect(tops.at(-1)).toBe(6000);
      await act(async () =>
        box.querySelector(".h-md-live, .h-msg")?.dispatchEvent(new WheelEvent("wheel", { deltaY: -40, bubbles: true })),
      );
      expect(box.querySelector(".h-jump")).not.toBeNull();
    } finally {
      for (const k of ["scrollHeight", "clientHeight", "scrollTop"]) Reflect.deleteProperty(shell, k);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

test("the check for being at the newest text watches a mark after the input box, so the box moving or covering more needs no measuring", async () => {
  const made: { root: unknown; margin: string; target: Element | null; cb: (e: { isIntersecting: boolean }[]) => void }[] = [];
  const sized: { el: Element; box?: string }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe(el: Element, o?: { box?: string }) {
        sized.push({ el, ...(o?.box ? { box: o.box } : {}) });
      }
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      own: { root: unknown; margin: string; target: Element | null; cb: (e: { isIntersecting: boolean }[]) => void };
      constructor(cb: (e: { isIntersecting: boolean }[]) => void, o: { root?: unknown; rootMargin: string }) {
        this.own = { root: o.root ?? null, margin: o.rootMargin, target: null, cb };
        made.push(this.own);
      }
      observe(el: Element) {
        this.own.target = el;
      }
      disconnect() {}
    },
  );
  try {
    const seed = async (deps: Deps) => {
      await deps.db.rpc.chatAdd({
        session_uid: SID,
        uid: uid(1),
        role: "user",
        blocks: JSON.stringify([{ type: "text", text: "旧问题" }]),
      });
    };
    const { box } = await open(`chat/${SID}`, seed);
    await until(() => !!box.querySelector(".h-msg"));
    const watched = made.at(-1);
    const form = box.querySelector("form.h-compose");
    expect(watched?.margin).toBe("0px 0px 24px 0px");
    expect(watched?.target?.classList.contains("h-chat-end")).toBe(true);
    expect(form && watched?.target && form.compareDocumentPosition(watched.target) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const shell = box.querySelector(".h-chat")?.closest(".h-shell");
    expect(watched?.root).toBe(shell ?? null);
    expect(sized.some((x) => x.el === box.querySelector(".h-chat"))).toBe(true);
    expect(sized.find((x) => x.el === form)?.box).toBe("border-box");
    await act(async () => watched?.cb([{ isIntersecting: false }]));
    expect(box.querySelector(".h-jump")).not.toBeNull();
    await act(async () => watched?.cb([{ isIntersecting: true }]));
    expect(box.querySelector(".h-jump")).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("while the AI works the seal shows each stage; once words arrive it folds into one line; the answer ends with the verified line", async () => {
  const { box, deps } = await open("chat");
  let step: ((s: Step) => void) | undefined;
  let say: ((t: string) => void) | undefined;
  let finish: (() => void) | undefined;
  deps.ai.call = (_req, o) =>
    new Promise((resolve) => {
      step = o?.onStep;
      say = (text) => o?.onDelta?.({ kind: "text", text });
      finish = () => resolve(answer("你的血糖平稳。"));
    });
  await type(box, "我最近的血糖怎么样？");
  await submit(box);
  await act(async () => {
    step?.({ id: "attest", status: "pass" });
    step?.({ id: "up-0", status: "run", node: "a" });
  });
  expect(box.querySelector(".h-seal-t")?.textContent).toBe("正在核验模型节点");
  expect(box.querySelector(".h-send")?.getAttribute("aria-label")).toBe("停止");
  expect(box.querySelector('.h-msg[aria-busy="true"]')?.lastElementChild?.matches("section.h-seal")).toBe(true);
  await act(async () => say?.("你的血"));
  expect(box.querySelector("details.h-seal")).not.toBeNull();
  await until(() => box.querySelector(".h-md-live")?.textContent === "你的血");
  const live = box.querySelector('.h-msg[aria-busy="true"]');
  expect(live?.lastElementChild?.matches("details.h-seal")).toBe(true);
  await act(async () => finish?.());
  await tick();
  expect(box.querySelector(".h-seal")).toBeNull();
  expect(box.querySelector(".h-md")?.textContent).toBe("你的血糖平稳。");
  expect(box.querySelector(".h-seal-done")?.textContent).toContain("已验证，1 次加密调用");
  expect(box.querySelector(".h-seal-done button")).toBeNull();
});

test("offline: a failed answer says why and offers 重试, which asks the same question again without repeating it", async () => {
  const { box, deps } = await open("chat");
  const asked: string[] = [];
  let up = false;
  deps.ai.call = async (req) => {
    asked.push(String(req.messages.at(-1)?.content));
    if (!up) throw new AiError("network", "Failed to fetch");
    return answer("好了。");
  };
  await type(box, "上次体检有哪些异常？");
  await submit(box);
  expect(box.querySelector(".h-oops")).not.toBeNull();
  up = true;
  await act(async () => button(box, "重试")?.click());
  await tick();
  expect(asked).toEqual(["上次体检有哪些异常？", "上次体检有哪些异常？"]);
  expect(box.querySelectorAll('.h-msg[data-role="user"]')).toHaveLength(1);
  expect(button(box, "重试")).toBeUndefined();
  expect([...box.querySelectorAll(".h-md")].at(-1)?.textContent).toBe("好了。");
});

test("a report's results come before the explanation and the choice to save after it; the choice stays after a reload", async () => {
  const seed = async (deps: Deps) => {
    const add = (n: number, role: "user" | "assistant", blocks: unknown[]) =>
      deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(n), role, blocks: JSON.stringify(blocks) });
    await add(1, "user", [
      { type: "file", name: "血常规.jpg", size: 2_000_000 },
      { type: "text", text: "上传了「血常规.jpg」" },
    ]);
    await add(2, "assistant", [
      {
        type: "report",
        name: "血常规.jpg",
        sha: "abc",
        scan: true,
        got: {
          day: null,
          text: "",
          turns: [],
          items: [
            { name: "葡萄糖", v: 5.4, unit: "mmol/L", text: "" },
            { name: "尿酸", v: 512, unit: "umol/L", ref: "208–428", flag: "H", text: "" },
          ],
        },
      },
      { type: "text", text: "尿酸偏高。" },
      { type: "verify", status: "ok", receipts: ["a"] },
      { type: "end", reason: "done" },
    ]);
  };
  const { box, draw } = await open(`chat/${SID}`, seed);
  expect(box.querySelector(".h-file")?.textContent).toContain("血常规.jpg");
  const order = [...(box.querySelector('.h-msg[data-role="assistant"]')?.children ?? [])].map((e) => e.className);
  expect(order.indexOf("h-rep")).toBeLessThan(order.indexOf("h-md"));
  expect(order.indexOf("h-md")).toBeLessThan(order.indexOf("h-decide"));
  expect([...box.querySelectorAll(".h-rep-n")].map((e) => e.textContent)).toEqual(["尿酸", "葡萄糖"]);
  expect(box.querySelector(".h-rep-f")?.textContent).toBe("偏高");
  await act(async () => button(box, "不保存")?.click());
  await tick();
  expect(box.querySelector(".h-decide")).toBeNull();
  expect(box.querySelector(".h-settled")?.textContent).toBe("没有保存这份报告。");
  expect(box.querySelectorAll(".h-msg")).toHaveLength(2);
  expect(box.querySelector(".h-rep-rows")).toBeNull();
  expect(box.querySelector(".h-rep-h small")?.textContent).toContain("2 项结果");
  await draw("");
  await tick();
  await draw(`chat/${SID}`);
  await tick();
  expect(box.querySelector(".h-decide")).toBeNull();
  expect(box.querySelector(".h-settled")).toBeNull();
});

test("values the assistant prepared are saved only when the person presses save", async () => {
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "记体重 70.5" }]),
    });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "请确认。" },
        {
          type: "records",
          id: "r1",
          items: [{ metric: "loinc:29463-7", name: "体重", value: 70.5, unit: "kg", at: { ms: Date.UTC(2026, 10, 1, 8), tz_min: 0 } }],
        },
        { type: "verify", status: "ok", receipts: ["a"] },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box, deps, draw } = await open(`chat/${SID}`, seed);
  const weights = () => deps.db.rpc.aiObservations({ codes: ["loinc:29463-7"], from: 0, to: Date.UTC(2030, 0, 1) });
  expect(box.querySelector(".h-rep-v")?.textContent).toBe("70.5kg");
  expect(await weights()).toEqual([]);
  await act(async () => button(box, "保存 1 条")?.click());
  await tick();
  expect((await weights()).map((r) => r.value)).toEqual([70.5]);
  expect(box.querySelector(".h-settled")?.textContent).toBe("已保存 1 条记录。");
  await draw("");
  await tick();
  await draw(`chat/${SID}`);
  await tick();
  expect(box.querySelector(".h-settled")).toBeNull();
  expect(box.querySelector(".h-decide")).toBeNull();
});

test("opened straight on a conversation before the database is up, it waits for it instead of saying the AI is off", async () => {
  const { box, deps, db } = await open(`chat/${SID}`, undefined, true);
  db.set({ state: "opening" });
  await tick();
  expect(box.textContent).not.toContain("先设置隐私 AI");
  await act(async () => {
    await deps.db.open();
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "早上好" }]) });
    db.set(deps.db.status());
  });
  await tick();
  expect(box.textContent).not.toContain("先设置隐私 AI");
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toBe("早上好");
});

const reportMsg = (name: string) => [
  {
    type: "report",
    name,
    sha: "abc",
    scan: false,
    got: { day: null, text: "", turns: [], items: [{ name: "尿酸", v: 512, unit: "umol/L", text: "" }] },
  },
  { type: "text", text: "解读。" },
  { type: "verify", status: "ok", receipts: ["a"] },
  { type: "end", reason: "done" },
];

test("a page load starts a new conversation even right after the last one", async () => {
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: hoursAgo(0, 1),
      uid: hoursAgo(0, 2),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "刚才的问题" }]),
    });
  };
  const { box } = await open("chat", seed);
  expect(box.querySelector(".h-msg")).toBeNull();
  expect(box.querySelector(".h-chat[data-empty] .h-hello")).not.toBeNull();
});

test("the assistant tab goes on with the conversation open on this page; after a new conversation it starts empty", async () => {
  const recent = hoursAgo(40, 1);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: recent,
      uid: recent,
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "旧对话" }]),
    });
  };
  const { box, went, draw } = await open(`chat/${recent}`, seed);
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toBe("旧对话");
  await draw("more");
  await draw("chat");
  await tick();
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toBe("旧对话");
  expect(box.querySelector(".h-hello")).toBeNull();
  await act(async () => (box.querySelector('button[aria-label="新对话"]') as HTMLButtonElement).click());
  expect(went.at(-1)).toBe("health/chat/new");
  await draw("chat/new");
  await tick();
  expect(box.querySelector(".h-msg")).toBeNull();
  await draw("more");
  await draw("chat");
  await tick();
  expect(box.querySelector(".h-msg")).toBeNull();
  expect(box.querySelector(".h-chat[data-empty] .h-hello")).not.toBeNull();
});

test("an old conversation opened from history comes back the same after the list, without the welcome in between", async () => {
  const old = hoursAgo(40, 7);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: old, uid: old, role: "user", blocks: JSON.stringify([{ type: "text", text: "旧对话" }]) });
  };
  const { box, went, draw } = await open(`chat/${old}`, seed);
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toBe("旧对话");
  await draw("chat/list");
  await tick();
  await act(async () => (box.querySelector(".h-top button") as HTMLButtonElement).click());
  expect(went.at(-1)).toBe(`health/chat/${old}`);
  await draw(`chat/${old}`);
  expect(box.querySelector(".h-hello")).toBeNull();
  expect(box.querySelector('.h-msg[data-role="user"]')?.textContent).toBe("旧对话");
});

test("the same file uploaded again after a decline gets its own choice, and the old decision is not told again", async () => {
  const seed = async (deps: Deps) => {
    const add = (n: number, role: "user" | "assistant", blocks: unknown[]) =>
      deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(n), role, blocks: JSON.stringify(blocks) });
    await add(1, "user", [{ type: "text", text: "上传了「a.pdf」" }]);
    await add(2, "assistant", reportMsg("a.pdf"));
    await add(3, "assistant", [{ type: "report_done", sha: "abc", of: uid(2), saved: false }]);
    await add(4, "user", [{ type: "text", text: "上传了「a.pdf」" }]);
    await add(5, "assistant", reportMsg("a.pdf"));
  };
  const { box } = await open(`chat/${SID}`, seed);
  const [first, second] = [...box.querySelectorAll('.h-msg[data-role="assistant"]')];
  expect(first?.querySelector(".h-settled")).toBeNull();
  expect(first?.querySelector(".h-decide")).toBeNull();
  expect(second?.querySelector(".h-decide")).not.toBeNull();
  expect(second?.querySelector(".h-rep-rows")).not.toBeNull();
});

test("a dated report whose every result matches an indicator is saved straight into the records, without the review page", async () => {
  const seed = async (deps: Deps) => {
    const blocks = [
      {
        type: "report",
        name: "b.pdf",
        sha: "cd".repeat(32),
        scan: false,
        got: {
          day: { y: 2026, m: 11, d: 20 },
          text: "",
          turns: [],
          items: [
            { name: "肌酐/CREA", v: 88, unit: "umol/L", text: "肌酐/CREA 88 umol/L" },
            { name: "SGPT/ALT", v: 30, unit: "U/L", text: "SGPT/ALT 30 U/L" },
          ],
        },
      },
      { type: "text", text: "解读。" },
      { type: "end", reason: "done" },
    ];
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "上传了「b.pdf」" }]),
    });
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(2), role: "assistant", blocks: JSON.stringify(blocks) });
  };
  const { box, went, deps, draw } = await open(`chat/${SID}`, seed);
  await act(async () => button(box, "保存到我的记录")?.click());
  await until(() => !!box.querySelector(".h-saved"));
  expect(went).not.toContain("health/review");
  const card = box.querySelector(".h-saved");
  expect(card?.textContent).toContain("已存进你的记录");
  expect(card?.textContent).toContain("看板化验最近上传的化验单");
  expect(card?.textContent).toContain("已保存 2 项到你的记录");
  expect([...(card?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).toEqual(["查看这份报告"]);
  await act(async () => button(box, "查看这份报告")?.click());
  expect(went.at(-1)).toMatch(/^health\/sources\/ocr\/\d+$/);
  expect(await deps.db.rpc.reviews()).toEqual([]);
  await draw("");
  await tick();
  expect(box.textContent).not.toContain("项待确认");
});

test("offline at save, a report no confirmed name covers waits in review instead of being saved on a lexicon guess", async () => {
  const seed = async (deps: Deps) => {
    const report = {
      type: "report",
      name: "c.pdf",
      sha: "9a".repeat(32),
      scan: false,
      got: {
        day: { y: 2026, m: 11, d: 20 },
        text: "",
        turns: [],
        items: [{ name: "SGPT/ALT", v: 30, unit: "U/L", text: "SGPT/ALT 30 U/L" }],
      },
    };
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "上传了「c.pdf」" }]),
    });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([report, { type: "text", text: "解读。" }, { type: "end", reason: "done" }]),
    });
  };
  const { box, went, deps } = await open(`chat/${SID}`, seed);
  deps.ai.map = () => Promise.reject(new TypeError("Failed to fetch"));
  await act(async () => button(box, "保存到我的记录")?.click());
  await tick(10);
  expect(went.at(-1)).toBe("health/review");
  const [item] = await deps.db.rpc.reviews();
  expect(item?.candidates).toMatchObject({ items: [{ code: "loinc:1742-6", guess: true }] });
});

test("saving a file already kept from another card says so, without opening an empty review page", async () => {
  const report = {
    type: "report",
    name: "b.pdf",
    sha: "ef".repeat(32),
    scan: false,
    got: {
      day: { y: 2026, m: 11, d: 20 },
      text: "",
      turns: [],
      items: [{ name: "SGPT/ALT", v: 30, unit: "U/L", text: "SGPT/ALT 30 U/L" }],
    },
  };
  const seed = async (deps: Deps) => {
    for (const n of [1, 3]) {
      await deps.db.rpc.chatAdd({
        session_uid: SID,
        uid: uid(n),
        role: "user",
        blocks: JSON.stringify([{ type: "text", text: "上传了「b.pdf」" }]),
      });
      await deps.db.rpc.chatAdd({
        session_uid: SID,
        uid: uid(n + 1),
        role: "assistant",
        blocks: JSON.stringify([report, { type: "text", text: "解读。" }, { type: "end", reason: "done" }]),
      });
    }
  };
  const { box, went } = await open(`chat/${SID}`, seed);
  await act(async () => button(box, "保存到我的记录")?.click());
  await tick(10);
  await act(async () => button(box, "保存到我的记录")?.click());
  await tick(10);
  expect(went).not.toContain("health/review");
  expect([...box.querySelectorAll(".h-saved")].map((x) => x.textContent)).toEqual([
    expect.stringContaining("已保存 1 项到你的记录"),
    expect.stringContaining("之前已经存进你的记录了"),
  ]);
});

test("saving a report opens the review page, and home shows it waiting without a reload", async () => {
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "上传了「a.pdf」" }]),
    });
    const blocks = reportMsg("a.pdf").map((x) => (x.type === "report" ? { ...x, sha: "ab".repeat(32) } : x));
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(2), role: "assistant", blocks: JSON.stringify(blocks) });
  };
  const { box, went, draw } = await open(`chat/${SID}`, seed);
  await draw("");
  await tick();
  expect(box.textContent).not.toContain("项待确认");
  await draw(`chat/${SID}`);
  await tick();
  await act(async () => button(box, "保存到我的记录")?.click());
  await tick(10);
  expect(went.at(-1)).toBe("health/review");
  expect(box.querySelector(".h-saved")?.textContent).toContain("已放进待确认");
  await draw("");
  await tick();
  expect(box.textContent).toContain("1 份待确认");
});

test("home's lab card links the newest saved report even when its test day is older than the values shown", async () => {
  let id = 0;
  const seed = async (deps: Deps) => {
    const at = (d: number) => new Date(2026, 2, d, 12).getTime();
    const save = async (sha: string, day: number, v: number) => {
      const r = await deps.db.rpc.ingestOcr({
        sha,
        source: "ai",
        items: [{ name: "葡萄糖", v, unit: "mg/dL", named: "loinc:2345-7", text: "葡萄糖" }],
        text: "",
        at: at(day),
        tz: 480,
        dated: true,
      });
      await deps.db.rpc.confirmReview({
        importId: r.importId,
        rows: [{ metric: "loinc:2345-7", start_ms: at(day), tz_min: 480, value: v, unit: "mg/dL" }],
        strict: true,
        noOverwrite: true,
      });
      return (await deps.db.rpc.counts()).lab?.importId ?? -1;
    };
    await save("cd".repeat(32), 20, 110);
    id = await save("ef".repeat(32), 3, 97);
  };
  const { box, went, draw } = await open("", seed);
  await draw("");
  await tick();
  const row = [...box.querySelectorAll<HTMLButtonElement>(".h-cat[data-cat='lab'] .h-report")].find((b) =>
    b.textContent?.includes("最近上传的化验单"),
  );
  expect(row?.textContent).toContain("1 项");
  await act(async () => row?.click());
  expect(went.at(-1)).toBe(`health/sources/ocr/${id}`);
});

test("while an answer runs, another conversation offers no retry, and erasing the running conversation stops its answer", async () => {
  const OTHER = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c00";
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: OTHER,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "旧问题" }]),
    });
    await deps.db.rpc.chatAdd({
      session_uid: OTHER,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "error", code: "network" },
        { type: "end", reason: "error" },
      ]),
    });
  };
  const { box, deps, draw } = await open("chat/new", seed);
  let stopped = false;
  deps.ai.call = (_req, o) =>
    new Promise((_resolve, reject) => {
      o?.signal?.addEventListener("abort", () => {
        stopped = true;
        reject(new AiError("cancelled", "stopped"));
      });
    });
  await type(box, "新问题");
  await submit(box);
  const session = (await deps.db.rpc.chatSessions()).find((x) => x.session_uid !== OTHER)?.session_uid ?? "";
  await draw(`chat/${OTHER}`);
  await tick();
  expect(button(box, "重试")).toBeUndefined();
  expect(stopped).toBe(false);
  await draw("chat/list");
  await tick();
  const row = [...box.querySelectorAll(".h-chat-list li")].find((li) => li.textContent?.includes("新问题"));
  await act(async () => row?.querySelector<HTMLButtonElement>("button.ui-button")?.click());
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .filter((b) => b.textContent === "删除")
      .at(-1)
      ?.click(),
  );
  await tick();
  expect(stopped).toBe(true);
  expect(await deps.db.rpc.chatRead({ session })).toEqual([]);
  await draw(`chat/${OTHER}`);
  await tick();
  expect(box.querySelector(".h-compose-note")).toBeNull();
  expect(button(box, "重试")).toBeDefined();
});

test("a report picked on the 看板 is read once the assistant opens, and only once", async () => {
  const report = new File(["%PDF-1.4"], "化验单.pdf", { type: "application/pdf" });
  const { box, deps } = await open("chat/new", async (d: Deps) => d.report.put(report));
  await until(() => !!box.textContent?.includes("化验单.pdf"));
  expect(deps.report.take()).toBeNull();
  expect(await deps.db.rpc.chatSessions()).toHaveLength(1);
});

const pressDelete = async () => {
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .filter((b) => b.textContent === "删除")
      .at(-1)
      ?.click(),
  );
  await tick();
};
const oneChat = (text: string) => (deps: Deps) =>
  deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text }]) }).then(() => {});

test("deleting the open conversation closes it, and the next message starts a new one", async () => {
  const { box, deps, went, draw } = await open(`chat/${SID}`, oneChat("Old question"));
  deps.ai.call = async () => answer("Fine");
  expect(box.textContent).toContain("Old question");
  await draw("chat/list");
  await tick();
  await act(async () => box.querySelector<HTMLButtonElement>(".h-chat-list button.ui-button")?.click());
  await pressDelete();
  expect(deps.chatOpen.session).toBeNull();
  await draw(`chat/${SID}`);
  await tick();
  expect(box.textContent).not.toContain("Old question");
  await type(box, "New question");
  await submit(box);
  const [now, ...more] = await deps.db.rpc.chatSessions();
  expect(more).toEqual([]);
  expect(now?.session_uid).not.toBe(SID);
  expect(went.at(-1)).toBe(`health/chat/${now?.session_uid}`);
});

test("a message to a conversation deleted elsewhere starts a new one with nothing from the old one", async () => {
  const { box, deps } = await open(`chat/${SID}`, oneChat("Old question"));
  const asked: string[] = [];
  deps.ai.call = async (req) => (asked.push(JSON.stringify(req.messages)), answer("Fine"));
  await deps.db.rpc.chatErase({ session: SID });
  await type(box, "New question");
  await submit(box);
  expect((await deps.db.rpc.chatSessions()).map((s) => s.count)).toEqual([2]);
  expect(box.textContent).not.toContain("Old question");
  expect(asked[0]).toContain("New question");
  expect(asked[0]).not.toContain("Old question");
});

test("a delete that fails says so, and a list that can't be read offers to try again instead of looking empty", async () => {
  const { box, deps, draw } = await open("chat/new", oneChat("Old question"));
  const said: string[] = [];
  deps.shell.toast = (x: string) => void said.push(x);
  const rpc = deps.db.rpc;
  const down = new Set<string | symbol>(["chatErase", "chatSessions"]);
  Object.defineProperty(deps.db, "rpc", {
    value: new Proxy(rpc, {
      get: (t, k) => (down.has(k) ? () => Promise.reject(new Error("busy")) : Reflect.get(t, k)),
    }),
  });
  await draw("chat/list");
  await tick();
  expect(box.querySelector('[role="alert"] button')).not.toBeNull();
  expect(box.textContent).not.toContain("还没有对话");
  down.delete("chatSessions");
  await act(async () => box.querySelector<HTMLButtonElement>('[role="alert"] button')?.click());
  await tick();
  await act(async () => box.querySelector<HTMLButtonElement>(".h-chat-list button.ui-button")?.click());
  await pressDelete();
  expect(said).toHaveLength(1);
  expect(box.textContent).toContain("Old question");
});

test("pressing send twice at once sends one message", async () => {
  const { box, deps } = await open("chat/new");
  let calls = 0;
  deps.ai.call = async () => (calls++, answer("Fine"));
  await type(box, "Hello");
  await act(async () => {
    const form = box.querySelector("form.h-compose") as HTMLFormElement;
    form.requestSubmit();
    form.requestSubmit();
  });
  await tick();
  expect((await deps.db.rpc.chatSessions()).map((s) => s.count)).toEqual([2]);
  expect(calls).toBe(1);
});

test("an answer stopped before any call shows no verified line", async () => {
  const { box, deps } = await open("chat/new");
  deps.ai.call = (_req, o) => new Promise((_ok, no) => o?.signal?.addEventListener("abort", () => no(new AiError("cancelled", "stopped"))));
  await type(box, "Hello");
  await submit(box);
  await act(async () => box.querySelector<HTMLButtonElement>(".h-send[data-stop]")?.click());
  await tick();
  expect(box.querySelector(".h-said")).not.toBeNull();
  expect(box.querySelector(".h-seal-done")).toBeNull();
});

test("a report picked while another answer runs waits for it, then is read", async () => {
  const { box, deps, went, draw } = await open("chat/new");
  let finish: (() => void) | undefined;
  deps.ai.call = () => new Promise((ok) => (finish = () => ok(answer("Fine"))));
  await type(box, "Hello");
  await submit(box);
  await until(() => !!finish);
  await draw((went.at(-1) ?? "").replace("health/", ""));
  await tick();
  deps.report.put(new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" }));
  await draw("chat/new");
  await tick();
  expect(box.querySelector(".h-compose-att")?.textContent).toContain("report.pdf");
  expect(await deps.db.rpc.chatSessions()).toHaveLength(1);
  await act(async () => finish?.());
  await until(() => box.querySelector(".h-file")?.textContent?.includes("report.pdf") === true);
  expect(box.querySelector(".h-compose-att")).toBeNull();
  expect(deps.report.take()).toBeNull();
  expect(await deps.db.rpc.chatSessions()).toHaveLength(2);
});

test("the history page deletes every conversation after one confirm, stopping an answer that still runs", async () => {
  const OTHER = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c00";
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: OTHER,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "旧问题" }]),
    });
  };
  const { box, deps, draw } = await open("chat/new", seed);
  let stopped = false;
  deps.ai.call = (_req, o) =>
    new Promise((_resolve, reject) => {
      o?.signal?.addEventListener("abort", () => {
        stopped = true;
        reject(new AiError("cancelled", "stopped"));
      });
    });
  await type(box, "新问题");
  await submit(box);
  await draw("chat/list");
  await tick();
  expect(box.querySelectorAll(".h-chat-list li")).toHaveLength(2);
  await deps.db.rpc.chatAdd({
    session_uid: "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c01",
    uid: uid(3),
    role: "user",
    blocks: JSON.stringify([{ type: "text", text: "同步来的" }]),
  });
  await act(async () => box.querySelector<HTMLButtonElement>(".h-chat-wipe")?.click());
  await tick();
  expect(document.body.textContent).toContain("删除全部 3 个对话？");
  await act(async () =>
    [...document.body.querySelectorAll("button")]
      .filter((b) => b.textContent === "全部删除")
      .at(-1)
      ?.click(),
  );
  await tick();
  expect(stopped).toBe(true);
  expect(await deps.db.rpc.chatSessions()).toEqual([]);
  expect(box.querySelector(".h-chat-list")).toBeNull();
  expect(box.querySelector(".h-chat-wipe")).toBeNull();
  expect(box.textContent).toContain("还没有对话");
});

test("a report picked on the 看板 waits while the AI is not set up, and is not turned into a conversation", async () => {
  const report = new File(["%PDF-1.4"], "化验单.pdf", { type: "application/pdf" });
  const { box, deps } = await open("chat/new", async (d: Deps) => {
    d.report.put(report);
    d.ai.usable = async () => null;
  });
  await tick();
  await tick();
  expect(box.textContent).not.toContain("化验单.pdf");
  expect(await deps.db.rpc.chatSessions()).toEqual([]);
  expect(deps.report.take()).toBe(report);
});

test("an answer goes on while the person is on another page or conversation, and is there when they come back", async () => {
  const OTHER = "0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4c00";
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: OTHER,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "旧问题" }]),
    });
  };
  const { box, deps, draw, went } = await open("chat/new", seed);
  let say: ((t: string) => void) | undefined;
  let finish: (() => void) | undefined;
  let stopped = false;
  deps.ai.call = (_req, o) =>
    new Promise((resolve) => {
      say = (text) => o?.onDelta?.({ kind: "text", text });
      finish = () => resolve(answer("答到一半，还在说，说完了。"));
      o?.signal?.addEventListener("abort", () => {
        stopped = true;
      });
    });
  await type(box, "新问题");
  await submit(box);
  await act(async () => say?.("答到一半"));
  const session = (await deps.db.rpc.chatSessions()).find((x) => x.session_uid !== OTHER)?.session_uid ?? "";
  expect(went.at(-1)).toBe(`health/chat/${session}`);
  await draw("more");
  await tick();
  await act(async () => say?.("，还在说"));
  await draw(`chat/${OTHER}`);
  await tick();
  expect(box.textContent).not.toContain("答到一半");
  expect([...box.querySelectorAll(".h-msg")].map((m) => m.textContent)).toEqual(["旧问题"]);
  expect(box.querySelector(".h-compose-note")?.textContent).toContain("另一个对话还在回答");
  expect((box.querySelector(".h-send") as HTMLButtonElement).disabled).toBe(true);
  await draw(`chat/${session}`);
  await tick();
  expect(box.querySelector('.h-msg[data-role="assistant"]')?.textContent).toContain("答到一半，还在说");
  expect(box.querySelector(".h-send[data-stop]")).not.toBeNull();
  await draw("more");
  await act(async () => finish?.());
  await tick();
  expect(stopped).toBe(false);
  await draw("chat");
  await tick();
  expect(box.querySelector('.h-msg[data-role="assistant"]')?.textContent).toContain("说完了。");
  expect(box.querySelector(".h-send[data-stop]")).toBeNull();
  const kept = await deps.db.rpc.chatRead({ session });
  expect(kept.map((r) => r.role)).toEqual(["user", "assistant"]);
  expect(JSON.parse(kept[1]?.blocks ?? "[]").at(-1)).toEqual({ type: "end", reason: "done" });
});

test("an empty conversation types example questions into the box's hint, and stops once the person starts typing, leaving what they typed", async () => {
  const { box } = await open("chat/new");
  const ta = box.querySelector("textarea") as HTMLTextAreaElement;
  await tick(10);
  const typed = ta.placeholder;
  expect(typed.length).toBeGreaterThan(0);
  expect("我的体重降低了 1kg，帮我记录下来。".startsWith(typed)).toBe(true);
  await type(box, "血压");
  await tick(10);
  expect(ta.value).toBe("血压");
  expect(ta.placeholder).toBe("\u8ba8\u8bba\u5065\u5eb7\u751f\u6d3b\u65b9\u5f0f");
});

test("a key that passed verification but couldn't be stored says so and the form is usable again", async () => {
  const { box, deps } = await open("ai", async (d) => {
    d.ai.key = async () => null;
  });
  deps.ai.saveKey = async (_k, onStep) => {
    onStep?.("receipt");
    return { ok: false, step: "save", code: "save", detail: "disk full", checks: [] };
  };
  await tick();
  const input = box.querySelector('input[type="password"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "sk-0123456789");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(box, "验证并保存")?.click());
  await tick();
  expect(box.querySelector('[role="alert"] .h-warn')?.textContent).toBe("key 已通过验证，但没能存进这台设备：disk full");
  expect(box.querySelector('[role="status"]')).toBeNull();
});

test("AI settings wait for the key before offering to change it, and a removal that fails says so", async () => {
  let give: ((k: { key: string; model: string }) => void) | undefined;
  const said: string[] = [];
  const { box, deps } = await open("ai", async (d) => {
    d.ai.key = () =>
      new Promise((ok) => {
        give = ok;
      });
    d.ai.removeKey = () => Promise.reject(new Error("busy"));
    d.shell.toast = (x: string) => void said.push(x);
  });
  expect(box.querySelector(".h-card .h-wait")).not.toBeNull();
  expect(box.querySelector(".h-card .h-actions")).toBeNull();
  deps.ai.key = async () => ({ key: "k", model: "m" });
  await act(async () => give?.({ key: "k", model: "m" }));
  await tick();
  expect(box.querySelector(".h-card .h-wait")).toBeNull();
  await act(async () => [...box.querySelectorAll<HTMLButtonElement>(".h-card .h-actions button")].at(-1)?.click());
  await pressDelete();
  expect(said).toEqual(["没能删除，请重试；仍失败时请刷新页面"]);
});

test("More lists the data sources as Manage Data, Apple Health, WHOOP, Oura, Withings, Polar, Wahoo and the testing room", async () => {
  const { box } = await open("more");
  const rows = [...box.querySelectorAll('[aria-labelledby="h-more-src"] > li')].map((li) => li.textContent ?? "");
  const at = (name: string) => rows.findIndex((r) => r.includes(name));
  const brands = ["Apple", "WHOOP", "Oura", "Withings", "Polar", "Wahoo"].map(at);
  expect(brands.every((i) => i > 0)).toBe(true);
  expect([...brands].sort((a, b) => a - b)).toEqual(brands);
  expect(rows).toHaveLength(8);
  expect(brands[0]).toBe(1);
  expect(brands.at(-1)).toBe(6);
});

test("the dashboard, the Health Assistant and More each keep their own scroll position when switching between them", async () => {
  const { box, draw } = await open("more");
  const pane = box.querySelector<HTMLElement>(".h-shell");
  if (!pane) throw new Error("no shell");
  const scrollTo = async (y: number) => {
    pane.scrollTop = y;
    await act(async () => void pane.dispatchEvent(new Event("scroll")));
  };
  await scrollTo(500);
  await draw("chat/new");
  await scrollTo(40);
  await draw("");
  expect(pane.scrollTop).toBe(0);
  await scrollTo(300);
  await draw("more");
  expect(pane.scrollTop).toBe(500);
  await draw("");
  expect(pane.scrollTop).toBe(300);
  await draw("chat/new");
  expect(pane.scrollTop).toBe(40);
  await draw("profile");
  expect(pane.scrollTop).toBe(0);
});

test("a cite is numbered in the answer and opens a card beside it with the value or the quoted report lines", async () => {
  const at = Date.UTC(2026, 2, 23, 4);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "血钾偏低 [r40]，诊断写的是乏力 [r255]。" },
        {
          type: "cites",
          map: {
            r40: { kind: "obs", import: "i1", code: "loinc:2823-3", name: "血钾", at, value: "3.48", unit: "mmol/L", source: "OCR" },
            r255: { kind: "report", import: "i2", name: "OCR", at, lines: [1, 3] },
          },
        },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box, deps } = await open(`chat/${SID}`, seed);
  const rpc = deps.db.rpc;
  const lines = ["临床诊断：乏力", "科室：内科"];
  Object.defineProperty(deps.db, "rpc", {
    value: new Proxy(rpc, {
      get: (o, k, r) =>
        k === "aiReadReport"
          ? async (a: { import: string }) => ({ import: a.import, name: "OCR", at, total: 3, from: 1, lines })
          : Reflect.get(o, k, r),
    }),
  });
  const marks = [...box.querySelectorAll<HTMLButtonElement>(".h-cite")];
  expect(marks.map((m) => m.textContent)).toEqual(["1", "2"]);
  await act(async () => marks[0]?.click());
  await tick();
  expect(document.querySelector(".h-cite-value")?.textContent).toBe("3.48 mmol/L");
  expect(document.querySelector(".h-cite-meta")?.textContent).toContain("拍照识别");
  await act(async () => marks[1]?.click());
  await tick();
  expect(document.querySelector(".h-cite-quote")?.textContent).toContain("临床诊断：乏力");
  expect(document.body.textContent).not.toContain("第 1–3 行");
});

test("with a mouse a cite card opens on hover and closes when the pointer leaves, a click keeps it open, and touch still needs a tap", async () => {
  const at = Date.UTC(2026, 2, 23, 4);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "a [r40]" },
        {
          type: "cites",
          map: { r40: { kind: "obs", import: "i1", code: "loinc:2823-3", name: "K", at, value: "3.48", unit: "mmol/L", source: "OCR" } },
        },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box } = await open(`chat/${SID}`, seed);
  const mark = box.querySelector<HTMLButtonElement>(".h-cite");
  if (!mark) throw new Error("no cite");
  const point = async (el: Element, type: "pointerover" | "pointerout", pointerType: string) => {
    const e = new MouseEvent(type, { bubbles: true });
    Object.defineProperty(e, "pointerType", { value: pointerType });
    await act(async () => void el.dispatchEvent(e));
  };
  const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));
  const card = () => document.querySelector(".h-cite-value");
  await point(mark, "pointerover", "touch");
  await wait(150);
  expect(card()).toBeNull();
  await point(mark, "pointerover", "mouse");
  await wait(150);
  expect(card()?.textContent).toBe("3.48 mmol/L");
  expect(document.activeElement?.closest(".h-cite-pop")).toBeNull();
  await point(mark, "pointerout", "mouse");
  const pop = document.querySelector(".h-cite-pop");
  if (pop) await point(pop, "pointerover", "mouse");
  await wait(300);
  expect(card()).not.toBeNull();
  if (pop) await point(pop, "pointerout", "mouse");
  await wait(300);
  expect(card()).toBeNull();
  await point(mark, "pointerover", "mouse");
  await wait(150);
  await act(async () => mark.click());
  await point(mark, "pointerout", "mouse");
  await wait(300);
  expect(card()?.textContent).toBe("3.48 mmol/L");
  const esc = () =>
    act(async () => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await esc();
  await wait(50);
  expect(card()).toBeNull();
  const typing = box.querySelector<HTMLTextAreaElement>("textarea");
  if (!typing) throw new Error("no composer");
  typing.focus();
  await point(mark, "pointerover", "mouse");
  await wait(150);
  await point(mark, "pointerout", "mouse");
  await wait(300);
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(typing);
  await point(mark, "pointerover", "mouse");
  await wait(150);
  expect(card()).not.toBeNull();
  await esc();
  await wait(50);
  expect(card()).toBeNull();
  expect(document.activeElement).toBe(typing);
  typing.blur();
  await point(mark, "pointerover", "mouse");
  await wait(150);
  await point(mark, "pointerout", "mouse");
  await wait(300);
  expect(document.activeElement).toBe(document.body);
  mark.focus();
  await act(async () => mark.click());
  await wait(50);
  expect(document.activeElement?.closest(".h-cite-pop")).not.toBeNull();
  await esc();
  await wait(50);
  expect(document.activeElement).toBe(mark);
});

test("a failed answer is explained by its own alert with 重试, with no verification line or link under it", async () => {
  const failed = (code: string) => [
    { type: "error", code, detail: `${code} detail` },
    { type: "verify", status: "failed", receipts: [] },
    { type: "end", reason: "failed" },
  ];
  for (const code of ["network", "gateway"]) {
    const seed = async (deps: Deps) => {
      await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
      await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(2), role: "assistant", blocks: JSON.stringify(failed(code)) });
    };
    const { box } = await open(`chat/${SID}`, seed);
    expect(box.querySelector(".h-oops p")?.textContent).toBe(
      code === "network" ? "连不上健康助理服务，请检查网络后重试" : "Phala 网关的硬件或程序未通过验证",
    );
    expect(button(box, "重试")).toBeDefined();
    expect(box.querySelector(".h-seal-done")).toBeNull();
    expect(box.textContent).not.toContain("查看原因");
  }
});

test("a saved note is not shown again after going to the history list, a new chat or another chat and back", async () => {
  for (const via of ["chat/list", "chat/new", `chat/${uid(9)}`]) {
    const seed = async (deps: Deps) => {
      await deps.db.rpc.chatAdd({
        session_uid: SID,
        uid: uid(1),
        role: "user",
        blocks: JSON.stringify([{ type: "text", text: "上传了「a.pdf」" }]),
      });
      await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(2), role: "assistant", blocks: JSON.stringify(reportMsg("a.pdf")) });
      await deps.db.rpc.chatAdd({
        session_uid: uid(9),
        uid: uid(3),
        role: "user",
        blocks: JSON.stringify([{ type: "text", text: "另一个" }]),
      });
    };
    const { box, draw } = await open(`chat/${SID}`, seed);
    await act(async () => button(box, "不保存")?.click());
    await tick();
    expect(box.querySelector(".h-settled")?.textContent).toBe("没有保存这份报告。");
    await draw(via);
    await tick();
    await draw(`chat/${SID}`);
    await tick();
    expect(box.querySelector(".h-settled"), via).toBeNull();
    expect(box.querySelector(".h-decide"), via).toBeNull();
  }
});

test("a cite card names the indicator and unit as the dashboard does, on the record's own day, and a report without a date says so", async () => {
  const at = Date.UTC(2026, 2, 22, 20);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "收缩压 [r1]，报告 [r2]。" },
        {
          type: "cites",
          map: {
            r1: {
              kind: "obs",
              import: "i1",
              code: "loinc:8480-6",
              name: "Systolic blood pressure",
              at,
              tz_min: 480,
              value: "120",
              unit: "mm[Hg]",
              source: "手动",
            },
            r2: { kind: "report", import: "i2", name: "OCR", at: 0, lines: [1, 2] },
          },
        },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box } = await open(`chat/${SID}`, seed);
  const marks = [...box.querySelectorAll<HTMLButtonElement>(".h-cite")];
  await act(async () => marks[0]?.click());
  await tick();
  expect(document.querySelector(".h-cite-name")?.textContent).toBe("收缩压");
  expect(document.querySelector(".h-cite-value")?.textContent).toBe("120 mmHg");
  expect(document.querySelector(".h-cite-meta")?.textContent).toContain("23");
  await act(async () => marks[1]?.click());
  await until(() => [...document.querySelectorAll(".h-cite-name")].some((e) => e.textContent === "没有识别到日期的报告"));
  expect(document.body.textContent).not.toContain("1970");
});

test("when the report text can't be read for now it says so and reads again on 重试, instead of saying the report is gone", async () => {
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "见报告 [r9]。" },
        { type: "cites", map: { r9: { kind: "report", import: "i2", name: "OCR", at: Date.UTC(2026, 2, 23, 4), lines: [1, 1] } } },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box, deps } = await open(`chat/${SID}`, seed);
  const rpc = deps.db.rpc;
  let fail = true;
  Object.defineProperty(deps.db, "rpc", {
    value: new Proxy(rpc, {
      get: (o, k, r) =>
        k === "aiReadReport"
          ? async (a: { import: string }) => {
              if (fail) throw new Error("busy");
              return { import: a.import, name: "OCR", at: 0, total: 1, from: 1, lines: ["结论：正常"] };
            }
          : Reflect.get(o, k, r),
    }),
  });
  await act(async () => box.querySelector<HTMLButtonElement>(".h-cite")?.click());
  await tick();
  expect(document.querySelector(".h-cite-pop")?.textContent).toContain("暂时读不到原文。");
  expect(document.querySelector(".h-cite-pop")?.textContent).not.toContain("已不在你的记录里");
  fail = false;
  await act(async () => document.querySelector<HTMLButtonElement>(".h-cite-retry")?.click());
  await tick();
  expect(document.querySelector(".h-cite-quote")?.textContent).toBe("结论：正常");
});

test("asked about the bedroom, the assistant calls query_sleep_room, gets each night of the stay, and cites a bed side by name", async () => {
  const H = 3_600_000;
  const night = Math.floor(Date.now() / (24 * H)) * 24 * H - 23 * H;
  const seed = async (deps: Deps) => {
    const row = (t: number, metric: string, value: number, side?: "left") => ({
      metric,
      start_ms: t,
      end_ms: null,
      tz_min: 0,
      value,
      unit: "Cel",
      ...(side ? { side } : {}),
    });
    await deps.db.rpc.importRoom({
      room: "e1-west",
      name: "E1 West",
      stay: "AAAAAAAAAAAAAAAAAAAAAQ",
      rows: [row(night, "x:room_temperature", 23), row(night + H, "x:room_temperature", 25), row(night, "x:bed_temperature", 31, "left")],
    });
  };
  const { box, deps } = await open("chat", seed);
  const asked: string[] = [];
  let n = 0;
  deps.ai.call = async (req) => {
    asked.push(JSON.stringify(req));
    n++;
    return n === 1
      ? {
          turn: {
            content: "",
            reasoning: "",
            toolCalls: [{ id: "c1", name: "query_sleep_room", args: "{}" }],
            finish: "tool_calls" as const,
          },
          receipt: { id: "rc", ok: true, checks: [] },
        }
      : answer("Room [r1], bed [r2].");
  };
  await type(box, "How did my room do?");
  await submit(box);
  await until(() => box.querySelectorAll(".h-cite").length === 2);
  expect(asked[1]).toContain('"role":"tool","tool_call_id":"c1"');
  expect(asked[1]).toMatch(/\[r1\] night of \d{4}-\d\d-\d\d \| E1 West \| Room Temperature \| avg [\d.]+ Cel, min 23, max 25/);
  expect(asked[1]).toContain("E1 West (left side of the bed) | Bed Temperature | avg 31 Cel, min 31, max 31");
  const marks = [...box.querySelectorAll<HTMLButtonElement>(".h-cite")];
  await act(async () => marks[1]?.click());
  await tick();
  expect(document.querySelector(".h-cite-value")?.textContent).toBe("31 (31–31) °C");
  const meta = document.querySelector(".h-cite-meta")?.textContent ?? "";
  expect(meta).toContain("E1 West");
  expect(meta).not.toContain("/left");
});

test("a finished answer puts its suggested next message in an empty box once; it never overwrites typing, follows to another conversation, or comes back", async () => {
  const { box, deps, went, draw } = await open("chat");
  const field = () => box.querySelector("textarea") as HTMLTextAreaElement;
  let release: () => void = () => {};
  const gate = () => new Promise<void>((r) => (release = r));
  let wait = Promise.resolve();
  deps.ai.call = async () => {
    await wait;
    return answer("Uric acid is high once.\n<<next: Explain the uric acid result in more detail.>>");
  };
  await type(box, "What stands out?");
  await submit(box);
  await until(() => field().value !== "");
  expect(field().value).toBe("Explain the uric acid result in more detail.");
  expect([...box.querySelectorAll(".h-md")].at(-1)?.textContent).toBe("Uric acid is high once.");
  expect(box.textContent).not.toContain("<<next");
  expect(document.activeElement).not.toBe(field());

  const here = (went.at(-1) ?? "").replace(/^health\//, "");
  await draw("chat/new");
  await tick();
  expect(field().value).toBe("");
  await draw(here);
  await tick();
  expect(field().value).toBe("");
  await draw("more");
  await draw(here);
  await tick();
  expect(field().value).toBe("");

  wait = gate();
  await type(box, "And my lipids?");
  await submit(box);

  await type(box, "half typed");
  release();
  await until(() => box.querySelectorAll('.h-msg[data-role="assistant"]').length === 2);
  await tick();
  expect(field().value).toBe("half typed");
});

test("a suggestion saved with an earlier answer does not fill the box when the conversation is opened again", async () => {
  const at = hoursAgo(1);
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({
      session_uid: at,
      uid: at,
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "Earlier question" }]),
    });
    await deps.db.rpc.chatAdd({
      session_uid: at,
      uid: hoursAgo(1, 2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "Earlier answer." },
        { type: "next", text: "Tell me more." },
      ]),
    });
  };
  const { box } = await open(`chat/${at}`, seed);
  expect(box.querySelector('.h-msg[data-role="assistant"]')?.textContent).toContain("Earlier answer.");
  expect((box.querySelector("textarea") as HTMLTextAreaElement).value).toBe("");
});

test("a library passage opens formatted in its cite card: tables, lists and bold text, and no link the answer did not earn", async () => {
  const text = [
    "Overview > Grades",
    "| Grade | Systolic |",
    "|---|---|",
    "| Normal | below 120 |",
    "| High | 140 or more |",
    "",
    "- **High normal** is not yet high",
    "- see [here](https://evil.example/x)",
  ].join("\n");
  const seed = async (deps: Deps) => {
    await deps.db.rpc.chatAdd({ session_uid: SID, uid: uid(1), role: "user", blocks: JSON.stringify([{ type: "text", text: "q" }]) });
    await deps.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(2),
      role: "assistant",
      blocks: JSON.stringify([
        { type: "text", text: "It depends [r1]." },
        { type: "cites", map: { r1: { kind: "lib", doc: 1, name: "Hypertension", part: 0, text, from: "user" } } },
        { type: "end", reason: "done" },
      ]),
    });
  };
  const { box } = await open(`chat/${SID}`, seed);
  await act(async () => box.querySelector<HTMLButtonElement>(".h-cite")?.click());
  await tick();
  const quote = document.querySelector(".h-cite-quote");
  expect([...(quote?.querySelectorAll("td") ?? [])].map((c) => c.textContent)).toEqual(["Normal", "below 120", "High", "140 or more"]);
  expect(quote?.querySelector("li strong")?.textContent).toBe("High normal");
  expect(quote?.textContent).not.toContain("|---|");
  expect(quote?.querySelector("a, .h-ai-link")).toBeNull();
});

test("a conversation that can't be read says so and can be tried again, instead of looking new", async () => {
  let down = true;
  const { box } = await open(`chat/${SID}`, async (d) => {
    await d.db.rpc.chatAdd({
      session_uid: SID,
      uid: uid(1),
      role: "user",
      blocks: JSON.stringify([{ type: "text", text: "Is my sleep fine?" }]),
    });
    const read = d.db.rpc.chatRead;
    const chatRead: typeof read = async (a) => (down ? Promise.reject(new Error("busy")) : read(a));
    d.db = { ...d.db, rpc: new Proxy(d.db.rpc, { get: (x, k) => (k === "chatRead" ? chatRead : Reflect.get(x, k)) }) };
  });
  expect(box.textContent).toContain("没能载入这段对话");
  expect(box.querySelector(".h-hello")).toBeNull();
  expect(box.querySelector("form.h-compose")).toBeNull();
  down = false;
  await act(async () => button(box, "重试")?.click());
  await tick();
  expect(box.textContent).toContain("Is my sleep fine?");
  expect(box.textContent).toContain("这个问题还没有得到回答");
  expect(button(box, "重试")).toBeDefined();
});
