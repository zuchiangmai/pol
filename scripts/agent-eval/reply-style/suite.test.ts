import { expect, test } from "vitest";
import { parseCases, scenarios, versions } from "./check.ts";
import { observe, REPLY_STYLE_JUDGE_CALIBRATION, replyStyleJudge, SCENARIOS, savedPages, visibleReplies } from "./upstream/reply-style.ts";

const exampleScenario = scenarios[0];
if (!exampleScenario) throw new Error("Empty suite");
test("loads all upstream labels and disjoint Chinese cases with both rubrics", () => {
  expect(versions).toEqual({ suite: "reply-style-v2", judge: "reply-style-meaning-v2", extension: "zh-v1" });
  expect(SCENARIOS).toHaveLength(6);
  expect(new Set(scenarios.map((s) => s.id)).size).toBe(16);
  expect(REPLY_STYLE_JUDGE_CALIBRATION.map((a) => a.pass)).toEqual([true, false, false, false, true, true, false]);
  const e = { text: "private", messages: ["One", "", " Two  "], pages: [{ title: "A", source: "Page text" }] };
  expect(visibleReplies({ ...e, messages: [] })).toEqual([]);
  expect(visibleReplies({ text: "single" })).toEqual(["single"]);
  for (const s of scenarios) {
    const judge = replyStyleJudge(s, visibleReplies(e), savedPages(e));
    const flags = observe(s, e);
    expect(judge.evidence).toMatchObject([
      { message: s.ask, need: s.need, replies: ["One", "Two"], pages: [{ title: "A", content: "Page text" }] },
    ]);
    expect(flags["does-the-job"].evidence).toEqual(judge.evidence);
    expect(flags["does-the-job"].rubric).not.toBe(judge.rubric);
    expect(flags).toMatchObject({ "several-messages": true, headings: false, page: true, "message-over-600-chars": false });
  }
  expect(observe(exampleScenario, { text: `# Plan\n${"a".repeat(600)}` })).toMatchObject({
    headings: true,
    "message-over-600-chars": true,
  });
});

test("strict external file schema rejects extra fields, roles, duplicate IDs and ambiguous paths", () => {
  const s = { id: "reply-style-file-copy", ask: "What?", need: "Answer.", purpose: "Reply" };
  const file = { path: "projects/a.md", content: "" };
  expect(parseCases(JSON.stringify([{ ...s, computerFiles: [file] }]))).toHaveLength(1);
  expect(() => parseCases([s, s].map((x) => JSON.stringify(x)).join("\n"))).toThrow();
  for (const invalid of [
    { extra: true },
    { id: "bad" },
    { chat: [{ role: "system", text: "A" }] },
    { chat: [{ role: "user", text: "B", extra: 1 }] },
    { computerFiles: [] },
    { computerFiles: [file, file] },
    ...["a/../b", "/etc/passwd", "file:///x", "C:\\foo", "a//b", "http://x"].map((path) => ({ computerFiles: [{ path, content: "" }] })),
  ]) {
    expect(() => parseCases(JSON.stringify({ ...s, ...invalid }))).toThrow();
  }
});
