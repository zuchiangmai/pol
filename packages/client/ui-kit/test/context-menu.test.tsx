// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { ContextMenu, type ContextMenuEntry } from "../src/context-menu.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 0)));

const ITEMS = '[role="menuitem"], [role="menuitemradio"]';
const shown = (): string[] => [...document.querySelectorAll(ITEMS)].map((item) => item.textContent ?? "");

async function press(at: Element | null): Promise<void> {
  await act(async () => at?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 10, clientY: 10 })));
  await vi.waitFor(() => expect(document.querySelector('[role="menu"]')).not.toBeNull());
}

const touch = (type: string, at: Element | null, x = 10, y = 10): void => {
  at?.dispatchEvent(
    new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: "touch", pointerId: 3, clientX: x, clientY: y }),
  );
};

async function draw(inner: readonly ContextMenuEntry[], outer: readonly ContextMenuEntry[], innerOff = false): Promise<void> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root?.render(
      <ContextMenu entries={outer}>
        <section id="outer">
          <ContextMenu entries={inner} disabled={innerOff}>
            <div id="inner">card</div>
          </ContextMenu>
        </section>
      </ContextMenu>,
    ),
  );
}

test("an element's menu opens alone, its choice checked, and what is chosen runs once the menu has closed", async () => {
  const done: string[] = [];
  await draw(
    [
      {
        kind: "choice",
        label: "Size",
        value: "small",
        options: [
          { value: "small", label: "Small" },
          { value: "wide", label: "Wide" },
        ],
        onChange: (value) => void done.push(`size:${value}`),
      },
      { kind: "separator" },
      { kind: "action", label: "Remove", danger: true, onSelect: () => void done.push("remove") },
    ],
    [{ kind: "action", label: "Add Page", onSelect: () => void done.push("page") }],
  );
  await press(document.querySelector("#inner"));
  expect(shown()).toEqual(["✓Small", "Wide", "Remove"]);
  expect(document.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("Size");
  expect(document.querySelector(".ui-menu-separator")).not.toBeNull();
  expect(document.querySelector('[data-danger=""]')?.textContent).toBe("Remove");

  act(() => (document.querySelectorAll<HTMLElement>(ITEMS)[1] as HTMLElement).click());
  expect(done).toEqual([]);
  await tick();
  expect(done).toEqual(["size:wide"]);
  expect(shown()).toEqual([]);

  await press(document.querySelector("#outer"));
  expect(shown()).toEqual(["Add Page"]);
});

test("while an element's menu is turned off the press goes on to the menu of what is around it", async () => {
  await draw([{ kind: "action", label: "Remove", onSelect: () => {} }], [{ kind: "action", label: "Add Page", onSelect: () => {} }], true);
  await press(document.querySelector("#inner"));
  expect(shown()).toEqual(["Add Page"]);
});

test("a finger held still on an element opens its menu alone, and the tap it ends in opens nothing; one that moves opens none", async () => {
  const tapped: string[] = [];
  await draw([{ kind: "action", label: "Remove", onSelect: () => {} }], [{ kind: "action", label: "Add Page", onSelect: () => {} }]);
  const inner = document.querySelector("#inner");
  inner?.addEventListener("click", () => void tapped.push("inner"));
  await press(inner);
  await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await tick();
  expect(shown()).toEqual([]);

  vi.useFakeTimers();
  try {
    act(() => touch("pointerdown", inner));
    act(() => touch("pointermove", inner, 30, 10));
    act(() => vi.advanceTimersByTime(800));
    expect(shown()).toEqual([]);

    act(() => touch("pointerdown", inner));
    act(() => vi.advanceTimersByTime(699));
    expect(shown()).toEqual([]);
    act(() => vi.advanceTimersByTime(1));
    expect(shown()).toEqual(["Remove"]);
    act(() => touch("pointerup", inner));
    act(() => (inner as HTMLElement).click());
    expect(tapped).toEqual([]);
    act(() => (inner as HTMLElement).click());
    expect(tapped).toEqual(["inner"]);
  } finally {
    vi.useRealTimers();
  }
});
