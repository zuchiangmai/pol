// .github/workflows/deploy-preview.yml runs only on GitHub, on the preview
// machine's runner, so what must stay true of it is read from the file here
// (scripts/workflow-file.ts). Its expressions are worked out under the values
// GitHub documents for a workflow_run event (events-that-trigger-workflows,
// "workflow_run"): github.sha is the newest commit of the default branch and
// the workflow file is the default branch's, whatever run triggered it; what
// that run was is github.event.workflow_run: its conclusion, the event it ran
// for (push or pull_request), its head_branch and head_sha, and its id.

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

/** The deploy workflow run that CI's run `ci` triggers when it completes: a run of its own, numbered after CI's. */
function after(ci: { run: string; sha: string; conclusion: string; event: string; branch: string }): Context {
  return {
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

const job = (): string[] => {
  const jobs = deploy.under("jobs");
  expect(deploy.keys(jobs)).toEqual(["deploy"]);
  return deploy.under("deploy", jobs);
};

test("it starts when CI completes on main, and from no other event", () => {
  const on = deploy.under("on");
  expect(deploy.keys(on)).toEqual(["workflow_run"]);
  const trigger = deploy.under("workflow_run", on);
  // The workflow it waits for is CI, by the name ci.yml gives it.
  expect(list(deploy.required(trigger, "workflows"))).toEqual([ci.required(ci.lines, "name")]);
  expect(list(deploy.required(trigger, "types"))).toEqual(["completed"]);
  expect(list(deploy.required(trigger, "branches"))).toEqual(["main"]);
  for (const event of ["pull_request", "pull_request_target", "push:", "schedule", "issue_comment"]) {
    expect(deploy.text).not.toContain(event);
  }
});

test("the job runs only for a CI run on main that passed and was a push: never for a pull request, whatever its branch is called", () => {
  const condition = deploy.required(job(), "if");
  const runs = (conclusion: string, event: string, branch: string): boolean =>
    holds(condition, after({ run: "101", sha: A, conclusion, event, branch }));

  expect(runs("success", "push", "main")).toBe(true);
  // A pull request from a branch named main, in a fork or not.
  expect(runs("success", "pull_request", "main")).toBe(false);
  for (const conclusion of ["failure", "cancelled", "timed_out", "skipped", "action_required"]) {
    expect(runs(conclusion, "push", "main")).toBe(false);
  }
  expect(runs("success", "push", "feat/x")).toBe(false);
});

test("the job runs on the preview machine's runner, and no other workflow names that runner", () => {
  const label = runnerEnv("RUNNER_LABEL");
  expect(deploy.required(job(), "runs-on")).toBe(label);
  const naming = readdirSync(workflows).filter((name) => readFileSync(join(workflows, name), "utf8").includes(label));
  expect(naming).toEqual(["deploy-preview.yml"]);
});

test("every deploy is in one concurrency group, where a running deploy is never cancelled and only the newest waits", () => {
  const concurrency = deploy.under("concurrency", job());
  const group = (context: Context): string => filled(deploy.required(concurrency, "group"), context);
  expect(group(passedOnMain("101", A))).toBe(group(passedOnMain("102", B)));
  expect(holds(deploy.required(concurrency, "cancel-in-progress"), passedOnMain("102", B))).toBe(false);
  // `queue: max` would keep every waiting deploy; GitHub's default keeps the newest and cancels the older.
  expect(deploy.keys(concurrency).sort()).toEqual(["cancel-in-progress", "group"]);
  // On the job, behind its `if`: a run whose job is skipped (CI failed, or ran for a pull request)
  // must not take the place of a deploy that waits. So the workflow itself has no group.
  expect(deploy.lines.filter((line) => line.trim() === "concurrency:")).toEqual(["    concurrency:"]);
  // And no group of CI's: a name shared across workflows cancels the other's runs.
  expect(ci.text).not.toContain(group(passedOnMain("101", A)));
});

test("the job's token may read the repository and the artifacts, and delete an artifact; nothing else", () => {
  expect(
    deploy
      .under("permissions")
      .map((line) => line.trim())
      .sort(),
  ).toEqual(["actions: write", "contents: read"]);
  expect(deploy.text.match(/^\s*permissions:/gm)).toHaveLength(1);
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

const uses = (step: string[], action: string): boolean => field(step, "uses")?.startsWith(`${action}@`) ?? false;

test("the checkout is main's newest commit with its history, holding no credentials once it is made", () => {
  const checkout = deploy.steps().find((step) => uses(step, "actions/checkout"));
  if (!checkout) throw new Error("deploy-preview.yml checks nothing out");
  const given = deploy.given(checkout);
  // No ref: github.sha, the newest commit of main, never the code of a pull request.
  expect(field(given, "ref")).toBeUndefined();
  expect(field(given, "repository")).toBeUndefined();
  // The skip decision asks git what a commit contains: the history, not the last commit only.
  expect(deploy.required(given, "fetch-depth")).toBe("0");
  expect(deploy.required(given, "persist-credentials")).toBe("false");
});

test("the release is the artifact CI uploaded for the commit that triggered the run, taken from that run", () => {
  const all = deploy.steps();
  const download = all.find((step) => uses(step, "actions/download-artifact"));
  const upload = ci.steps().find((step) => uses(step, "actions/upload-artifact"));
  if (!download || !upload) throw new Error("no download in deploy-preview.yml, or no upload in ci.yml");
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

test("the machine's steps are job.sh, given the commit, CI's run and where the release was put", () => {
  const all = deploy.steps();
  const steps = all.filter((step) => field(step, "run") !== undefined);
  expect(steps).toHaveLength(1);
  const [step] = steps;
  if (!step) throw new Error("unreachable: one was found above");
  expect(all.indexOf(step)).toBe(all.length - 1);
  expect(deploy.required(step, "run")).toBe('deploy/polis.exe.xyz/job.sh automatic "$COMMIT" "$CI_RUN" "$RUNNER_TEMP/release"');
  // Given through the environment, not written into the script.
  const env = deploy.given(step, "env");
  const context = passedOnMain("101", A);
  expect(filled(deploy.required(env, "COMMIT"), context)).toBe(A);
  expect(filled(deploy.required(env, "CI_RUN"), context)).toBe("101");
  expect(filled(deploy.required(env, "GITHUB_TOKEN"), context)).toBe("the job's token");
  // A step runs only when the ones before it passed.
  expect(deploy.text).not.toContain("continue-on-error");
});
