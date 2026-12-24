import { describe, expect, test } from "vitest";
import { workflowProvider } from "../src/index.ts";
import { approve, nextAt, ruleInput } from "../src/rules.ts";

describe("city authority", () => {
  test("a single coordinator can enable a tested routine, never an unchecked grant", () => {
    expect(() => approve("draft", true)).toThrow();
    expect(() => approve("previewed", false)).toThrow();
    expect(() => approve("previewed", true)).not.toThrow();
  });
  test("invalid schedules and unbounded costs are rejected", () => {
    const input = {
      name: "Review public slides",
      methodId: "replay",
      agentId: "replay",
      reviewerId: "replay",
      coordinator: "lead",
      backup: "",
      time: "09:30",
      timeZone: "UTC",
      days: 7,
      trigger: "both",
      budgetMicros: 400,
      monthlyMicros: 1000,
      requireReview: false,
      autoAttach: true,
    };
    expect(nextAt(ruleInput(input), Date.UTC(2025, 0, 1))).toBe(Date.UTC(2025, 0, 1, 9, 30));
    expect(ruleInput({ ...input, reviewerId: "" }).reviewerId).toBe("replay");
    expect(() => ruleInput({ ...input, time: "24:60" })).toThrow();
    expect(() => ruleInput({ ...input, budgetMicros: 0 })).toThrow();
    expect(() => ruleInput({ ...input, budgetMicros: 1001 })).toThrow();
    expect(() => ruleInput({ ...input, days: 40 })).toThrow();
  });
  test("authenticates reads, denies passes, and rechecks membership on every command", async () => {
    let live = true;
    const api = workflowProvider(
      "home",
      (id) => live && id === "lead",
      () => {
        throw new Error("reached");
      },
    );
    for (const actor of [
      { asker: "other", to: "home" },
      { asker: "lead", to: "elsewhere" },
      { asker: "lead", cap: "pass", to: "home" },
      { asker: "lead", holder: "bot", to: "home" },
    ]) {
      await expect(api.call("snapshot", {}, actor)).rejects.toMatchObject({ word: "deny" });
    }
    await expect(api.call("snapshot", {}, { asker: "lead", to: "home" })).rejects.toThrow("reached");
    live = false;
    await expect(api.call("act", { action: "enable", requestId: "1" }, { asker: "lead", to: "home" })).rejects.toMatchObject({
      word: "deny",
    });
  });
});
