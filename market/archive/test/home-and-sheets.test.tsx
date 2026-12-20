// @vitest-environment happy-dom

import { ARCHIVE_TEXT_LIMIT } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { nameOf } from "../src/client/home.tsx";
import { type SheetAsk, Sheets } from "../src/client/sheets.tsx";
import type { Block } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";
import { click, faceOf, page, type, unmount } from "./screens/draw.tsx";

vi.hoisted(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const roots: Root[] = [];
afterEach(async () => {
  await unmount();
  for (const r of roots.splice(0)) act(() => r.unmount());
  document.body.replaceChildren();
});

function textBlock(body: string): Block {
  const sample = [...archiveOf({ steward: true }).blocks.values()].find((b) => b.kind === "text");
  if (!sample) throw new Error("missing text fixture block");
  return { ...sample, title: "", body };
}

test("nameOf truncates long text bodies safely by code points with ellipsis without splitting surrogate pairs", () => {
  const t = appWords("archive");
  const emojiBody = `${"a".repeat(63)}😀trailing`;
  const title = nameOf(textBlock(emojiBody), null, t);
  expect(title.endsWith("…")).toBe(true);
  expect(Array.from(title).length).toBe(65);
  expect(title).toBe(`${"a".repeat(63)}😀…`);
  expect(/[\uD800-\uDFFF]/.test(title.replace(/😀/g, ""))).toBe(false);

  const wordsBody = "Local first community memory keeps notes recordings and shared research slides together across every session";
  const wordTitle = nameOf(textBlock(wordsBody), null, t);
  expect(wordTitle.endsWith("…")).toBe(true);
  expect(wordsBody.startsWith(wordTitle.slice(0, -1))).toBe(true);
  expect(wordTitle).toBe("Local first community memory keeps notes recordings and shared…");

  const shortBody = "Short note";
  expect(nameOf(textBlock(shortBody), null, t)).toBe("Short note");
});

async function show(open: SheetAsk, changes: Partial<ComponentProps<typeof Sheets>["face"]>) {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const close = vi.fn();
  const go = vi.fn();
  await act(async () =>
    root.render(
      <Sheets
        open={open}
        w={archiveOf({ steward: true })}
        names={{ of: data.nameOf }}
        face={{ ...faceOf({}), ...changes }}
        close={close}
        go={go}
        toast={vi.fn()}
        useFile={() => undefined}
        t={appWords("archive")}
      />,
    ),
  );
  return { close, go };
}

function get<T extends HTMLElement>(selector: string) {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(selector);
  return el;
}

function enter(input: HTMLElement, isComposing = false) {
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, isComposing }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

test("New Collection submits with Enter after composition and allows retry after error", async () => {
  const first = deferred<string>();
  const retry = deferred<string>();
  const newChannel = vi.fn<() => Promise<string>>().mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const { close, go } = await show({ kind: "channel", owner: data.ME }, { newChannel });
  const input = get<HTMLInputElement>(".ar-sheet-in");
  const createBtn = get<HTMLButtonElement>(".ar-sheet button[data-yes]");
  await act(async () => enter(input));
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(input);
  await act(async () => type(input, "Field Notes"));
  await act(async () => enter(input, true));
  expect(newChannel).not.toHaveBeenCalled();
  await act(async () => enter(input));
  expect(newChannel).toHaveBeenCalledTimes(1);
  expect(createBtn.disabled).toBe(true);

  await act(async () => {
    first.reject(new Error("offline"));
    await Promise.resolve();
  });
  expect(createBtn.disabled).toBe(false);
  expect(close).not.toHaveBeenCalled();

  await act(async () => {
    createBtn.click();
    createBtn.click();
  });
  expect(newChannel).toHaveBeenCalledTimes(2);
  expect(createBtn.disabled).toBe(true);

  await act(async () => {
    retry.resolve("c".repeat(64));
    await Promise.resolve();
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledTimes(1);
});

test("Create and Add resumes the failed links in the same collection without repeating earlier writes", async () => {
  const newChannel = vi.fn(async () => data.TOPIC);
  const connect = vi
    .fn<() => Promise<void>>()
    .mockResolvedValue(undefined)
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("offline"));
  await show({ kind: "addTo", ids: [data.TEXT, data.LINK] }, { newChannel, connect });
  const input = get<HTMLInputElement>(".ar-to-new input");
  const create = get<HTMLButtonElement>(".ar-to-new button");
  await act(async () => type(input, "Notes"));
  await act(async () => {
    create.click();
    create.click();
  });
  expect(newChannel).toHaveBeenCalledTimes(1);
  expect(get("[role=alert]").textContent).toBe("offline");
  expect(input.value).toBe("Notes");
  await act(async () => enter(input));
  expect(newChannel).toHaveBeenCalledTimes(1);
  expect(connect.mock.calls).toEqual([
    [data.TOPIC, data.TEXT, true],
    [data.TOPIC, data.LINK, true],
    [data.TOPIC, data.LINK, true],
  ]);
  expect(input.value).toBe("");
  expect(document.querySelector("[role=alert]")).toBeNull();
});

test.each(["drop", "dropChan"] as const)("%s focuses Cancel first and accepts one destructive request at a time", async (kind) => {
  const request = deferred<void>();
  const remove = vi.fn(() => request.promise);
  const { close } = await show(kind === "drop" ? { kind, id: data.TEXT } : { kind, chan: data.TOPIC }, {
    mark: remove,
    dropChannel: remove,
  });
  const yes = get<HTMLButtonElement>("[data-yes]");
  const cancel = get<HTMLButtonElement>(".ui-sheet-actions button:last-child");
  expect(document.activeElement).toBe(cancel);
  await act(async () => {
    yes.click();
    yes.click();
  });
  expect(remove).toHaveBeenCalledTimes(1);
  expect(yes.disabled).toBe(true);
  expect(cancel.disabled).toBe(true);
  await act(async () => request.reject(new Error("offline")));
  expect(get("[role=alert]").textContent).toBe("offline");
  expect(yes.disabled).toBe(false);
  expect(close).not.toHaveBeenCalled();
});

test("batch add guards double submit, preserves failed items on dismiss and retries only unsaved work", async () => {
  const request = deferred<string>();
  const add = vi
    .fn<() => Promise<string>>()
    .mockImplementationOnce(() => request.promise)
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue("ok");
  await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"), [], { add });
  await act(async () => type(get<HTMLTextAreaElement>(".aa-in"), "https://example.org/ Notes"));
  const button = get<HTMLButtonElement>(".aa-go");
  await act(async () => {
    button.click();
    button.click();
  });
  expect(add).toHaveBeenCalledTimes(1);
  expect(document.querySelector(".aa-sheet .ui-sheet-close")).toBeNull();
  expect(get(".aa-prog").getAttribute("role")).toBe("status");
  await act(async () => request.resolve("ok"));
  expect(get(".aa-done [role=alert]").textContent).toContain("offline");
  await act(async () => click(document, ".aa-sheet .ui-sheet-close"));
  expect(get(".aa-quit").textContent).toContain("1");
  await act(async () => click(document, ".aa-quit button"));
  await act(async () => click(document, ".aa-done-a button"));
  expect(add).toHaveBeenCalledTimes(3);
  expect(add.mock.calls[2]).toMatchObject([data.TOPIC, { kind: "text", body: "Notes" }, false, null]);
  expect(get(".aa-done-n").textContent).toContain("2");
});

test("oversize text remains editable before upload", async () => {
  const add = vi.fn(async () => "ok");
  await page(`c/${data.TOPIC}`, {}, (box) => click(box, ".ar-add-b"), [], { add });
  const input = get<HTMLTextAreaElement>(".aa-in");
  const body = "x".repeat(ARCHIVE_TEXT_LIMIT + 1);
  await act(async () => type(input, body));
  await act(async () => enter(input));
  expect(input.value.length).toBe(body.length);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(get<HTMLButtonElement>(".aa-go").disabled).toBe(true);
  await act(async () => type(input, "Short text"));
  await act(async () => click(document, ".aa-go"));
  expect(add.mock.calls).toMatchObject([[data.TOPIC, { kind: "text", body: "Short text" }, false, null]]);
});
