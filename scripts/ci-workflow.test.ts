// .github/workflows/ci.yml runs only on GitHub, so what must stay true of it
// is read from the file here (scripts/workflow-file.ts). Its expressions are
// worked out under the values GitHub documents for the two events it runs on:
//   push to main    github.ref is refs/heads/main, github.sha the pushed tip
//   pull_request    github.ref is refs/pull/<number>/merge, github.sha that
//                   branch's merge commit
// and github.run_id is one number per run, kept when the run is run again.

import { join } from "node:path";
import { expect, test } from "vitest";
import { type Context, field, filled, holds, Workflow } from "./workflow-file.ts";

const ci = new Workflow(join(import.meta.dirname, "../.github/workflows/ci.yml"));
const { text } = ci;
const under = (key: string): string[] => ci.under(key);
const required = (lines: string[], key: string): string => ci.required(lines, key);
const steps = (): string[][] => ci.steps();
const inputs = (step: string[]): string[] => ci.given(step);

const A = "a".repeat(40);
const B = "b".repeat(40);

function pushToMain(run: string, sha: string): Context {
  return {
    "github.workflow": "CI",
    "github.event_name": "push",
    "github.ref": "refs/heads/main",
    "github.sha": sha,
    "github.run_id": run,
    "runner.temp": "/runner/temp",
  };
}

function pullRequest(run: string, number: number): Context {
  return {
    "github.workflow": "CI",
    "github.event_name": "pull_request",
    "github.ref": `refs/pull/${number}/merge`,
    "github.sha": B,
    "github.run_id": run,
    "runner.temp": "/runner/temp",
  };
}

const uploads = (step: string[]): boolean => field(step, "uses")?.startsWith("actions/upload-artifact@") ?? false;

test("a run on main is alone in its concurrency group, and no newer run cancels it", () => {
  const concurrency = under("concurrency");
  const group = (context: Context): string => filled(required(concurrency, "group"), context);
  // A group that runs on main shared would keep one of them waiting and cancel the others that wait.
  expect(group(pushToMain("101", A))).not.toBe(group(pushToMain("102", B)));
  expect(holds(required(concurrency, "cancel-in-progress"), pushToMain("101", A))).toBe(false);
  // Nothing else in the group setting brings a queue or a second rule in.
  expect(concurrency.map((line) => line.trim().split(":")[0]).sort()).toEqual(["cancel-in-progress", "group"]);
});

test("a pull request's newer run cancels its older one, and no other pull request's", () => {
  const concurrency = under("concurrency");
  const group = (context: Context): string => filled(required(concurrency, "group"), context);
  expect(group(pullRequest("201", 7))).toBe(group(pullRequest("202", 7)));
  expect(holds(required(concurrency, "cancel-in-progress"), pullRequest("202", 7))).toBe(true);
  expect(group(pullRequest("203", 8))).not.toBe(group(pullRequest("202", 7)));
});

test("the workflow's token can only read the repository", () => {
  expect(under("permissions").map((line) => line.trim())).toEqual(["contents: read"]);
  // No job widens it, and no event runs the workflow with the base repository's rights.
  expect(text.match(/^\s*permissions:/gm)).toHaveLength(1);
  expect(text).not.toContain("pull_request_target");
});

test("every job runs on a GitHub-hosted runner", () => {
  const runners = [...text.matchAll(/^\s*runs-on:\s*(.*)$/gm)].map((found) => found[1]);
  expect(runners).toEqual(["ubuntu-latest"]);
});

test("the release is built and uploaded on main only, and only after verification passed", () => {
  const all = steps();
  const verify = all.findIndex((step) => field(step, "run") === "npm run verify");
  const build = all.findIndex((step) => field(step, "run")?.includes("deploy/polis.exe.xyz/build.sh"));
  const upload = all.findIndex(uploads);
  expect(verify).toBeGreaterThanOrEqual(0);
  expect(build).toBeGreaterThan(verify);
  expect(upload).toBeGreaterThan(build);
  expect(all.filter(uploads)).toHaveLength(1);

  for (const step of [all[build], all[upload]]) {
    if (!step) throw new Error("unreachable: both were found above");
    // A condition that asked always() or failure() would not be read at all (see evaluate).
    const condition = required(step, "if");
    expect(holds(condition, pushToMain("101", A))).toBe(true);
    expect(holds(condition, pullRequest("201", 7))).toBe(false);
  }
  // A step runs only when the ones before it passed, unless one of them is let fail.
  expect(text).not.toContain("continue-on-error");
});

test("the artifact is named after its commit, holds the archive build.sh makes, and is kept one day", () => {
  const upload = steps().find(uploads);
  if (!upload) throw new Error("ci.yml uploads nothing");
  const given = inputs(upload);
  const context = pushToMain("101", A);
  expect(filled(required(given, "name"), context)).toBe(`pol-release-${A}`);
  // One file, named as build.sh names the release of that commit.
  expect(filled(required(given, "path"), context)).toMatch(new RegExp(`/pol-${A}\\.tar\\.gz$`));
  expect(required(given, "retention-days")).toBe("1");
  // A release that was not built stops the run instead of passing with a warning.
  expect(required(given, "if-no-files-found")).toBe("error");
});
