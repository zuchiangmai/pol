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

const { page, unmount } = await import("./screens/draw.tsx");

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
