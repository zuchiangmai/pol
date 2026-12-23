import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const ROOT = join(import.meta.dirname, "..");
const DEPLOY = join(ROOT, "deploy/zuchiangmai.com/deploy.sh");
const ROLLBACK = join(ROOT, "deploy/zuchiangmai.com/rollback.sh");
const LOCATIONS = join(ROOT, "deploy/zuchiangmai.com/locations.inc");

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

function runRollback(args: readonly string[], env: Record<string, string>): { status: number | null; stdout: string; stderr: string } {
  return spawnSync("bash", [ROLLBACK, ...args], {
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

function extractSingleQuotedVar(source: string, name: string): string {
  const startMarker = `${name}='`;
  const start = source.indexOf(startMarker);
  expect(start, `missing ${name} in script`).toBeGreaterThanOrEqual(0);
  const bodyStart = start + startMarker.length;
  const end = source.indexOf("\n'", bodyStart);
  const altEnd = source.indexOf("'\n", bodyStart);
  const closeIdx = end !== -1 && (altEnd === -1 || end < altEnd) ? end + 1 : altEnd;
  expect(closeIdx, `unclosed ${name} in script`).toBeGreaterThan(bodyStart);
  return source.slice(bodyStart, closeIdx);
}

function extractBashFn(source: string, name: string): string {
  const match = new RegExp(`^${name}\\(\\) \\{[\\s\\S]*?^\\}`, "m").exec(source);
  expect(match?.[0], `missing ${name}() in script`).toBeDefined();
  return match?.[0] ?? "";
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

test("deploy.sh rejects malformed CITY_DID before build and accepts valid did:zu or empty CITY_DID", () => {
  for (const badDid of ["not-a-did", "did:web:example.com", "did:zu:short", "did:zu:UPPERCASE123456789012345"]) {
    withTempDir((dir) => {
      const values = join(dir, "values.env");
      writeFileSync(
        values,
        ["PROD_SSH_HOST=deploy@example.com", "SERVICE_USER=pol", "DID_DIRECTORY=https://plc.zuzalu.ink", `CITY_DID=${badDid}`].join("\n"),
      );
      const run = runDeploy(["--dry-run"], {
        HOME: dir,
        POL_DEPLOY_LOCK: join(dir, "deploy.lock"),
        POL_VALUES: values,
      });
      expect(run.status, badDid).toBe(1);
      expect(run.stderr, badDid).toContain("CITY_DID must be a did:zu DID");
    });
  }

  for (const goodDid of ["", "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa"]) {
    withTempDir((dir) => {
      const values = join(dir, "values.env");
      writeFileSync(
        values,
        [
          "PROD_SSH_HOST=deploy@example.com",
          "SERVICE_USER=pol",
          "DID_DIRECTORY=https://plc.zuzalu.ink",
          `CITY_DID=${goodDid}`,
          "IROH_RELAY_BIN=relative/path",
        ].join("\n"),
      );
      const run = runDeploy(["--dry-run"], {
        HOME: dir,
        POL_DEPLOY_LOCK: join(dir, "deploy.lock"),
        POL_VALUES: values,
      });
      expect(run.status, goodDid).toBe(1);
      expect(run.stderr, goodDid).not.toContain("CITY_DID must be");
      expect(run.stderr, goodDid).toContain("IROH_RELAY_BIN must be an absolute path");
    });
  }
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

test("deploy.sh stages into .incoming with 1 GiB disk guard, reuses cached deps/assets, and promotes atomically after smoke", () => {
  const deployText = readFileSync(DEPLOY, "utf8");
  const deployLines = activeLines(DEPLOY);
  expect(deployLines).toContain("staging=/srv/pol-releases/.incoming/$sha.$$");
  expect(deployLines).toContain('if node "$STAGE_RELEASE/scripts/preview-deps.ts" restore /srv/pol-releases "$STAGE_RELEASE"; then');
  expect(deployLines).toContain('node "$STAGE_RELEASE/scripts/preview-deps.ts" store /srv/pol-releases "$STAGE_RELEASE"');
  expect(deployLines).toContain("node /srv/pol/scripts/preview-deps.ts prune /srv/pol-releases");
  expect(deployLines).toContain('node "$STAGE_RELEASE/scripts/gzip-site.ts" "$STAGE_RELEASE/site" /srv/pol/site');
  expect(deployLines).toContain('node "$STAGE_RELEASE/scripts/preview-assets.ts" /srv/pol/site "$STAGE_RELEASE/site"');
  expect(deployLines.filter((line) => line.includes("copyFileSync"))).toEqual([]);
  expect(deployText).toContain('if ! [[ "$free_kib" =~ ^[0-9]+$ ]] || [ "$free_kib" -lt 1048576 ]; then');
  const smokeIdx = deployText.indexOf("the new release passed on the side port");
  const completeIdx = deployText.indexOf('>"$STAGE_RELEASE/.complete"');
  const promoteIdx = deployText.indexOf('mv -T "$STAGE_RELEASE" "$RELEASE"');
  expect(smokeIdx).toBeGreaterThan(0);
  expect(completeIdx).toBeGreaterThan(smokeIdx);
  expect(promoteIdx).toBeGreaterThan(completeIdx);
  expect(deployText).toContain('if [ -e "$RELEASE" ] || [ -L "$RELEASE" ]; then');
  expect(deployText).toContain('const incomingDir = path.join(root, ".incoming");');
});

test("deploy.sh fail_after_switch requires positive confirmation that /srv/pol switched before calling rollback.sh", () => {
  const deployText = readFileSync(DEPLOY, "utf8");
  const failFn = extractBashFn(deployText, "fail_after_switch");

  const runCase = (liveAfter: string) => {
    let called = "";
    let res: { status: number | null; stdout: string; stderr: string } = { status: null, stdout: "", stderr: "" };
    withTempDir((dir) => {
      const marker = join(dir, "rolled-back");
      writeFileSync(join(dir, "rollback.sh"), '#!/usr/bin/env bash\nprintf "%s" "$POL_REMOTE_LOCK_TOKEN" >"$MARKER"\n');
      res = spawnSync(
        "bash",
        [
          "-c",
          [
            "set -euo pipefail",
            'die() { echo "deploy: $*" >&2; exit 1; }',
            `read_live_release() { printf '%s' ${JSON.stringify(liveAfter)}; }`,
            'auto_rollback=1 first=0 fresh=0 dry=0 values=/dev/null rollback_hint="deploy/zuchiangmai.com/rollback.sh"',
            "release=/srv/pol-releases/bbbbbbbbbbbb remote_lock_token=tok-123 remote_lock_dir=/srv/pol-releases/.deploy.lock",
            `here=${JSON.stringify(dir)}`,
            failFn,
            'fail_after_switch "switch failed"',
          ].join("\n"),
        ],
        { env: { PATH: process.env.PATH ?? "", MARKER: marker }, encoding: "utf8" },
      );
      if (existsSync(marker)) called = readFileSync(marker, "utf8");
    });
    return { res, called };
  };

  const emptyProbe = runCase("");
  expect(emptyProbe.res.status).toBe(1);
  expect(emptyProbe.res.stderr).toContain("refusing blind automatic rollback");
  expect(emptyProbe.called).toBe("");

  const stillOld = runCase("/srv/pol-releases/aaaaaaaaaaaa");
  expect(stillOld.res.status).toBe(1);
  expect(stillOld.res.stderr).toContain("skipping automatic rollback");
  expect(stillOld.called).toBe("");

  const switchedNew = runCase("/srv/pol-releases/bbbbbbbbbbbb");
  expect(switchedNew.res.status).toBe(1);
  expect(switchedNew.res.stderr).toContain("automatically rolled back to /srv/pol-previous");
  expect(switchedNew.called).toBe("tok-123");
});

test("deploy.sh diffs live layer and pre-validates nginx before switch, removes || true on live wait_host, and auto-rolls back switch failures", () => {
  const deployText = readFileSync(DEPLOY, "utf8");
  const precheckIdx = deployText.indexOf('on_machine "diff layer and validate nginx for $sha"');
  const switchIdx = deployText.indexOf('on_machine "switch to $sha" <<\'REMOTE\' || fail_after_switch "the switch to $sha failed"');
  expect(precheckIdx).toBeGreaterThan(0);
  expect(switchIdx).toBeGreaterThan(precheckIdx);
  const precheckSection = deployText.slice(precheckIdx, switchIdx);
  expect(precheckSection).toContain("diff -u");
  expect(precheckSection).toContain("layer.rendered.json");
  expect(precheckSection).toContain('sudo nginx -t -c "$nginx_precheck/nginx.conf"');
  const switchSection = deployText.slice(switchIdx, deployText.indexOf("# ---- 10. checks after the switch"));
  expect(switchSection).toContain("\nwait_host 4100 pol 900\n");
  expect(switchSection).not.toContain("wait_host 4100 pol 900 || true");
  expect(deployText).toContain('POL_REMOTE_LOCK_TOKEN="$remote_lock_token"');
});

test("remote deploy lock shared by deploy.sh and rollback.sh enforces contention, inherited tokens, heartbeats, stale recovery, and owner-only release", () => {
  const deployLib = extractSingleQuotedVar(readFileSync(DEPLOY, "utf8"), "remote_lock_lib");
  const rollbackLib = extractSingleQuotedVar(readFileSync(ROLLBACK, "utf8"), "remote_lock_lib");
  expect(rollbackLib).toBe(deployLib);

  const runLockOp = (op: string, env: Record<string, string>) =>
    spawnSync("bash", ["-c", `set -euo pipefail\n${deployLib}\n${op}`], {
      env: { PATH: process.env.PATH ?? "", ...env },
      encoding: "utf8",
    });

  withTempDir((dir) => {
    const lockDir = join(dir, ".deploy.lock");
    const firstEnv = {
      LOCK_DIR: lockDir,
      LOCK_TOKEN: "tok-alpha",
      LOCK_ACTION: "deploy:111111111111",
      LOCK_ACTOR: "gha:ci:run-1",
      LOCK_TTL: "1800",
      LOCK_INHERITED: "0",
    };

    const acquired = runLockOp("remote_lock_acquire", firstEnv);
    expect(acquired.status, acquired.stderr).toBe(0);
    expect(existsSync(join(lockDir, "meta"))).toBe(true);

    const contender = runLockOp("remote_lock_acquire", {
      ...firstEnv,
      LOCK_TOKEN: "tok-beta",
      LOCK_ACTION: "rollback:previous",
      LOCK_ACTOR: "op@host:pid-99",
    });
    expect(contender.status).toBe(1);
    expect(contender.stderr).toContain("held by gha:ci:run-1");
    expect(contender.stderr).toContain("deploy:111111111111");
    expect(readFileSync(join(lockDir, "meta"), "utf8")).toContain("token=tok-alpha");

    const badInherit = runLockOp("remote_lock_acquire", {
      ...firstEnv,
      LOCK_TOKEN: "tok-wrong",
      LOCK_INHERITED: "1",
    });
    expect(badInherit.status).toBe(1);
    expect(badInherit.stderr).toContain("token mismatch");

    const goodInherit = runLockOp("remote_lock_acquire", {
      ...firstEnv,
      LOCK_INHERITED: "1",
    });
    expect(goodInherit.status, goodInherit.stderr).toBe(0);
    expect(goodInherit.stdout).toContain("inherited remote deploy lock");

    const hbOk = runLockOp("remote_lock_heartbeat", firstEnv);
    expect(hbOk.status, hbOk.stderr).toBe(0);

    const hbBad = runLockOp("remote_lock_heartbeat", { ...firstEnv, LOCK_TOKEN: "tok-beta" });
    expect(hbBad.status).toBe(1);
    expect(hbBad.stderr).toContain("lost to another actor");

    const wrongRelease = runLockOp("remote_lock_release", { ...firstEnv, LOCK_TOKEN: "tok-beta" });
    expect(wrongRelease.status, wrongRelease.stderr).toBe(0);
    expect(existsSync(lockDir)).toBe(true);

    const rightRelease = runLockOp("remote_lock_release", firstEnv);
    expect(rightRelease.status, rightRelease.stderr).toBe(0);
    expect(existsSync(lockDir)).toBe(false);

    mkdirSync(lockDir);
    const oldTs = Math.floor(Date.now() / 1000) - 200;
    writeFileSync(
      join(lockDir, "meta"),
      `token=tok-dead\naction=deploy:deadbeef0000\nactor=crashed-runner\nacquired_at=${oldTs}\nacquired_iso=2026-01-01T00:00:00Z\nheartbeat_at=${oldTs}\nttl=60\n`,
    );
    const reclaimed = runLockOp("remote_lock_acquire", {
      ...firstEnv,
      LOCK_TOKEN: "tok-new",
      LOCK_ACTION: "deploy:222222222222",
      LOCK_ACTOR: "fresh-runner",
    });
    expect(reclaimed.status, reclaimed.stderr).toBe(0);
    expect(reclaimed.stdout).toContain("reclaimed stale remote deploy lock");
    expect(reclaimed.stdout).toContain("crashed-runner");
    expect(readFileSync(join(lockDir, "meta"), "utf8")).toContain("token=tok-new");

    rmSync(lockDir, { recursive: true, force: true });
    mkdirSync(lockDir);
    const freshEmpty = runLockOp("remote_lock_acquire", firstEnv);
    expect(freshEmpty.status).toBe(1);
    expect(freshEmpty.stderr).toContain("being initialized");

    const past = new Date(Date.now() - 30_000);
    utimesSync(lockDir, past, past);
    const oldEmpty = runLockOp("remote_lock_acquire", firstEnv);
    expect(oldEmpty.status, oldEmpty.stderr).toBe(0);
    expect(oldEmpty.stdout).toContain("reclaimed incomplete remote deploy lock");
  });
});

test("wait_host in deploy.sh and rollback.sh prefers pol-ready, waits through 503, falls back to zu-svc on 404, and fails fast when unit crashes", () => {
  const deployWait = extractBashFn(readFileSync(DEPLOY, "utf8"), "wait_host");
  const rollbackWait = extractBashFn(readFileSync(ROLLBACK, "utf8"), "wait_host");
  expect(rollbackWait).toBe(deployWait);

  const runScenario = (curlBody: string, systemctlExit: number) => {
    let result: { status: number | null; stdout: string; stderr: string } = { status: null, stdout: "", stderr: "" };
    withTempDir((dir) => {
      result = spawnSync(
        "bash",
        [
          "-c",
          [
            "set -euo pipefail",
            `curl() { ${curlBody}; }`,
            `systemctl() { return ${systemctlExit}; }`,
            "sudo() { return 0; }",
            "sleep() { return 0; }",
            deployWait,
            "wait_host 4100 pol 5",
          ].join("\n"),
        ],
        { env: { PATH: process.env.PATH ?? "", COUNTER: join(dir, "n") }, encoding: "utf8" },
      );
    });
    return result;
  };

  const ready200 = runScenario(
    'if [[ "$*" == *"/.well-known/pol-ready"* ]]; then printf 200; return 0; fi; echo "unexpected zu-svc call" >&2; return 99',
    0,
  );
  expect(ready200.status, ready200.stderr).toBe(0);
  expect(ready200.stdout).toContain("pol-ready");

  const starting503Then200 = runScenario(
    'local n=0; read -r n <"$COUNTER" 2>/dev/null || true; n=$((n+1)); printf "%s\\n" "$n" >"$COUNTER"; if [[ "$*" == *"/.well-known/zu-svc"* ]]; then echo "must not fallback on 503" >&2; return 99; fi; if [ "$n" -lt 3 ]; then printf 503; else printf 200; fi',
    0,
  );
  expect(starting503Then200.status, starting503Then200.stderr).toBe(0);
  expect(starting503Then200.stdout).toContain("pol-ready");

  const legacy404Fallback = runScenario(
    'if [[ "$*" == *"/.well-known/pol-ready"* ]]; then printf 404; return 0; fi; if [[ "$*" == *"/.well-known/zu-svc"* ]]; then return 0; fi; return 1',
    0,
  );
  expect(legacy404Fallback.status, legacy404Fallback.stderr).toBe(0);
  expect(legacy404Fallback.stdout).toContain("zu-svc fallback");

  const crashedFast = runScenario("printf 503; return 0", 3);
  expect(crashedFast.status).toBe(1);
  expect(crashedFast.stderr).toContain("pol is not running");
});

test("check_public in deploy.sh and rollback.sh retries transient failures up to 6 attempts", () => {
  const deployCheck = extractBashFn(readFileSync(DEPLOY, "utf8"), "check_public");
  const rollbackCheck = extractBashFn(readFileSync(ROLLBACK, "utf8"), "check_public");
  expect(rollbackCheck).toBe(deployCheck);

  for (const passOnAttempt of [6, 7]) {
    withTempDir((dir) => {
      const counterFile = join(dir, "n");
      const res = spawnSync(
        "bash",
        [
          "-c",
          [
            "set -euo pipefail",
            "n=0",
            `curl() { n=$((n+1)); printf '%s' "$n" >"$COUNTER"; if [ "$n" -ge ${passOnAttempt} ]; then echo "page 200"; return 0; fi; return 22; }`,
            "sleep() { return 0; }",
            deployCheck,
            "check_public page https://zuchiangmai.com/",
          ].join("\n"),
        ],
        { env: { PATH: process.env.PATH ?? "", COUNTER: counterFile }, encoding: "utf8" },
      );
      expect(res.status).toBe(passOnAttempt <= 6 ? 0 : 1);
      expect(Number(readFileSync(counterFile, "utf8").trim())).toBe(6);
    });
  }
});

test("rollback.sh --dry-run restores nginx, limits, handles, and backup units before nginx reload and uses wait_host", () => {
  for (const handles of ["on", "off"] as const) {
    withTempDir((dir) => {
      const values = join(dir, "values.env");
      writeFileSync(
        values,
        [
          "PROD_SSH_HOST=deploy@example.com",
          "DID_DIRECTORY=https://plc.zuzalu.ink",
          "SITE=https://zuchiangmai.com",
          `HANDLES=${handles}`,
        ].join("\n"),
      );

      const run = runRollback(["--dry-run", "--release", "abcdef012345"], {
        HOME: dir,
        POL_VALUES: values,
      });

      expect(run.status, run.stderr).toBe(0);
      expect(run.stdout).toContain("acquire remote deploy lock");
      expect(run.stdout).toContain("release remote deploy lock");
      expect(run.stdout).toContain(handles === "on" ? "HANDLE_DOMAIN=zuchiangmai.com" : "HANDLE_DOMAIN=''");
      expect(run.stdout).toContain(
        '[ -f "$target/.complete" ] || { [ -f "$target/deploy/zuchiangmai.com/layer.rendered.json" ] && [ -f "$target/site/index.html" ] && [ -d "$target/node_modules" ]; }',
      );
      const nginxTestIdx = run.stdout.indexOf("\nsudo nginx -t\n");
      expect(nginxTestIdx).toBeGreaterThan(0);
      for (const expected of [
        "/srv/pol/deploy/zuchiangmai.com/pol.service",
        "/srv/pol/deploy/zuchiangmai.com/pol-iroh-relay.service",
        "/srv/pol/deploy/zuchiangmai.com/pol-backup.service",
        "/srv/pol/deploy/zuchiangmai.com/pol-backup.timer",
        "/srv/pol/deploy/zuchiangmai.com/limits.conf",
        "/srv/pol/deploy/zuchiangmai.com/nginx.conf",
        "/srv/pol/deploy/zuchiangmai.com/handles.conf",
      ]) {
        const idx = run.stdout.indexOf(expected);
        expect(idx, expected).toBeGreaterThan(0);
        expect(idx, `${expected} before nginx -t`).toBeLessThan(nginxTestIdx);
      }
      expect(run.stdout).toContain("wait_host 4100 pol 900");
      expect(run.stdout).not.toContain("for _ in $(seq 1 60)");
    });
  }
});

test("locations.inc gives /index.html a 10s read timeout while keeping true 404 pass-through", () => {
  const text = readFileSync(LOCATIONS, "utf8");
  const start = text.indexOf("location = /index.html {");
  expect(start).toBeGreaterThan(0);
  const block = text.slice(start, text.indexOf("}", start) + 1);
  expect(block).toContain("proxy_read_timeout 10s;");
  expect(block).toContain("error_page 400 403 405 429 500 502 503 504 = @page_as_built;");
});

test("deploy.sh validates --site-dir flags, rejects missing or mismatched version.json/precache.json, and builds without VITE_DIRECTORY/VITE_CITY", () => {
  const deployText = readFileSync(DEPLOY, "utf8");
  expect(deployText).not.toContain("VITE_DIRECTORY=");
  expect(deployText).not.toContain("VITE_CITY=");

  const buildText = readFileSync(join(ROOT, "deploy/polis.exe.xyz/build.sh"), "utf8");
  expect(buildText).not.toContain("VITE_DIRECTORY");
  expect(buildText).not.toContain("VITE_CITY");

  withTempDir((dir) => {
    const missingArg = runDeploy(["--site-dir"], { HOME: dir, POL_DEPLOY_LOCK: join(dir, "lock1") });
    expect(missingArg.status).toBe(2);
    expect(missingArg.stderr).toContain("--site-dir needs a directory path");

    const emptyArg = runDeploy(["--site-dir", ""], { HOME: dir, POL_DEPLOY_LOCK: join(dir, "lock2") });
    expect(emptyArg.status).toBe(2);
    expect(emptyArg.stderr).toContain("--site-dir needs a directory path");

    const badCombo = runDeploy(["--site-dir", dir, "--layer-only"], { HOME: dir, POL_DEPLOY_LOCK: join(dir, "lock3") });
    expect(badCombo.status).toBe(2);
    expect(badCombo.stderr).toContain("--site-dir cannot be used with --layer-only");
  });

  const validateFn = extractBashFn(deployText, "validate_site_dir");
  const expectedCommit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const runValidate = (targetDir: string) =>
    spawnSync(
      "bash",
      [
        "-c",
        [
          "set -euo pipefail",
          'die() { echo "deploy: $*" >&2; exit 1; }',
          validateFn,
          `validate_site_dir ${JSON.stringify(targetDir)} ${JSON.stringify(expectedCommit)}`,
        ].join("\n"),
      ],
      { env: { PATH: process.env.PATH ?? "" }, encoding: "utf8" },
    );

  withTempDir((dir) => {
    const missing = runValidate(join(dir, "nope"));
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain("does not exist");

    const site = join(dir, "site");
    mkdirSync(site);
    expect(runValidate(site).stderr).toContain("missing index.html");

    writeFileSync(join(site, "index.html"), "<!doctype html><head></head>");
    expect(runValidate(site).stderr).toContain("missing sw.js");

    writeFileSync(join(site, "sw.js"), "// sw");
    expect(runValidate(site).stderr).toContain("missing precache.json");

    writeFileSync(join(site, "precache.json"), '["/assets/index-12345678.js"]');
    expect(runValidate(site).stderr).toContain("missing version.json");

    writeFileSync(join(site, "version.json"), "{bad json");
    expect(runValidate(site).stderr).toContain("not valid JSON");

    writeFileSync(join(site, "version.json"), JSON.stringify({ commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", dirty: false }));
    expect(runValidate(site).stderr).toContain("does not match");

    writeFileSync(join(site, "version.json"), JSON.stringify({ commit: expectedCommit, dirty: true }));
    expect(runValidate(site).stderr).toContain("marked dirty");

    writeFileSync(join(site, "version.json"), JSON.stringify({ commit: expectedCommit, dirty: false }));
    writeFileSync(join(site, "precache.json"), "[]");
    expect(runValidate(site).stderr).toContain("precache.json is empty");

    writeFileSync(join(site, "precache.json"), '["/assets/index-12345678.js"]');
    const valid = runValidate(site);
    expect(valid.status, valid.stderr).toBe(0);
  });
});
