// The version document of a built page: /version.json at the root of the
// build, which says which commit the page was built from and when. The build
// writes it (apps/web/vite.config.ts) and the release smoke check reads it
// back from a running site (scripts/release-smoke.ts --commit).
//
//   {"commit": "<full 40-hex SHA>", "builtAt": "<ISO 8601, UTC>", "dirty": <boolean>}

import { execFileSync } from "node:child_process";

export interface Version {
  /** The commit the build's tree was at: the full SHA. */
  readonly commit: string;
  /** When the build was made: ISO 8601, UTC. */
  readonly builtAt: string;
  /** The tree had uncommitted changes: the page is not exactly that commit's. */
  readonly dirty: boolean;
}

export type Readback = { readonly version: Version } | { readonly problem: string };

/** A full commit SHA: 40 hex digits, as a release is named and as /version.json names its commit. */
export const FULL_SHA = /^[0-9a-f]{40}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

/** The state of a source tree that a build is stamped with. */
export interface Tree {
  readonly commit: string;
  readonly dirty: boolean;
}

/**
 * The tree of the git checkout that holds `dir`. Dirty means what the deploy
 * scripts refuse as uncommitted changes (`git status --porcelain
 * --untracked-files=no`): a file git does not track does not count.
 */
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

/** The version document of a build made from `tree` at `at`. */
export function stamp(tree: Tree, at: Date): Version {
  if (!FULL_SHA.test(tree.commit)) throw new Error(`"${tree.commit}" is not a full commit SHA`);
  return { commit: tree.commit, builtAt: at.toISOString(), dirty: tree.dirty };
}

/** A value read as a version document; undefined when it is not one. */
function asVersion(value: unknown): Version | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { commit, builtAt, dirty } = value as { commit?: unknown; builtAt?: unknown; dirty?: unknown };
  if (typeof commit !== "string" || !FULL_SHA.test(commit)) return undefined;
  if (typeof builtAt !== "string" || !UTC_TIME.test(builtAt) || Number.isNaN(Date.parse(builtAt))) return undefined;
  if (typeof dirty !== "boolean") return undefined;
  return { commit, builtAt, dirty };
}

/** A text read as a version document (the body of an answer, the file in a build); undefined when it is not one. */
export function parse(text: string): Version | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    value = undefined;
  }
  return asVersion(value);
}

/**
 * What an origin's /version.json answered, judged against the commit expected
 * there. A server that answers every unknown path with the page says 200 for a
 * build that has no version document, so the body decides, not the status alone.
 */
export function readback(status: number, body: string, expected: string): Readback {
  if (!FULL_SHA.test(expected)) return { problem: `the expected commit "${expected}" is not a full SHA (40 hex digits)` };
  if (status !== 200) return { problem: `no version document: ${status}` };
  const version = parse(body);
  if (version === undefined) return { problem: "no version document: the page was built without one" };
  if (version.commit !== expected) return { problem: `built from ${version.commit}, expected ${expected}` };
  return { version };
}
