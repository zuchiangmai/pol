// @vitest-environment happy-dom

import { appWords } from "@pol/locale/words";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { nameOf } from "../src/client/home.tsx";
import { Sheets } from "../src/client/sheets.tsx";
import type { Block } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
});

const roots: Root[] = [];
afterEach(() => {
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

test("New Collection disables Create while pending so double-clicking creates only one collection and allows retry after error", async () => {
  const t = appWords("archive");
  const w = archiveOf({ steward: true });
  let resolveCreate!: (id: string) => void;
  let rejectCreate!: (err: Error) => void;
  const newChannel = vi
    .fn<() => Promise<string>>()
    .mockImplementationOnce(
      () =>
        new Promise<string>((_, reject) => {
          rejectCreate = reject;
        }),
    )
    .mockImplementationOnce(
      () =>
        new Promise<string>((resolve) => {
          resolveCreate = resolve;
        }),
    );
  const close = vi.fn();
  const go = vi.fn();

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  await act(async () =>
    root.render(
      <Sheets
        open={{ kind: "channel", owner: data.ME }}
        w={w}
        names={{ of: data.nameOf }}
        face={{
          newChannel,
          connect: vi.fn(),
          autoCollect: vi.fn(),
          mark: vi.fn(),
          dropChannel: vi.fn(),
          design: vi.fn(),
          addText: vi.fn(),
          addCanvas: vi.fn(),
          fileUrl: vi.fn(),
          savePng: vi.fn(),
          loadTapes: vi.fn(),
          loadReports: vi.fn(),
        }}
        close={close}
        go={go}
        toast={vi.fn()}
        useFile={() => undefined}
        t={t}
      />,
    ),
  );

  const input = document.querySelector(".ar-sheet-in") as HTMLInputElement;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  await act(async () => {
    setValue?.call(input, "Field Notes");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const createBtn = document.querySelector<HTMLButtonElement>(".ar-sheet button[data-yes]") as HTMLButtonElement;
  await act(async () => {
    createBtn.click();
    createBtn.click();
  });
  expect(newChannel).toHaveBeenCalledTimes(1);
  expect(createBtn.disabled).toBe(true);

  await act(async () => {
    rejectCreate(new Error("offline"));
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
    resolveCreate("c".repeat(64));
    await Promise.resolve();
  });
  expect(close).toHaveBeenCalledTimes(1);
  expect(go).toHaveBeenCalledTimes(1);
});
