import { argsOf, retOf, type Value, valueProblem } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { commandDescriptorOf, isCommandEffect, isCommandSpec } from "../src/outcome.ts";
import {
  AGENT_SCOPES,
  agentInputProblem,
  CITY_HOT_MEMORY_MAX_CHARS,
  description,
  EPHEMERAL_PROFILE_MAX_CHARS,
  memoryChars,
  WORK_ITEM_STATES,
} from "../src/svc/agent.ts";
import { AI_UNIT_SERVICES } from "../src/svc/quota.ts";

const valid: readonly [string, Value][] = [
  [
    "start",
    {
      ask: "Draft the recap",
      scope: "city",
      itemId: "wi_1",
      ephemeralProfile: "写作偏好：简洁",
      ephemeralNotes: [{ id: "n1", text: "上次分享会在清迈" }],
    },
  ],
  ["say", { job: "job_1", text: "shorter please", mode: "steer", ephemeralProfile: "", ephemeralNotes: [] }],
  ["say", { job: "job_1", text: "then translate it", mode: "followup" }],
  ["memory-save", { bot: "city-default", text: "公众号标题不超过 20 字", kind: "rule", expectedVersion: 2, confirmed: true }],
  ["memory-delete", { bot: "city-default", id: "mem_1", expectedVersion: 3 }],
  [
    "routine-save",
    {
      bot: "city-default",
      name: "Weekly check",
      prompt: "Any recaps due?",
      quietHours: { start: "22:00", end: "08:00" },
      notifyChannel: "webhook",
    },
  ],
  ["item-list", { scope: "city", states: ["new", "snoozed"], limit: 5 }],
  ["item-list", { scope: "self" }],
  ["item-action", { id: "wi_1", action: "claim", expectedVersion: 1 }],
  ["item-action", { id: "wi_1", action: "snooze", expectedVersion: 1, remindAt: 1_800_000_000_000 }],
  ["memory-search", { scope: "city", query: "清迈分享会", limit: 10 }],
];

const invalid: readonly [string, Value, string][] = [
  ["start", { scope: "city" }, "input.ask"],
  ["start", { ask: "x", scope: "everyone" }, "input.scope"],
  ["start", { ask: "x", ephemeralProfile: "字".repeat(EPHEMERAL_PROFILE_MAX_CHARS + 1) }, "input.ephemeralProfile"],
  ["start", { ask: "x", ephemeralNotes: [{ id: "n1" }] }, "input.ephemeralNotes[0].text"],
  ["start", { ask: "x", ephemeralNotes: Array.from({ length: 21 }, (_, i) => ({ id: `n${i}`, text: "t" })) }, "input.ephemeralNotes"],
  ["say", { job: "job_1", text: "x", mode: "interrupt" }, "input.mode"],
  ["memory-save", { bot: "b", text: "x", kind: "secret" }, "input.kind"],
  ["memory-save", { bot: "b", text: "规".repeat(241), kind: "rule" }, "input.text"],
  ["memory-save", { bot: "b", text: "x", expectedVersion: 0 }, "input.expectedVersion"],
  ["memory-save", { bot: "b", text: "x", expectedVersion: "1" }, "input.expectedVersion"],
  ["routine-save", { bot: "b", name: "n", prompt: "p", quietHours: { start: "25:00", end: "08:00" } }, "input.quietHours.start"],
  ["routine-save", { bot: "b", name: "n", prompt: "p", notifyChannel: "sms" }, "input.notifyChannel"],
  ["item-list", {}, "input.scope"],
  ["item-list", { scope: "town" }, "input.scope"],
  ["item-list", { scope: "city", states: ["open"] }, "input.states[0]"],
  ["item-list", { scope: "city", limit: 101 }, "input.limit"],
  ["item-action", { id: "wi_1", action: "steal", expectedVersion: 1 }, "input.action"],
  ["item-action", { id: "wi_1", action: "claim" }, "input.expectedVersion"],
  ["item-action", { id: "wi_1", action: "snooze", expectedVersion: 1 }, "input.remindAt"],
  ["memory-search", { scope: "self", query: "x" }, "input.scope"],
  ["memory-search", { scope: "city", query: "  " }, "input.query"],
  ["nope", {}, "call"],
];

describe("svc/agent contract", () => {
  test.each(valid)("%s accepts a well-formed input", (call, input) => {
    expect(agentInputProblem(call, input)).toBeUndefined();
  });

  test.each(invalid)("%s rejects a malformed input at %s", (call, input, at) => {
    const problem = agentInputProblem(call, input);
    expect(problem?.at).toBe(at);
    expect(problem?.text).toMatch(/\S/);
    expect(agentInputProblem(call, input)).toEqual(problem);
  });

  test("inputs written before the extension still validate unchanged", () => {
    const legacy: readonly [string, Value][] = [
      [
        "start",
        {
          ask: "hello",
          bot: "b1",
          role: "editor",
          egress: ["example.com"],
          attachments: [{ name: "a.txt", mime: "text/plain", text: "x" }],
        },
      ],
      ["say", { job: "job_1", text: "more" }],
      ["get", { job: "job_1", after: 3 }],
      ["memory-list", { bot: "b1" }],
      ["memory-save", { bot: "b1", text: "likes tea", kind: "profile", id: "m1", topic: "taste" }],
      ["memory-save", { bot: "b1", text: "a".repeat(1000) }],
      ["memory-delete", { bot: "b1", id: "m1" }],
      ["routine-list", {}],
      ["routine-save", { bot: "b1", name: "n", prompt: "p", schedule: "daily:09:00", timezone: "Asia/Bangkok" }],
      ["routine-delete", { id: "r1" }],
      ["routine-run", { id: "r1" }],
    ];
    for (const [call, input] of legacy) expect(agentInputProblem(call, input), call).toBeUndefined();
  });

  test("outputs keep their required fields and carry the new ones as optional", () => {
    const get = retOf(description, "get");
    expect(get.req).toEqual(["job", "state", "steps", "tokens", "events"]);
    const job = { job: "job_1", state: "needs_reconcile", steps: 1, tokens: 5, events: [] };
    expect(valueProblem(get, job)).toBeUndefined();
    expect(
      valueProblem(get, {
        ...job,
        reconcile: { callId: "c1", tool: "bulletin.post", idempotencyKey: "k1" },
        trace: { usedMemoryIds: ["mem_1"], vmAcquired: false, vmUsedMs: 0, toolCalls: 2, costMicros: 120 },
      }),
    ).toBeUndefined();
    expect(valueProblem(get, { ...job, trace: { usedMemoryIds: [] } })).toMatch(/vmAcquired is missing/);
    const memory = { id: "m", bot: "b", topic: "t", text: "x", tainted: false, updatedAt: 1 };
    expect(valueProblem(retOf(description, "memory-save"), { memory })).toBeUndefined();
    expect(
      valueProblem(retOf(description, "memory-save"), { memory: { ...memory, version: 2, sourceRef: "job:1", confirmedBy: "did:x" } }),
    ).toBeUndefined();
    expect(description.calls["memory-save"]?.errs).toHaveProperty("budget-exceeded");
    expect(description.calls["item-action"]?.errs).toHaveProperty("conflict");
    expect(argsOf(description, "item-action").req).toEqual(["id", "action", "expectedVersion"]);
  });

  test("closed words and limits are defined once", () => {
    expect(AGENT_SCOPES).toEqual(["city", "self"]);
    expect(WORK_ITEM_STATES).toContain("snoozed");
    expect(CITY_HOT_MEMORY_MAX_CHARS).toBe(3000);
    expect(memoryChars("清迈😀ab")).toBe(5);
    expect(AI_UNIT_SERVICES).toContain("sandbox");
  });
});

describe("command effects", () => {
  const run = async () => ({ ok: true as const, data: {} });
  test("draft joins read and write, and toModelOutput is optional", () => {
    expect(["read", "draft", "write"].every(isCommandEffect)).toBe(true);
    expect(isCommandEffect("publish")).toBe(false);
    const args = { type: "map" as const, fields: {} };
    expect(isCommandSpec({ doc: "d", effect: "read", args, run })).toBe(true);
    expect(isCommandSpec({ doc: "d", effect: "write", args, run })).toBe(true);
    expect(isCommandSpec({ doc: "d", effect: "draft", args, run, toModelOutput: () => "3 drafts" })).toBe(true);
    expect(isCommandSpec({ doc: "d", effect: "draft", args, run, toModelOutput: "3 drafts" })).toBe(false);
    expect(isCommandSpec({ doc: "d", effect: "publish", args, run })).toBe(false);
    expect(commandDescriptorOf({ doc: "d", effect: "draft", args })).toEqual({ doc: "d", effect: "draft", args });
  });
});
