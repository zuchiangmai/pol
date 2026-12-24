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

function checked(live: string, result: Result | null, hasPendingSwitch = existsSync(JOURNAL)): boolean {
  if (hasPendingSwitch || result?.live?.name !== live) return false;
  return (result.state === "live" && result.check.ok) || (result.state === "rolled-back" && result.rollback?.check.ok === true);
}

export interface Artifact {
  readonly id: number;
  readonly name: string;
  readonly expired: boolean;
}

export interface PreviewJobDeps {
  readonly history: History;
  kept(): readonly string[];
  liveRelease(): string | null;
  readResult(): Result | null;
  clearResult(): void;
  hasPendingSwitch(): boolean;
  readFailedReleases(): ReadonlySet<string>;
  clearFailedRelease(commit: string): boolean;
  recentRuns(): Promise<readonly VerifiedRun[]>;
  artifactFor(run: VerifiedRun): Promise<Artifact | undefined>;
  forget(artifact: Artifact | undefined): Promise<void>;
  allowed(): boolean;
  switchRelease(release: string): number;
  installRelease(commit: string, artifact: Artifact): Promise<{ readonly status: number; readonly installed: boolean }>;
  backupAge(): string;
  summarize(lines: string[]): void;
  readonly env?: {
    readonly GITHUB_SERVER_URL?: string | undefined;
    readonly GITHUB_REPOSITORY?: string | undefined;
    readonly GITHUB_TRIGGERING_ACTOR?: string | undefined;
    readonly GITHUB_ACTOR?: string | undefined;
  };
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

function isLiveCommit(commit: string, live: string | null, history: History): boolean {
  if (live === null) return false;
  if (live === commit) return true;
  return history.resolve(live) === commit;
}

export interface ArtifactRetentionInput {
  readonly mode: "automatic" | "manual";
  readonly trigger: VerifiedRun;
  readonly selected: VerifiedRun | null;
  readonly installed: boolean;
  readonly switched: Result | null;
  readonly live: string | null;
  readonly failed: ReadonlySet<string>;
  readonly history: History;
}

export function artifactsToDiscard(input: ArtifactRetentionInput): VerifiedRun[] {
  const { mode, trigger, selected, installed, switched, live, failed, history } = input;
  if (mode === "manual") {
    return installed && selected !== null ? [selected] : [];
  }
  const isFailed = (commit: string): boolean =>
    failed.has(commit) ||
    (switched !== null && switched.state !== "live" && (switched.deployed.commit === commit || switched.deployed.name === commit));

  if (selected === null) {
    return !isLiveCommit(trigger.commit, live, history) ? [trigger] : [];
  }
  const out: VerifiedRun[] = [];
  if (installed && isFailed(selected.commit) && !isLiveCommit(selected.commit, live, history)) {
    out.push(selected);
  }
  if (selected.id !== trigger.id && isFailed(trigger.commit) && !isLiveCommit(trigger.commit, live, history)) {
    out.push(trigger);
  }
  return out;
}

export async function executePreviewJob(
  mode: "automatic" | "manual",
  commit: string,
  runId: number,
  deps: PreviewJobDeps,
): Promise<number> {
  const trigger = { id: runId, commit };
  const before = deps.liveRelease();
  const result = deps.readResult();
  const pending = deps.hasPendingSwitch();
  let picked = trigger;
  let selectedCommit: string | null = trigger.commit;
  let note: string;
  let status = 1;
  let switched: Result | null = null;
  const warnings: string[] = [];
  const discard = async (find: () => Promise<Artifact | undefined>) => {
    try {
      await deps.forget(await find());
    } catch (error) {
      warnings.push(`Artifact cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  try {
    let selected: VerifiedRun | null = trigger;
    let installed = false;
    let pickedArtifact: Artifact | undefined;
    if (mode === "automatic") {
      const failed = deps.readFailedReleases();
      const runs = await deps.recentRuns();
      selected = latestVerified(trigger, runs, deps.history, failed);
      const excluded = excludedFailedCommits(trigger, runs, selected, deps.history, failed);
      if (excluded.length > 0) {
        warnings.push(`Excluded failed release(s) from automatic selection: ${excluded.join(", ")}`);
      }
    } else if (deps.clearFailedRelease(trigger.commit)) {
      warnings.push(`Cleared failed marker for manual retry of ${trigger.commit}`);
    }
    if (selected === null) {
      selectedCommit = null;
      note = `Skipped: ${trigger.commit} previously failed and rolled back (dispatch manually to retry)`;
      status = 0;
    } else {
      picked = selected;
      selectedCommit = picked.commit;
      const decision =
        mode === "automatic" ? forward(picked.commit, before, deps.history, before !== null && checked(before, result, pending)) : "deploy";
      if (decision === "skip") {
        note = `Skipped: ${before} already contains ${picked.commit}`;
        if (before && !checked(before, result, pending)) warnings.push("The live release has no successful check on record");
        status = 0;
      } else {
        const release = manual(picked.commit, deps.kept(), deps.history);
        if (!deps.allowed()) throw new Error("The install sudo policy needs updating");
        deps.clearResult();
        if (release !== null) {
          installed = true;
          status = deps.switchRelease(release);
        } else {
          const artifact = await deps.artifactFor(picked);
          if (!artifact) throw new Error("No build artifact. If a laptop deploy removed a retained release, dispatch again to build it.");
          pickedArtifact = artifact;
          const outcome = await deps.installRelease(picked.commit, artifact);
          status = outcome.status;
          installed = outcome.installed;
        }
        switched = deps.readResult();
        if (!switched && status === 0) status = 1;
        note = switched ? said(switched) : "Stopped before recording a switch";
      }
    }
    const toDiscard = artifactsToDiscard({
      mode,
      trigger,
      selected,
      installed,
      switched,
      live: deps.liveRelease(),
      failed: mode === "automatic" ? deps.readFailedReleases() : new Set(),
      history: deps.history,
    });
    for (const target of toDiscard) {
      await discard(target.id === picked.id && pickedArtifact !== undefined ? async () => pickedArtifact : () => deps.artifactFor(target));
    }
  } catch (error) {
    note = error instanceof Error ? error.message : String(error);
    status = 1;
  }
  const env = deps.env ?? {};
  const link = `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${picked.id}`;
  deps.summarize([
    `### Preview — ${note}`,
    "",
    `- Run: ${mode === "manual" ? `manual by @${env.GITHUB_TRIGGERING_ACTOR ?? env.GITHUB_ACTOR}` : "automatic"} ([source run](${link}))`,
    `- Selected: ${selectedCommit ?? "none"}`,
    `- Deployed: ${switched?.deployed.commit ?? switched?.deployed.name ?? "none"}`,
    `- Replaced: ${switched?.replaced?.commit ?? switched?.replaced?.name ?? "none"}`,
    `- Live now: ${deps.liveRelease() ?? "none"}`,
    `- Smoke: ${switched ? (switched.check.ok ? "passed" : `failed at ${switched.check.failed}`) : "not run"}`,
    `- Rolled back: ${switched?.rolledBack ? "yes" : "no"}`,
    `- Newest backup: ${deps.backupAge()}`,
    ...warnings.map((warning) => `- ⚠️ ${warning}`),
  ]);
  return status;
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
  return executePreviewJob(mode, commit, runId, {
    history,
    kept,
    liveRelease,
    readResult: () => read<Result>(RESULT),
    clearResult: () => rmSync(RESULT, { force: true }),
    hasPendingSwitch: () => existsSync(JOURNAL),
    readFailedReleases: () => readFailedReleases(RELEASES),
    clearFailedRelease: (sha) => clearFailedRelease(RELEASES, sha),
    recentRuns,
    artifactFor,
    forget,
    allowed: () => run("bash", [INSTALL, "allowed"]) === 0,
    switchRelease: (release) => run("bash", [INSTALL, "switch", release]),
    installRelease: async (sha, artifact) => {
      const status = await install(sha, artifact);
      return { status, installed: existsSync(join(RELEASES, sha)) };
    },
    backupAge,
    summarize,
    env: actionsEnv,
  });
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    summarize([`### Preview — ${error instanceof Error ? error.message : String(error)}`]);
    process.exitCode = 1;
  }
}
