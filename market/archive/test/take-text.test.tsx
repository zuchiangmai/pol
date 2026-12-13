// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Archive, ArcTape } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { choose, page, settle, unmount } = await import("./screens/draw.tsx");

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
});

afterEach(async () => {
  await unmount();
  document.body.replaceChildren();
});

const bare: ArcTape = { ...data.TAPE, segs: [], tr: "", trText: [] };
const shown = (me: string, over: Partial<Archive>): Archive => ({ ...archiveOf({ me }), tapes: new Map([[bare.id, bare]]), ...over });
const buttons = (box: HTMLElement): HTMLButtonElement[] => [...box.querySelectorAll<HTMLButtonElement>(".ar-ftop button")];

async function options(box: HTMLElement) {
  const trigger = buttons(box).find((b) => b.textContent === "转写选项");
  expect(trigger).toBeDefined();
  await act(async () => {
    trigger?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  return [...document.querySelectorAll<HTMLElement>(".ui-menu-item")];
}

test("the recorder can repair a gap or choose to replace the transcript after confirmation", async () => {
  const tape: ArcTape = { ...data.TAPE, text: true };
  const change = vi.fn(async () => {});
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(tape.by, { transcribe: true, tapes: new Map([[tape.id, tape]]) }))),
    transcribeTake: change,
    importTranscript: async () => 1,
  });
  const menu = await options(box);
  expect(menu.map((b) => b.textContent)).toEqual(["补转缺失片段", "重新转写", "导入转写稿"]);
  await choose(menu, "补转缺失片段");
  expect(change).toHaveBeenCalledWith(tape.id, "fill");
  await choose(await options(box), "重新转写");
  expect(document.body.querySelector(".ui-alert-title")?.textContent).toBe("重新转写这段录音？");
  expect(change).toHaveBeenCalledTimes(1);
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "重新转写")?.click());
  expect(change).toHaveBeenCalledWith(tape.id, "replace");
});

test("the recorder can manually recheck previously scanned gaps and the old status clears immediately", async () => {
  const tape: ArcTape = { ...data.TAPE, text: true };
  const change = vi.fn(async () => {});
  const source = cell(shown(tape.by, { transcribe: true, checkedTranscript: new Set([tape.id]), tapes: new Map([[tape.id, tape]]) }));
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(source),
    transcribeTake: change,
  });
  const menu = await options(box);
  expect(menu[0]?.textContent).toBe("重新检查缺失片段");
  await choose(menu, "重新检查缺失片段");
  expect(change).toHaveBeenCalledWith(tape.id, "retry");
  const old = box.querySelector(".ar-fbtns [role=status]")?.textContent;
  expect(old).toBeTruthy();
  await act(async () => source.set({ ...source.getSnapshot(), stt: new Map([[tape.id, ""]]) }));
  expect(box.textContent).toContain("正在转写…");
  expect(box.textContent).not.toContain(old);
});

test("a saved transcript can be restored without a speech service", async () => {
  const tape: ArcTape = { ...data.TAPE, text: true };
  const change = vi.fn(async () => {});
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(tape.by, { undoTranscript: new Set([tape.id]), tapes: new Map([[tape.id, tape]]) }))),
    transcribeTake: change,
    compareTranscript: async () => ({
      previous: 2,
      current: 3,
      changed: 1,
      items: [{ t: 90_000, before: "Previous words", after: "Revised words" }],
    }),
    importTranscript: async () => 1,
  });
  const menu = await options(box);
  expect(menu.map((b) => b.textContent)).toEqual(["导入转写稿", "对比版本"]);
  await choose(menu, "对比版本");
  expect(document.body.textContent).toContain("Previous words");
  expect(document.body.textContent).toContain("Revised words");
  expect(document.body.textContent).toContain("1:30");
  expect(change).not.toHaveBeenCalled();
  await act(async () => [...document.querySelectorAll("button")].find((b) => b.textContent === "恢复上一版")?.click());
  expect(change).toHaveBeenCalledWith(tape.id, "restore");
});

test("a recording's recorder transcribes it and imports a transcript; while it runs the button waits; a failure says why", async () => {
  const asked: string[] = [];
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(data.TAPE.by, { transcribe: true }))),
    transcribeTake: async (id) => void asked.push(id),
    importTranscript: async () => 1,
  });
  const go = buttons(box).find((b) => b.textContent === "转写");
  expect(go).toBeDefined();
  expect(buttons(box).some((b) => b.textContent === "导入转写稿")).toBe(true);
  expect(box.querySelector<HTMLInputElement>('input[type="file"]')?.accept).toBe(".srt,.vtt,text/vtt,application/x-subrip");
  await act(async () => go?.click());
  expect(asked).toEqual([bare.id]);
  await unmount();

  const running = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(data.TAPE.by, { transcribe: true, stt: new Map([[bare.id, ""]]) }))),
    transcribeTake: async () => {},
  });
  expect(buttons(running).find((b) => b.textContent === "正在转写…")?.disabled).toBe(true);
  await unmount();

  const failed = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(data.TAPE.by, { transcribe: true, stt: new Map([[bare.id, "Transcription failed. Try again."]]) }))),
    transcribeTake: async () => {},
  });
  expect(failed.textContent).toContain("转写失败，请重试");
  expect(buttons(failed).find((b) => b.textContent === "转写")?.disabled).toBe(false);
});

test("no one but the recorder sees the transcript actions", async () => {
  const box = await page(`c/${data.EVENT}/b/${data.AUDIO}`, {}, undefined, [], {
    useArchive: hookOf(cell(shown(data.ME, { transcribe: true }))),
    transcribeTake: async () => {},
    importTranscript: async () => 1,
  });
  expect(buttons(box).some((b) => b.textContent === "转写" || b.textContent === "导入转写稿")).toBe(false);
});
