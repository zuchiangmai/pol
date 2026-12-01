// @vitest-environment happy-dom

import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { Button } from "../src/button.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

test("a Button hands its ref to the button it draws, so a caller can return focus to it", () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const ref = createRef<HTMLButtonElement>();
  act(() => root.render(<Button ref={ref}>Go</Button>));
  expect(ref.current).toBe(box.querySelector("button.ui-button"));
  act(() => root.unmount());
  box.remove();
});
