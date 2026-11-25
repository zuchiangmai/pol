// A workflow under .github/workflows runs only on GitHub, so what must stay
// true of it is read from the file by its tests (scripts/ci-workflow.test.ts,
// scripts/deploy-workflow.test.ts). The file is read as text, by its layout (a
// plain value after each key, a block as the lines indented under its key,
// steps as a list under `steps:`), and its expressions by the little of
// GitHub's expression language the workflows use. Anything else stops the test
// with what it could not read, instead of passing.

import { readFileSync } from "node:fs";
import { basename } from "node:path";

export type Value = string | boolean | null;
/**
 * What an expression may name, by its full name (`github.ref`). A status
 * function, which takes no argument, is named with its parentheses
 * (`cancelled()`). A name the event does not have is null.
 */
export type Context = Record<string, Value>;

export const truthy = (value: Value): boolean => value !== false && value !== null && value !== "";
// GitHub compares strings without regard to case.
const same = (left: Value, right: Value): boolean =>
  typeof left === "string" && typeof right === "string" ? left.toLowerCase() === right.toLowerCase() : left === right;

/** The value of an expression made of names, status functions, 'strings', true, false, null, ( ), !, ==, !=, && and ||. */
export function evaluate(source: string, context: Context): Value {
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
    if (!/^[A-Za-z_][\w.-]*$/.test(token)) throw unread(token);
    // A name followed by ( is a function. One without arguments (always(), cancelled()) is read from the context.
    if (tokens[at] === "(") {
      if (tokens[at + 1] !== ")") throw unread(`${token}(`);
      at += 2;
      const status = context[`${token}()`];
      if (status === undefined) throw unread(`${token}()`);
      return status;
    }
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
export function filled(written: string, context: Context): string {
  return written.replace(/\$\{\{(.*?)\}\}/g, (_, source: string) => {
    const value = evaluate(source, context);
    return value === null ? "" : String(value);
  });
}

/** Whether a condition holds: an `if:`, with or without ${{ }} around it, or `cancel-in-progress:`. */
export function holds(written: string, context: Context): boolean {
  const whole = written.match(/^\$\{\{(.*)\}\}$/);
  return truthy(evaluate(whole?.[1] ?? written, context));
}

/** What is written after `key:` on the first line that sets it; undefined when none does. */
export function field(lines: readonly string[], key: string): string | undefined {
  for (const line of lines) {
    const found = line.match(/^\s*(?:- )?([\w-]+):\s*(.*)$/);
    if (found?.[1] !== key) continue;
    const value = (found[2] ?? "").trim();
    if (/^["'>|&*{]/.test(value) || (value.startsWith("[") && !value.endsWith("]"))) {
      throw new Error(`this test reads plain one-line values, not: ${line.trim()}`);
    }
    return value;
  }
  return undefined;
}

/** The items of a one-line list, `[a, b]`; throws when the value is not one. */
export function list(value: string): string[] {
  const inner = value.match(/^\[(.*)\]$/)?.[1];
  if (inner === undefined) throw new Error(`this test reads lists written [a, b], not: ${value}`);
  return inner
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

const depth = (line: string): number => line.length - line.trimStart().length;

/** One workflow file, read. */
export class Workflow {
  readonly name: string;
  readonly text: string;
  readonly lines: readonly string[];

  constructor(path: string) {
    this.name = basename(path);
    this.text = readFileSync(path, "utf8");
    // Without blank lines and comments.
    this.lines = this.text.split("\n").filter((line) => line.trim() !== "" && !line.trim().startsWith("#"));
  }

  required(lines: readonly string[], key: string): string {
    const value = field(lines, key);
    if (!value) throw new Error(`${this.name} sets no ${key} where one is expected`);
    return value;
  }

  /**
   * The lines indented under the first line that is `key:` alone: in the whole
   * file, at the left margin; in `lines` when given, at any depth.
   */
  under(key: string, lines?: readonly string[]): string[] {
    const within = lines ?? this.lines;
    const start = within.findIndex((line) => line.trim() === `${key}:` && (lines !== undefined || depth(line) === 0));
    const opening = within[start];
    if (opening === undefined) throw new Error(`${this.name} has no ${key}: where one is expected`);
    const rest = within.slice(start + 1);
    const end = rest.findIndex((line) => depth(line) <= depth(opening));
    return end < 0 ? rest : rest.slice(0, end);
  }

  /** The keys set right under a block, in the order written. */
  keys(block: readonly string[]): string[] {
    const top = Math.min(...block.map(depth));
    return block.filter((line) => depth(line) === top).map((line) => line.trim().split(":")[0] ?? "");
  }

  /** Every step of every job, or of the job whose lines are given, in the order written, each as its lines. */
  steps(job?: readonly string[]): string[][] {
    const found: string[][] = [];
    let item: string | undefined;
    for (const line of job ?? this.under("jobs")) {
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

  /** The lines under a step's `with:` (what it gives the action), or `env:`. */
  given(step: readonly string[], key: "with" | "env" = "with"): string[] {
    const start = step.findIndex((line) => line.trim() === `${key}:`);
    const opening = step[start];
    if (opening === undefined) return [];
    const rest = step.slice(start + 1);
    const end = rest.findIndex((line) => depth(line) <= depth(opening));
    return end < 0 ? rest : rest.slice(0, end);
  }
}
