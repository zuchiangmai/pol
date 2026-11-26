// Check the PR head itself. Actions checks out a synthetic merge that already contains the base.
import { spawnSync } from "node:child_process";

export function checkPrBase(base: string, head: string, cwd = process.cwd()): void {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", base, head], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status === 1) throw new Error("Rebase the PR branch onto the latest main and verify the new head before squash merging.");
  if (result.status !== 0) throw new Error(result.stderr.trim() || "Unable to compare the PR head with its base.");
}

if (import.meta.main) {
  const [, , base, head] = process.argv;
  if (!base || !head) throw new Error("Usage: node scripts/check-pr-base.ts <base> <PR head>");
  checkPrBase(base, head);
}
