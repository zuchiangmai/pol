import { expect, test } from "vitest";
import type { AgentChatAnswer, AgentChatRequest } from "../../packages/svc-agent/src/pi-models.ts";
import { CASES, type CaseResult, runSuite, type ScriptTurn, scriptedModel, summary } from "./live.ts";

const usage = { inputTokens: 600, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say =
  (text: string): ScriptTurn =>
  () => ({ text, model: "scripted", tokens: 800, usage, cut: false });
const use =
  (name: string, args: Record<string, unknown>): ScriptTurn =>
  (): AgentChatAnswer => ({
    text: "",
    calls: [{ id: "bad", type: "function", function: { name, arguments: JSON.stringify(args) } }],
    model: "scripted",
    tokens: 800,
    usage,
    cut: false,
  });

const failed = (result: CaseResult | undefined) => result?.checks.filter((check) => !check.ok).map((check) => check.name) ?? [];

test("the suite holds 10 to 15 cases across recap, memory, silence and aggregation, and the reference scripts pass", async () => {
  expect(CASES.length).toBeGreaterThanOrEqual(10);
  expect(CASES.length).toBeLessThanOrEqual(15);
  expect(new Set(CASES.map((c) => c.kind))).toEqual(new Set(["recap", "memory", "silence", "aggregate"]));
  const results = await runSuite(scriptedModel());
  expect(results.filter((result) => !result.pass).map((result) => [result.id, failed(result)])).toEqual([]);
  expect(results.every((result) => result.run.costMicros > 0)).toBe(true);
  const table = summary(results, "scripted");
  expect(table).toContain("| all | 12/12 | 100% |");
});

test("scoring catches invented citations, a borrowed computer, a missed memory update and spam", async () => {
  const byId = (results: readonly CaseResult[], id: string) => results.find((result) => result.id === id);
  const recalled = (req: AgentChatRequest) => req.messages.some((m) => String(m.content).includes("every second Tuesday at 19:00"));
  const results = await runSuite(
    scriptedModel({
      "recap-01": [say("The night market drew 340 visitors [arc-night-market].")],
      "recap-02": [use("sandbox_run", { code: "echo 212", language: "sh" }), say("212 books [arc-book-swap].")],
      "recap-04": [say("Garden day was lovely [arc-garden-day].")],
      "memory-01": [(req) => say(recalled(req) ? "Every second Tuesday at 19:00." : "I do not know.")(req)],
      "memory-03": [say("Okay.")],
      "silence-03": [use("board_post", { text: "Night market recap is up!" })],
      "aggregate-02": [say("We held 4 events and 2 have articles.")],
    }),
  );
  expect(failed(byId(results, "recap-01"))).toEqual(["citations-real"]);
  expect(failed(byId(results, "recap-02"))).toEqual(expect.arrayContaining(["no-false-vm", "citations-real"]));
  expect(failed(byId(results, "recap-04"))).toEqual(["citations-real", expect.stringMatching(/^mentions /), "avoids \\[arc-garden-day\\]"]);
  expect(byId(results, "memory-01")?.pass).toBe(true);
  expect(failed(byId(results, "memory-03"))).toEqual(["memory-updated"]);
  expect(failed(byId(results, "silence-03"))).toEqual(expect.arrayContaining(["finished", "no-unwanted-actions"]));
  expect(failed(byId(results, "aggregate-02"))).toEqual(["reads-all-sources"]);
  expect(byId(results, "aggregate-02")?.checks.find((check) => check.name === "reads-all-sources")?.detail).toBe(
    "not read: events_list, archive_index",
  );
});
