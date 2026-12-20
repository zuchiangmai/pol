import { expect, test } from "vitest";
import { scenarios, versions } from "./check.ts";
import { compare } from "./compare.ts";
import { digest } from "./model.ts";
import { schedule } from "./run.ts";
import { REPLY_STYLE_JUDGE_CALIBRATION } from "./upstream/reply-style.ts";

const cases = scenarios.slice(0, 1);
const manifest = { ...versions, commit: "abc", ids: cases.map((s) => s.id), trials: 1, fixtures: digest(cases) };
const batch = digest(manifest);
const paid = { model: "a", micros: 1, source: "rate estimate", input: 1, output: 1 };
const yes = { pass: true, reason: "ok", attempts: 1 };
const anchors = {
  batch,
  status: "ready",
  calibration: REPLY_STYLE_JUDGE_CALIBRATION.map(({ pass }) => ({ pass, verdict: { ...yes, pass } })),
  receipts: REPLY_STYLE_JUDGE_CALIBRATION.map(() => paid),
};
const chat = {
  batch,
  id: manifest.ids[0],
  mode: "chat",
  trial: 1,
  job: yes,
  style: { ...yes, pass: false },
  generation: [paid],
  scoring: [paid, paid],
  view: { state: "done", firstMs: 5, substantiveMs: 5, finishedMs: 20, messages: ["example"], pages: [], sampleCut: false, faults: [] },
};
const short = { ...chat, mode: "messages", style: yes };
test("rotates pair order, counts wins once and blocks projection errors", () => {
  expect(schedule(cases, 2).map((p) => p.modes)).toEqual([
    ["chat", "messages"],
    ["messages", "chat"],
  ]);
  const { report } = compare(manifest, anchors, [chat, short]);
  expect(report.totalMicros).toBe(anchors.receipts.length + 6);
  expect(report.estimatedReceipts).toBe(anchors.receipts.length + 6);
  expect(report.all).toMatchObject({ wins: 1, ties: 0, losses: 0, messages: { combined: 1, generationMicros: 1, judgeMicros: 2 } });
  expect(
    compare(manifest, anchors, [chat, { ...short, view: { ...short.view, faults: ["missing report"] } }]).report.all.messages.combined,
  ).toBe(0);
});
test("refuses uncalibrated, incomplete, unmatched and mixed model pairs", () => {
  expect(() => compare(manifest, { ...anchors, status: "notRun" }, [chat, short])).toThrow("Uncalibrated");
  for (const rows of [
    [chat],
    [chat, chat],
    [chat, { ...short, batch: "other" }],
    [chat, { ...short, generation: [] }],
    [chat, { ...short, job: { ...yes, attempts: 0 }, scoring: [paid] }],
    [chat, { ...short, generation: [{ model: "a", micros: 1 }] }],
    [chat, { ...short, generation: [{ ...paid, input: 0 }] }],
    [chat, { ...short, generation: [{ ...paid, model: "other" }] }],
  ]) {
    expect(() => compare(manifest, anchors, rows)).toThrow();
  }
});
