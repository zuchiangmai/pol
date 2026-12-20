import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { compare } from "./compare.ts";
import { run } from "./run.ts";
import { REPLY_STYLE_JUDGE_CALIBRATION } from "./upstream/reply-style.ts";

test("a simulated provider exercises both Pi modes, visible delivery, usage and paired scoring", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "pair-"));
  const out = join(dir, "trial");
  onTestFinished(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    rmSync(dir, { force: true, recursive: true });
  });
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.stubEnv("POL_AGENT_SHORT_TEXTS", "1");
  for (const prefix of ["EVAL_", "EVAL_JUDGE_"]) {
    vi.stubEnv(`${prefix}BASE_URL`, "https://provider.invalid/v1");
    vi.stubEnv(`${prefix}API_KEY`, "local-only");
    vi.stubEnv(`${prefix}INPUT_PER_MILLION`, "1");
    vi.stubEnv(`${prefix}OUTPUT_PER_MILLION`, "1");
  }
  let grades = 0;
  vi.stubGlobal("fetch", async (_url: unknown, init: RequestInit) => {
    if (typeof init.body !== "string") throw new Error("Expected a JSON request");
    const payload = JSON.parse(init.body);
    const judging = payload.model === "reader";
    if (judging) expect(payload.tools).toBeUndefined();
    const short = payload.tools?.some((t: { function: { name: string } }) => t.function.name === "pol_message_user");
    const used = payload.messages.filter((m: { role: string }) => m.role === "tool").length;
    const name = judging ? undefined : short && !used ? "pol_message_user" : used < Number(short) + 1 ? "pol_deliver_draft" : undefined;
    const args =
      name === "pol_message_user"
        ? { message: "I will check." }
        : { kind: "report", title: "Dinners", summary: "Menu", body: { markdown: "Monday through Sunday" } };
    const content = judging
      ? JSON.stringify({ pass: REPLY_STYLE_JUDGE_CALIBRATION[grades++]?.pass ?? true, reason: "simulated" })
      : name
        ? ""
        : "The menu is ready.";
    const msg = {
      role: "assistant",
      content,
      ...(name
        ? { tool_calls: [{ id: `call${used}`, index: 0, type: "function", function: { name, arguments: JSON.stringify(args) } }] }
        : {}),
    };
    const data = {
      id: "demo",
      model: payload.model,
      choices: [{ index: 0, [payload.stream ? "delta" : "message"]: msg, finish_reason: name ? "tool_calls" : "stop" }],
      usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 },
    };
    return payload.stream
      ? new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`, { status: 200, headers: { "content-type": "text/event-stream" } })
      : Response.json(data);
  });
  await run([
    "--live",
    "--model",
    "writer",
    "--judge",
    "reader",
    "--case",
    "reply-style-meal-plan",
    "--trials",
    "1",
    "--budget-usd",
    "1",
    "--out",
    out,
  ]);
  const read = (file: string) => readFileSync(join(out, file), "utf8");
  const manifest = read("manifest.json");
  expect(manifest).not.toContain("local-only");
  const rows = read("runs.jsonl")
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
  expect(rows.map((r) => r.view.messages)).toEqual([["The menu is ready."], ["I will check.", "The menu is ready."]]);
  expect(rows.map((r) => r.view.pages[0].source)).toEqual(["Monday through Sunday", "Monday through Sunday"]);
  expect(grades).toBe(11);
  const { report } = compare(JSON.parse(manifest), JSON.parse(read("calibration.json")), rows);
  expect(report.all.chat).toMatchObject({ combined: 1, generationMicros: 32 });
  expect(report.all.messages).toMatchObject({ combined: 1, generationMicros: 48 });
}, 30000);
