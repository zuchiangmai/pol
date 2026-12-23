import { execFileSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const NOT_ENGLISH = /[\u3000-\u303f\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
const WORKSPACE_CHANGELOG = /^(?:apps|packages|market)\/.+\/CHANGELOG\.md$/;
const WORKSPACE_PKG_JSON = /^(?:apps|packages|market)\/.+\/package\.json$/;
const APP_PKG_JSON = /^(?:market\/[^/]+|apps\/[^/]+|packages\/app-[^/]+)\/package\.json$/;
const STRICT_SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function check(messages: readonly { readonly id: string; readonly text: string }[]): string[] {
  return messages.flatMap(({ id, text }) => {
    const found = text.match(NOT_ENGLISH);
    return found ? [`${id} "${text.split("\n")[0]?.slice(0, 60)}": says "${found[0]}"; write the whole message in English`] : [];
  });
}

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

function parseJsonRecord(text: string | undefined): Readonly<Record<string, unknown>> | undefined {
  if (!text) return undefined;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Readonly<Record<string, unknown>>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function jsonVersion(text: string | undefined): string | undefined {
  const rec = parseJsonRecord(text);
  return typeof rec?.version === "string" ? rec.version : undefined;
}

function parseSemver(version: string | undefined): readonly [number, number, number] | undefined {
  if (version === undefined) return undefined;
  const match = STRICT_SEMVER.exec(version);
  if (!match) return undefined;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return undefined;
  return [major, minor, patch];
}

function compareSemver(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

export function checkReleaseHygiene(
  changes: readonly { readonly path: string; readonly before: string | undefined; readonly after: string | undefined }[],
): string[] {
  const problems: string[] = [];
  for (const { path, before, after } of changes) {
    if (path === "package.json") {
      const rec = parseJsonRecord(after);
      if (rec && "version" in rec && rec.version !== undefined) {
        problems.push("package.json: root package.json must stay unversioned — Fix: remove 'version' from root package.json");
      }
      continue;
    }
    if (WORKSPACE_CHANGELOG.test(path) && before !== undefined) {
      problems.push(`${path}: do not modify CHANGELOG.md in PRs — Fix: revert ${path}; changelogs are updated at release time`);
      continue;
    }
    if (APP_PKG_JSON.test(path) && before !== undefined && after !== undefined) {
      const oldVer = jsonVersion(before);
      const newVer = jsonVersion(after);
      if (newVer === undefined) {
        problems.push(`${path}: missing string "version" in app package.json — Fix: restore "version": "${oldVer ?? "0.1.0"}" in ${path}`);
        continue;
      }
      const parsedNew = parseSemver(newVer);
      if (!parsedNew) {
        problems.push(
          `${path}: invalid semver "${newVer}" (expected strict X.Y.Z) — Fix: set "version" to a valid X.Y.Z version${oldVer ? ` greater than "${oldVer}"` : ""} in ${path}`,
        );
        continue;
      }
      if (oldVer !== undefined && newVer !== oldVer) {
        const parsedOld = parseSemver(oldVer);
        if (parsedOld && compareSemver(parsedNew, parsedOld) <= 0) {
          problems.push(
            `${path}: app version must move forward (${oldVer} -> ${newVer}) — Fix: bump "version" above "${oldVer}" or restore "${oldVer}" in ${path}`,
          );
        }
      }
      continue;
    }
    if (WORKSPACE_PKG_JSON.test(path) && before !== undefined && after !== undefined) {
      const oldVer = jsonVersion(before);
      const newVer = jsonVersion(after);
      if ((oldVer !== undefined || newVer !== undefined) && newVer !== oldVer) {
        problems.push(
          `${path}: do not bump internal package version (${oldVer ?? "none"} -> ${newVer ?? "missing"}) in PRs — Fix: restore "version": "${oldVer ?? ""}" in ${path}`,
        );
      }
    }
  }
  return problems;
}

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
