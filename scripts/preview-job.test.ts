import { expect, test } from "vitest";
import { excludedFailedCommits, forward, type History, latestVerified, manual, runsToDiscard } from "./preview-job.ts";

const base = "a".repeat(40);
const older = "b".repeat(40);
const newer = "c".repeat(40);
const fixed = "e".repeat(40);
const branch = "d".repeat(40);
const main = [base, older, newer, fixed];
const history: History = {
  onMain: (sha) => main.includes(sha),
  contains: (next, prev) => main.indexOf(next) >= main.indexOf(prev),
  resolve: (name) => [...main, branch].find((sha) => sha.startsWith(name)) ?? null,
};

test("an older CI completion still takes the newer verified release from main", () => {
  const lastArrival = { id: 3, commit: older };
  const expected = { id: 2, commit: newer };
  expect(latestVerified(lastArrival, [expected, { id: 4, commit: branch }, { id: 1, commit: base }], history)).toEqual(expected);
});

test("a late older CI run never re-selects a newer commit that previously failed and rolled back", () => {
  const failed = new Set([newer]);
  const lateOlder = { id: 3, commit: older };
  const runs = [{ id: 2, commit: newer }, lateOlder, { id: 1, commit: base }];
  const selected = latestVerified(lateOlder, runs, history, failed);
  expect(selected).toEqual(lateOlder);
  expect(excludedFailedCommits(lateOlder, runs, selected, history, failed)).toEqual([newer]);
  expect(forward(lateOlder.commit, older, history, true)).toBe("skip");
});

test("automatic selection advances to an intermediate healthy commit or a subsequent fix commit while skipping failed SHAs", () => {
  const failed = new Set([newer]);
  const runsWithIntermediate = [
    { id: 3, commit: newer },
    { id: 2, commit: older },
    { id: 1, commit: base },
  ];
  const intermediate = latestVerified({ id: 1, commit: base }, runsWithIntermediate, history, failed);
  expect(intermediate).toEqual({ id: 2, commit: older });
  expect(forward(older, base, history, true)).toBe("deploy");

  const fixRun = { id: 4, commit: fixed };
  const runsWithFix = [fixRun, ...runsWithIntermediate];
  const pickedFix = latestVerified(fixRun, runsWithFix, history, failed);
  expect(pickedFix).toEqual(fixRun);
  expect(excludedFailedCommits(fixRun, runsWithFix, pickedFix, history, failed)).toEqual([]);
  expect(forward(fixed, older, history, true)).toBe("deploy");
});

test("a duplicate automatic trigger for a failed commit falls back to the newest non-failed run or returns null", () => {
  const failed = new Set([newer]);
  const failedTrigger = { id: 5, commit: newer };
  expect(latestVerified(failedTrigger, [failedTrigger], history, failed)).toBeNull();
  expect(excludedFailedCommits(failedTrigger, [failedTrigger], null, history, failed)).toEqual([newer]);

  const fallback = latestVerified(failedTrigger, [failedTrigger, { id: 2, commit: older }], history, failed);
  expect(fallback).toEqual({ id: 2, commit: older });
  expect(excludedFailedCommits(failedTrigger, [failedTrigger, { id: 2, commit: older }], fallback, history, failed)).toEqual([newer]);
});

test("automatic deployment skips ancestors, rechecks an interrupted live commit, and refuses unknown ancestry", () => {
  expect(forward(older, newer, history, true)).toBe("skip");
  expect(forward(newer, older, history, true)).toBe("deploy");
  expect(forward(newer, newer, history, false)).toBe("check");
  expect(() => forward(older, "unknown", history, true)).toThrow(/ancestry/);
});

test("manual dispatch reuses an old retained release or requests a build, and rejects non-main input", () => {
  expect(manual(base, [newer, base.slice(0, 8)], history)).toBe(base.slice(0, 8));
  expect(manual(base, [newer], history)).toBeNull();
  expect(() => manual(branch, [branch], history)).toThrow(/main/);
  expect(() => manual("HEAD", [], history)).toThrow(/full SHA/);
});

test("artifact cleanup preserves live preview releases for production promotion and discards skipped, failed, and superseded runs", () => {
  const triggerOld = { id: 10, commit: older };
  const pickedNew = { id: 11, commit: newer };

  expect(
    runsToDiscard({
      outcome: "deployed",
      trigger: pickedNew,
      picked: pickedNew,
      switchedState: "live",
      installedOnDisk: true,
    }),
  ).toEqual([]);

  expect(
    runsToDiscard({
      outcome: "deployed",
      trigger: triggerOld,
      picked: pickedNew,
      switchedState: "live",
      installedOnDisk: true,
    }),
  ).toEqual([triggerOld]);

  for (const state of ["rolled-back", "rolled-back-unhealthy", "no-way-back", "unchanged"] as const) {
    expect(
      runsToDiscard({
        outcome: "deployed",
        trigger: pickedNew,
        picked: pickedNew,
        switchedState: state,
        installedOnDisk: true,
      }),
    ).toEqual([pickedNew]);
    expect(
      runsToDiscard({
        outcome: "deployed",
        trigger: triggerOld,
        picked: pickedNew,
        switchedState: state,
        installedOnDisk: true,
      }),
    ).toEqual([pickedNew, triggerOld]);
  }

  expect(
    runsToDiscard({
      outcome: "deployed",
      trigger: pickedNew,
      picked: pickedNew,
      switchedState: null,
      installedOnDisk: true,
    }),
  ).toEqual([pickedNew]);

  expect(
    runsToDiscard({
      outcome: "deployed",
      trigger: triggerOld,
      picked: pickedNew,
      switchedState: null,
      installedOnDisk: false,
    }),
  ).toEqual([triggerOld]);

  expect(runsToDiscard({ outcome: "failed-before", trigger: pickedNew })).toEqual([pickedNew]);

  expect(
    runsToDiscard({
      outcome: "skipped",
      trigger: triggerOld,
      picked: triggerOld,
      liveCommit: newer,
    }),
  ).toEqual([triggerOld]);

  expect(
    runsToDiscard({
      outcome: "skipped",
      trigger: triggerOld,
      picked: pickedNew,
      liveCommit: newer,
    }),
  ).toEqual([triggerOld]);

  expect(
    runsToDiscard({
      outcome: "skipped",
      trigger: pickedNew,
      picked: pickedNew,
      liveCommit: newer,
    }),
  ).toEqual([]);
});
