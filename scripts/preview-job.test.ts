import { expect, test } from "vitest";
import {
  type Artifact,
  excludedFailedCommits,
  executePreviewJob,
  forward,
  type History,
  latestVerified,
  manual,
  type PreviewJobDeps,
  type VerifiedRun,
} from "./preview-job.ts";
import type { Result } from "./preview-rollback.ts";
import { findReleaseRunId } from "./prod-gate.ts";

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

function liveResult(commit: string, replaced: string | null): Result {
  return {
    at: "2026-12-23T00:00:00.000Z",
    state: "live",
    deployed: { name: commit, commit },
    replaced: replaced === null ? null : { name: replaced, commit: replaced },
    live: { name: commit, commit },
    check: { ok: true, failed: null, problem: null },
    rolledBack: false,
    rollback: null,
    noRollback: false,
  };
}

function rolledBackResult(deployedCommit: string, restoredCommit: string): Result {
  return {
    at: "2026-12-23T00:00:00.000Z",
    state: "rolled-back",
    deployed: { name: deployedCommit, commit: deployedCommit },
    replaced: { name: restoredCommit, commit: restoredCommit },
    live: { name: restoredCommit, commit: restoredCommit },
    check: { ok: false, failed: "smoke", problem: "502 Bad Gateway" },
    rolledBack: true,
    rollback: {
      to: { name: restoredCommit, commit: restoredCommit },
      check: { ok: true, failed: null, problem: null },
    },
    noRollback: false,
  };
}

function createPreviewHarness(initial: {
  readonly live?: string | null;
  readonly kept?: readonly string[];
  readonly ciRuns: readonly VerifiedRun[];
  readonly brokenCommits?: readonly string[];
}) {
  let live: string | null = initial.live ?? null;
  const keptSet = new Set<string>(initial.kept ?? (live ? [live] : []));
  let lastResult: Result | null = live ? liveResult(live, null) : null;
  let pendingSwitch = false;
  const failedSet = new Set<string>();
  const broken = new Set<string>(initial.brokenCommits ?? []);
  const artifactsByRun = new Map<number, Artifact>();
  let nextArtifactId = 1000;

  for (const run of initial.ciRuns) {
    nextArtifactId += 1;
    artifactsByRun.set(run.id, {
      id: nextArtifactId,
      name: `pol-release-${run.commit}`,
      expired: false,
    });
  }

  const addRunArtifact = (runId: number, commit: string): Artifact => {
    nextArtifactId += 1;
    const artifact: Artifact = { id: nextArtifactId, name: `pol-release-${commit}`, expired: false };
    artifactsByRun.set(runId, artifact);
    return artifact;
  };

  const summaries: string[][] = [];

  const deps: PreviewJobDeps = {
    history,
    kept: () => [...keptSet],
    liveRelease: () => live,
    readResult: () => lastResult,
    clearResult: () => {
      lastResult = null;
    },
    hasPendingSwitch: () => pendingSwitch,
    readFailedReleases: () => new Set(failedSet),
    clearFailedRelease: (commit) => failedSet.delete(commit),
    recentRuns: async () => initial.ciRuns,
    artifactFor: async (run) => {
      const found = artifactsByRun.get(run.id);
      return found && found.name === `pol-release-${run.commit}` && !found.expired ? found : undefined;
    },
    forget: async (artifact) => {
      if (!artifact) return;
      for (const [runId, entry] of artifactsByRun.entries()) {
        if (entry.id === artifact.id) artifactsByRun.delete(runId);
      }
    },
    allowed: () => true,
    switchRelease: (release) => {
      const commit = history.resolve(release) ?? release;
      if (broken.has(commit) && live !== null && live !== commit) {
        lastResult = rolledBackResult(commit, live);
        failedSet.add(commit);
        return 1;
      }
      const prev = live;
      live = commit;
      lastResult = liveResult(commit, prev);
      pendingSwitch = false;
      failedSet.delete(commit);
      return 0;
    },
    installRelease: async (commit) => {
      keptSet.add(commit);
      if (broken.has(commit) && live !== null && live !== commit) {
        lastResult = rolledBackResult(commit, live);
        failedSet.add(commit);
        return { status: 1, installed: true };
      }
      const prev = live;
      live = commit;
      lastResult = liveResult(commit, prev);
      pendingSwitch = false;
      failedSet.delete(commit);
      return { status: 0, installed: true };
    },
    backupAge: () => "1 h",
    summarize: (lines) => {
      summaries.push(lines);
    },
    env: {
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: "zuchiangmai/pol",
      GITHUB_ACTOR: "operator",
    },
  };

  const getProdGateJson = async <T>(path: string): Promise<T> => {
    const url = new URL(path, "https://api.github.test");
    if (url.pathname === "/actions/workflows/ci.yml/runs") {
      const headSha = url.searchParams.get("head_sha");
      return {
        workflow_runs: initial.ciRuns
          .filter((run) => run.commit === headSha)
          .map((run) => ({
            id: run.id,
            head_sha: run.commit,
            head_branch: "main",
            event: "push",
            status: "completed",
            conclusion: "success",
            path: ".github/workflows/ci.yml",
          })),
      } as T;
    }
    const runMatch = /^\/actions\/runs\/(\d+)\/artifacts$/.exec(url.pathname);
    if (runMatch) {
      const runId = Number(runMatch[1]);
      const found = artifactsByRun.get(runId);
      return { artifacts: found ? [found] : [] } as T;
    }
    throw new Error(`Unexpected path: ${path}`);
  };

  return {
    deps,
    artifactsByRun,
    addRunArtifact,
    setPendingSwitch: (value: boolean) => {
      pendingSwitch = value;
    },
    prodReleaseRunId: (commit: string) => findReleaseRunId(commit, getProdGateJson),
    summaries,
  };
}

test("automatic preview deploy, skip, and recheck keep CI pol-release-<sha> artifacts promotable by prod-gate", async () => {
  const ciRuns: VerifiedRun[] = [
    { id: 102, commit: newer },
    { id: 101, commit: older },
  ];
  const harness = createPreviewHarness({ live: base, ciRuns });

  expect(await executePreviewJob("automatic", newer, 102, harness.deps)).toBe(0);
  expect(harness.deps.liveRelease()).toBe(newer);
  expect(await harness.prodReleaseRunId(newer)).toBe(102);

  expect(await executePreviewJob("automatic", newer, 102, harness.deps)).toBe(0);
  expect(await harness.prodReleaseRunId(newer)).toBe(102);

  harness.setPendingSwitch(true);
  expect(await executePreviewJob("automatic", newer, 102, harness.deps)).toBe(0);
  expect(await harness.prodReleaseRunId(newer)).toBe(102);

  expect(await executePreviewJob("automatic", older, 101, harness.deps)).toBe(0);
  expect(await harness.prodReleaseRunId(newer)).toBe(102);
  expect(await harness.prodReleaseRunId(older)).toBe(101);
});

test("when a newer automatic candidate fails smoke and rolls back, its failed artifact is discarded while the healthy trigger artifact stays available for fallback", async () => {
  const ciRuns: VerifiedRun[] = [
    { id: 102, commit: newer },
    { id: 101, commit: older },
  ];
  const harness = createPreviewHarness({ live: base, ciRuns, brokenCommits: [newer] });

  expect(await executePreviewJob("automatic", older, 101, harness.deps)).toBe(1);
  expect(harness.deps.liveRelease()).toBe(base);
  expect(await harness.prodReleaseRunId(newer)).toBeNull();
  expect(await harness.prodReleaseRunId(older)).toBe(101);

  expect(await executePreviewJob("automatic", newer, 102, harness.deps)).toBe(0);
  expect(harness.deps.liveRelease()).toBe(older);
  expect(await harness.prodReleaseRunId(older)).toBe(101);

  const singleBroken = createPreviewHarness({
    live: base,
    ciRuns: [{ id: 202, commit: newer }],
    brokenCommits: [newer],
  });
  expect(await executePreviewJob("automatic", newer, 202, singleBroken.deps)).toBe(1);
  singleBroken.addRunArtifact(202, newer);
  expect(await executePreviewJob("automatic", newer, 202, singleBroken.deps)).toBe(0);
  expect(singleBroken.artifactsByRun.has(202)).toBe(false);
});

test("manual preview dispatch cleans up only its temporary workflow_dispatch artifact without deleting CI release artifacts", async () => {
  const ciRuns: VerifiedRun[] = [{ id: 102, commit: newer }];
  const harness = createPreviewHarness({ live: base, kept: [base], ciRuns });
  harness.addRunArtifact(999, newer);

  expect(harness.artifactsByRun.has(999)).toBe(true);
  expect(await executePreviewJob("manual", newer, 999, harness.deps)).toBe(0);
  expect(harness.deps.liveRelease()).toBe(newer);
  expect(harness.artifactsByRun.has(999)).toBe(false);
  expect(await harness.prodReleaseRunId(newer)).toBe(102);
});
