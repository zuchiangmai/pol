// preview-job.ts: what the preview's deploy job decides. Whether a commit
// that passed CI on main is deployed or skipped, and what a run started by
// hand does with the commit it was given, fed with a history of commits
// written out here; what deploy/polis.exe.xyz/job.sh does with the answers, on
// a stand-in machine, is in preview-deploy.test.ts.

import { expect, test } from "vitest";
import { type BackupStatus, STATUS_FILE } from "./data-backup.ts";
import { BACKUP_STATUS, checkedOnRecord, forward, type History, manual, passed, type Report, summary } from "./preview-job.ts";
import type { Check, ReleaseCommit, Result } from "./preview-rollback.ts";

// main: M1 <- M2 <- M3 <- M4 <- M5, where M5 merges Y1, a commit made off M2.
// And a branch off M2 that never reached main: M2 <- X1.
const M1 = "1".repeat(40);
const M2 = "2".repeat(40);
const M3 = "3".repeat(40);
const M4 = "4".repeat(40);
const M5 = "5".repeat(40);
const Y1 = "d".repeat(40);
const X1 = "e".repeat(40);
const parents: Record<string, readonly string[]> = { [M1]: [], [M2]: [M1], [M3]: [M2], [M4]: [M3], [M5]: [M4, Y1], [Y1]: [M2], [X1]: [M2] };
const MAIN = M5;
// M1 is older than the release build: its tree has no deploy/polis.exe.xyz/build.sh.
const BUILDABLE = new Set([M2, M3, M4, M5, Y1, X1]);

/** The history a checkout of main has: these commits, and main at M5. */
const history: History = {
  onMain: (commit) => history.contains(MAIN, commit),
  contains(newer, older) {
    return newer === older || (parents[newer] ?? []).some((parent) => history.contains(parent, older));
  },
  resolve(name) {
    const found = Object.keys(parents).filter((commit) => commit.startsWith(name));
    return found.length === 1 ? (found[0] ?? null) : null;
  },
  has: (commit, path) => path === "deploy/polis.exe.xyz/build.sh" && BUILDABLE.has(commit),
};

const release = (commit: string): ReleaseCommit => ({ name: commit, commit });

test("a commit newer than the live one is deployed", () => {
  expect(forward(M3, release(M2), history, true)).toEqual({
    action: "deploy",
    why: `${M3} is newer than ${M2}, which is live`,
  });
});

test("the commit that is live already, its passed check on record, is skipped", () => {
  expect(forward(M3, release(M3), history, true)).toEqual({ action: "skip", why: `${M3} is live already` });
});

test("the commit that is live already, with no passed check of it on record, is checked again, not skipped: nothing is switched", () => {
  // A deploy stopped between its switch and the end of its check (the job's timeout, the runner restarted) left it so.
  const why = (commit: string) =>
    `${commit} is live, but nothing on the machine says it passed its check: it is checked again, and nothing is switched`;

  expect(forward(M3, release(M3), history, false)).toEqual({ action: "check", release: M3, why: why(M3) });
  // Made live before this pipeline: a short name, no record of a check either.
  const old: ReleaseCommit = { name: M3.slice(0, 8), commit: null };
  expect(forward(M3, old, history, false)).toEqual({ action: "check", release: old.name, why: why(M3) });
});

test("a commit the live one contains is skipped even when the live one has no passed check on record, and the skip says so", () => {
  expect(forward(M2, release(M4), history, false)).toEqual({
    action: "skip",
    why: `${M4}, which is live, already contains ${M2}; no passed check of ${M4} is on record, so this run says nothing of its health`,
  });
});

test("what the last switch left vouches for the live release only when it says that release passed its check and was left live", () => {
  const live = switched("live", PASSED, null, M3);
  expect(checkedOnRecord(live, M3)).toBe(true);
  expect(checkedOnRecord(null, M3)).toBe(false);
  // Another release live since: this record is not about it.
  expect(checkedOnRecord(live, M2)).toBe(false);
  expect(checkedOnRecord({ ...live, live: release(M2) }, M3)).toBe(false);
  // Gone back to M2, which passed; M3 failed.
  const back = switched("rolled-back", WRONG_VERSION, { to: release(M2), check: PASSED }, M2);
  expect(checkedOnRecord(back, M2)).toBe(true);
  expect(checkedOnRecord(back, M3)).toBe(false);
  expect(checkedOnRecord(switched("rolled-back-unhealthy", WRONG_VERSION, { to: release(M2), check: WRONG_VERSION }, M2), M2)).toBe(false);
  expect(checkedOnRecord(switched("no-way-back", WRONG_VERSION, null, M3), M3)).toBe(false);
  // The activation stopped before the switch: M2 stayed live, and this run checked nothing of it.
  expect(checkedOnRecord(switched("unchanged", WRONG_VERSION, null, M2), M2)).toBe(false);
});

test("a commit the live one already contains is skipped: CI of an older commit finished after a newer one was deployed", () => {
  expect(forward(M2, release(M4), history, true)).toEqual({
    action: "skip",
    why: `${M4}, which is live, already contains ${M2}`,
  });
});

test("a commit the live one already contains is skipped when the checkout's main is behind the live release: what a re-run finds", () => {
  // actions/checkout leaves origin/main at the run's own GITHUB_SHA (main's tip when the run's event came, which
  // a re-run keeps), not at main's newest commit; the newer commits are in the history all the same.
  const pinned: History = { ...history, onMain: (commit) => history.contains(M2, commit) };

  expect(forward(M2, release(M4), pinned, true)).toEqual({ action: "skip", why: `${M4}, which is live, already contains ${M2}` });
  expect(forward(M1, release(M5), pinned, true)).toEqual({ action: "skip", why: `${M5}, which is live, already contains ${M1}` });
});

test("on a machine where nothing is live, the commit is deployed", () => {
  expect(forward(M1, null, history, true)).toEqual({ action: "deploy", why: `nothing is live; ${M1} is deployed` });
});

test("a release made before 2026-11-25 is named by a short SHA and has no stamp: its commit is found in the history by that name", () => {
  const old: ReleaseCommit = { name: M2.slice(0, 8), commit: null };

  expect(forward(M3, old, history, true)).toEqual({ action: "deploy", why: `${M3} is newer than ${M2}, which is live` });
  expect(forward(M1, old, history, true)).toEqual({ action: "skip", why: `${M2}, which is live, already contains ${M1}` });
});

test("a live release the checkout has no commit of is replaced, even by an older commit", () => {
  // Deployed by hand: from a commit that was never pushed, or an old release whose short name is no commit here.
  const unknown = "f".repeat(40);

  expect(forward(M1, release(unknown), history, true)).toEqual({
    action: "deploy",
    why: `${unknown}, which is live, is no commit this checkout has; ${M1} is deployed`,
  });
  expect(forward(M1, { name: "0ld0ld0", commit: null }, history, true)).toEqual({
    action: "deploy",
    why: `0ld0ld0, which is live, is no commit this checkout has; ${M1} is deployed`,
  });
});

test("a live release deployed by hand from a branch is replaced by a commit of main it does not contain, and kept over one it contains", () => {
  // X1 is off M2, never merged.
  expect(forward(M3, release(X1), history, true)).toEqual({
    action: "deploy",
    why: `${X1}, which is live, does not contain ${M3}; ${M3} is deployed`,
  });
  expect(forward(M1, release(X1), history, true)).toEqual({ action: "skip", why: `${X1}, which is live, already contains ${M1}` });
});

test("of two commits on main where neither contains the other (one came in by a merge), the one CI just passed is deployed", () => {
  expect(forward(M3, release(Y1), history, true)).toEqual({
    action: "deploy",
    why: `${Y1}, which is live, does not contain ${M3}; ${M3} is deployed`,
  });
  // The merge contains both.
  expect(forward(Y1, release(M5), history, true)).toEqual({ action: "skip", why: `${M5}, which is live, already contains ${Y1}` });
});

test("a commit that is not on main is refused, whatever is live", () => {
  const why = `${X1} is not on main: the preview runs only what main has`;

  expect(forward(X1, release(M1), history, true)).toEqual({ action: "refuse", why });
  expect(forward(X1, release(X1), history, true)).toEqual({ action: "refuse", why });
  expect(forward(X1, null, history, true)).toEqual({ action: "refuse", why });
});

// ---- a run started by hand ----------------------------------------------------

test("by hand, a commit that is not on main is refused: one of a pull request's branch, or none the repository has", () => {
  expect(manual(X1, [M2, M3], history)).toEqual({
    action: "refuse",
    why: `${X1} is not on main: the preview runs only what main has. A pull request's own commits are not on main once it is merged; the commit its merge made on main is`,
  });
  const unknown = "f".repeat(40);
  expect(manual(unknown, [M2, M3], history)).toEqual({
    action: "refuse",
    why: `${unknown} is no commit of this repository: give the full SHA of a commit on main`,
  });
});

test("by hand, a commit on main whose release is kept on the machine is made live from it, with no build: older than the live one too", () => {
  // M2 is older than M3, which the automatic deploy would never go back to.
  expect(manual(M2, [M2, M3, M4], history)).toEqual({
    action: "switch",
    release: M2,
    why: `the release of ${M2} is kept on the machine: it is made live, nothing is built`,
  });
});

test("by hand, a commit on main whose release is no longer on the machine is built first", () => {
  expect(manual(M2, [M3, M4], history)).toEqual({
    action: "build",
    why: `${M2} is on main and its release is not kept on the machine: it is built first, then installed`,
  });
  // With nothing on the machine yet.
  expect(manual(M5, [], history).action).toBe("build");
});

test("by hand, a release made before 2026-11-25 and kept under a short SHA is the commit's release: made live, not built", () => {
  const short = M1.slice(0, 8);
  expect(manual(M1, ["0ld0ld0", short, M3], history)).toEqual({
    action: "switch",
    release: short,
    why: `the release of ${M1} is kept on the machine, as ${short}: it is made live, nothing is built`,
  });
  // A short name that the history cannot tell apart, or that stands for another commit, is not it.
  const ambiguous: History = { ...history, resolve: (name) => (name === short ? null : history.resolve(name)) };
  expect(manual(M1, [short], ambiguous).action).not.toBe("switch");
  expect(manual(M2, [M2.slice(0, 8).replace(/2$/, "1")], history).action).toBe("build");
});

test("by hand, a commit on main that is older than the release build and not kept is refused before a build that could not be made", () => {
  expect(manual(M1, [M3], history)).toEqual({
    action: "refuse",
    why: `${M1} is on main, but its release is not kept on the machine and it cannot be built: its tree is older than deploy/polis.exe.xyz/build.sh`,
  });
});

// ---- the run summary ----------------------------------------------------------

const NOW = new Date("2026-11-25T12:00:00.000Z");
const PASSED: Check = { ok: true, failed: null, problem: null };
const WRONG_VERSION: Check = {
  ok: false,
  failed: "version",
  problem: `https://polis.exe.xyz/version.json: built from ${M2}, expected ${M3}`,
};

/** A backup made `hours` before NOW, by a run that worked. */
const backup = (hours: number): BackupStatus => {
  const at = new Date(NOW.getTime() - hours * 3_600_000).toISOString();
  return { at, ok: true, error: null, snapshot: "20261125T030000Z", snapshotAt: at, kept: 7 };
};

const switched = (
  state: Result["state"],
  check: Check,
  rollback: Result["rollback"],
  live: string,
  more: Partial<Result> = {},
): Result => ({
  at: NOW.toISOString(),
  state,
  deployed: release(M3),
  replaced: release(M2),
  live: release(live),
  check,
  rolledBack: state === "rolled-back" || state === "rolled-back-unhealthy",
  rollback,
  noRollback: false,
  ...more,
});

const report = (outcome: Report["outcome"], live: string | null, more: Partial<Report> = {}): Report => ({
  commit: M3,
  trigger: "automatic, after CI passed on main: https://github.com/o/r/actions/runs/101",
  outcome,
  live: live === null ? null : release(live),
  artifact: "pol-release-3333 deleted",
  backup: backup(5),
  now: NOW,
  ...more,
});

/** The row of the summary's table that starts with this name: what it says. */
function row(text: string, name: string): string {
  const found = text.split("\n").find((line) => line.startsWith(`| ${name} |`));
  if (found === undefined) throw new Error(`the summary has no row ${name}:\n${text}`);
  return found.slice(`| ${name} |`.length, -1).trim();
}

test("a deploy that went live says which commit it deployed, what it replaced, that the check passed and nothing was rolled back", () => {
  const done = report({ kind: "switched", result: switched("live", PASSED, null, M3), status: 0 }, M3);
  const text = summary(done);

  expect(text.split("\n")[0]).toBe(`### Preview: new release live: ${M3}`);
  expect(row(text, "Run")).toBe("automatic, after CI passed on main: https://github.com/o/r/actions/runs/101");
  expect(row(text, "Deployed")).toBe(`\`${M3}\``);
  expect(row(text, "Replaced")).toBe(`\`${M2}\``);
  expect(row(text, "Live now")).toBe(`\`${M3}\``);
  expect(row(text, "Check")).toBe("passed");
  expect(row(text, "Rolled back")).toBe("no");
  expect(row(text, "Release artifact")).toBe("pol-release-3333 deleted");
  expect(passed(done.outcome)).toBe(true);
});

test("a deploy that was rolled back says so, why, and how the release gone back to fared; the run is red", () => {
  const back = switched("rolled-back", WRONG_VERSION, { to: release(M2), check: PASSED }, M2);
  const done = report({ kind: "switched", result: back, status: 1 }, M2);
  const text = summary(done);

  expect(text.split("\n")[0]).toContain(`### Preview: rolled back and healthy: ${M2} is live again`);
  expect(row(text, "Deployed")).toBe(`\`${M3}\``);
  expect(row(text, "Live now")).toBe(`\`${M2}\``);
  expect(row(text, "Check")).toBe(`failed at version: https://polis.exe.xyz/version.json: built from ${M2}, expected ${M3}`);
  expect(row(text, "Rolled back")).toBe(`yes, to \`${M2}\`, which passed`);
  expect(passed(done.outcome)).toBe(false);
  // And when going back did not help either.
  const worse = switched("rolled-back-unhealthy", WRONG_VERSION, { to: release(M2), check: WRONG_VERSION }, M2);
  expect(row(summary(report({ kind: "switched", result: worse, status: 1 }, M2)), "Rolled back")).toBe(
    `yes, to \`${M2}\`, which failed too: version: https://polis.exe.xyz/version.json: built from ${M2}, expected ${M3}`,
  );
});

test("a run is red whenever a rollback happened or the deploy did not exit cleanly, whatever else is said", () => {
  const back = switched("rolled-back", WRONG_VERSION, { to: release(M2), check: PASSED }, M2);

  // Even should install.sh exit 0 after a rollback.
  expect(passed({ kind: "switched", result: back, status: 0 })).toBe(false);
  // Live and passed, but the old releases could not be removed: install.sh exits 1.
  const live = switched("live", PASSED, null, M3);
  expect(passed({ kind: "switched", result: live, status: 1 })).toBe(false);
  expect(summary(report({ kind: "switched", result: live, status: 1 }, M3)).split("\n")[0]).toBe(
    `### Preview: new release live: ${M3}, but the deploy exited 1 after its check (see the log)`,
  );
  expect(passed({ kind: "stopped", why: "too little room" })).toBe(false);
});

test("a deploy of the release that is live already switches nothing: when it fails, it says it stays live, not that there was nowhere to go back", () => {
  const again = switched("no-way-back", WRONG_VERSION, null, M3, { replaced: release(M3) });
  const done = report({ kind: "switched", result: again, status: 1 }, M3);
  const text = summary(done);

  expect(text.split("\n")[0]).toContain(
    `### Preview: unhealthy, and live already before this run, so nothing was switched: ${M3} is still live`,
  );
  expect(row(text, "Replaced")).toBe(`\`${M3}\``);
  expect(row(text, "Rolled back")).toBe("no: it was live already before this run, so nothing was switched");
  expect(passed(done.outcome)).toBe(false);
  // The release before it, when the first release on the machine fails.
  const first = switched("no-way-back", WRONG_VERSION, null, M3, { replaced: null });
  expect(row(summary(report({ kind: "switched", result: first, status: 1 }, M3)), "Rolled back")).toBe(
    "no: there was no earlier release to go back to",
  );
  // A run told not to go back (reset.sh's; the deploy job never is).
  const told = switched("no-way-back", WRONG_VERSION, null, M3, { noRollback: true });
  expect(row(summary(report({ kind: "switched", result: told, status: 1 }, M3)), "Rolled back")).toBe(
    "no: this run was told not to (--no-rollback)",
  );
});

test("a check of the release that was live already, which passes, is green and says nothing was switched", () => {
  const again = switched("live", PASSED, null, M3, { replaced: release(M3) });
  const done = report({ kind: "switched", result: again, status: 0 }, M3);
  const text = summary(done);

  expect(text.split("\n")[0]).toBe(`### Preview: live already before this run, and passed its check again: ${M3}; nothing was switched`);
  expect(row(text, "Check")).toBe("passed");
  expect(row(text, "Rolled back")).toBe("no");
  expect(passed(done.outcome)).toBe(true);
});

test("a skipped run is green and still says what is live", () => {
  const done = report({ kind: "skipped", why: `${M4}, which is live, already contains ${M3}` }, M4);
  const text = summary(done);

  expect(text.split("\n")[0]).toBe(`### Preview: skipped, ${M4}, which is live, already contains ${M3}`);
  expect(row(text, "Deployed")).toBe("nothing");
  expect(row(text, "Live now")).toBe(`\`${M4}\``);
  expect(row(text, "Check")).toBe("not run");
  expect(row(text, "Rolled back")).toBe("no");
  expect(passed(done.outcome)).toBe(true);
});

test("a run that stopped before the switch is red, says why, and that the live release is as it was", () => {
  const done = report({ kind: "stopped", why: "the sudo rights of pol-deploy are out of date" }, M2);
  const text = summary(done);

  expect(text.split("\n")[0]).toBe("### Preview: stopped before the switch: the sudo rights of pol-deploy are out of date");
  expect(row(text, "Deployed")).toBe("nothing");
  expect(row(text, "Live now")).toBe(`\`${M2}\``);
  expect(passed(done.outcome)).toBe(false);
  expect(row(summary({ ...done, live: null }), "Live now")).toBe("nothing");
});

test("a live release made before 2026-11-25 is named by its short SHA", () => {
  const done = report({ kind: "skipped", why: "…" }, null, { live: { name: "5854a0c9", commit: null } });

  expect(row(summary(done), "Live now")).toBe("`5854a0c9`");
});

test("a run started by hand with a commit it refuses is red, says why first, and that nothing was deployed", () => {
  const why = `${X1} is not on main: the preview runs only what main has`;
  const done = report({ kind: "refused", why }, M3, {
    commit: X1,
    trigger: "by hand (Run workflow), started by @someone: https://github.com/o/r/actions/runs/202",
  });
  const text = summary(done);

  expect(text.split("\n")[0]).toBe(`### Preview: refused: ${why}`);
  expect(row(text, "Run")).toBe("by hand (Run workflow), started by @someone: https://github.com/o/r/actions/runs/202");
  expect(row(text, "Commit")).toBe(`\`${X1}\``);
  expect(row(text, "Deployed")).toBe("nothing");
  expect(row(text, "Live now")).toBe(`\`${M3}\``);
  expect(row(text, "Check")).toBe("not run");
  expect(passed(done.outcome)).toBe(false);
});

test("the release a run started by hand made live, kept under a short SHA, is named as the deployed one", () => {
  const old: ReleaseCommit = { name: M1.slice(0, 8), commit: null };
  const back = { ...switched("live", PASSED, null, M1), deployed: old, replaced: release(M3), live: old };
  const text = summary(report({ kind: "switched", result: back, status: 0 }, null, { commit: M1, live: old }));

  expect(text.split("\n")[0]).toBe(`### Preview: new release live: ${old.name}`);
  expect(row(text, "Deployed")).toBe(`\`${old.name}\``);
  expect(row(text, "Replaced")).toBe(`\`${M3}\``);
});

test("the newest backup's age is said; older than two days, or missing, with a warning", () => {
  const said = (status: BackupStatus | null): string =>
    row(summary(report({ kind: "skipped", why: "…" }, M3, { backup: status })), "Newest backup");

  expect(said(backup(5))).toBe(`5 h old (${backup(5).snapshotAt})`);
  expect(said(backup(48))).toBe(`48 h old (${backup(48).snapshotAt})`);
  expect(said(backup(49))).toBe(`⚠️ 2 days old, older than two days (${backup(49).snapshotAt})`);
  expect(said(backup(24 * 9))).toBe(`⚠️ 9 days old, older than two days (${backup(24 * 9).snapshotAt})`);
  expect(said(backup(0.5))).toBe(`30 min old (${backup(0.5).snapshotAt})`);
  expect(said(null)).toBe("⚠️ none: the machine has no readable backup status (/srv/pol-backups/last.json)");
  const never: BackupStatus = { at: NOW.toISOString(), ok: false, error: "no room", snapshot: null, snapshotAt: null, kept: 0 };
  expect(said(never)).toBe(`⚠️ none: no snapshot was ever made; the last run, at ${NOW.toISOString()}, made none: no room`);
});

test("a backup run that failed is said beside the newest snapshot, which may still be recent", () => {
  const failed: BackupStatus = { ...backup(20), at: NOW.toISOString(), ok: false, error: "disk full" };

  expect(row(summary(report({ kind: "skipped", why: "…" }, M3, { backup: failed })), "Newest backup")).toBe(
    `20 h old (${failed.snapshotAt}); the last run, at ${NOW.toISOString()}, made none: disk full`,
  );
});

test("the backup status is the file data-backup.ts writes", () => {
  expect(BACKUP_STATUS).toBe(`/srv/pol-backups/${STATUS_FILE}`);
});
