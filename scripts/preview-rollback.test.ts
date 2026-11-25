import { expect, test } from "vitest";
import { type Check, expectedOf, type Machine, rollbackTarget, switchTo } from "./preview-rollback.ts";

const old = "a".repeat(40);
const next = "b".repeat(40);
const now = () => new Date(0);
const passed: Check = { ok: true, failed: null, problem: null };
const failed: Check = { ok: false, failed: "version", problem: "wrong commit" };

function machine(live: string, bad: readonly string[]): Machine {
  return {
    releases: () => [old, next],
    live: () => live,
    expected: (name) => expectedOf(name, undefined),
    async activate(name) {
      live = name;
      return true;
    },
    async check({ name }) {
      expect(name).toBe(live);
      return bad.includes(name) ? failed : passed;
    },
  };
}

test("the way back is the retained release that was live before this switch", () => {
  expect(rollbackTarget({ release: next, live: old, releases: [old, next] })).toBe(old);
  expect(rollbackTarget({ release: next, live: old, releases: [next] })).toBeNull();
  expect(rollbackTarget({ release: next, live: next, releases: [old, next] })).toBeNull();
});

test("a healthy candidate stays live", async () => {
  const result = await switchTo(next, machine(old, []), now);
  expect(result).toMatchObject({ state: "live", live: { name: next }, rolledBack: false, check: passed });
});

test.each([
  { bad: [next], state: "rolled-back", check: passed },
  { bad: [old, next], state: "rolled-back-unhealthy", check: failed },
])("a version mismatch reports $state after checking the previous release", async ({ bad, state, check }) => {
  const result = await switchTo(next, machine(old, bad), now);
  expect(result).toMatchObject({ state, live: { name: old }, rolledBack: true, check: failed, rollback: { check } });
});

test("a reset or explicit redeploy of the same release never starts an earlier one", async () => {
  const reset = await switchTo(next, machine(old, [next]), now, { rollback: false });
  const redeploy = await switchTo(next, machine(next, [next]), now);
  for (const result of [reset, redeploy]) {
    expect(result).toMatchObject({ state: "no-way-back", live: { name: next }, rolledBack: false });
  }
});

test("rechecking an interrupted switch can still go back to its original release", async () => {
  const result = await switchTo(next, machine(next, [next]), now, { rollback: true, originalLive: old });
  expect(result).toMatchObject({ state: "rolled-back", live: { name: old }, replaced: { name: old } });
});
