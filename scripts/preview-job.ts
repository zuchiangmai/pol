import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  createWriteStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statfsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { BackupStatus } from "./data-backup.ts";
import { room } from "./preview-releases.ts";
import { clearFailedRelease, type Result, readFailedReleases, said } from "./preview-rollback.ts";
import { FULL_SHA } from "./version.ts";

export interface History {
  onMain(commit: string): boolean;
  contains(newer: string, older: string): boolean;
  resolve(name: string): string | null;
}

export interface VerifiedRun {
  readonly id: number;
  readonly commit: string;
}

export function latestVerified(
  trigger: VerifiedRun,
  runs: readonly VerifiedRun[],
  history: History,
  failed: ReadonlySet<string> = new Set(),
): VerifiedRun | null {
  if (!history.onMain(trigger.commit)) throw new Error("The CI commit is no longer on main");
  let newest: VerifiedRun | null = failed.has(trigger.commit) ? null : trigger;
  for (const run of runs) {
    if (failed.has(run.commit) || !history.onMain(run.commit)) continue;
    if (newest === null || (run.commit !== newest.commit && history.contains(run.commit, newest.commit))) {
      newest = run;
    }
  }
  return newest;
}

export function excludedFailedCommits(
  trigger: VerifiedRun,
  runs: readonly VerifiedRun[],
  selected: VerifiedRun | null,
  history: History,
  failed: ReadonlySet<string>,
): string[] {
  const skipped = new Set<string>();
  for (const run of [trigger, ...runs]) {
    if (!failed.has(run.commit) || !history.onMain(run.commit)) continue;
    if (selected === null || (run.commit !== selected.commit && history.contains(run.commit, selected.commit))) {
      skipped.add(run.commit);
    }
  }
  return [...skipped];
}

export function forward(commit: string, live: string | null, history: History, checked: boolean): "deploy" | "skip" | "check" {
  if (!history.onMain(commit)) throw new Error("The requested deploy is outside main");
  if (live === null) return "deploy";
  const current = history.resolve(live);
  if (current === null) throw new Error(`Cannot establish ancestry for the live release ${live}`);
  if (current === commit) return checked ? "skip" : "check";
  return history.contains(current, commit) ? "skip" : "deploy";
}

export function manual(commit: string, kept: readonly string[], history: History): string | null {
  if (!FULL_SHA.test(commit) || !history.onMain(commit)) throw new Error("Enter the full SHA of a commit reachable from main");
  return kept.find((name) => name === commit) ?? kept.find((name) => commit.startsWith(name) && history.resolve(name) === commit) ?? null;
}

export type ArtifactDisposition =
  | { readonly outcome: "failed-before"; readonly trigger: VerifiedRun }
  | {
      readonly outcome: "skipped";
      readonly trigger: VerifiedRun;
      readonly picked: VerifiedRun;
      readonly liveCommit: string | null;
    }
  | {
      readonly outcome: "deployed";
      readonly trigger: VerifiedRun;
      readonly picked: VerifiedRun;
      readonly switchedState: Result["state"] | null;
      readonly installedOnDisk: boolean;
    };

export function runsToDiscard(disposition: ArtifactDisposition): VerifiedRun[] {
  if (disposition.outcome === "failed-before") {
    return [disposition.trigger];
  }
  const discarded: VerifiedRun[] = [];
  if (disposition.outcome === "skipped") {
    if (disposition.liveCommit !== disposition.picked.commit) {
      discarded.push(disposition.picked);
    }
  } else if (disposition.switchedState !== "live" && (disposition.switchedState !== null || disposition.installedOnDisk)) {
    discarded.push(disposition.picked);
  }
  if (disposition.picked.id !== disposition.trigger.id) {
    discarded.push(disposition.trigger);
  }
  return discarded;
}

const RELEASES = "/srv/pol-releases";
const LIVE = "/srv/pol";
const RESULT = join(RELEASES, ".last-deploy.json");
const JOURNAL = join(RELEASES, ".pending-switch.json");
const BACKUP = "/srv/pol-backups/last.json";
const INSTALL = "deploy/polis.exe.xyz/install.sh";
const actionsEnv = process.env;

function gitHistory(): History {
  const git = (...args: string[]) => spawnSync("git", args, { encoding: "utf8" });
  const ancestor = (older: string, newer: string) => {
    const { status, stderr } = git("merge-base", "--is-ancestor", older, newer);
    if (status !== 0 && status !== 1) throw new Error(stderr.trim() || "Git cannot compare the releases");
    return status === 0;
  };
  return {
    onMain: (commit) =>
      FULL_SHA.test(commit) && git("cat-file", "-e", `${commit}^{commit}`).status === 0 && ancestor(commit, "origin/main"),
    contains: (newer, older) => ancestor(older, newer),
    resolve(name) {
      if (!/^[0-9a-f]{4,40}$/.test(name)) return null;
      const { status, stdout } = git("rev-parse", "--verify", "--quiet", `${name}^{commit}`);
      return status === 0 ? stdout.trim() : null;
    },
  };
}

function read<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function liveRelease(): string | null {
  try {
    const path = realpathSync(LIVE);
    if (dirname(path) === RELEASES) return basename(path);
    throw new Error(`The live link points outside ${RELEASES}`);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT" && !existsSync(LIVE)) return null;
    throw error;
  }
}

function checked(live: string, result: Result | null): boolean {
  if (existsSync(JOURNAL) || result?.live?.name !== live) return false;
  return (result.state === "live" && result.check.ok) || (result.state === "rolled-back" && result.rollback?.check.ok === true);
}

interface Artifact {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
}

async function api(path: string, method = "GET"): Promise<Response> {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GITHUB_TOKEN } = actionsEnv;
  if (!GITHUB_API_URL || !GITHUB_REPOSITORY || !GITHUB_TOKEN) throw new Error("Missing GitHub Actions API configuration");
  const response = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}${path}`, {
    method,
    headers: { authorization: `Bearer ${GITHUB_TOKEN}`, accept: "application/vnd.github+json" },
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok && !(method === "DELETE" && response.status === 404)) {
    throw new Error(`GitHub ${method} ${path} returned ${response.status}`);
  }
  return response;
}

async function artifactFor(run: VerifiedRun): Promise<Artifact | undefined> {
  const name = `pol-release-${run.commit}`;
  const { artifacts }: { artifacts: Artifact[] } = await (await api(`/actions/runs/${run.id}/artifacts?name=${name}`)).json();
  return artifacts.find((artifact) => artifact.name === name && !artifact.expired && Number.isSafeInteger(artifact.id));
}

async function forget(artifact: Artifact | undefined): Promise<void> {
  if (artifact) await api(`/actions/artifacts/${artifact.id}`, "DELETE");
}

async function recentRuns(): Promise<VerifiedRun[]> {
  const { workflow_runs }: { workflow_runs: { id: number; head_sha: string }[] } = await (
    await api("/actions/workflows/ci.yml/runs?branch=main&event=push&status=success&per_page=100")
  ).json();
  return workflow_runs
    .filter((run) => Number.isSafeInteger(run.id) && FULL_SHA.test(run.head_sha))
    .map(({ id, head_sha: commit }) => ({ id, commit }));
}

function run(command: string, args: string[], stdout: "inherit" | number = "inherit"): number {
  const child = spawnSync(command, args, { stdio: ["ignore", stdout, "inherit"], env: { ...actionsEnv, GITHUB_TOKEN: undefined } });
  if (child.error) throw child.error;
  return child.status ?? 1;
}

async function install(commit: string, artifact: Artifact): Promise<number> {
  const temp = actionsEnv.RUNNER_TEMP ?? tmpdir();
  for (const directory of new Set([temp, RELEASES])) {
    const stat = statfsSync(directory);
    const disk = room(stat.bsize * stat.bavail);
    if (!disk.enough) throw new Error(`${directory}: ${disk.says}`);
  }
  const staging = mkdtempSync(join(temp, "pol-release-"));
  const zip = join(staging, "artifact.zip");
  const tar = join(staging, `pol-${commit}.tar.gz`);
  const incoming = join(RELEASES, ".incoming", commit);
  try {
    const download = await api(`/actions/artifacts/${artifact.id}/zip`);
    if (!download.body) throw new Error("GitHub returned an empty artifact");
    await pipeline(download.body, createWriteStream(zip));
    const output = openSync(tar, "wx");
    try {
      if (run("unzip", ["-p", zip, basename(tar)], output) !== 0) throw new Error("The artifact does not contain the expected archive");
    } finally {
      closeSync(output);
    }
    rmSync(incoming, { recursive: true, force: true });
    mkdirSync(incoming, { recursive: true });
    if (run("tar", ["-xzf", tar, "-C", incoming]) !== 0) throw new Error("Could not unpack the release");
    return run("bash", [INSTALL, "deploy", incoming]);
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(incoming, { recursive: true, force: true });
  }
}

function summarize(lines: string[]): void {
  const message = lines.join("\n");
  console.log(message);
  if (actionsEnv.GITHUB_STEP_SUMMARY) appendFileSync(actionsEnv.GITHUB_STEP_SUMMARY, `${message}\n`);
}

function backupAge(): string {
  const status = read<BackupStatus>(BACKUP);
  const hours = (Date.now() - Date.parse(status?.snapshotAt ?? "")) / 3_600_000;
  if (!Number.isFinite(hours)) return "⚠️ No snapshot recorded";
  return `${hours > 48 ? "⚠️ " : ""}${Math.floor(Math.max(0, hours))} h${status?.ok ? "" : " (last backup failed)"}`;
}

async function main(): Promise<number> {
  const [mode, commit, rawRun] = process.argv.slice(2);
  const runId = Number(rawRun);
  if (commit === undefined || !FULL_SHA.test(commit)) throw new Error("Enter a full, lowercase commit SHA");
  const history = gitHistory();
  const kept = () =>
    readdirSync(RELEASES, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map(({ name }) => name);
  if (mode === "look") {
    const build = manual(commit, kept(), history) === null;
    if (actionsEnv.GITHUB_OUTPUT) appendFileSync(actionsEnv.GITHUB_OUTPUT, `commit=${commit}\nbuild=${build}\n`);
    return 0;
  }
  if ((mode !== "automatic" && mode !== "manual") || !Number.isSafeInteger(runId) || runId < 1) {
    throw new Error("usage: preview-job.ts automatic|manual <commit> <run id> | look <commit>");
  }
  const trigger = { id: runId, commit };
  const before = liveRelease();
  const result = read<Result>(RESULT);
  let picked = trigger;
  let selectedCommit: string | null = trigger.commit;
  let note: string;
  let status = 1;
  let switched: Result | null = null;
  const warnings: string[] = [];
  const discard = async (find: () => Promise<Artifact | undefined>) => {
    try {
      await forget(await find());
    } catch (error) {
      warnings.push(`Artifact cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    let selected: VerifiedRun | null = trigger;
    if (mode === "automatic") {
      const failed = readFailedReleases(RELEASES);
      const runs = await recentRuns();
      selected = latestVerified(trigger, runs, history, failed);
      const excluded = excludedFailedCommits(trigger, runs, selected, history, failed);
      if (excluded.length > 0) {
        warnings.push(`Excluded failed release(s) from automatic selection: ${excluded.join(", ")}`);
      }
    } else if (clearFailedRelease(RELEASES, trigger.commit)) {
      warnings.push(`Cleared failed marker for manual retry of ${trigger.commit}`);
    }
    if (selected === null) {
      selectedCommit = null;
      note = `Skipped: ${trigger.commit} previously failed and rolled back (dispatch manually to retry)`;
      for (const runToDrop of runsToDiscard({ outcome: "failed-before", trigger })) {
        await discard(() => artifactFor(runToDrop));
      }
      status = 0;
    } else {
      picked = selected;
      selectedCommit = picked.commit;
      const decision =
        mode === "automatic" ? forward(picked.commit, before, history, before !== null && checked(before, result)) : "deploy";
      if (decision === "skip") {
        note = `Skipped: ${before} already contains ${picked.commit}`;
        if (before && !checked(before, result)) warnings.push("The live release has no successful check on record");
        const liveCommit = before === null ? null : history.resolve(before);
        for (const runToDrop of runsToDiscard({ outcome: "skipped", trigger, picked, liveCommit })) {
          await discard(() => artifactFor(runToDrop));
        }
        status = 0;
      } else {
        const release = manual(picked.commit, kept(), history);
        if (run("bash", [INSTALL, "allowed"]) !== 0) throw new Error("The install sudo policy needs updating");
        rmSync(RESULT, { force: true });
        let fetchedArtifact: Artifact | undefined;
        if (release !== null) {
          status = run("bash", [INSTALL, "switch", release]);
        } else {
          const artifact = await artifactFor(picked);
          if (!artifact) throw new Error("No build artifact. If a laptop deploy removed a retained release, dispatch again to build it.");
          fetchedArtifact = artifact;
          status = await install(picked.commit, artifact);
        }
        switched = read<Result>(RESULT);
        if (!switched && status === 0) status = 1;
        note = switched ? said(switched) : "Stopped before recording a switch";
        for (const runToDrop of runsToDiscard({
          outcome: "deployed",
          trigger,
          picked,
          switchedState: switched?.state ?? null,
          installedOnDisk: release !== null || existsSync(join(RELEASES, picked.commit)),
        })) {
          await discard(runToDrop.id === picked.id && fetchedArtifact ? async () => fetchedArtifact : () => artifactFor(runToDrop));
        }
      }
    }
  } catch (error) {
    note = error instanceof Error ? error.message : String(error);
    status = 1;
  }
  const link = `${actionsEnv.GITHUB_SERVER_URL}/${actionsEnv.GITHUB_REPOSITORY}/actions/runs/${picked.id}`;
  summarize([
    `### Preview — ${note}`,
    "",
    `- Run: ${mode === "manual" ? `manual by @${actionsEnv.GITHUB_TRIGGERING_ACTOR ?? actionsEnv.GITHUB_ACTOR}` : "automatic"} ([source run](${link}))`,
    `- Selected: ${selectedCommit ?? "none"}`,
    `- Deployed: ${switched?.deployed.commit ?? switched?.deployed.name ?? "none"}`,
    `- Replaced: ${switched?.replaced?.commit ?? switched?.replaced?.name ?? "none"}`,
    `- Live now: ${liveRelease() ?? "none"}`,
    `- Smoke: ${switched ? (switched.check.ok ? "passed" : `failed at ${switched.check.failed}`) : "not run"}`,
    `- Rolled back: ${switched?.rolledBack ? "yes" : "no"}`,
    `- Newest backup: ${backupAge()}`,
    ...warnings.map((warning) => `- ⚠️ ${warning}`),
  ]);
  return status;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    summarize([`### Preview — ${error instanceof Error ? error.message : String(error)}`]);
    process.exitCode = 1;
  }
}
