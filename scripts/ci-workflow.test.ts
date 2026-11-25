// .github/workflows/ci.yml runs only on GitHub, so what must stay true of it
// is read from the file here. Its expressions are worked out under the values
// GitHub documents for the two events it runs on:
//   push to main    github.ref is refs/heads/main, github.sha the pushed tip
//   pull_request    github.ref is refs/pull/<number>/merge, github.sha that
//                   branch's merge commit
// and github.run_id is one number per run, kept when the run is run again.
//
// The file is read as text, by its layout (a plain value after each key, steps
// as a list under `steps:`), and the expressions by the little of GitHub's
// expression language the workflow uses. Anything else stops the test with
// what it could not read, instead of passing.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const text = readFileSync(join(import.meta.dirname, "../.github/workflows/ci.yml"), "utf8");

type Value = string | boolean | null;
/** What an expression may name, by its full name (`github.ref`). */
type Context = Record<string, string>;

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

const truthy = (value: Value): boolean => value !== false && value !== null && value !== "";
// GitHub compares strings without regard to case.
const same = (left: Value, right: Value): boolean =>
  typeof left === "string" && typeof right === "string" ? left.toLowerCase() === right.toLowerCase() : left === right;

/** The value of an expression made of names, 'strings', true, false, null, ( ), !, ==, !=, && and ||. */
function evaluate(source: string, context: Context): Value {
  const tokens = source.match(/'(?:[^']|'')*'|==|!=|&&|\|\||[!()]|[A-Za-z_][\w.-]*|\S+/g) ?? [];
  let at = 0;
  const unread = (what: string): Error => new Error(`this test cannot read ${what} in the expression: ${source.trim()}`);

  function operand(): Value {
    const token = tokens[at++];
    if (token === undefined) throw unread("the end");
    if (token === "(") {
      const inner = either();
      if (tokens[at++] !== ")") throw unread("an unclosed (");
      return inner;
    }
    if (token === "!") return !truthy(operand());
    if (token.startsWith("'")) return token.slice(1, -1).replaceAll("''", "'");
    if (token === "true") return true;
    if (token === "false") return false;
    if (token === "null") return null;
    // A name followed by ( is a function: always(), failure(), contains() and the rest.
    if (!/^[A-Za-z_][\w.-]*$/.test(token) || tokens[at] === "(") throw unread(token);
    const named = context[token];
    if (named === undefined) throw unread(`the name ${token}`);
    return named;
  }
  function compared(): Value {
    let left = operand();
    while (tokens[at] === "==" || tokens[at] === "!=") {
      const negated = tokens[at++] === "!=";
      left = same(left, operand()) !== negated;
    }
    return left;
  }
  // && and || give one of their operands, which is how `a && b || c` picks b or c.
  function both(): Value {
    let left = compared();
    while (tokens[at] === "&&") {
      at++;
      const right = compared();
      left = truthy(left) ? right : left;
    }
    return left;
  }
  function either(): Value {
    let left = both();
    while (tokens[at] === "||") {
      at++;
      const right = both();
      left = truthy(left) ? left : right;
    }
    return left;
  }

  const value = either();
  if (at !== tokens.length) throw unread(String(tokens[at]));
  return value;
}

/** A value of the file with each ${{ }} in it worked out. */
function filled(written: string, context: Context): string {
  return written.replace(/\$\{\{(.*?)\}\}/g, (_, source: string) => {
    const value = evaluate(source, context);
    return value === null ? "" : String(value);
  });
}

/** Whether a condition holds: an `if:`, with or without ${{ }} around it, or `cancel-in-progress:`. */
function holds(written: string, context: Context): boolean {
  const whole = written.match(/^\$\{\{(.*)\}\}$/);
  return truthy(evaluate(whole?.[1] ?? written, context));
}

/** What is written after `key:` on the first line that sets it; undefined when none does. */
function field(lines: string[], key: string): string | undefined {
  for (const line of lines) {
    const found = line.match(/^\s*(?:- )?([\w-]+):\s*(.*)$/);
    if (found?.[1] !== key) continue;
    const value = (found[2] ?? "").trim();
    if (/^["'>|&*[{]/.test(value)) throw new Error(`this test reads plain one-line values, not: ${line.trim()}`);
    return value;
  }
  return undefined;
}

function required(lines: string[], key: string): string {
  const value = field(lines, key);
  if (!value) throw new Error(`ci.yml sets no ${key} where one is expected`);
  return value;
}

/** The lines under a key at the left margin, without blank lines and comments. */
function under(key: string): string[] {
  const lines = text.split("\n");
  const start = lines.indexOf(`${key}:`);
  if (start < 0) throw new Error(`ci.yml has no ${key}: at the left margin`);
  const end = lines.findIndex((line, index) => index > start && /^\S/.test(line) && !line.startsWith("#"));
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
}

/** Every step of every job, in the order written, each as its lines. */
function steps(): string[][] {
  const found: string[][] = [];
  let item: string | undefined;
  for (const line of under("jobs")) {
    const list = line.match(/^(\s*)steps:\s*$/);
    if (list) {
      item = `${list[1]}  - `;
    } else if (item !== undefined && line.startsWith(item)) {
      found.push([line]);
    } else if (item !== undefined && line.startsWith(" ".repeat(item.length))) {
      found.at(-1)?.push(line);
    } else {
      item = undefined;
    }
  }
  return found;
}

const uploads = (step: string[]): boolean => field(step, "uses")?.startsWith("actions/upload-artifact@") ?? false;

/** The lines under a step's `with:`: what it gives the action. */
function inputs(step: string[]): string[] {
  const start = step.findIndex((line) => line.trim() === "with:");
  const depth = (line: string): number => line.length - line.trimStart().length;
  const opening = step[start];
  if (opening === undefined) return [];
  const rest = step.slice(start + 1);
  const end = rest.findIndex((line) => depth(line) <= depth(opening));
  return end < 0 ? rest : rest.slice(0, end);
}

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
