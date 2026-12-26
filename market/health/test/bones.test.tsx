// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { Bar, Placeholder } from "../src/client/bones.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => vi.useRealTimers());

test("several placeholders on one page speak once and explain a long wait once", async () => {
  await applyLanguages(["en"]);
  vi.useFakeTimers();
  const box = document.createElement("div");
  const root = createRoot(box);
  await act(async () =>
    root.render(
      <>
        <Placeholder>
          <Bar />
        </Placeholder>
        <Placeholder>
          <Bar />
        </Placeholder>
      </>,
    ),
  );
  expect(box.querySelectorAll('[role="status"]')).toHaveLength(1);
  expect(box.textContent).not.toContain("longer than usual");
  await act(async () => vi.advanceTimersByTime(8_000));
  expect(box.textContent?.split("longer than usual")).toHaveLength(2);
  await act(async () => root.unmount());
});
