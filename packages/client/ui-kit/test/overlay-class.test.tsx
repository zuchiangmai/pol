// @vitest-environment happy-dom

import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { AlertDialog } from "../src/alert-dialog.tsx";
import { Menu } from "../src/menu.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 30)));

function mount(node: ReactNode): void {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(node));
}

test("a menu carries an app's class beside its own", async () => {
  mount(
    <Menu
      defaultOpen
      modal={false}
      className="app-theme"
      trigger={<button type="button">row</button>}
      items={[{ label: "One", onSelect: () => {} }]}
    />,
  );
  await tick();
  expect(document.querySelector(".ui-menu")?.classList.contains("app-theme")).toBe(true);
});

test("an alert dialog carries an app's class beside its own", async () => {
  mount(
    <AlertDialog
      open
      onOpenChange={() => {}}
      title="Close?"
      actionLabel="Close"
      cancelLabel="Keep"
      onAction={() => {}}
      className="app-theme"
    />,
  );
  await tick();
  expect(document.querySelector(".ui-alert")?.classList.contains("app-theme")).toBe(true);
});

test("without a class they keep only their own", async () => {
  mount(<AlertDialog open onOpenChange={() => {}} title="Close?" actionLabel="Close" cancelLabel="Keep" onAction={() => {}} />);
  await tick();
  expect(document.querySelector(".ui-alert")?.className).toBe("ui-alert");
});
