import { execFileSync } from "node:child_process";

export interface Version {
  readonly commit: string;
  readonly builtAt: string;
  readonly dirty: boolean;
}

export type Readback = { readonly version: Version } | { readonly problem: string };

export const FULL_SHA = /^[0-9a-f]{40}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export interface Tree {
  readonly commit: string;
  readonly dirty: boolean;
}

export function treeOf(dir: string): Tree {
  const git = (...args: string[]): string =>
    execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  let commit: string;
  try {
    commit = git("rev-parse", "HEAD");
  } catch {
    throw new Error(`${dir} is not a git checkout with a commit: a build is stamped with the commit it is made from`);
  }
  return { commit, dirty: git("status", "--porcelain", "--untracked-files=no") !== "" };
}

export function stamp(tree: Tree, at: Date): Version {
  if (!FULL_SHA.test(tree.commit)) throw new Error(`"${tree.commit}" is not a full commit SHA`);
  return { commit: tree.commit, builtAt: at.toISOString(), dirty: tree.dirty };
}

function asVersion(value: unknown): Version | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { commit, builtAt, dirty } = value as { commit?: unknown; builtAt?: unknown; dirty?: unknown };
  if (typeof commit !== "string" || !FULL_SHA.test(commit)) return undefined;
  if (typeof builtAt !== "string" || !UTC_TIME.test(builtAt) || Number.isNaN(Date.parse(builtAt))) return undefined;
  if (typeof dirty !== "boolean") return undefined;
  return { commit, builtAt, dirty };
}

export function parse(text: string): Version | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  return asVersion(value);
}

export function readback(status: number, body: string, expected: string): Readback {
  if (!FULL_SHA.test(expected)) return { problem: `the expected commit "${expected}" is not a full SHA (40 hex digits)` };
  if (status !== 200) return { problem: `no version document: ${status}` };
  const version = parse(body);
  if (version === undefined) return { problem: "no version document: the page was built without one" };
  if (version.commit !== expected) return { problem: `built from ${version.commit}, expected ${expected}` };
  return { version };
}
