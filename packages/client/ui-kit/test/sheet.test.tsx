// @vitest-environment happy-dom

import { act, type ReactNode, useEffect, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { Sheet } from "../src/sheet.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 20)));

function Opener({ mounted }: { readonly mounted: boolean }): ReactNode {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id="opener" onClick={() => setOpen(true)}>
        open
      </button>
      {mounted || open ? (
        <Sheet open={open} onOpenChange={setOpen} title="Pick" closeLabel="Close">
          <button type="button" id="inside">
            inside
          </button>
        </Sheet>
      ) : null}
    </>
  );
}

async function openFrom(mounted: boolean): Promise<HTMLButtonElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(<Opener mounted={mounted} />));
  const opener = document.getElementById("opener");
  if (!(opener instanceof HTMLButtonElement)) throw new Error("no opener");
  opener.focus();
  act(() => opener.click());
  await tick();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  expect(document.activeElement).not.toBe(opener);
  return opener;
}

const pressEscape = (): void => {
  const at = document.activeElement ?? document.body;
  act(() => {
    at.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  });
};

test.each([true, false])(
  "Escape closes a sheet opened from a button and gives the focus back to it (stays mounted: %s)",
  async (mounted) => {
    const opener = await openFrom(mounted);
    pressEscape();
    await tick();
    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(document.activeElement).toBe(opener);
  },
);

test("the close button gives the focus back to the button that opened the sheet", async () => {
  const opener = await openFrom(true);
  const close = document.querySelector<HTMLButtonElement>(".ui-sheet-close");
  if (!close) throw new Error("no close button");
  act(() => close.click());
  await tick();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

function FromMenu(): ReactNode {
  const [menu, setMenu] = useState(true);
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" id="trigger" aria-haspopup="menu">
        row
      </button>
      {menu ? (
        <div role="menu" aria-labelledby="trigger">
          <button
            type="button"
            role="menuitem"
            id="item"
            onClick={() => {
              setMenu(false);
              setOpen(true);
            }}
          >
            decline
          </button>
        </div>
      ) : null}
      <Sheet open={open} onOpenChange={setOpen} title="Decline" closeLabel="Close">
        <textarea aria-label="Why" />
      </Sheet>
    </>
  );
}

test("a sheet opened from a menu's item gives the focus back to the menu's button, the item being gone", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(<FromMenu />));
  const item = document.getElementById("item");
  if (!(item instanceof HTMLButtonElement)) throw new Error("no item");
  item.focus();
  act(() => item.click());
  await tick();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  pressEscape();
  await tick();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(document.getElementById("trigger"));
});

function OwnReturn(): ReactNode {
  const [open, setOpen] = useState(false);
  const [was, setWas] = useState(false);
  useEffect(() => {
    if (was && !open) document.getElementById("own")?.focus();
    setWas(open);
  }, [open, was]);
  return (
    <>
      <div id="page" tabIndex={-1}>
        <button type="button" id="own" onClick={() => setOpen(true)}>
          open
        </button>
      </div>
      <Sheet open={open} onOpenChange={setOpen} title="Own" closeLabel="Close">
        <textarea aria-label="Why" />
      </Sheet>
    </>
  );
}

test("a sheet leaves the focus where its caller has already put it on close", async () => {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() => root?.render(<OwnReturn />));
  const page = document.getElementById("page");
  const own = document.getElementById("own");
  if (!(page instanceof HTMLElement) || !(own instanceof HTMLButtonElement)) throw new Error("no page");
  page.focus();
  act(() => own.click());
  await tick();
  expect(document.querySelector("[role=dialog]")).not.toBeNull();
  pressEscape();
  await tick();
  expect(document.querySelector("[role=dialog]")).toBeNull();
  expect(document.activeElement).toBe(own);
});
