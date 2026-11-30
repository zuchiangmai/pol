// @vitest-environment happy-dom

import { act, type ReactNode, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { Menu } from "../src/menu.tsx";
import { Sheet } from "../src/sheet.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 30)));

let focusedOnSelect: Element | null = null;

function Row(): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Menu
        defaultOpen
        modal={false}
        trigger={
          <button type="button" id="row">
            row
          </button>
        }
        items={[
          {
            label: "Decline",
            onSelect: () => {
              focusedOnSelect = document.activeElement;
              setOpen(true);
            },
          },
        ]}
      />
      <Sheet open={open} onOpenChange={setOpen} title="Decline" closeLabel="Close">
        <textarea aria-label="Why" />
      </Sheet>
    </>
  );
}

test("a menu's item acts with the focus back on the menu's button, so what it opens returns there even when the menu is gone at once", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(<Row />));
  await tick();
  const item = document.querySelector<HTMLElement>("[role=menuitem]");
  if (!item) throw new Error("no menu item");
  item.focus();
  act(() => {
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  });
  await tick();
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(focusedOnSelect).toBe(document.getElementById("row"));
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  const at = document.activeElement ?? document.body;
  act(() => {
    at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
  await tick();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(document.getElementById("row"));
});
