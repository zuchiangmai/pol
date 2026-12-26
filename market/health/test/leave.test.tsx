// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { useLeave } from "../src/client/devices/visit/leave.tsx";

function Page({ running }: { running: boolean }) {
  const leave = useLeave(running, () => {});
  return (
    <>
      <button type="button" onClick={leave.back}>
        back
      </button>
      {leave.dialog}
    </>
  );
}

test("a question left open when the test ends doesn't come back by itself with the next test", () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const box = document.body.appendChild(document.createElement("div"));
  const root = createRoot(box);
  const asks = () => document.querySelectorAll('[role="alertdialog"]').length;
  act(() => root.render(<Page running />));
  act(() => box.querySelector("button")?.click());
  expect(asks()).toBe(1);
  act(() => root.render(<Page running={false} />));
  act(() => root.render(<Page running />));
  expect(asks()).toBe(0);
  act(() => root.unmount());
});
