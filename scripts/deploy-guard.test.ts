import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const DEPLOY = join(ROOT, "deploy/zuchiangmai.com/deploy.sh");
const ROLLBACK = join(ROOT, "deploy/zuchiangmai.com/rollback.sh");

function withTempDir(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), "pol-deploy-guard-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runDeploy(args: readonly string[], env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("bash", [DEPLOY, ...args], {
    env: { PATH: process.env.PATH ?? "", ...env },
    encoding: "utf8",
  });
}

function activeLines(path: string): string[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"));
}

test("deploy.sh refuses to start while another deploy.sh holds a live PID lock and leaves the holder's lock intact", () => {
  withTempDir((dir) => {
    const lockdir = join(dir, "deploy.lock");
    mkdirSync(lockdir);
    writeFileSync(join(lockdir, "pid"), `${process.pid}\n`);

    const run = runDeploy(["--dry-run"], {
      HOME: dir,
      POL_DEPLOY_LOCK: lockdir,
      POL_VALUES: join(dir, "missing.env"),
    });

    expect(run.status).toBe(1);
    expect(run.stderr).toContain(`deploy: another deploy.sh (pid ${process.pid}) is already running; wait for it to finish`);
    expect(readFileSync(join(lockdir, "pid"), "utf8")).toBe(`${process.pid}\n`);
  });
});

test("deploy.sh reclaims a stale or empty lock directory from a dead process and removes its own lock on exit", () => {
  for (const stalePid of ["99999999\n", null]) {
    withTempDir((dir) => {
      const lockdir = join(dir, "deploy.lock");
      mkdirSync(lockdir);
      if (stalePid !== null) writeFileSync(join(lockdir, "pid"), stalePid);

      const run = runDeploy(["--dry-run"], {
        HOME: dir,
        POL_DEPLOY_LOCK: lockdir,
        POL_VALUES: join(dir, "missing.env"),
      });

      expect(run.status).toBe(1);
      expect(run.stderr).not.toContain("already running");
      expect(run.stderr).toContain("no values file at");
      expect(existsSync(lockdir)).toBe(false);
    });
  }
});

test("invalid CLI flags fail with exit 2 before touching an active deploy lock", () => {
  withTempDir((dir) => {
    const lockdir = join(dir, "deploy.lock");
    mkdirSync(lockdir);
    writeFileSync(join(lockdir, "pid"), `${process.pid}\n`);

    const run = runDeploy(["--unknown-flag"], {
      HOME: dir,
      POL_DEPLOY_LOCK: lockdir,
      POL_VALUES: join(dir, "missing.env"),
    });

    expect(run.status).toBe(2);
    expect(run.stderr).toContain("usage: deploy.sh");
    expect(readFileSync(join(lockdir, "pid"), "utf8")).toBe(`${process.pid}\n`);
  });
});

test("deploy.sh and rollback.sh isolate every SSH, SCP, and rsync call from ControlMaster sockets and log upload stages", () => {
  for (const path of [DEPLOY, ROLLBACK]) {
    const lines = activeLines(path);
    expect(lines).toContain("ssh_opts=(-o ControlMaster=no -o ControlPath=none)");
    expect(lines).toContain('ssh_cmd="ssh -o ControlMaster=no -o ControlPath=none"');
    const bareSsh = lines.filter(
      (line) => /(^|[|;\s])ssh\s/.test(line) && !/^ssh\s+"\$\{ssh_opts\[@\]\}"/.test(line) && !line.startsWith("ssh_cmd="),
    );
    expect(bareSsh).toEqual([]);
  }

  const deployLines = activeLines(DEPLOY);
  const scpLines = deployLines.filter((line) => /\bscp\s/.test(line));
  expect(scpLines.length).toBe(2);
  for (const line of scpLines) {
    expect(line).toContain("-o ControlMaster=no -o ControlPath=none");
  }

  const rsyncLines = deployLines.filter((line) => /\brsync\s+-/.test(line));
  expect(rsyncLines.length).toBe(2);
  for (const line of rsyncLines) {
    expect(line).toContain("-e '$ssh_cmd'");
    expect(line).not.toMatch(/\brsync\s+-[A-Za-z]*[ago]/);
  }
  expect(rsyncLines[0]).toContain("--link-dest=/srv/pol");
  expect(rsyncLines[1]).toContain("--link-dest=/srv/pol/site");
  expect(rsyncLines[1]).toContain("--skip-compress=gz/png/webp/woff2/zip/tgz");
  expect(rsyncLines[1]).not.toContain("--exclude='*.gz'");

  expect(deployLines).toContain('echo "== upload: $what"');
  const sendCalls = deployLines.filter((line) => /^\s*send\s+"/.test(line));
  expect(sendCalls.length).toBe(4);
  for (const line of sendCalls) {
    expect(line).toMatch(/^\s*send\s+"[^"]+"\s+"[^"]+"/);
  }
});

test("deploy.sh reuses cached node_modules, generates site .gz remotely, and hardlinks carried site assets across releases", () => {
  const deployLines = activeLines(DEPLOY);
  expect(deployLines).toContain('if node "$RELEASE/scripts/preview-deps.ts" restore /srv/pol-releases "$RELEASE"; then');
  expect(deployLines).toContain('node "$RELEASE/scripts/preview-deps.ts" store /srv/pol-releases "$RELEASE"');
  expect(deployLines).toContain("node /srv/pol/scripts/preview-deps.ts prune /srv/pol-releases");
  expect(deployLines).toContain('node "$RELEASE/scripts/gzip-site.ts" "$RELEASE/site" /srv/pol/site');
  expect(deployLines).toContain('node "$RELEASE/scripts/preview-assets.ts" /srv/pol/site "$RELEASE/site"');
  expect(deployLines.filter((line) => line.includes("copyFileSync"))).toEqual([]);
});
