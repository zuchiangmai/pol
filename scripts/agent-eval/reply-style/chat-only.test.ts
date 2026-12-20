import { expect, test, vi } from "vitest";
import cases from "../cases.json" with { type: "json" };
import { runPol } from "./pol.ts";
import type { ReplyStyleScenario } from "./upstream/reply-style.ts";

const samples = [
  ["03", "在"],
  ["35", "周六读书会照常15:00开始，地点由小厅改至东厅。"],
  ["36", "山林之间\n本期读书会，12人围坐共谈山林。"],
] as const;

test.each(samples)(
  "case %s preserves a chat-only reply without side effects",
  async (id, reply) => {
    const c = cases.find((s) => s.id === id);
    if (!c) throw new Error("Missing business prompt");
    const history: ReplyStyleScenario["chat"] =
      id === "03"
        ? cases.slice(0, 2).flatMap((s) => [
            { role: "user", text: s.prompt },
            { role: "bot", text: s.visible },
          ])
        : [];
    const scenario = { id, purpose: c.title, ask: c.prompt, need: c.visible, chat: history };
    for (const mode of ["chat", "messages"] as const) {
      const answer = vi.fn(async () => ({ model: "local", text: reply, tokens: 15, cut: false }));
      const result = await runPol(scenario, mode, { provider: "Model", model: "local", chat: answer }, AbortSignal.timeout(20000));
      expect(answer).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ messages: [reply], state: "done", faults: [], pages: [], tools: [] });
    }
  },
  45000,
);
