// @vitest-environment happy-dom

import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { HealthProps } from "../src/client/face.ts";
import { HealthSlotPage } from "../src/client/opening.tsx";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function StubLoadedPage(p: HealthProps): ReactNode {
  return <div id="loaded-health-page">{p.sub || "root"}</div>;
}

function makeProps(sub = ""): HealthProps {
  return {
    ...standardKit(),
    sub,
    standalone: true,
    t: domain("health"),
    useWiring: hookOf({ k: "idle" as const }),
    useDb: hookOf({ state: "idle" as const }),
    useInbox: hookOf({ phase: "idle" as const, index: 0, total: 0 }),
    useScan: hookOf(null),
    useTake: hookOf("idle" as const),
    useChat: hookOf(null),
    useRooms: hookOf(0),
    useCanteen: hookOf({ status: null, busy: false, fail: null }),
    useApple: hookOf({ s: "idle" as const }),
    useLan: hookOf({ clock_off: false, peers: [] }),
    rewire: () => {},
    take: () => {},
  };
}

test("shows the shell skeleton immediately while the page chunk is in flight", async () => {
  let resolveChunk: ((m: { default: typeof StubLoadedPage }) => void) | undefined;
  const loader = () =>
    new Promise<{ default: typeof StubLoadedPage }>((resolve) => {
      resolveChunk = resolve;
    });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<HealthSlotPage {...makeProps()} loader={loader} retryDelayMs={5} />));
  try {
    expect(box.querySelector(".frame.health .h-skel")).not.toBeNull();
    expect(box.querySelector("[data-home]")).not.toBeNull();
    expect(box.textContent).toContain("正在打开…");

    await act(async () => {
      resolveChunk?.({ default: StubLoadedPage });
    });
    expect(box.querySelector("#loaded-health-page")?.textContent).toBe("root");
  } finally {
    act(() => root.unmount());
  }
});

test("automatically retries once on transient chunk failure and allows manual retry or clean remount after repeated failure", async () => {
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  let calls = 0;
  let shouldSucceed = false;
  const loader = async () => {
    calls++;
    if (calls === 1) throw new Error("transient network blip");
    if (!shouldSucceed) throw new Error("offline");
    return { default: StubLoadedPage };
  };

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    shouldSucceed = true;
    await act(async () => root.render(<HealthSlotPage {...makeProps("more")} loader={loader} retryDelayMs={5} />));
    await vi.waitFor(() => expect(box.querySelector("#loaded-health-page")?.textContent).toBe("more"), { timeout: 2000 });
    expect(calls).toBe(2);

    act(() => root.unmount());
    calls = 0;
    shouldSucceed = false;
    const box2 = document.createElement("div");
    document.body.append(box2);
    const root2 = createRoot(box2);
    try {
      await act(async () => root2.render(<HealthSlotPage {...makeProps("add")} loader={loader} retryDelayMs={5} />));
      await vi.waitFor(() => expect(box2.querySelector(".h-gate")).not.toBeNull(), { timeout: 2000 });
      expect(box2.textContent).toContain("部分文件未加载");
      expect(calls).toBe(2);

      shouldSucceed = true;
      const retryBtn = box2.querySelector<HTMLButtonElement>(".h-gate button");
      expect(retryBtn).not.toBeNull();
      await act(async () => {
        retryBtn?.click();
      });
      await vi.waitFor(() => expect(box2.querySelector("#loaded-health-page")?.textContent).toBe("add"), { timeout: 2000 });
      expect(calls).toBe(3);
    } finally {
      act(() => root2.unmount());
    }
  } finally {
    errSpy.mockRestore();
  }
});

const Broken = (): never => {
  throw new Error("x is not defined");
};

test("a page that breaks says so, and does not blame the network", async () => {
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  try {
    await act(async () => root.render(<HealthSlotPage {...makeProps()} loader={async () => ({ default: Broken })} retryDelayMs={5} />));
    await vi.waitFor(() => expect(box.querySelector(".h-gate")).not.toBeNull(), { timeout: 2000 });
    expect(box.textContent).toContain("页面出错了");
    expect(box.textContent).toContain("本机数据没有被删除");
    expect(box.textContent).not.toContain("网络");
  } finally {
    act(() => root.unmount());
    errSpy.mockRestore();
  }
});

test("renders the browser gate synchronously without requesting the page chunk when embedded in an iframe", async () => {
  vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
  const loader = vi.fn(async () => ({ default: StubLoadedPage }));
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  await act(async () => root.render(<HealthSlotPage {...makeProps()} loader={loader} retryDelayMs={5} />));
  try {
    expect(loader).not.toHaveBeenCalled();
    expect(box.querySelector(".h-gate-open")?.getAttribute("target")).toBe("_blank");
  } finally {
    act(() => root.unmount());
  }
});

test("a station report opens under its own name with its outline, from the shell on", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const never = () => new Promise<{ default: typeof StubLoadedPage }>(() => {});
  try {
    for (const [sub, title] of [
      ["seca", "体脂与肌肉"],
      ["dynamo", "握力"],
      ["fd", "弹跳与爆发力"],
      ["bike", "VO2 max"],
    ] as const) {
      await act(async () => root.render(<HealthSlotPage key={sub} {...makeProps(sub)} loader={never} />));
      expect(box.querySelector("h1")?.textContent).toBe(title);
      expect(box.querySelector(".h-rw .h-card")).not.toBeNull();
      expect(box.textContent).not.toContain("正在打开…");
      expect(box.querySelector('[role="status"]')).toBeNull();
    }
  } finally {
    act(() => root.unmount());
  }
});
