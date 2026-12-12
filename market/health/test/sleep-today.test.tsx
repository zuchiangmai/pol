// @vitest-environment happy-dom

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { localToday, useToday } from "../src/client/board/sleep-today.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const seen: string[] = [];
function Probe() {
  seen.push(localToday(useToday()));
  return null;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

test("moves to the new day after midnight, and stays put within a day", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.parse("2026-03-01T23:58:00Z"));
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    createRoot(host).render(<Probe />);
  });
  const renders = seen.length;
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  expect(seen.length).toBe(renders);
  await act(async () => {
    vi.advanceTimersByTime(2 * 60_000);
  });
  expect(seen.at(0)).toBe("2026-03-01");
  expect(seen.at(-1)).toBe("2026-03-02");
});
