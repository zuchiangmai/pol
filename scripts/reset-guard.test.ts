// The preview's reset script (deploy/polis.exe.xyz/reset.sh) empties the test
// directory the test sites share: a person runs it, automation never does.
// The script itself is not run here, since outside CI it would go on to the
// machines; its guard is run on its own, and the script is read to see that
// the guard is its first step.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "..");
const guard = join(root, "deploy/polis.exe.xyz/not-under-ci.sh");

/** Runs a script that sources the guard and then prints "reached", under the given variables only. */
function sourced(env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("bash", ["-c", '. "$1"; echo reached', "reset.sh", guard], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
  });
}

test("under CI the guard stops the script that sources it, naming the script", () => {
  for (const env of [{ CI: "true" }, { GITHUB_ACTIONS: "true" }, { CI: "1" }]) {
    const run = sourced(env);
    expect(run.status).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("reset.sh: refuses to run under CI");
  }
});

test("run by a person, the guard lets the script go on", () => {
  expect(sourced({})).toMatchObject({ status: 0, stdout: "reached\n", stderr: "" });
});

test("reset.sh sources the guard before it does anything else", () => {
  const steps = readFileSync(join(root, "deploy/polis.exe.xyz/reset.sh"), "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("#"));
  expect(steps.slice(0, 2)).toEqual(["set -euo pipefail", '. "$(dirname "$0")/not-under-ci.sh"']);
});

test("no workflow refers to the reset script", () => {
  const dir = join(root, ".github/workflows");
  const naming = readdirSync(dir).filter((file) => readFileSync(join(dir, file), "utf8").includes("reset.sh"));
  expect(naming).toEqual([]);
});

test("reset.sh deploys with --no-rollback: the release live before ran on the data it has just set aside", () => {
  // What --no-rollback does on the way through deploy.sh, ship.sh and install.sh is run in
  // scripts/preview-deploy.test.ts and scripts/preview-rollback.test.ts; here, that reset.sh asks for it.
  const deploys = readFileSync(join(root, "deploy/polis.exe.xyz/reset.sh"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#") && line.includes("deploy.sh"));
  expect(deploys).toEqual(['"$here/deploy.sh" --no-rollback']);
});
