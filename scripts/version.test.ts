// version.ts: a build is stamped with its commit, the time and whether the
// tree had uncommitted changes; what an origin's /version.json says is judged
// against the commit expected there.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parse, readback, stamp, treeOf } from "./version.ts";

const COMMIT = "5854a0c9f2c2a68d017b4f7d8b4d558ad462db21";
const OTHER = "7000545e00000000000000000000000000000000";

test("a version document that names the expected commit is read back", () => {
  const body = JSON.stringify({ commit: COMMIT, builtAt: "2026-11-25T08:30:00.000Z", dirty: false });
  expect(readback(200, body, COMMIT)).toEqual({
    version: { commit: COMMIT, builtAt: "2026-11-25T08:30:00.000Z", dirty: false },
  });
});

test("a version document that names another commit is a problem that names both", () => {
  const body = JSON.stringify({ commit: OTHER, builtAt: "2026-11-25T08:30:00.000Z", dirty: false });
  expect(readback(200, body, COMMIT)).toEqual({
    problem: `built from ${OTHER}, expected ${COMMIT}`,
  });
});

test("no version document is a problem: a 404, the page's HTML in its place, or JSON of another shape", () => {
  const missing = { problem: "no version document: the page was built without one" };
  expect(readback(404, "<html>404 Not Found</html>", COMMIT)).toEqual({ problem: "no version document: 404" });
  // A server that answers every unknown path with the page (nginx try_files, vite preview) says 200.
  expect(readback(200, '<!doctype html><html><script src="/assets/index-AbCd1234.js"></script></html>', COMMIT)).toEqual(missing);
  expect(readback(200, JSON.stringify({ commit: COMMIT.slice(0, 8), builtAt: "2026-11-25T08:30:00.000Z", dirty: false }), COMMIT)).toEqual(
    missing,
  );
  expect(readback(200, JSON.stringify({ commit: COMMIT, builtAt: "2026-11-25T08:30:00.000Z" }), COMMIT)).toEqual(missing);
  expect(readback(200, JSON.stringify({ commit: COMMIT, builtAt: "yesterday", dirty: false }), COMMIT)).toEqual(missing);
  expect(readback(200, "null", COMMIT)).toEqual(missing);
});

test("an expected commit that is not a full SHA is a problem before anything is compared", () => {
  const body = JSON.stringify({ commit: COMMIT, builtAt: "2026-11-25T08:30:00.000Z", dirty: false });
  expect(readback(200, body, COMMIT.slice(0, 8))).toEqual({
    problem: `the expected commit "${COMMIT.slice(0, 8)}" is not a full SHA (40 hex digits)`,
  });
});

test("a build is stamped with the full commit, the build time in UTC, and whether the tree was clean", () => {
  // 16:30 in Singapore (UTC+8) is 08:30 UTC.
  expect(stamp({ commit: COMMIT, dirty: false }, new Date("2026-11-25T16:30:00+08:00"))).toEqual({
    commit: COMMIT,
    builtAt: "2026-11-25T08:30:00.000Z",
    dirty: false,
  });
  expect(stamp({ commit: COMMIT, dirty: true }, new Date("2026-11-25T16:30:00+08:00")).dirty).toBe(true);
});

test("a build is not stamped with a commit that is not a full SHA", () => {
  expect(() => stamp({ commit: COMMIT.slice(0, 8), dirty: false }, new Date("2026-11-25T08:30:00Z"))).toThrow(
    `"${COMMIT.slice(0, 8)}" is not a full commit SHA`,
  );
});

test("a checkout's tree is its HEAD commit, dirty once a committed file is changed, not for a file git does not track", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-version-"));
  const git = (...args: string[]): string =>
    execFileSync(
      "git",
      ["-C", dir, "-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args],
      {
        encoding: "utf8",
      },
    ).trim();
  try {
    git("init", "--quiet");
    writeFileSync(join(dir, "page.txt"), "one\n");
    git("add", "page.txt");
    git("commit", "--quiet", "-m", "one");
    const head = git("rev-parse", "HEAD");
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    expect(treeOf(dir)).toEqual({ commit: head, dirty: false });
    // The deploy scripts refuse "uncommitted changes" by the same rule: a file git does not track is not one.
    writeFileSync(join(dir, "notes.txt"), "not tracked\n");
    expect(treeOf(dir)).toEqual({ commit: head, dirty: false });
    writeFileSync(join(dir, "page.txt"), "two\n");
    expect(treeOf(dir)).toEqual({ commit: head, dirty: true });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a directory that is not a git checkout has no tree to stamp a build with", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-version-"));
  try {
    expect(() => treeOf(dir)).toThrow("is not a git checkout with a commit");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the text of a version document is read as one; anything else is not", () => {
  const version = { commit: COMMIT, builtAt: "2026-11-25T08:30:00.000Z", dirty: false };
  expect(parse(`${JSON.stringify(version)}\n`)).toEqual(version);
  expect(parse("<!doctype html><html></html>")).toBeUndefined();
  expect(parse(JSON.stringify({ ...version, commit: COMMIT.slice(0, 8) }))).toBeUndefined();
});
