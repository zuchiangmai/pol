import { afterEach, expect, test, vi } from "vitest";
import { startTurnTiming } from "../src/turn-timing.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("host timing is opt-in", () => {
  vi.stubEnv("POL_AGENT_TIMING", "0");
  const output = vi.spyOn(console, "info").mockImplementation(() => {});
  startTurnTiming("sender", 1).finish("done");
  expect(output).not.toHaveBeenCalled();
});

test("each turn records bounded labels, monotonic durations and a single terminal event", () => {
  vi.stubEnv("POL_AGENT_TIMING", "1");
  const output = vi.spyOn(console, "info").mockImplementation(() => {});
  let now = 25;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const turn = startTurnTiming("sensitive-account", 3, 10);
  now += 20;
  turn.mark("execution");
  turn.mark("tool", { operation: "https://sensitive-link", reason: "sensitive-prompt" });
  turn.finish("failed");
  turn.finish("done");
  turn.mark("saved");
  expect(JSON.stringify(output.mock.calls)).not.toContain("sensitive");
  const events = output.mock.calls.map(([line]) => JSON.parse(line));
  expect(events.map(({ stage }) => stage)).toEqual(["received", "execution", "tool", "end"]);
  expect(events[1].ms).toBe(35);
  expect(events[3].outcome).toBe("failed");
  expect(new Set(events.map(({ turn }) => turn)).size).toBe(1);
});
