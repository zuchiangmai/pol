// .github/workflows/deploy-preview.yml runs only on GitHub, on the preview
// machine's runner, so what must stay true of it is read from the file here
// (scripts/workflow-file.ts). Its expressions are worked out under the values
// GitHub documents for its two events (events-that-trigger-workflows):
//
// - workflow_run: github.sha is the newest commit of the default branch when
//   the event came (a run again keeps it, so main may have moved on since),
//   and the workflow file is the default branch's, whatever run triggered it;
//   what that run was is github.event.workflow_run: its conclusion, the event
//   it ran for (push or pull_request), its head_branch and head_sha, and its id.
// - workflow_dispatch (Run workflow): github.ref is the branch the person
//   chose to run the workflow from, github.sha its newest commit, and what
//   they typed is inputs.commit. There is no github.event.workflow_run.
//
// A job's `needs.<job>.result` is success, failure, cancelled or skipped; a
// job whose `if` asks for no status function (cancelled() and the rest) runs
// only when every job it needs succeeded.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Context, field, filled, holds, list, Workflow } from "./workflow-file.ts";

const workflows = join(import.meta.dirname, "../.github/workflows");
const deploy = new Workflow(join(workflows, "deploy-preview.yml"));
const ci = new Workflow(join(workflows, "ci.yml"));

/** A value of deploy/polis.exe.xyz/runner.env. */
function runnerEnv(name: string): string {
  const text = readFileSync(join(import.meta.dirname, "../deploy/polis.exe.xyz/runner.env"), "utf8");
  const found = text.match(new RegExp(`^${name}=(\\S+)$`, "m"));
  if (!found?.[1]) throw new Error(`runner.env sets no ${name}`);
  return found[1];
}

const A = "a".repeat(40);
const B = "b".repeat(40);
const MAIN = "c".repeat(40);

/** What neither event sets of the other's names. */
const none = {
  "github.event.workflow_run.conclusion": null,
  "github.event.workflow_run.event": null,
  "github.event.workflow_run.head_branch": null,
  "github.event.workflow_run.head_sha": null,
  "github.event.workflow_run.id": null,
  "inputs.commit": null,
  "needs.look.result": "skipped",
  "needs.look.outputs.commit": "",
  "needs.look.outputs.build": "",
  "needs.build.result": "skipped",
  "cancelled()": false,
} satisfies Context;

/** The deploy workflow run that CI's run `ci` triggers when it completes: a run of its own, numbered after CI's. */
function after(ci: { run: string; sha: string; conclusion: string; event: string; branch: string }): Context {
  return {
    ...none,
    "github.event_name": "workflow_run",
    "github.ref": "refs/heads/main",
    "github.sha": ci.sha,
    "github.run_id": `9${ci.run}`,
    "github.token": "the job's token",
    "runner.temp": "/runner/temp",
    "github.event.workflow_run.conclusion": ci.conclusion,
    "github.event.workflow_run.event": ci.event,
    "github.event.workflow_run.head_branch": ci.branch,
    "github.event.workflow_run.head_sha": ci.sha,
    "github.event.workflow_run.id": ci.run,
  };
}
const passedOnMain = (run: string, sha: string): Context => after({ run, sha, conclusion: "success", event: "push", branch: "main" });

/**
 * A run started by hand (Run workflow) with `typed` in the form, run from main, as it stands once the jobs
 * before have ended as `more` says: by default `look` passed and found the release kept, so nothing was built.
 */
function byHand(typed: string, more: Context = {}): Context {
  return {
    ...none,
    "github.event_name": "workflow_dispatch",
    "github.ref": "refs/heads/main",
    "github.sha": MAIN,
    "github.run_id": "202",
    "github.token": "the job's token",
    "runner.temp": "/runner/temp",
    "inputs.commit": typed,
    "needs.look.result": "success",
    "needs.look.outputs.commit": typed,
    "needs.look.outputs.build": "false",
    "needs.build.result": "skipped",
    ...more,
  };
}

const jobs = (): string[] => deploy.under("jobs");
const job = (name: string): string[] => deploy.under(name, jobs());
/** Whether the job runs in this context. */
const runs = (name: string, context: Context): boolean => holds(deploy.required(job(name), "if"), context);
/** The jobs that run on the preview machine. */
const onMachine = ["deploy", "look", "manual"];

test("it starts when CI completes on main, and by hand with a commit; from no other event", () => {
  const on = deploy.under("on");
  expect(deploy.keys(on)).toEqual(["workflow_run", "workflow_dispatch"]);
  const trigger = deploy.under("workflow_run", on);
  // The workflow it waits for is CI, by the name ci.yml gives it.
  expect(list(deploy.required(trigger, "workflows"))).toEqual([ci.required(ci.lines, "name")]);
  expect(list(deploy.required(trigger, "types"))).toEqual(["completed"]);
  expect(list(deploy.required(trigger, "branches"))).toEqual(["main"]);
  for (const event of ["pull_request", "pull_request_target", "push:", "schedule", "issue_comment"]) {
    expect(deploy.text).not.toContain(event);
  }
});

test("Run workflow asks for one thing, the commit, which it requires, as text", () => {
  const inputs = deploy.under("inputs", deploy.under("workflow_dispatch", deploy.under("on")));
  expect(deploy.keys(inputs)).toEqual(["commit"]);
  const commit = deploy.under("commit", inputs);
  expect(deploy.required(commit, "required")).toBe("true");
  expect(deploy.required(commit, "type")).toBe("string");
  expect(deploy.required(commit, "description")).toContain("SHA");
});

test("the jobs: the automatic deploy, and, by hand, a look on the machine, a build when it is needed, and the deploy", () => {
  expect(deploy.keys(jobs())).toEqual(["deploy", "look", "build", "manual"]);
});

test("the automatic deploy runs only for a CI run on main that passed and was a push: never for a pull request, nor by hand", () => {
  const automatic = (conclusion: string, event: string, branch: string): boolean =>
    runs("deploy", after({ run: "101", sha: A, conclusion, event, branch }));

  expect(automatic("success", "push", "main")).toBe(true);
  // A pull request from a branch named main, in a fork or not.
  expect(automatic("success", "pull_request", "main")).toBe(false);
  for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", "action_required"]) {
    expect(automatic(conclusion, "push", "main")).toBe(false);
  }
  expect(automatic("success", "push", "feat/x")).toBe(false);
  expect(runs("deploy", byHand(A))).toBe(false);
});

test("a CI run starts none of the jobs of a run by hand", () => {
  const context = passedOnMain("101", A);
  for (const name of ["look", "build", "manual"]) expect(runs(name, context), name).toBe(false);
});

test("by hand, the look on the machine comes first; the release is built only when it said so, then deployed", () => {
  expect(runs("look", byHand(A))).toBe(true);
  expect(field(job("look"), "needs")).toBeUndefined();
  expect(list(deploy.required(job("build"), "needs"))).toEqual(["look"]);
  expect(list(deploy.required(job("manual"), "needs"))).toEqual(["look", "build"]);

  // Kept on the machine: no build, and the deploy goes ahead.
  const kept = byHand(A);
  expect(runs("build", kept)).toBe(false);
  expect(runs("manual", kept)).toBe(true);
  // Not kept: built, then deployed once the build passed.
  expect(runs("build", byHand(A, { "needs.look.outputs.build": "true" }))).toBe(true);
  expect(runs("manual", byHand(A, { "needs.look.outputs.build": "true", "needs.build.result": "success" }))).toBe(true);
});

test("by hand, nothing is deployed when the look refused the commit, the build failed, or the run was cancelled", () => {
  // The look refused (red): so nothing is built either, its outputs being empty.
  const refused = byHand(A, { "needs.look.result": "failure", "needs.look.outputs.commit": "", "needs.look.outputs.build": "" });
  expect(runs("build", refused)).toBe(false);
  expect(runs("manual", refused)).toBe(false);
  for (const result of ["failure", "cancelled"]) {
    expect(runs("manual", byHand(A, { "needs.look.outputs.build": "true", "needs.build.result": result })), result).toBe(false);
  }
  expect(runs("manual", byHand(A, { "cancelled()": true }))).toBe(false);
});

test("the jobs on the machine run on its runner, the build on a hosted one, and no other workflow names that runner", () => {
  const label = runnerEnv("RUNNER_LABEL");
  for (const name of onMachine) expect(deploy.required(job(name), "runs-on"), name).toBe(label);
  expect(deploy.required(job("build"), "runs-on")).toBe("ubuntu-latest");
  const naming = readdirSync(workflows).filter((name) => readFileSync(join(workflows, name), "utf8").includes(label));
  expect(naming).toEqual(["deploy-preview.yml"]);
});

test("both deploys are in one concurrency group, where a running deploy is never cancelled and only the newest waits", () => {
  const group = (name: string, context: Context): string =>
    filled(deploy.required(deploy.under("concurrency", job(name)), "group"), context);
  const automatic = group("deploy", passedOnMain("101", A));
  expect(group("deploy", passedOnMain("102", B))).toBe(automatic);
  expect(group("manual", byHand(B))).toBe(automatic);
  for (const [name, context] of [
    ["deploy", passedOnMain("102", B)],
    ["manual", byHand(B)],
  ] as const) {
    const concurrency = deploy.under("concurrency", job(name));
    expect(holds(deploy.required(concurrency, "cancel-in-progress"), context)).toBe(false);
    // `queue: max` would keep every waiting deploy; GitHub's default keeps the newest and cancels the older.
    expect(deploy.keys(concurrency).sort()).toEqual(["cancel-in-progress", "group"]);
  }
  // On the two deploy jobs only, behind their `if`: a run whose job is skipped must not take the place of a
  // deploy that waits, and the look and the build, which change nothing on the machine, never hold the preview.
  // So the workflow itself has no group.
  expect(deploy.lines.filter((line) => line.trim() === "concurrency:")).toEqual(["    concurrency:", "    concurrency:"]);
  // And no group of CI's: a name shared across workflows cancels the other's runs.
  expect(ci.text).not.toContain(automatic);
});

test("the deploy jobs' token may read the repository and the artifacts, and delete an artifact; the look and the build only read", () => {
  const trimmed = (lines: string[]): string[] => lines.map((line) => line.trim()).sort();
  expect(trimmed(deploy.under("permissions"))).toEqual(["actions: write", "contents: read"]);
  for (const name of ["look", "build"]) expect(trimmed(deploy.under("permissions", job(name))), name).toEqual(["contents: read"]);
  for (const name of ["deploy", "manual"]) expect(field(job(name), "permissions"), name).toBeUndefined();
  expect(deploy.text.match(/^\s*permissions:/gm)).toHaveLength(3);
});

test("no secret is used: nothing stored in GitHub gives access to the machine", () => {
  expect(deploy.text).not.toContain("secrets.");
  expect(deploy.text).not.toMatch(/\bssh\b/);
});

test("no workflow names the script that resets the preview, nor does the deploy job, which never skips the way back", () => {
  for (const name of readdirSync(workflows)) {
    expect(readFileSync(join(workflows, name), "utf8"), name).not.toContain("reset.sh");
  }
  const job = readFileSync(join(import.meta.dirname, "../deploy/polis.exe.xyz/job.sh"), "utf8");
  expect(job).not.toContain("reset.sh");
  expect(job).not.toContain("--no-rollback");
});

test("the commit typed into Run workflow reaches the machine only through the environment of the look, never inside a script", () => {
  // In a `run:`, ${{ }} is pasted into the script before the shell reads it.
  expect(deploy.lines.filter((line) => /^\s*(- )?run:/.test(line) && line.includes("${{"))).toEqual([]);
  expect(deploy.lines.filter((line) => line.includes("inputs.")).map((line) => line.trim())).toEqual([`COMMIT: \${{ inputs.commit }}`]);
  const look = deploy.steps(job("look")).find((step) => field(step, "run") !== undefined);
  if (!look) throw new Error("the look runs nothing");
  expect(filled(deploy.required(deploy.given(look, "env"), "COMMIT"), byHand("$(rm -rf /)"))).toBe("$(rm -rf /)");
  // The jobs after it are given what the look printed once it had checked it, not what was typed.
  const outputs = deploy.under("outputs", job("look"));
  expect(deploy.required(outputs, "commit")).toBe(`\${{ steps.look.outputs.commit }}`);
  expect(deploy.required(outputs, "build")).toBe(`\${{ steps.look.outputs.build }}`);
  expect(deploy.required(look, "id")).toBe("look");
});

const uses = (step: string[], action: string): boolean => field(step, "uses")?.startsWith(`${action}@`) ?? false;

test("on the machine the checkout is github.sha, a commit of main, with its history, holding no credentials once it is made", () => {
  for (const name of onMachine) {
    const checkout = deploy.steps(job(name)).find((step) => uses(step, "actions/checkout"));
    if (!checkout) throw new Error(`the job ${name} checks nothing out`);
    const given = deploy.given(checkout);
    // No ref: github.sha, a commit of main, never the code of a pull request or of the commit typed.
    expect(field(given, "ref"), name).toBeUndefined();
    expect(field(given, "repository"), name).toBeUndefined();
    // The decisions ask git what a commit contains and whether main has it: the history, not the last commit only.
    expect(deploy.required(given, "fetch-depth"), name).toBe("0");
    expect(deploy.required(given, "persist-credentials"), name).toBe("false");
  }
});

test("the automatic deploy's release is the artifact CI uploaded for the commit that triggered the run, taken from that run", () => {
  const download = deploy.steps(job("deploy")).find((step) => uses(step, "actions/download-artifact"));
  const upload = ci.steps().find((step) => uses(step, "actions/upload-artifact"));
  if (!download || !upload) throw new Error("no download in the deploy job, or no upload in ci.yml");
  const context = passedOnMain("101", A);
  const given = deploy.given(download);
  // The name CI gives it for the same commit.
  const uploaded = filled(ci.required(ci.given(upload), "name"), { "github.sha": A });
  expect(filled(deploy.required(given, "name"), context)).toBe(uploaded);
  expect(filled(deploy.required(given, "run-id"), context)).toBe("101");
  expect(filled(deploy.required(given, "github-token"), context)).toBe("the job's token");
  // Under the runner's temporary directory, which the runner empties at the start and end of each job.
  expect(filled(deploy.required(given, "path"), context)).toBe("/runner/temp/release");
});

test("the build by hand is the commit's own build.sh on a hosted runner, uploaded under the name CI gives a release, kept a day", () => {
  const steps = deploy.steps(job("build"));
  const context = byHand(A, { "needs.look.outputs.build": "true" });
  const checkout = steps.find((step) => uses(step, "actions/checkout"));
  const upload = steps.find((step) => uses(step, "actions/upload-artifact"));
  const ciUpload = ci.steps().find((step) => uses(step, "actions/upload-artifact"));
  if (!checkout || !upload || !ciUpload) throw new Error("the build checks nothing out or uploads nothing, or CI uploads nothing");
  expect(filled(deploy.required(deploy.given(checkout), "ref"), context)).toBe(A);
  expect(deploy.required(deploy.given(checkout), "persist-credentials")).toBe("false");
  expect(steps.map((step) => field(step, "run")).filter(Boolean)).toEqual([
    "npm ci",
    'deploy/polis.exe.xyz/build.sh "$RUNNER_TEMP/release"',
  ]);
  const given = deploy.given(upload);
  const fromCi = ci.given(ciUpload);
  expect(filled(deploy.required(given, "name"), context)).toBe(filled(ci.required(fromCi, "name"), { "github.sha": A }));
  expect(filled(deploy.required(given, "path"), context)).toBe(`/runner/temp/release/pol-${A}.tar.gz`);
  // overwrite: Re-run all jobs builds and uploads again under the same name, which the run already holds.
  for (const key of ["if-no-files-found", "retention-days", "compression-level", "overwrite"]) {
    expect(deploy.required(given, key), key).toBe(ci.required(fromCi, key));
  }
});

test("the deploy by hand takes the release the build made in this run, only when there was a build", () => {
  const download = deploy.steps(job("manual")).find((step) => uses(step, "actions/download-artifact"));
  if (!download) throw new Error("the deploy by hand downloads nothing");
  expect(holds(deploy.required(download, "if"), byHand(A))).toBe(false);
  const built = byHand(A, { "needs.look.outputs.build": "true", "needs.build.result": "success" });
  expect(holds(deploy.required(download, "if"), built)).toBe(true);
  const given = deploy.given(download);
  expect(filled(deploy.required(given, "name"), built)).toBe(`pol-release-${A}`);
  // This run's own artifact: no other run is named.
  expect(field(given, "run-id")).toBeUndefined();
  expect(filled(deploy.required(given, "path"), built)).toBe("/runner/temp/release");
});

/** The one step of a job that runs a command, the last one; and what it is given through the environment. */
function machineStep(name: string): { run: string; env: string[] } {
  const all = deploy.steps(job(name));
  const steps = all.filter((step) => field(step, "run") !== undefined);
  expect(steps).toHaveLength(1);
  const [step] = steps;
  if (!step) throw new Error("unreachable: one was found above");
  expect(all.indexOf(step)).toBe(all.length - 1);
  return { run: deploy.required(step, "run"), env: deploy.given(step, "env") };
}

test("the machine's steps are job.sh, given the commit, the run its release is in and where the release was put", () => {
  const automatic = machineStep("deploy");
  expect(automatic.run).toBe('deploy/polis.exe.xyz/job.sh automatic "$COMMIT" "$CI_RUN" "$RUNNER_TEMP/release"');
  const context = passedOnMain("101", A);
  expect(filled(deploy.required(automatic.env, "COMMIT"), context)).toBe(A);
  expect(filled(deploy.required(automatic.env, "CI_RUN"), context)).toBe("101");
  expect(filled(deploy.required(automatic.env, "GITHUB_TOKEN"), context)).toBe("the job's token");

  const look = machineStep("look");
  expect(look.run).toBe('deploy/polis.exe.xyz/job.sh look "$COMMIT" "$GITHUB_RUN_ID"');

  const manual = machineStep("manual");
  expect(manual.run).toBe('deploy/polis.exe.xyz/job.sh manual "$COMMIT" "$GITHUB_RUN_ID" "$RUNNER_TEMP/release"');
  expect(filled(deploy.required(manual.env, "COMMIT"), byHand(A))).toBe(A);
  expect(filled(deploy.required(manual.env, "GITHUB_TOKEN"), byHand(A))).toBe("the job's token");
  // A step runs only when the ones before it passed.
  expect(deploy.text).not.toContain("continue-on-error");
});
