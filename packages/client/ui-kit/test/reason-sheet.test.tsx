// @vitest-environment happy-dom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import { ReasonSheet } from "../src/reason-sheet.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const tick = (): Promise<void> => act(() => new Promise<void>((done) => setTimeout(done, 20)));

function sheet(): HTMLElement {
  const at = document.querySelector<HTMLElement>(".ui-sheet");
  if (!at) throw new Error("no sheet");
  return at;
}

function submit(): HTMLButtonElement {
  const at = [...sheet().querySelectorAll("button")].find((b) => b.textContent === "Decline");
  if (!(at instanceof HTMLButtonElement)) throw new Error("no submit");
  return at;
}

async function type(value: string): Promise<void> {
  const box = sheet().querySelector("textarea");
  if (!box) throw new Error("no textarea");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(box, value);
    box.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function draw(onSubmit: (reason: string) => Promise<string>): Promise<{ closed: number[] }> {
  const closed: number[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <ReasonSheet
        title="Decline this event"
        label="Why"
        placeholder="Say why briefly"
        submitLabel="Decline"
        closeLabel="Close"
        maxLength={12}
        tone="warm"
        onClose={() => closed.push(1)}
        onSubmit={onSubmit}
      />,
    ),
  );
  await tick();
  return { closed };
}

test("a reason sheet asks for a reason before it sends, and closes once the reason is taken", async () => {
  const sent: string[] = [];
  const { closed } = await draw(async (reason) => {
    sent.push(reason);
    return "";
  });
  expect(sheet().classList.contains("ui-tone-warm")).toBe(true);
  expect(sheet().querySelector(".ui-sheet-title")?.textContent).toBe("Decline this event");
  const box = sheet().querySelector("textarea");
  expect(box?.getAttribute("maxlength")).toBe("12");
  expect(box?.required).toBe(true);
  expect(box?.labels?.[0]?.textContent).toBe("Why");
  expect(submit().disabled).toBe(true);
  await type("   ");
  expect(submit().disabled).toBe(true);
  await type("clash");
  expect(submit().disabled).toBe(false);
  await act(async () => submit().click());
  expect(sent).toEqual(["clash"]);
  expect(closed).toEqual([1]);
});

test("a refused reason stays open with what was said, and can be sent again", async () => {
  const answers = ["Not allowed", ""];
  const { closed } = await draw(async () => answers.shift() ?? "");
  await type("clash");
  await act(async () => submit().click());
  expect(closed).toEqual([]);
  expect(sheet().textContent).toContain("Not allowed");
  expect(sheet().querySelector("textarea")?.value).toBe("clash");
  expect(submit().disabled).toBe(false);
  await act(async () => submit().click());
  expect(closed).toEqual([1]);
});
