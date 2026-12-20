import { afterEach, expect, test, vi } from "vitest";
import { budget, grade, type Receipt } from "./model.ts";
import { runPol } from "./pol.ts";
import type { ReplyStyleScenario } from "./upstream/reply-style.ts";

const sample: ReplyStyleScenario = {
  id: "a",
  purpose: "Check",
  need: "No model sees this",
  ask: "Tell me about tomorrow",
  chat: [
    { role: "user", text: "Let's plan." },
    { role: "bot", text: "Which day?" },
  ],
};

afterEach(() => vi.unstubAllGlobals());

test.each(["pol_deliver_draft", "pol_ask_owner", "pol_read_project_notes"])(
  "isolated Pi and Demos projection for %s",
  async (tool) => {
    const files = tool === "pol_read_project_notes";
    const scenario = files ? { ...sample, computerFiles: [{ path: "project/a.txt", content: "Dinner at seven." }] } : sample;
    const args =
      tool === "pol_deliver_draft"
        ? { kind: "report", title: "Menu", summary: "Dinner", body: { markdown: "Dinner at seven." } }
        : tool === "pol_ask_owner"
          ? { prompt: "Which meal?", options: ["Dinner", "Lunch"] }
          : {};
    let count = 0;
    const result = await runPol(
      scenario,
      "chat",
      {
        provider: "Model",
        model: "local",
        async chat(req) {
          count++;
          const rendered = JSON.stringify(req.messages);
          expect(rendered).not.toContain(sample.need);
          expect(rendered).toContain("Which day?");
          if (count === 1)
            return {
              text: "",
              model: "local",
              tokens: 15,
              cut: false,
              calls: [{ id: "call1", type: "function", function: { name: tool, arguments: JSON.stringify(args) } }],
            };
          if (files) expect(rendered).toContain("Dinner at seven.");
          return { text: "Dinner is at seven.", model: "local", tokens: 20, cut: false };
        },
      },
      AbortSignal.timeout(25000),
    );
    expect(result.faults).toEqual([]);
    expect(result.messages).toEqual(tool === "pol_ask_owner" ? ["Which meal?\nDinner\nLunch"] : ["Dinner is at seven."]);
    expect(result.pages).toEqual(tool === "pol_deliver_draft" ? [{ title: "Menu", source: "Dinner at seven." }] : []);
  },
  30000,
);

test("judge sees evidence only and retries malformed JSON exactly once", async () => {
  const input = { evidence: [], rubric: "Meaning" };
  let calls = 0;
  const invalid = () =>
    grade(input, async (req) => {
      expect(req.tools).toBeUndefined();
      expect(req.messages.map((m) => m.role)).toEqual(["system", "user"]);
      calls++;
      return { text: '{"pass":true}' };
    });
  await expect(invalid()).rejects.toThrow("retry");
  expect(calls).toBe(2);
  await expect(grade(input, async () => ({ text: "{}", calls: [{}] }))).rejects.toThrow("judge tool");
  expect(await grade(input, async () => ({ text: '{"pass":false,"reason":"empty"}' }))).toMatchObject({ pass: false, attempts: 1 });
});

test("reserve before dispatch and halt on unknown usage", async () => {
  const target = {
    settings: { model: "test", input: 1, output: 1, maxTokens: 512, providerId: "custom", endpoint: "fake" },
    baseUrl: "http://localhost",
    key: "local",
    maxMicros: 65536 + 512,
  };
  const receipts: Receipt[] = [];
  const req = { messages: [{ role: "user", content: "hi" }] };
  const fetcher = vi.fn().mockImplementation(async () =>
    Response.json({
      model: "alpha",
      choices: [{ message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      ...(fetcher.mock.calls.length === 1 ? { usage: { prompt_tokens: 11, completion_tokens: 5, total_tokens: 16 } } : {}),
    }),
  );
  vi.stubGlobal("fetch", fetcher);
  await expect(budget(0.01, 4).request(target, req, receipts)).rejects.toThrow("budget");
  expect(fetcher).not.toHaveBeenCalled();
  const f = budget(1, 4);
  await f.request(target, req, receipts);
  expect(receipts).toEqual([{ input: 11, output: 5, model: "alpha", source: "rate estimate", micros: 16 }]);
  await expect(f.request(target, req, receipts)).rejects.toThrow("receipt");
  expect(() => f.check(1, 1)).toThrow("receipt");
});
