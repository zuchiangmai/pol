// @vitest-environment happy-dom
import { act, type ComponentProps, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { GeneratedPeoplePicker } from "../src/generated-people.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const box = document.body.appendChild(document.createElement("div"));
const root = createRoot(box);
const roster = [
  { value: "did:zu:unlisted", label: "…listed" },
  { value: "did:zu:account", label: "did:zu:account", detail: "@orchid" },
  { value: "did:zu:cohost", label: "Lin", detail: "@lin" },
  { value: "did:zu:invite", label: "Lin", detail: "@lin.l" },
  { value: "did:zu:crew", label: "Maple", detail: "@staff", disabled: true },
];
type Props = ComponentProps<typeof GeneratedPeoplePicker>;
const changed = vi.fn();
function Picker(props: Partial<Props>) {
  const [value, set] = useState<readonly string[]>(props.value ?? []);
  return (
    <GeneratedPeoplePicker
      label="Guests"
      options={roster}
      {...props}
      value={value}
      onChange={(ids) => {
        set(ids);
        changed(ids);
      }}
    />
  );
}
const render = (props: Partial<Props> = {}) => act(async () => root.render(<Picker {...props} />));
afterEach(async () => {
  await act(async () => root.render(null));
  changed.mockReset();
});
function get(selector: string) {
  const node = box.querySelector<HTMLElement>(selector);
  if (!node) throw new Error(selector);
  return node;
}
const type = (text: string) =>
  act(async () => {
    const input = get("input");
    input.focus();
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = (key: string, isComposing = false) =>
  act(async () => {
    get("input").dispatchEvent(new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }));
  });
const click = (selector: string) => act(async () => get(selector).click());

test("the list and chips prefer a public handle and never render internal names, including a pasted ID", async () => {
  await render({ value: ["did:zu:unlisted", "did:zu:external"] });
  await type("");
  expect(box.innerHTML).not.toMatch(/did:zu:|…listed/);
  expect(get('[role="option"]').textContent).toBe("@orchid");
  await click('[role="option"]');
  expect(changed).toHaveBeenLastCalledWith(["did:zu:unlisted", "did:zu:external", "did:zu:account"]);
  expect(get('[aria-label="Remove @orchid"]').textContent).toBe("@orchid");
  await type("did:zu:another");
  await press("Enter");
  expect(box.innerHTML).not.toContain("did:zu:");
  expect(changed).toHaveBeenLastCalledWith(["did:zu:unlisted", "did:zu:external", "did:zu:account", "did:zu:another"]);
});

test("a partial name or a shared nickname needs an explicit pick, which keeps the real account", async () => {
  await render();
  await type("orch");
  await press("Enter");
  expect(changed).not.toHaveBeenCalled();
  await type("Lin");
  await press("Enter");
  expect(changed).not.toHaveBeenCalled();
  await press("ArrowUp");
  await press("Enter");
  expect(changed).toHaveBeenCalledWith(["did:zu:invite"]);
  expect(get(".ui-gen-chips").textContent).toContain("@lin.l");
  await type("@LIN.L");
  await press("Enter");
  expect(get('[role="alert"]').textContent).toBe("Already selected.");
  expect(changed).toHaveBeenCalledTimes(1);
});

test("prefilled handles resolve to one person, disabled aliases cannot bypass the list, and IME never confirms", async () => {
  await render({ value: ["@LIN"] });
  expect(get(".ui-gen-chips").textContent).toContain("Lin");
  await type("@lin");
  expect(box.querySelectorAll('[role="option"]')).toHaveLength(1);
  await press("Enter");
  await type("@STAFF");
  await press("Enter");
  expect(changed).not.toHaveBeenCalled();
  await type("@orchid");
  await press("Enter", true);
  expect(changed).not.toHaveBeenCalled();
  await press("Enter");
  expect(changed).toHaveBeenCalledWith(["@LIN", "did:zu:account"]);
});

test("no matches, escape and a second keyboard search work without leaving the field", async () => {
  await render({ allowManual: false });
  await type("unlisted");
  expect(get('[role="status"]').textContent).toBe("No matches.");
  await press("Escape");
  expect(box.querySelector('[role="status"]')).toBeNull();
  await press("ArrowUp");
  expect(get('[aria-selected="true"]').textContent).toContain("@lin.l");
  await press("Enter");
  expect(changed).toHaveBeenCalledWith(["did:zu:invite"]);
  await press("Backspace");
  expect(changed).toHaveBeenLastCalledWith([]);
});

test("a known exact username is ranked first even in a long list, and removing at the limit restores search focus", async () => {
  const options = Array.from({ length: 35 }, (_, i) => ({ value: `did:zu:extra${i}`, label: `Other${i}`, detail: `@orchid${i}` }));
  await render({ options: [...options, ...roster], max: 2, value: ["did:zu:cohost"] });
  await type("orchid");
  expect(get('[role="option"]').textContent).toBe("@orchid");
  await press("Enter");
  expect(changed).toHaveBeenCalledWith(["did:zu:cohost", "did:zu:account"]);
  expect(get('[role="status"]').textContent).toBe("Selection limit reached.");
  await click('[aria-label="Remove @orchid"]');
  expect(document.activeElement).toBe(get("input"));
});

test("a refreshed directory doesn't turn the active row into a different person", async () => {
  await render();
  await type("li");
  await press("ArrowDown");
  await render({ options: roster.filter((p) => p.detail !== "@lin") });
  await press("Enter");
  expect(changed).not.toHaveBeenCalled();
  await click('[role="option"]');
  expect(changed).toHaveBeenCalledWith(["did:zu:invite"]);
});
