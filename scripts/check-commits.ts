import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const NOT_ENGLISH = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const WORKSPACE_CHANGELOG = /^(?:apps|packages|market)\/.+\/CHANGELOG\.md$/;
const WORKSPACE_PKG_JSON = /^(?:apps|packages|market)\/.+\/package\.json$/;

/** What is wrong with each message: its first line and the first character that is not English. */
export function check(messages: readonly { readonly id: string; readonly text: string }[]): string[] {
  return messages.flatMap(({ id, text }) => {
    const found = text.match(NOT_ENGLISH);
    return found ? [`${id} "${text.split("\n")[0]?.slice(0, 60)}": says "${found[0]}"; write the whole message in English`] : [];
  });
}

/** The messages of the commits `ref` has that `base` does not; none when `base` is not known here. */
export function messagesSince(root: string, base: string, ref = "HEAD"): { id: string; text: string }[] {
  let out: string;
  try {
    out = execFileSync("git", ["-C", root, "log", "--format=%h%x00%B%x01", `${base}..${ref}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }
  return out
    .split("\x01")
    .map((s) => s.replace(/^\n/, ""))
    .filter((s) => s.includes("\x00"))
    .map((s) => {
      const [id = "", text = ""] = s.split("\x00");
      return { id, text: text.trim() };
    });
}

function jsonVersion(text: string | undefined): string | undefined {
  if (!text) return undefined;
  try {
    const parsed = JSON.parse(text) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/** Reject PR edits to existing package `version` fields or `CHANGELOG.md` files (bypassed only with `POL_RELEASE=1`). */
export function checkReleaseHygiene(
  changes: readonly { readonly path: string; readonly before: string | undefined; readonly after: string | undefined }[],
): string[] {
  const problems: string[] = [];
  for (const { path, before, after } of changes) {
    if (path === "package.json") {
      if (jsonVersion(after) !== undefined) {
        problems.push("package.json: root package.json must stay unversioned — Fix: remove 'version' from root package.json");
      }
      continue;
    }
    if (WORKSPACE_CHANGELOG.test(path) && before !== undefined) {
      problems.push(`${path}: do not modify CHANGELOG.md in PRs — Fix: revert ${path}; changelogs are updated at release time`);
      continue;
    }
    if (WORKSPACE_PKG_JSON.test(path) && before !== undefined && after !== undefined) {
      const oldVer = jsonVersion(before);
      const newVer = jsonVersion(after);
      if (oldVer !== undefined && newVer !== oldVer) {
        problems.push(
          `${path}: do not bump package version (${oldVer} -> ${newVer}) in PRs — Fix: restore "version": "${oldVer}" in ${path}`,
        );
      }
    }
  }
  return problems;
}

/** Collect tracked file changes (committed + working tree) against `base` for release hygiene checks. */
export function releaseChangesSince(
  root: string,
  base: string,
): { readonly path: string; readonly before: string | undefined; readonly after: string | undefined }[] {
  let diffPaths: string;
  try {
    const mergeBase = execFileSync("git", ["-C", root, "merge-base", base, "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    diffPaths = execFileSync("git", ["-C", root, "diff", "--name-only", mergeBase], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const out: { path: string; before: string | undefined; after: string | undefined }[] = [];
    for (const rel of diffPaths
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)) {
      if (rel !== "package.json" && !WORKSPACE_CHANGELOG.test(rel) && !WORKSPACE_PKG_JSON.test(rel)) continue;
      let before: string | undefined;
      try {
        before = execFileSync("git", ["-C", root, "show", `${mergeBase}:${rel}`], {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "ignore"],
        });
      } catch {
        before = undefined;
      }
      const abs = join(root, rel);
      const after = statSync(abs, { throwIfNoEntry: false })?.isFile() ? readFileSync(abs, "utf8") : undefined;
      out.push({ path: rel, before, after });
    }
    return out;
  } catch {
    return [];
  }
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const messages = messagesSince(root, "origin/main");
  const problems = [...check(messages)];
  if (process.env.POL_RELEASE !== "1") {
    problems.push(...checkReleaseHygiene(releaseChangesSince(root, "origin/main")));
  }
  for (const problem of problems) console.error(`BAD ${problem}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  the ${messages.length} commit message(s) not on origin/main are in English and release-clean`);
}
