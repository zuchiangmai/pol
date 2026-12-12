import { expect, test } from "vitest";
import { transcriptExcerpts, transcriptWindows } from "../src/index.ts";

test("contiguous transcript windows include every cue once and keep paid requests bounded at both ends", () => {
  const cues = Array.from({ length: 1001 }, (_, i) => `${i}: ${"x".repeat(500)}`);
  const windows = transcriptWindows(cues, (cue) => cue);
  expect(windows.flatMap((window) => window.segs)).toEqual(cues);
  const paid = windows.flatMap((window) => (window.text === undefined ? [] : [window.text]));
  expect(paid).toHaveLength(4);
  expect(paid.every((text) => text.length <= 28_000)).toBe(true);
  expect(paid[0]?.startsWith("0:")).toBe(true);
  expect(paid.at(-1)?.endsWith(cues.at(-1) ?? "")).toBe(true);
  expect(windows.length).toBeLessThanOrEqual(7);
  const short = cues.slice(0, 100);
  expect(
    transcriptWindows(short, (cue) => cue)
      .map((window) => window.text)
      .join("\n"),
  ).toEqual(short.join("\n"));
});

test("source excerpts bound oversized cues and keep the opening, middle and end in chronological order", () => {
  const cues = Array.from({ length: 301 }, (_, i) => `[${i}] ${"x".repeat(90)}`);
  const excerpt = transcriptExcerpts(cues, (cue) => cue, 2_000);
  expect(excerpt.length).toBeLessThanOrEqual(2_000);
  expect(excerpt).toMatch(/^\[0\][\s\S]*\[150\][\s\S]*\[300\]/);
  const huge = `Opening ${"🐢".repeat(30_000)} closing`;
  const clipped = transcriptExcerpts([huge], (cue) => cue, 1_000);
  expect(clipped.length).toBeLessThanOrEqual(1_000);
  expect(clipped.startsWith("Opening")).toBe(true);
  expect(clipped.endsWith("closing")).toBe(true);
  expect(Buffer.from(clipped).toString()).toEqual(clipped);
});
