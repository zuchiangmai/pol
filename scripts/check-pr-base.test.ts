import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { checkPrBase } from "./check-pr-base.ts";

test("a branch keeps its two commits through rebase and lands as one on main", () => {
  const cwd = mkdtempSync(join(tmpdir(), "pol-pr-base-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const commit = (name: string) => {
    writeFileSync(join(cwd, name), name);
    git("add", name);
    git("commit", "-m", name);
  };
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.invalid");
    git("config", "commit.gpgsign", "false");
    commit("base");
    git("switch", "-c", "feature");
    commit("first");
    commit("second");
    expect(() => checkPrBase("main", "feature", cwd)).not.toThrow();
    git("switch", "main");
    commit("another-pr");
    const base = git("rev-parse", "main");
    expect(() => checkPrBase(base, "feature", cwd)).toThrow(/Rebase/);
    git("switch", "feature");
    git("rebase", "main");
    expect(() => checkPrBase(base, "feature", cwd)).not.toThrow();
    expect(git("rev-list", "--count", "main..feature")).toBe("2");
    git("switch", "main");
    git("merge", "--squash", "feature");
    git("commit", "-m", "feature");
    expect(git("show", "-s", "--format=%P", "HEAD")).toBe(base);
    expect(git("diff", "main", "feature")).toBe("");
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
