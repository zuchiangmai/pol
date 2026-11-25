// scripts/preview-sudoers.ts, the sudoers file of the account that installs
// the preview's releases, made from what deploy/polis.exe.xyz/install.sh runs
// through sudo; and `install.sh allowed`, which asks sudo whether that account
// may run each of those lines.

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { ALIAS, COMMANDS, sudoers } from "./preview-sudoers.ts";

const repo = join(import.meta.dirname, "..");
const here = join(repo, "deploy/polis.exe.xyz");
const install = join(here, "install.sh");
const module = join(import.meta.dirname, "preview-sudoers.ts");

/** A value of deploy/polis.exe.xyz/runner.env. */
function runnerEnv(name: string): string {
  const found = readFileSync(join(here, "runner.env"), "utf8").match(new RegExp(`^${name}=(\\S+)$`, "m"));
  if (!found?.[1]) throw new Error(`runner.env sets no ${name}`);
  return found[1];
}
const account = runnerEnv("DEPLOY_ACCOUNT");

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function scratch(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "pol-sudoers-")));
  made.push(dir);
  return dir;
}

/** What install.sh runs through sudo, one command line each, as this machine's install.sh prints it. */
function privileged(): string[] {
  const run = spawnSync("bash", [install, "privileged"], { encoding: "utf8", env: { ...process.env, POL_MACHINE_ROOT: "" } });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.split("\n").filter((line) => line !== "");
}

/** The command lines of a sudoers file this module made, as sudoers reads them. */
function commandsOf(file: string): string[] {
  const alias = file.match(new RegExp(`^Cmnd_Alias ${ALIAS} = \\\\\\n((?:.*\\n)*?)\\n`, "m"));
  if (!alias?.[1]) throw new Error("no Cmnd_Alias");
  return alias[1]
    .split("\n")
    .map((line) => line.trim().replace(/,? \\$/, ""))
    .filter((line) => line !== "");
}

// As install.sh prints them on the machine (GNU mv, no POL_MACHINE_ROOT).
const MACHINE = [
  "mv -Tf /srv/pol-releases/.live.new /srv/pol",
  "nginx -t",
  "systemctl enable --quiet pol-iroh-relay",
  "rm -rf /srv/pol-releases/.removed /srv/pol-releases/.incoming/.removed",
  "env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nginx",
];

test("every command install.sh runs through sudo has its absolute path here, so a new one fails until it is added", () => {
  const lines = privileged();
  expect(lines.length).toBeGreaterThan(0);
  const missing = [...new Set(lines.map((line) => line.split(" ")[0] ?? ""))].filter((name) => !(name in COMMANDS));
  expect(missing, "add these to COMMANDS in scripts/preview-sudoers.ts").toEqual([]);
  expect(commandsOf(sudoers(account, lines))).toHaveLength(lines.length);
});

test("install.sh reaches sudo only through its table, so the table is all the account needs", () => {
  const calls = readFileSync(install, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => !line.startsWith("#") && /(^|[\s;&|(])sudo\s/.test(line));
  expect(calls).toEqual(["sudo $line", "sudo -n -l $line >/dev/null 2>&1 || {"]);
});

test("each line becomes its command's absolute path with exactly its arguments", () => {
  expect(commandsOf(sudoers(account, MACHINE))).toEqual([
    "/usr/bin/mv -Tf /srv/pol-releases/.live.new /srv/pol",
    "/usr/sbin/nginx -t",
    "/usr/bin/systemctl enable --quiet pol-iroh-relay",
    "/usr/bin/rm -rf /srv/pol-releases/.removed /srv/pol-releases/.incoming/.removed",
    "/usr/bin/env DEBIAN_FRONTEND\\=noninteractive apt-get install -y -qq nginx",
  ]);
});

test("the account may run those lines as root without a password, and nothing else", () => {
  const file = sudoers(account, MACHINE, "deadbeef");
  const rules = file
    .split("\n")
    .filter((line) => line !== "" && !line.startsWith("#") && !line.startsWith(" ") && !line.startsWith("Cmnd_Alias"));
  expect(rules).toEqual([`${account} ALL=(root) NOPASSWD: ${ALIAS}`]);
  expect(file).toContain("deadbeef");
});

test("a command with no arguments allows none, not any", () => {
  expect(commandsOf(sudoers(account, ["systemctl"]))).toEqual(['/usr/bin/systemctl ""']);
});

test("a command with no path here is refused by name", () => {
  expect(() => sudoers(account, ["nginx -t", "chown -R x /srv"])).toThrow(/chown.*COMMANDS/);
});

test("a command given by its path is refused: the path is chosen here", () => {
  expect(() => sudoers(account, ["/bin/rm -rf /srv/pol-releases/.removed"])).toThrow(/\/bin\/rm/);
});

test("an argument sudoers would read as a pattern or a quote is refused", () => {
  for (const line of ["rm -rf /srv/pol-releases/*", "cp a b?", "rm -f [x]", "ln -s 'a' b", 'cp "a" b', "rm -f a!b", "rm -f #a"]) {
    expect(() => sudoers(account, [line]), line).toThrow(/cannot be written/);
  }
});

test("an account sudoers.d would skip or misread is refused", () => {
  for (const name of ["pol.deploy", "Pol", "", "pol deploy", "pol-deploy~"]) {
    expect(() => sudoers(name, MACHINE), name).toThrow(/account/);
  }
});

test("nothing is made from no lines", () => {
  expect(() => sudoers(account, [])).toThrow(/no command/);
});

const visudo = ["/usr/sbin/visudo", "/usr/bin/visudo"].find((path) => existsSync(path));
test.skipIf(!visudo)("visudo accepts the file made from install.sh", () => {
  const file = join(scratch(), "pol-deploy");
  writeFileSync(file, sudoers(account, [...MACHINE, ...privileged()], "test"));
  const run = spawnSync(visudo ?? "visudo", ["-c", "-f", file], { encoding: "utf8" });
  expect(run.status, run.stdout + run.stderr).toBe(0);
});

test("run with node, it reads the lines on stdin and prints the file; an uncovered command fails it", () => {
  const made = spawnSync(process.execPath, [module, account, "abc123"], { input: `${MACHINE.join("\n")}\n`, encoding: "utf8" });
  expect(made.status, made.stderr).toBe(0);
  expect(made.stdout).toBe(sudoers(account, MACHINE, "abc123"));
  const refused = spawnSync(process.execPath, [module, account], { input: "chown x y\n", encoding: "utf8" });
  expect(refused.status).toBe(1);
  expect(refused.stdout).toBe("");
  expect(refused.stderr).toMatch(/chown/);
  const usage = spawnSync(process.execPath, [module], { input: "", encoding: "utf8" });
  expect(usage.status).toBe(2);
});

// ---- install.sh allowed ------------------------------------------------------

/** install.sh allowed, with a sudo that allows the given lines to `sudo -n -l` and nothing else. */
function allowed(lines: readonly string[]) {
  const dir = scratch();
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "allowed"), lines.map((line) => `${line}\n`).join(""));
  writeFileSync(
    join(bin, "sudo"),
    `#!/usr/bin/env bash
[ "$1 $2" = "-n -l" ] || { echo "sudo: only -n -l here" >&2; exit 3; }
shift 2
grep -qxF -- "$*" "${dir}/allowed"
`,
  );
  chmodSync(join(bin, "sudo"), 0o755);
  return spawnSync("bash", [install, "allowed"], {
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, POL_MACHINE_ROOT: "" },
  });
}

test("allowed passes when sudo lets the account run every line install.sh runs through sudo", () => {
  const run = allowed(privileged());
  expect(run.status, run.stderr).toBe(0);
});

test("allowed fails, naming the line, when sudo does not let it run one", () => {
  const lines = privileged();
  const live = lines.find((line) => line.startsWith("mv "));
  if (!live) throw new Error("install.sh switches with no mv");
  const run = allowed(lines.filter((line) => line !== live));
  expect(run.status).toBe(1);
  expect(run.stderr).toContain(`not allowed: ${live}`);
  expect(run.stderr).toMatch(/runner-setup\.sh sudoers/);
});
