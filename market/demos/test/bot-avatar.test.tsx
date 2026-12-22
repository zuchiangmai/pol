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
    act(() => root.render(<BotAvatar bot={{ id: "pol", icon: "" }} state={taskFaceState(status)} />));
    return face();
  };
  const face = () => box.querySelector<HTMLElement>(".dm-bot-glyph")?.dataset.state;
  return { show, face, close: () => act(() => root.unmount()) };
}

test("a Bot celebrates a finished task once, then rests", () => {
  const { show, face, close } = mounted();
  expect(show("queued")).toBe("thinking");
  expect(show("running")).toBe("working");
  expect(show("done")).toBe("done");
  act(() => void vi.advanceTimersByTime(1500));
  expect(face()).toBe("idle");
  close();
});

test("a Bot does not celebrate old, failed or stopped work", () => {
  const { show, close } = mounted();
  expect(show("done")).toBe("idle");
  expect(show("running")).toBe("working");
  expect(show("failed")).toBe("blocked");
  expect(show("running")).toBe("working");
  expect(show("stopped")).toBe("idle");
  expect(show("waiting_approval")).toBe("waiting");
  close();
});

test("every character is one soft shape with two eyes, and shapes can melt into each other", () => {
  const outlines = new Set<string>();
  for (const shape of DEMOS_BOT_SHAPES) {
    const box = document.createElement("div");
    const root = createRoot(box);
    act(() => root.render(<BotAvatar shape={shape} tone="teal" state="thinking" />));
    expect(box.querySelectorAll(".dm-face-body"), shape).toHaveLength(1);
    expect(box.querySelectorAll(".dm-face-eye"), shape).toHaveLength(2);
    const path = box.querySelector(".dm-face-shape")?.getAttribute("d") ?? "";
    expect(path.match(/Q/g), shape).toHaveLength(48);
    expect(path, shape).not.toContain("NaN");
    outlines.add(path);
    act(() => root.unmount());
  }
  expect(outlines.size).toBe(DEMOS_BOT_SHAPES.length);
});
