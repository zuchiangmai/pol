// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, createRef } from "react";
import { createRoot } from "react-dom/client";
import { expect, test } from "vitest";
import { Button, ButtonLink } from "../src/button.tsx";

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

test("a ButtonLink is a link that looks like a button: an anchor going where it says, with the variant and the ref", () => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const ref = createRef<HTMLAnchorElement>();
  act(() =>
    root.render(
      <ButtonLink ref={ref} href="/poap/studio" variant="primary" className="extra">
        Studio
      </ButtonLink>,
    ),
  );
  const link = box.querySelector("a");
  expect(link?.getAttribute("href")).toBe("/poap/studio");
  expect(link?.className).toBe("ui-button extra");
  expect(link?.dataset.variant).toBe("primary");
  expect(ref.current).toBe(link);
  act(() => root.render(<ButtonLink href="/x">X</ButtonLink>));
  expect(box.querySelector("a")?.dataset.variant).toBe("secondary");
  expect(box.querySelector("button")).toBeNull();
  act(() => root.unmount());
  box.remove();
});

test("a link drawn as a button carries no underline", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/button.css"), "utf8");
  expect(css).toMatch(/a\.ui-button\s*\{[^}]*text-decoration:\s*none/);
});
