// @vitest-environment happy-dom
import { act, type ReactNode, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  GeneratedDateRange,
  type GeneratedFile,
  GeneratedFilePicker,
  GeneratedPeoplePicker,
  GeneratedPlacePicker,
  GeneratedQuestionnaire,
  GeneratedQuestions,
} from "../src/generative.tsx";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const box = document.body.appendChild(document.createElement("div"));
const root = createRoot(box);
const render = async (view: ReactNode) => act(async () => root.render(view));
afterEach(async () => {
  await render(null);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function get<E extends HTMLElement = HTMLElement>(selector: string): E {
  const element = box.querySelector<E>(selector);
  if (!element) throw new Error(selector);
  return element;
}
const click = (selector: string) => act(async () => get(selector).click());
const press = (selector: string, key: string) =>
  act(async () => {
    get(selector).dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
const enter = (selector: string, value: string) =>
  act(async () => {
    const el = get<HTMLInputElement>(selector);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });

function Guests({ changed }: { changed: (value: string[]) => void }) {
  const [value, set] = useState<string[]>([]);
  return (
    <GeneratedPeoplePicker
      label="Guests"
      max={2}
      options={[
        { value: "a", label: "Ann", disabled: true },
        { value: "b", label: "Ben", detail: "@ben" },
      ]}
      value={value}
      onChange={(ids) => {
        set(ids);
        changed(ids);
      }}
    />
  );
}

test("search, pick by keyboard, add a handle and remove a selected guest", async () => {
  const changed = vi.fn();
  await render(<Guests changed={changed} />);
  await enter("input", "Ann");
  await press("input", "Enter");
  expect(changed).not.toHaveBeenCalled();
  await enter("input", "be");
  await press("input", "ArrowDown");
  await press("input", "Enter");
  expect(changed).toHaveBeenLastCalledWith(["b"]);
  await enter("input", "@kai");
  await press("input", "Enter");
  expect(changed).toHaveBeenLastCalledWith(["b", "@kai"]);
  await click('button[aria-label="Remove @kai"]');
  await enter("input", "did:zu:test");
  await press("input", "Enter");
  expect(changed).toHaveBeenLastCalledWith(["b", "did:zu:test"]);
});

test("one selection replaces an existing value, and max-1 rejects a disabled handle", async () => {
  const changed = vi.fn();
  await render(
    <GeneratedPeoplePicker
      label="Contact"
      max={1}
      options={[{ value: "@locked", label: "Hidden", disabled: true }]}
      value={["@initial"]}
      onChange={changed}
    />,
  );
  await enter("input", "@locked");
  await press("input", "Enter");
  expect(changed).not.toHaveBeenCalled();
  await enter("input", "@other");
  await press("input", "Enter");
  expect(changed).toHaveBeenCalledWith(["@other"]);
});

function Range() {
  const [value, set] = useState<{ start?: number | undefined; end?: number | undefined }>({
    start: new Date(2027, 0, 1, 12).getTime(),
    end: new Date(2027, 0, 1, 13).getTime(),
  });
  return <GeneratedDateRange label="When" required endRequired value={value} onChange={set} />;
}

test("date range reads epoch times locally and exposes invalid order without submitting", async () => {
  await render(<Range />);
  expect(get<HTMLInputElement>("input").value).toBe("2027-01-01T12:00");
  await enter("input", "2027-01-01T14:00");
  expect(get("[role=alert]").textContent).toContain("after");
  await enter("input", "2027-01-01T10:00");
  expect(box.querySelector("[role=alert]")).toBeNull();
});

test("a venue picker uses local names, excludes busy slots and binds a real venue id", async () => {
  const changed = vi.fn();
  await render(
    <GeneratedPlacePicker
      label="Place"
      value="Room"
      onChange={changed}
      options={[
        { id: "a", name: "Room", detail: "Ground floor", capacity: 8, state: "busy" },
        { id: "b", name: "Studio", detail: "Upstairs", capacity: 12, state: "available" },
      ]}
    />,
  );
  expect(box.textContent).toContain("Ground floor");
  expect(box.querySelector("svg.ui-gen-world,input,iframe")).toBeNull();
  await click("button[aria-expanded]");
  expect(get<HTMLButtonElement>("[role=option]").disabled).toBe(true);
  await enter("input", "Upstairs");
  await press("input", "ArrowDown");
  await press("input", "Enter");
  expect(changed).toHaveBeenCalledWith("Studio", "b");
  expect(document.activeElement).toBe(get("button[aria-expanded]"));
});

test("the questionnaire reuses the host schema without nesting forms or copying stale answers", async () => {
  const changed = vi.fn();
  await render(
    <form>
      <GeneratedQuestionnaire
        label="Details"
        fields={[
          { id: "role", kind: "text", label: "Role", required: true },
          { id: "score", kind: "rating", label: "Rating" },
          { id: "profile", kind: "url", label: "Profile" },
        ]}
        value={{ stale: "old", profile: "broken" }}
        onChange={changed}
      />
    </form>,
  );
  expect(box.querySelectorAll("form").length).toBe(1);
  expect(get(".ui-field-error").textContent).toContain("link");
  await enter("input[data-field=role]", "Host");
  expect(changed).toHaveBeenCalledWith({ role: "Host", profile: "broken" });
  await click("[data-score='5']");
  expect(changed).toHaveBeenLastCalledWith({ score: 5, profile: "broken" });
});

const image = new Uint8Array([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 4, 0, 0, 0, 181, 28, 12, 2, 0, 0, 0, 11, 73, 68,
  65, 84, 120, 218, 99, 100, 248, 15, 0, 1, 5, 1, 1, 39, 24, 227, 102, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
]);
const choose = (file: File) =>
  act(async () => {
    const input = get<HTMLInputElement>("input[type=file]");
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
function Picker({ changed }: { changed: (value: GeneratedFile | undefined) => void }) {
  const [value, set] = useState<GeneratedFile>();
  return (
    <GeneratedFilePicker
      label="Image"
      maxBytes={100}
      value={value}
      onChange={(v) => {
        set(v);
        changed(v);
      }}
    />
  );
}

test("file bytes remain local and removal clears selection after validation failures", async () => {
  const changed = vi.fn();
  const close = vi.fn();
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ close })),
  );
  await render(<Picker changed={changed} />);
  await choose(new File(["<svg/>"], "fake.png", { type: "image/png" }));
  expect(get("[role=alert]").textContent).toContain("PNG");
  await choose(new File([new Uint8Array(101)], "large.png", { type: "image/png" }));
  expect(get("[role=alert]").textContent).toContain("large");
  expect(changed).not.toHaveBeenCalled();
  await choose(new File([image], "demo.png", { type: "image/png" }));
  expect(changed).toHaveBeenLastCalledWith({ name: "demo.png", type: "image/png", bytes: image });
  expect(close).toHaveBeenCalledOnce();
  expect(box.innerHTML).not.toContain("137,80,78");
  await click('button[aria-label="Remove"]');
  expect(changed).toHaveBeenLastCalledWith(undefined);
});

test("a typed handle is not replaced by a similar search result", async () => {
  const changed = vi.fn();
  await render(<GeneratedPeoplePicker label="Guests" options={[{ label: "Kim", value: "@kimmy" }]} value={[]} onChange={changed} />);
  await enter("input", "@kim");
  await press("input", "Enter");
  expect(changed).toHaveBeenCalledWith(["@kim"]);
});

test("a late file read cannot replace the selected image after cancel or replacement", async () => {
  const changed = vi.fn();
  const busy = vi.fn();
  const first = new File([image], "old.png", { type: "image/png" });
  let finish: (() => void) | undefined;
  const deferred = new Promise<ArrayBuffer>((resolve) => {
    finish = () => resolve(image.slice().buffer);
  });
  vi.spyOn(first, "arrayBuffer").mockReturnValue(deferred);
  vi.stubGlobal(
    "createImageBitmap",
    vi.fn(async () => ({ close: vi.fn() })),
  );
  await render(<GeneratedFilePicker label="Image" maxBytes={100} onChange={changed} onBusyChange={busy} />);
  await choose(first);
  expect(busy).toHaveBeenLastCalledWith(true);
  await click('button[aria-label="Cancel"]');
  expect(busy).toHaveBeenLastCalledWith(false);
  await choose(new File([image], "new.png", { type: "image/png" }));
  await act(async () => {
    finish?.();
    await deferred;
  });
  expect(changed).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledWith(expect.objectContaining({ name: "new.png" }));
});

test("an unsaved address is discarded on Escape and a custom venue needs a deliberate choice", async () => {
  const changed = vi.fn(),
    submit = vi.fn();
  await render(
    <form onSubmit={submit}>
      <GeneratedPlacePicker label="Venue" value="Room" onChange={changed} />
    </form>,
  );
  await click("button[aria-expanded]");
  await enter("input", "Terrace");
  await press("input", "Escape");
  expect(changed).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(get("button[aria-expanded]"));
  await click("button[aria-expanded]");
  await enter("input", "Upstairs");
  await click("[data-place-use]");
  expect(changed).toHaveBeenCalledWith("Upstairs");
  expect(submit).not.toHaveBeenCalled();
});

test("room searches stay local, an explicit address result is discarded if the question has changed", async () => {
  type Addresses = readonly { label: string; place: string }[];
  let finish: ((v: Addresses) => void) | undefined;
  const online = vi.fn(
    () =>
      new Promise<Addresses>((resolve) => {
        finish = resolve;
      }),
  );
  const change = vi.fn();
  await render(
    <GeneratedPlacePicker
      label="Location"
      value="Hall"
      onChange={change}
      options={[{ id: "h", name: "Hall", state: "mine" }]}
      search={online}
    />,
  );
  await click(".ui-venue-trigger");
  await enter("input", "Hall");
  await press("input", "Enter");
  expect(online).not.toHaveBeenCalled();
  expect(change).not.toHaveBeenCalled();
  expect(box.querySelector("[data-place-use]")).toBeNull();
  await enter("input", "Garden");
  await click("[data-place-search]");
  expect(online).toHaveBeenCalledWith("Garden");
  await enter("input", "Street");
  await act(async () => finish?.([{ label: "Stale address", place: "Garden" }]));
  expect(box.textContent).not.toContain("Stale address");
  await act(async () => {
    get<HTMLInputElement>("input").blur();
  });
  expect(box.querySelector(".ui-venue-panel")).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

test("grouped questions allow corrections and submit only once after review, with retry on failure", async () => {
  const submit = vi.fn(async (_: readonly string[]) => false);
  const steps = [
    { prompt: "When?", options: ["Sat", "Sun"] },
    { prompt: "Where?", options: ["Hall", "Park"] },
  ];
  await render(<GeneratedQuestions steps={steps} submit={submit} t={(s) => s} />);
  await click("[aria-pressed]:first-child");
  expect(box.textContent).toContain("Where?");
  await enter(".ui-questions input", "Window seat");
  await click(".ui-gen-actions button:first-child");
  expect(get("[aria-pressed=true]").textContent).toContain("Sat");
  await click("[aria-pressed]:nth-child(2)");
  expect(get<HTMLInputElement>("input").value).toBe("Window seat");
  expect(submit).not.toHaveBeenCalled();
  await click("[data-generated-primary]");
  expect(submit).toHaveBeenCalledWith(["Sun", "Window seat"]);
  expect(box.textContent).toContain("Try Again");
  submit.mockResolvedValue(true);
  await act(async () => {
    const b = get("[data-generated-primary]");
    b.click();
    b.click();
  });
  expect(submit).toHaveBeenCalledTimes(2);
  expect(get<HTMLButtonElement>("[data-generated-primary]").disabled).toBe(true);
});

test("a question draft resumes on the last edited step without submitting", async () => {
  const steps = [
    { prompt: "Day?", options: ["Sat", "Sun"] },
    { prompt: "Place?", options: ["Hall", "Park"] },
  ];
  const submit = vi.fn(async () => true);
  const props = { steps, submit, t: (s: string) => s };
  const save = vi.fn();
  await render(<GeneratedQuestions {...props} onDraft={save} />);
  await click("[aria-pressed]:first-child");
  await enter(".ui-questions input", "Corner");
  await render(null);
  await render(<GeneratedQuestions {...props} initial={save.mock.calls.at(-1)?.[0]} />);
  expect(box.textContent).toContain("Place?");
  expect(get<HTMLInputElement>("input").value).toBe("Corner");
  await click(".ui-gen-actions button:first-child");
  expect(get("[aria-pressed=true]").textContent).toContain("Sat");
  expect(submit).not.toHaveBeenCalled();
});
