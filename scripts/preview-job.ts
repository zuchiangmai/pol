// What the preview's deploy job (.github/workflows/deploy-preview.yml) decides
// and says, on the machine, where deploy/polis.exe.xyz/job.sh asks it. It is
// run from the runner's checkout of main and needs nothing but Node and git:
// it imports Node's own modules and the committed scripts beside it.
//
//   node scripts/preview-job.ts forward <commit> --releases <dir> --live <link> --result <file> --git <checkout>
//       whether CI's release of <commit> is deployed over the live release
//       (forward below), in one line: `deploy: <why>`, `skip: <why>` or
//       `refuse: <why>`; or `check <release>: <why>`, when the commit is the
//       live release and <file> (.last-deploy.json) does not say it passed its
//       check (checkedOnRecord below). The history is the checkout's: main is
//       its origin/main, so it must have been fetched with its history (not
//       shallow). Exits 1, saying why, when the checkout cannot tell.
//   node scripts/preview-job.ts manual <commit> --releases <dir> --git <checkout>
//       what a run started by hand does with <commit> (manual below), in one
//       line: `switch <release>: <why>`, `build: <why>` or `refuse: <why>`.
//       The history is the checkout's, as for forward; the releases are the
//       directories in <dir>. Exits 1, saying why, when the checkout cannot tell.
//   node scripts/preview-job.ts summary <commit> --trigger <line> --releases <dir> --live <link>
//       --result <file> --backup <file> --artifact <line> [--release <name>]
//       (--skipped <why> | --refused <why> | --stopped <why> | --deployed <status>)
//       the run summary in Markdown (summary below). --deployed is install.sh
//       deploy's exit status; what it did is read from <file>
//       (.last-deploy.json), and when that holds no result of this commit the
//       run stopped before its switch: of the release <name>, which is the
//       commit unless given (a release kept under a short SHA). Exits 0 when
//       the run is green, 1 when it is red (passed below).
//   node scripts/preview-job.ts forget <artifact> --run <run id>
//       deletes the artifact of that name from that run (CI's, or the run's own build), through the REST API
//       at $GITHUB_API_URL, for $GITHUB_REPOSITORY, with $GITHUB_TOKEN (the
//       job's own token, which needs actions: write). Says in one line what
//       became of it; exits 1 when it could not be deleted.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import type { BackupStatus } from "./data-backup.ts";
import { type Check, expectedOf, type ReleaseCommit, type Result, said } from "./preview-rollback.ts";
import { FULL_SHA, parse } from "./version.ts";

/**
 * Where the preview's backup leaves the time and result of its last run:
 * STATUS_FILE under the backup root of deploy/polis.exe.xyz/pol-backup.service.
 * Written out, not imported: data-backup.ts loads node:sqlite.
 */
export const BACKUP_STATUS = "/srv/pol-backups/last.json";
/** A newest backup older than this is warned about. */
const BACKUP_DUE = 2 * 24 * 3_600_000;
/**
 * What builds a commit's release on a hosted runner: the commit's own script.
 * A commit made before it has none, and a page without a version document.
 */
export const BUILD = "deploy/polis.exe.xyz/build.sh";

/** What a checkout of main knows of commits. */
export interface History {
  /** Whether main is `commit` or contains it. */
  onMain(commit: string): boolean;
  /** Whether `newer` is `older` or contains it; false when the history lacks either. */
  contains(newer: string, older: string): boolean;
  /** The full SHA a short one stands for; null when the history has no single commit by it. */
  resolve(short: string): string | null;
  /** Whether the tree of `commit` has a file at `path`. */
  has(commit: string, path: string): boolean;
}

/** Whether a deploy goes ahead, and why, in one line. */
export type Decision =
  | { readonly action: "deploy"; readonly why: string }
  | { readonly action: "skip"; readonly why: string }
  /** The commit is the live release, `release`, whose passed check is not on record: it is checked again, as it is. */
  | { readonly action: "check"; readonly release: string; readonly why: string }
  | { readonly action: "refuse"; readonly why: string };

/**
 * Whether what the last switch left (.last-deploy.json) says that the release
 * named `live` passed its check and was left live: deployed and passed, or
 * gone back to and passed. A switch removes the file when it starts and writes
 * it when its check ends, so a deploy stopped in between (its timeout, its
 * runner restarted) leaves none for the release it made live. Nor is there one
 * for a release made live before the deploy job, or by `install.sh activate`
 * alone, or once a later run that stopped before its own switch removed it.
 */
export function checkedOnRecord(result: Result | null, live: string): boolean {
  if (result === null || result.live?.name !== live) return false;
  if (result.deployed.name === live) return result.state === "live" && result.check.ok;
  return result.state === "rolled-back" && result.rollback?.to.name === live && result.rollback.check.ok;
}

/**
 * Whether `commit`, which passed CI on main, is deployed over the release
 * that is `live`: an automatic deploy never moves the preview backwards.
 * CI runs of several commits finish in any order, so a commit is skipped when
 * the live release is that commit or already contains it, by ancestry in
 * the history, not by time. That is asked of the two commits alone, not of
 * main: the checkout's main is where the run's event left it (actions/checkout
 * sets origin/main to GITHUB_SHA, which a run again keeps), and the live
 * release may be newer than that. A live release that does not contain the
 * commit is replaced: one deployed by hand from a branch, or from a commit the
 * history does not have, goes once a commit of main it does not contain passes
 * CI. A commit that is not on main is refused, so nothing but main reaches the
 * preview.
 *
 * A run never ends green for the commit that is live without its passed check
 * on record (`checked`: checkedOnRecord of the live release). Then the live
 * release is checked again instead of skipped, and nothing is switched. A
 * commit the live release contains is skipped all the same, and the skip says
 * that nothing vouches for the live release.
 */
export function forward(commit: string, live: ReleaseCommit | null, history: History, checked: boolean): Decision {
  if (!history.onMain(commit)) return { action: "refuse", why: `${commit} is not on main: the preview runs only what main has` };
  if (live === null) return { action: "deploy", why: `nothing is live; ${commit} is deployed` };
  const known = live.commit ?? history.resolve(live.name);
  if (known === null || history.resolve(known) === null) {
    return { action: "deploy", why: `${known ?? live.name}, which is live, is no commit this checkout has; ${commit} is deployed` };
  }
  if (known === commit) {
    if (checked) return { action: "skip", why: `${commit} is live already` };
    return {
      action: "check",
      release: live.name,
      why: `${commit} is live, but nothing on the machine says it passed its check: it is checked again, and nothing is switched`,
    };
  }
  if (history.contains(known, commit)) {
    const unvouched = checked ? "" : `; no passed check of ${live.name} is on record, so this run says nothing of its health`;
    return { action: "skip", why: `${known}, which is live, already contains ${commit}${unvouched}` };
  }
  if (history.contains(commit, known)) return { action: "deploy", why: `${commit} is newer than ${known}, which is live` };
  return { action: "deploy", why: `${known}, which is live, does not contain ${commit}; ${commit} is deployed` };
}

// ---- a run started by hand ----------------------------------------------------

/** What a run started by hand does with the commit it was given. */
export type Manual =
  /** Its release is kept on the machine, as `release`: that is made live, and nothing is built. */
  | { readonly action: "switch"; readonly release: string; readonly why: string }
  /** It is not kept: a hosted runner builds its release, which is then installed and made live. */
  | { readonly action: "build"; readonly why: string }
  | { readonly action: "refuse"; readonly why: string };

/**
 * What a run started by hand (Run workflow, with a commit) does with
 * `commit`, given the names of the releases kept on the machine. It may move
 * the preview backwards: that is what it is for. Only main reaches the
 * preview, so a commit that is not on main is refused. A release kept on the
 * machine is made live as it is; another is built first, by the commit's own
 * build.sh, so a commit older than that script, and not kept, is refused
 * before a build that could not be made.
 */
export function manual(commit: string, releases: readonly string[], history: History): Manual {
  if (history.resolve(commit) === null) {
    return { action: "refuse", why: `${commit} is no commit of this repository: give the full SHA of a commit on main` };
  }
  if (!history.onMain(commit)) {
    return {
      action: "refuse",
      why: `${commit} is not on main: the preview runs only what main has. A pull request's own commits are not on main once it is merged; the commit its merge made on main is`,
    };
  }
  // Named by the full SHA; or, made before 2026-11-25, by a short one that stands for this commit alone.
  const short = (name: string): boolean => /^[0-9a-f]{4,39}$/.test(name) && commit.startsWith(name) && history.resolve(name) === commit;
  const release = releases.find((name) => name === commit) ?? releases.find(short);
  if (release === undefined) {
    if (!history.has(commit, BUILD)) {
      return {
        action: "refuse",
        why: `${commit} is on main, but its release is not kept on the machine and it cannot be built: its tree is older than ${BUILD}`,
      };
    }
    return { action: "build", why: `${commit} is on main and its release is not kept on the machine: it is built first, then installed` };
  }
  const as = release === commit ? "" : `, as ${release}`;
  return { action: "switch", release, why: `the release of ${commit} is kept on the machine${as}: it is made live, nothing is built` };
}

// ---- the run summary ----------------------------------------------------------

/** How a run ended on the machine. */
export type Outcome =
  /** Nothing was installed or switched, and that is right: the live release is that commit or contains it. */
  | { readonly kind: "skipped"; readonly why: string }
  /** A run started by hand was given a commit it does not put on the preview: nothing was built, installed or switched. */
  | { readonly kind: "refused"; readonly why: string }
  /** It stopped before the switch: nothing was switched. */
  | { readonly kind: "stopped"; readonly why: string }
  /** install.sh made the switch: what it left in .last-deploy.json, and its exit status. */
  | { readonly kind: "switched"; readonly result: Result; readonly status: number };

/** What the run summary is made of. */
export interface Report {
  /** The commit the run was for. */
  readonly commit: string;
  /** How the run started, in one line. */
  readonly trigger: string;
  readonly outcome: Outcome;
  /** The release live when the run ended; null when none is. */
  readonly live: ReleaseCommit | null;
  /** What became of the release's artifact, in one line. */
  readonly artifact: string;
  /** The backup's last.json; null when there is none, or it cannot be read. */
  readonly backup: BackupStatus | null;
  readonly now: Date;
}

/**
 * Whether the run ends green: skipped, or the release live and passed with a
 * clean exit. A rollback, of any kind, is red.
 */
export function passed(outcome: Outcome): boolean {
  if (outcome.kind === "skipped") return true;
  if (outcome.kind === "stopped" || outcome.kind === "refused") return false;
  return outcome.status === 0 && outcome.result.state === "live" && !outcome.result.rolledBack;
}

const named = (release: ReleaseCommit | null): string => {
  if (release === null) return "nothing";
  return release.commit === null || release.commit === release.name
    ? `\`${release.name}\``
    : `\`${release.name}\` (commit \`${release.commit}\`)`;
};
const why = (check: Check): string => (check.ok ? "passed" : `${check.failed}: ${check.problem}`);

function headline(outcome: Outcome): string {
  switch (outcome.kind) {
    case "skipped":
      return `skipped, ${outcome.why}`;
    case "refused":
      return `refused: ${outcome.why}`;
    case "stopped":
      return `stopped before the switch: ${outcome.why}`;
    case "switched": {
      const line = said(outcome.result);
      return outcome.result.state === "live" && outcome.status !== 0
        ? `${line}, but the deploy exited ${outcome.status} after its check (see the log)`
        : line;
    }
  }
}

function rolledBack(result: Result): string {
  const { rollback } = result;
  if (result.rolledBack && rollback !== null) {
    return rollback.check.ok
      ? `yes, to ${named(rollback.to)}, which passed`
      : `yes, to ${named(rollback.to)}, which failed too: ${why(rollback.check)}`;
  }
  if (result.state !== "no-way-back") return "no";
  if (rollback !== null) return `no: the way back to ${named(rollback.to)} was not taken (${why(rollback.check)})`;
  if (result.replaced?.name === result.deployed.name) return "no: it was live already before this run, so nothing was switched";
  if (result.noRollback && result.replaced !== null) return "no: this run was told not to (--no-rollback)";
  return "no: there was no earlier release to go back to";
}

/** How long ago, in the unit that reads best. */
function age(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  if (ms <= BACKUP_DUE) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / (24 * 60))} days`;
}

function backed(status: BackupStatus | null, now: Date): string {
  if (status === null) return `⚠️ none: the machine has no readable backup status (${BACKUP_STATUS})`;
  const failed = status.ok ? "" : `the last run, at ${status.at}, made none: ${status.error}`;
  if (status.snapshotAt === null) return `⚠️ none: no snapshot was ever made${failed ? `; ${failed}` : ""}`;
  const old = now.getTime() - Date.parse(status.snapshotAt);
  const aged = old > BACKUP_DUE ? `⚠️ ${age(old)} old, older than two days` : `${age(old)} old`;
  return `${aged} (${status.snapshotAt})${failed ? `; ${failed}` : ""}`;
}

/** The run summary, in Markdown: a headline, then one row for each thing asked of a run. */
export function summary(report: Report): string {
  const { outcome } = report;
  const result = outcome.kind === "switched" ? outcome.result : null;
  const rows: [string, string][] = [
    ["Run", report.trigger],
    ["Commit", `\`${report.commit}\``],
    ["Deployed", result === null ? "nothing" : named(result.deployed)],
    ["Replaced", result === null ? "nothing" : named(result.replaced)],
    ["Live now", named(report.live)],
    ["Check", result === null ? "not run" : result.check.ok ? "passed" : `failed at ${why(result.check)}`],
    ["Rolled back", result === null ? "no" : rolledBack(result)],
    ["Release artifact", report.artifact],
    ["Newest backup", backed(report.backup, report.now)],
  ];
  // A | in a value would end its cell.
  const cell = (text: string): string => text.replaceAll("|", "\\|").replaceAll("\n", " ");
  return [
    `### Preview: ${headline(outcome)}`,
    "",
    "| | |",
    "|---|---|",
    ...rows.map(([name, value]) => `| ${name} | ${cell(value)} |`),
    "",
  ].join("\n");
}

// ---- the machine itself -----------------------------------------------------

/** Main, in a checkout made by actions/checkout with its history (fetch-depth: 0). */
const MAIN = "refs/remotes/origin/main";

/** The history of the git checkout at `dir`, which must hold main with its history. */
function gitHistory(dir: string): History {
  const git = (...args: string[]) => spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  if (git("rev-parse", "--verify", "--quiet", MAIN).status !== 0) {
    throw new Error(`${dir} has no ${MAIN}: the deploy job's checkout fetches main with its history`);
  }
  if (git("rev-parse", "--is-shallow-repository").stdout.trim() !== "false") {
    throw new Error(`${dir} is a shallow clone, which cannot tell what a commit contains: it is fetched with fetch-depth: 0`);
  }
  // Exit 0: the first is the second or contained in it. 1: it is not. Otherwise git lacks one of them.
  const within = (older: string, newer: string): boolean => git("merge-base", "--is-ancestor", older, newer).status === 0;
  return {
    onMain: (commit) => FULL_SHA.test(commit) && within(commit, MAIN),
    contains: (newer, older) => FULL_SHA.test(newer) && FULL_SHA.test(older) && within(older, newer),
    resolve(short) {
      if (!/^[0-9a-f]{4,40}$/.test(short)) return null;
      const found = git("rev-parse", "--verify", "--quiet", `${short}^{commit}`);
      return found.status === 0 ? found.stdout.trim() : null;
    },
    has: (commit, path) => FULL_SHA.test(commit) && git("cat-file", "-e", `${commit}:${path}`).status === 0,
  };
}

/** The release `link` points at in `releases`, and what its own page says it is; null when it points at none. */
function liveRelease(releases: string, link: string): ReleaseCommit | null {
  let dir: string;
  try {
    dir = realpathSync(link);
  } catch {
    return null;
  }
  if (dirname(dir) !== realpathSync(releases)) return null;
  const stamp = join(dir, "site/version.json");
  return expectedOf(basename(dir), existsSync(stamp) ? parse(readFileSync(stamp, "utf8")) : undefined);
}

/** The backup's last.json; null when there is none, or it is not one. */
function backupStatus(file: string): BackupStatus | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const { at, ok, error, snapshot, snapshotAt, kept } = value as Record<string, unknown>;
  const time = (text: unknown): text is string => typeof text === "string" && !Number.isNaN(Date.parse(text));
  if (!time(at) || typeof ok !== "boolean" || typeof kept !== "number") return null;
  if (!(error === null || typeof error === "string") || !(snapshot === null || typeof snapshot === "string")) return null;
  if (!(snapshotAt === null || time(snapshotAt))) return null;
  return { at, ok, error, snapshot, snapshotAt, kept };
}

/** What install.sh's last switch left in `file` (.last-deploy.json); null when there is none, or it is not one. */
function lastSwitch(file: string): Result | null {
  try {
    const result = JSON.parse(readFileSync(file, "utf8")) as Result;
    return typeof result.deployed?.name === "string" && typeof result.state === "string" ? result : null;
  } catch {
    return null;
  }
}

/** What install.sh's switch left in `file`, when it is the switch of the release named `release`; null otherwise. */
function switchOf(file: string, release: string): Result | null {
  const result = lastSwitch(file);
  return result?.deployed.name === release ? result : null;
}

/** Deletes the artifact `name` of run `run` (CI's, or this run's own build); what became of it, in one line. */
async function forget(name: string, run: string): Promise<{ ok: boolean; said: string }> {
  const kept = (why: string) => ({ ok: false, said: `kept: ${why}; GitHub removes it a day after it was uploaded` });
  const api = process.env.GITHUB_API_URL ?? "https://api.github.com";
  const repository = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repository || !token) return kept("no GITHUB_REPOSITORY and GITHUB_TOKEN to delete it with");
  const headers = { accept: "application/vnd.github+json", authorization: `Bearer ${token}`, "x-github-api-version": "2022-11-28" };
  const asked = (path: string, method = "GET") =>
    fetch(`${api}/repos/${repository}${path}`, { method, headers, signal: AbortSignal.timeout(30_000) });
  try {
    const listed = await asked(`/actions/runs/${run}/artifacts?name=${encodeURIComponent(name)}`);
    if (!listed.ok) return kept(`listing the artifacts of run ${run} answered ${listed.status}`);
    const { artifacts } = (await listed.json()) as { artifacts?: { id: number; name: string }[] };
    const found = (artifacts ?? []).filter((artifact) => artifact.name === name);
    if (found.length === 0) return { ok: true, said: `none left: run ${run} has no ${name}` };
    for (const { id } of found) {
      const deleted = await asked(`/actions/artifacts/${id}`, "DELETE");
      if (!deleted.ok && deleted.status !== 404) return kept(`deleting artifact ${id} answered ${deleted.status}`);
    }
    return { ok: true, said: `deleted: ${name} of run ${run}` };
  } catch (err) {
    return kept(err instanceof Error ? err.message : String(err));
  }
}

async function main(): Promise<number> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      releases: { type: "string" },
      live: { type: "string" },
      git: { type: "string" },
      trigger: { type: "string" },
      result: { type: "string" },
      backup: { type: "string" },
      artifact: { type: "string" },
      skipped: { type: "string" },
      refused: { type: "string" },
      release: { type: "string" },
      stopped: { type: "string" },
      deployed: { type: "string" },
      run: { type: "string" },
    },
  });
  const [command, subject] = positionals;
  const usage = (): number => {
    console.error(`usage: preview-job.ts forward <commit> --releases <dir> --live <link> --result <file> --git <checkout>
       preview-job.ts manual <commit> --releases <dir> --git <checkout>
       preview-job.ts summary <commit> --trigger <line> --releases <dir> --live <link> --result <file> --backup <file>
                      --artifact <line> [--release <name>] (--skipped <why> | --refused <why> | --stopped <why> | --deployed <status>)
       preview-job.ts forget <artifact> --run <run id>`);
    return 2;
  };
  if (subject === undefined) return usage();
  const { releases, live, git, trigger, result, backup, artifact, skipped, refused, release, stopped, deployed, run } = values;
  const historyOf = (dir: string): History | null => {
    try {
      return gitHistory(dir);
    } catch (err) {
      console.error(`preview-job: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  if (command === "forward") {
    if (!FULL_SHA.test(subject) || releases === undefined || live === undefined || result === undefined || git === undefined) {
      return usage();
    }
    const history = historyOf(git);
    if (history === null) return 1;
    const now = liveRelease(releases, live);
    const decision = forward(subject, now, history, now !== null && checkedOnRecord(lastSwitch(result), now.name));
    console.log(decision.action === "check" ? `check ${decision.release}: ${decision.why}` : `${decision.action}: ${decision.why}`);
    return 0;
  }

  if (command === "manual") {
    if (!FULL_SHA.test(subject) || releases === undefined || git === undefined) return usage();
    const history = historyOf(git);
    if (history === null) return 1;
    const kept = readdirSync(releases, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name);
    const decision = manual(subject, kept, history);
    console.log(decision.action === "switch" ? `switch ${decision.release}: ${decision.why}` : `${decision.action}: ${decision.why}`);
    return 0;
  }

  if (command === "summary") {
    const given = [skipped, refused, stopped, deployed].filter((value) => value !== undefined);
    if (!FULL_SHA.test(subject) || given.length !== 1) return usage();
    if ([trigger, releases, live, result, backup, artifact].includes(undefined)) return usage();
    let outcome: Outcome;
    if (skipped !== undefined) outcome = { kind: "skipped", why: skipped };
    else if (refused !== undefined) outcome = { kind: "refused", why: refused };
    else if (stopped !== undefined) outcome = { kind: "stopped", why: stopped };
    else {
      const status = Number(deployed);
      const done = switchOf(String(result), release ?? subject);
      outcome =
        done === null
          ? { kind: "stopped", why: `install.sh deploy exited ${deployed} before it switched anything; see the log` }
          : { kind: "switched", result: done, status: Number.isInteger(status) ? status : 1 };
    }
    const report: Report = {
      commit: subject,
      trigger: String(trigger),
      outcome,
      live: liveRelease(String(releases), String(live)),
      artifact: String(artifact),
      backup: backupStatus(String(backup)),
      now: new Date(),
    };
    console.log(summary(report));
    return passed(outcome) ? 0 : 1;
  }

  if (command === "forget") {
    if (run === undefined || !/^\d+$/.test(run)) return usage();
    const done = await forget(subject, run);
    console.log(done.said);
    return done.ok ? 0 : 1;
  }
  return usage();
}

if (import.meta.main) process.exit(await main());
