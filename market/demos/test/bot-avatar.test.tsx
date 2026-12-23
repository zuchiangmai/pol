// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BotAvatar, taskFaceState } from "../src/client/bot-avatar.tsx";
import { DEMOS_BOT_SHAPES } from "../src/model.ts";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mounted() {
  const box = document.createElement("div");
  const root = createRoot(box);
  const show = (status: string) => {
    act(() => root.render(<BotAvatar bot={{ id: "demos", icon: "" }} state={taskFaceState(status)} />));
    return face();
  };
  const face = () => box.querySelector<HTMLElement>(".dm-bot-glyph")?.dataset.state;
  return { box, show, face, close: () => act(() => root.unmount()) };
}

test("a civic seal settles to done after active work, then returns to calm idle", () => {
  const { box, show, face, close } = mounted();
  expect(show("queued")).toBe("thinking");
  expect(box.querySelector(".dm-seal-halo")).not.toBeNull();
  expect(box.querySelector(".dm-seal-pip")).toBeNull();
  expect(show("running")).toBe("working");
  expect(box.querySelector(".dm-seal-halo")).not.toBeNull();
  expect(show("done")).toBe("done");
  expect(box.querySelector(".dm-seal-pip")).not.toBeNull();
  act(() => void vi.advanceTimersByTime(1500));
  expect(face()).toBe("idle");
  expect(box.querySelector(".dm-seal-halo")).toBeNull();
  expect(box.querySelector(".dm-seal-pip")).toBeNull();
  close();
});

test("a civic seal shows waiting and blocked cues without celebrating old, failed or stopped work", () => {
  const { box, show, close } = mounted();
  expect(show("done")).toBe("idle");
  expect(show("running")).toBe("working");
  expect(show("failed")).toBe("blocked");
  expect(box.querySelector(".dm-seal-halo")).not.toBeNull();
  expect(box.querySelector(".dm-seal-pip")).not.toBeNull();
  expect(show("running")).toBe("working");
  expect(show("stopped")).toBe("idle");
  expect(show("waiting_approval")).toBe("waiting");
  expect(box.querySelector(".dm-seal-pip")).not.toBeNull();
  close();
});

test("every shape in DEMOS_BOT_SHAPES renders a distinct Pol civic seal with zero cartoon face elements", () => {
  const marks = new Set<string>();
  for (const shape of DEMOS_BOT_SHAPES) {
    const box = document.createElement("div");
    const root = createRoot(box);
    act(() => root.render(<BotAvatar shape={shape} tone="teal" state="thinking" />));
    expect(box.querySelector(".dm-face-body, .dm-face-shape, .dm-face-eye, .dm-face-eyes, .dm-face-lid, .dm-face-smile"), shape).toBeNull();
    expect(box.querySelectorAll(".dm-seal-ground"), shape).toHaveLength(1);
    expect(box.querySelectorAll(".dm-seal-rim"), shape).toHaveLength(1);
    expect(box.querySelectorAll(".dm-seal-mark"), shape).toHaveLength(1);
    const ground = box.querySelector(".dm-seal-ground")?.getAttribute("d") ?? "";
    const rim = box.querySelector(".dm-seal-rim")?.getAttribute("d") ?? "";
    const markHtml = box.querySelector(".dm-seal-mark")?.innerHTML ?? "";
    expect(ground.length, shape).toBeGreaterThan(12);
    expect(rim.length, shape).toBeGreaterThan(12);
    expect(ground, shape).not.toContain("NaN");
    expect(rim, shape).not.toContain("NaN");
    expect(markHtml, shape).not.toContain("NaN");
    marks.add(markHtml);
    act(() => root.unmount());
  }
  expect(marks.size).toBe(DEMOS_BOT_SHAPES.length);
});
