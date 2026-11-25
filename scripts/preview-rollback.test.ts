// preview-rollback.ts: which release the preview goes back to when the one
// just made live does not come up healthy, what is expected of a release's
// version document, and which state the preview ends in.

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { healthy, listening, site } from "./preview-machine/site.ts";
import {
  type Check,
  checkSite,
  expectedOf,
  type Machine,
  type ReleaseCommit,
  type Result,
  rollbackTarget,
  said,
  switchTo,
  versionProblem,
} from "./preview-rollback.ts";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

test("the way back is the release that was live before the switch", () => {
  expect(rollbackTarget({ release: C, live: B, releases: [A, B, C] })).toBe(B);
});

test("with nothing live before, there is no way back", () => {
  expect(rollbackTarget({ release: A, live: null, releases: [A] })).toBeNull();
});

test("when the live release itself is activated again, there is no way back: the release live before the run is that one", () => {
  // A redeploy of the live commit (deploy.sh again, reset.sh), a switch to the release already live, or a deploy
  // stopped after its switch and run again: the release stays live, and an older one is never made live instead.
  expect(rollbackTarget({ release: B, live: B, releases: [A, B] })).toBeNull();
  expect(rollbackTarget({ release: A, live: A, releases: [A] })).toBeNull();
});

test("a release that is no longer on the machine is not a way back", () => {
  expect(rollbackTarget({ release: C, live: B, releases: [A, C] })).toBeNull();
  expect(rollbackTarget({ release: C, live: B, releases: [C] })).toBeNull();
});

test("a release made before 2026-11-25, under a short SHA, is a way back like any other", () => {
  expect(rollbackTarget({ release: B, live: "5854a0c9", releases: ["0ld0ld0", "5854a0c9", B] })).toBe("5854a0c9");
});

const stampOf = (commit: string) => ({ commit, builtAt: "2026-11-25T08:30:00.000Z", dirty: false });

test("a release named by a full commit SHA is expected to answer that commit, whatever its own stamp says", () => {
  expect(expectedOf(A, stampOf(A))).toEqual({ name: A, commit: A });
  // The stamp is what is checked, so it is not what the check expects.
  expect(expectedOf(A, stampOf(B))).toEqual({ name: A, commit: A });
  expect(expectedOf(A, undefined)).toEqual({ name: A, commit: A });
});

test("a release made before 2026-11-25, under a short SHA, has no commit to compare unless its page carries a stamp", () => {
  expect(expectedOf("5854a0c9", undefined)).toEqual({ name: "5854a0c9", commit: null });
  expect(expectedOf("5854a0c9", stampOf(C))).toEqual({ name: "5854a0c9", commit: C });
});

test("the site's version document is the release's when it names the commit expected of it", () => {
  const release = { name: A, commit: A };
  expect(versionProblem(release, 200, JSON.stringify(stampOf(A)))).toBeNull();
  expect(versionProblem(release, 200, JSON.stringify(stampOf(B)))).toBe(`built from ${B}, expected ${A}`);
  expect(versionProblem(release, 404, "")).toBe("no version document: 404");
});

test("a release with no commit to compare is the one answering when the site has no version document", () => {
  const release = { name: "5854a0c9", commit: null };
  expect(versionProblem(release, 404, "<html>404 Not Found</html>")).toBeNull();
  // Its own nginx file, from before there was a version document, answers that path with the page.
  expect(versionProblem(release, 200, "<!doctype html><html></html>")).toBeNull();
  // A version document means a release built with one is still what answers.
  expect(versionProblem(release, 200, JSON.stringify(stampOf(B)))).toBe(
    `built from ${B}, but 5854a0c9 was built without a version document: another release is answering`,
  );
});

// ---- switchTo ---------------------------------------------------------------
// The machine is a small model of install.sh activate and of the site: which
// release is live and which was before it, and which releases come up healthy.

const PASSED: Check = { ok: true, failed: null, problem: null };
const at = () => new Date("2026-11-25T08:30:00.000Z");

function model(
  start: { live: string | null; releases: string[] },
  healthy: string[],
  faults: { refuses?: string[]; breaks?: string[] } = {},
) {
  let { live } = start;
  const calls: string[] = [];
  const machine: Machine = {
    releases: () => start.releases,
    live: () => live,
    expected: (name) => expectedOf(name, undefined),
    async activate(name) {
      calls.push(`activate ${name}`);
      // Stopped before the switch: not a release, no room, a file it needs is missing.
      if (faults.refuses?.includes(name)) return false;
      live = name;
      // Stopped after the switch: nginx refused the release's file, a service did not restart.
      return !faults.breaks?.includes(name);
    },
    async check(release: ReleaseCommit) {
      calls.push(`check ${release.name}`);
      if (release.name !== live) throw new Error(`${release.name} is checked while ${live} is live`);
      return healthy.includes(release.name) ? PASSED : { ok: false, failed: "smoke", problem: `${release.name} does not serve its city` };
    },
  };
  return { machine, calls };
}

test("a release that comes up healthy is live: it is checked once, and nothing goes back", async () => {
  const { machine, calls } = model({ live: A, releases: [A, B] }, [A, B]);

  const result = await switchTo(B, machine, at);

  expect(result).toEqual({
    at: "2026-11-25T08:30:00.000Z",
    state: "live",
    deployed: { name: B, commit: B },
    replaced: { name: A, commit: A },
    live: { name: B, commit: B },
    check: PASSED,
    rolledBack: false,
    rollback: null,
    noRollback: false,
  });
  expect(calls).toEqual([`activate ${B}`, `check ${B}`]);
  expect(said(result)).toBe(`new release live: ${B}`);
});

test("a release that fails its check is replaced by the one that was live, which is checked the same way", async () => {
  const { machine, calls } = model({ live: A, releases: [A, B] }, [A]);

  const result = await switchTo(B, machine, at);

  const failed: Check = { ok: false, failed: "smoke", problem: `${B} does not serve its city` };
  expect(result).toEqual({
    at: "2026-11-25T08:30:00.000Z",
    state: "rolled-back",
    deployed: { name: B, commit: B },
    replaced: { name: A, commit: A },
    live: { name: A, commit: A },
    check: failed,
    rolledBack: true,
    rollback: { to: { name: A, commit: A }, check: PASSED },
    noRollback: false,
  });
  expect(calls).toEqual([`activate ${B}`, `check ${B}`, `activate ${A}`, `check ${A}`]);
  expect(said(result)).toBe(`rolled back and healthy: ${A} is live again; ${B} failed (smoke: ${B} does not serve its city)`);
});

test("when the release gone back to fails too, the preview is rolled back and still unhealthy", async () => {
  const { machine } = model({ live: A, releases: [A, B] }, []);

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({
    state: "rolled-back-unhealthy",
    live: { name: A },
    rolledBack: true,
    rollback: { to: { name: A }, check: { ok: false, failed: "smoke", problem: `${A} does not serve its city` } },
  });
  expect(said(result)).toBe(
    `rolled back and still unhealthy: ${A} is live again and failed too (smoke: ${A} does not serve its city); ${B} failed (smoke: ${B} does not serve its city)`,
  );
});

test("with no earlier release, a release that fails stays live and the result says there was nothing to go back to", async () => {
  const { machine, calls } = model({ live: null, releases: [A] }, []);

  const result = await switchTo(A, machine, at);

  expect(result).toMatchObject({ state: "no-way-back", replaced: null, live: { name: A }, rolledBack: false, rollback: null });
  expect(calls).toEqual([`activate ${A}`, `check ${A}`]);
  expect(said(result)).toBe(
    `unhealthy, with no earlier release to go back to: ${A} is live and failed (smoke: ${A} does not serve its city)`,
  );
});

test("told not to go back (a reset), a release that fails stays live: the one live before is not activated, and the result says why", async () => {
  const { machine, calls } = model({ live: A, releases: [A, B] }, [A]);

  const result = await switchTo(B, machine, at, { rollback: false });

  expect(result).toMatchObject({
    state: "no-way-back",
    deployed: { name: B },
    replaced: { name: A },
    live: { name: B },
    rolledBack: false,
    rollback: null,
    noRollback: true,
  });
  expect(calls).toEqual([`activate ${B}`, `check ${B}`]);
  expect(said(result)).toBe(
    `unhealthy, and not rolled back, as this run was told (--no-rollback): ${B} is live and failed (smoke: ${B} does not serve its city); ${A} was live before`,
  );

  // Passed, it is live as with any run.
  const passed = await switchTo(A, model({ live: B, releases: [A, B] }, [A]).machine, at, { rollback: false });
  expect(passed).toMatchObject({ state: "live", noRollback: true });
});

test("an activation that stops before the switch leaves the preview as it was: nothing is checked, nothing goes back", async () => {
  const { machine, calls } = model({ live: A, releases: [A, B] }, [A, B], { refuses: [B] });

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({
    state: "unchanged",
    live: { name: A },
    check: { ok: false, failed: "activation" },
    rolledBack: false,
    rollback: null,
  });
  expect(calls).toEqual([`activate ${B}`]);
  expect(said(result)).toBe(
    `unchanged: ${B} was not made live (activation: install.sh activate stopped before the switch); ${A} is still live`,
  );
});

test("an activation that stops after the switch counts as a failed check: the preview goes back", async () => {
  const { machine, calls } = model({ live: A, releases: [A, B] }, [A, B], { breaks: [B] });

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({ state: "rolled-back", live: { name: A }, check: { ok: false, failed: "activation" }, rolledBack: true });
  // The site is not asked about a release whose services may not have been restarted.
  expect(calls).toEqual([`activate ${B}`, `activate ${A}`, `check ${A}`]);
});

test("when the way back cannot be taken, the failed release stays live and the result says so", async () => {
  const { machine } = model({ live: A, releases: [A, B] }, [A], { refuses: [A] });

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({
    state: "no-way-back",
    live: { name: B },
    rolledBack: false,
    rollback: { to: { name: A }, check: { ok: false, failed: "activation" } },
  });
  expect(said(result)).toBe(
    `unhealthy, and the way back to ${A} was not taken (activation: install.sh activate stopped before the switch): ${B} is live and failed (smoke: ${B} does not serve its city)`,
  );
});

test("the live release activated again and found unhealthy stays live: nothing is switched, and the result says it was live already", async () => {
  const { machine, calls } = model({ live: B, releases: [A, B] }, [A]);

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({
    state: "no-way-back",
    deployed: { name: B },
    replaced: { name: B },
    live: { name: B },
    rolledBack: false,
    rollback: null,
  });
  expect(calls).toEqual([`activate ${B}`, `check ${B}`]);
  expect(said(result)).toBe(
    `unhealthy, and live already before this run, so nothing was switched: ${B} is still live and failed (smoke: ${B} does not serve its city)`,
  );
});

test("the live release activated again and found healthy is not said to be a new release: it was live already, and nothing was switched", async () => {
  const { machine, calls } = model({ live: B, releases: [A, B] }, [A, B]);

  const result = await switchTo(B, machine, at);

  expect(result).toMatchObject({ state: "live", deployed: { name: B }, replaced: { name: B }, live: { name: B }, rolledBack: false });
  expect(calls).toEqual([`activate ${B}`, `check ${B}`]);
  expect(said(result)).toBe(`live already before this run, and passed its check again: ${B}; nothing was switched`);
});

// ---- install.sh switch and deploy -------------------------------------------
// deploy/polis.exe.xyz/install.sh run for real against a throwaway directory
// that stands for the machine, as in preview-deploy.test.ts, with the site
// stood in for as well (preview-machine/site.ts): it answers from whichever
// release is live, and the test says which releases come up unhealthy. The
// check is the real one, release smoke client included.

vi.setConfig({ testTimeout: 120_000 });

const repo = join(import.meta.dirname, "..");
const script = join(repo, "deploy/polis.exe.xyz/install.sh");
const standIns = join(import.meta.dirname, "preview-machine");
const pinned = (name: string): string => {
  const found = readFileSync(script, "utf8").match(new RegExp(`^${name}=(\\S+)$`, "m"));
  if (!found?.[1]) throw new Error(`install.sh pins no ${name}`);
  return found[1];
};

const made: string[] = [];
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const dir of made.splice(0)) {
    spawnSync("chmod", ["-R", "u+rwx", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A throwaway machine with its site: install.sh run on it, and what it left. */
async function machine() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pol-preview-switch-")));
  made.push(tmp);
  const root = join(tmp, "machine");
  const releases = join(root, "srv/pol-releases");
  const log = join(tmp, "asked.log");
  const bin = join(tmp, "bin");
  for (const dir of ["srv/pol-releases", "usr/local/bin", "etc/nginx/sites-available", "etc/nginx/sites-enabled", "etc/systemd/system"]) {
    mkdirSync(join(root, dir), { recursive: true });
  }
  mkdirSync(bin);
  cpSync(join(standIns, "iroh-relay"), join(root, "usr/local/bin/iroh-relay"));
  writeFileSync(log, "");
  writeFileSync(
    join(bin, "npm"),
    '#!/usr/bin/env bash\necho "npm $*" >>"$POL_STAND_IN_LOG"\nmkdir -p node_modules\ncp package-lock.json node_modules/.package-lock.json\n',
  );
  // nginx refuses a site file that says so, as it refuses one it cannot read.
  writeFileSync(
    join(bin, "nginx"),
    '#!/usr/bin/env bash\necho "nginx $*" >>"$POL_STAND_IN_LOG"\n! grep -q "refused by nginx" "$POL_MACHINE_ROOT/etc/nginx/sites-available/pol"\n',
  );
  // The disk has 9 GB free, whatever this machine's has: room is not what is proved here.
  writeFileSync(
    join(bin, "df"),
    '#!/usr/bin/env bash\necho "Filesystem 1024-blocks Used Available Capacity Mounted on"\necho "/dev/vda1 25624756 15169364 9413536 62% /"\n',
  );
  for (const name of ["npm", "nginx", "df"]) chmodSync(join(bin, name), 0o755);

  /** The releases whose host does not serve its city. */
  const sick = new Set<string>();
  const server = site(root, (req, res) => {
    if (req.url === "/.well-known/pol-city" && sick.has(basename(realpathSync(join(root, "srv/pol"))))) {
      res.writeHead(500).end("the city did not start");
      return;
    }
    healthy(req, res);
  });
  servers.push(server);
  const origin = await listening(server);
  const env = {
    ...process.env,
    PATH: `${bin}:${standIns}:${process.env.PATH}`,
    POL_MACHINE_ROOT: root,
    POL_MACHINE_SITE: origin,
    POL_MACHINE_DIRECTORY: `${origin}/directory`,
    POL_STAND_IN_LOG: log,
    POL_STAND_IN_NODE: process.execPath,
    POL_STAND_IN_NODE_VERSION: pinned("NODE_VERSION"),
    POL_STAND_IN_IROH_VERSION: pinned("IROH_VERSION"),
  };
  const target = (link: string) => (existsSync(join(root, link)) ? realpathSync(join(root, link)) : null);
  const file = (path: string) => (existsSync(join(root, path)) ? readFileSync(join(root, path), "utf8").trim() : null);
  return {
    root,
    releases,
    origin,
    sick,
    /** Runs `install.sh <args>`, from this checkout unless another copy of the script is named. */
    run(args: string[], from = script, without: string[] = []): Promise<{ status: number | null; out: string }> {
      const given: Record<string, string | undefined> = { ...env };
      for (const name of without) delete given[name];
      return new Promise((resolve) => {
        const child = spawn("bash", [from, ...args], { env: given, stdio: ["ignore", "pipe", "pipe"] });
        let out = "";
        child.stdout.on("data", (chunk: Buffer) => {
          out += chunk.toString();
        });
        child.stderr.on("data", (chunk: Buffer) => {
          out += chunk.toString();
        });
        child.on("close", (status) => resolve({ status, out }));
      });
    },
    /** What the stand-ins were asked since the last call, one command line each. */
    asked(): string[] {
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      writeFileSync(log, "");
      return lines;
    },
    /** A release as it arrives from build.sh. Its page says it is built from `stamp`; null for a page with no version document. */
    shipped(commit: string, stamp: string | null = commit, nginx = `# nginx of ${commit}`): string {
      const dir = join(releases, ".incoming", commit);
      const asset = `/assets/app-${commit.slice(0, 8)}.js`;
      const files: Record<string, string> = {
        "package.json": `{"name":"pol"}`,
        "package-lock.json": `{"lockfile of":"${commit}"}`,
        "deploy/polis.exe.xyz/nginx.conf": `${nginx}\n`,
        "deploy/polis.exe.xyz/pol.service": `# pol.service of ${commit}\n`,
        "deploy/polis.exe.xyz/pol-iroh-relay.service": `# pol-iroh-relay.service of ${commit}\n`,
        "site/index.html": `<!-- page of ${commit} --><script src="${asset}"></script>`,
        "site/sw.js": "// the worker",
        "site/precache.json": JSON.stringify(["/index.html", asset]),
        [`site${asset}`]: `// script of ${commit}`,
      };
      if (stamp !== null) files["site/version.json"] = JSON.stringify({ commit: stamp, builtAt: "2026-11-25T08:30:00.000Z", dirty: false });
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      return dir;
    },
    /** What the machine is running, and whose nginx file is installed. */
    state: () => ({ live: target("srv/pol"), previous: target("srv/pol-previous"), nginx: file("etc/nginx/sites-enabled/pol") }),
    /** What the last switch left; null when there is no result. */
    result(): Result | null {
      const path = join(releases, ".last-deploy.json");
      return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as Result) : null;
    },
  };
}

test("deploy makes a healthy release live, exits 0 and leaves what happened as a result", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);

  const done = await m.run(["deploy", m.shipped(B)]);

  expect(done.out).toContain(`\npreview: new release live: ${B}\nresult: ${m.releases}/.last-deploy.json\n`);
  expect(done.status).toBe(0);
  expect(m.state()).toEqual({ live: join(m.releases, B), previous: join(m.releases, A), nginx: `# nginx of ${B}` });
  expect(m.result()).toEqual({
    at: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/),
    state: "live",
    deployed: { name: B, commit: B },
    replaced: { name: A, commit: A },
    live: { name: B, commit: B },
    check: { ok: true, failed: null, problem: null },
    rolledBack: false,
    rollback: null,
    noRollback: false,
  });
  // What was asked of the site: the host, the version, then the smoke client's own lines.
  expect(done.out).toContain(`ok   version.json names ${B}`);
  expect(done.out).toContain("ok   cache headers: page and worker asked again each time");
  expect(done.out).toContain("ok   the city's DID document resolves, marked as a city");
});

test("a release whose version stamp is wrong is made live, found out, and replaced by the one that was live", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  m.asked();

  // Shipped as B, with a page that says it is built from C.
  const done = await m.run(["deploy", m.shipped(B, C)]);

  expect(done.out).toContain(`live: ${m.releases}/${B} (was ${m.releases}/${A})`);
  expect(done.out).toContain(
    `\npreview: rolled back and healthy: ${A} is live again; ${B} failed (version: ${m.origin}/version.json: built from ${C}, expected ${B})\n`,
  );
  expect(done.status).toBe(1);
  // A is live with its own nginx file again, and the release that failed is the one before it.
  expect(m.state()).toEqual({ live: join(m.releases, A), previous: join(m.releases, B), nginx: `# nginx of ${A}` });
  expect(m.result()).toMatchObject({
    state: "rolled-back",
    deployed: { name: B, commit: B },
    replaced: { name: A, commit: A },
    live: { name: A, commit: A },
    check: { ok: false, failed: "version", problem: `${m.origin}/version.json: built from ${C}, expected ${B}` },
    rolledBack: true,
    rollback: { to: { name: A, commit: A }, check: { ok: true, failed: null, problem: null } },
  });
  // The services were restarted for each switch.
  expect(m.asked().filter((line) => line === "systemctl restart pol")).toHaveLength(2);
});

test("a release whose host does not serve its city fails the smoke check and is rolled back", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  m.sick.add(B);

  const done = await m.run(["deploy", m.shipped(B)]);

  expect(done.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B) });
  expect(m.result()).toMatchObject({
    state: "rolled-back",
    check: { ok: false, failed: "smoke", problem: `${m.origin}/.well-known/pol-city: 500, expected 200` },
    rollback: { check: { ok: true } },
  });
});

test("when the release gone back to is unhealthy too, the run says rolled back and still unhealthy", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  m.sick.add(A).add(B);

  const done = await m.run(["deploy", m.shipped(B)]);

  expect(done.out).toContain(`\npreview: rolled back and still unhealthy: ${A} is live again and failed too (smoke: `);
  expect(done.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B) });
  expect(m.result()).toMatchObject({
    state: "rolled-back-unhealthy",
    live: { name: A },
    rolledBack: true,
    rollback: { to: { name: A }, check: { ok: false, failed: "smoke" } },
  });
});

test("the first release on a machine has nothing to go back to: unhealthy, it stays live and the run fails saying so", async () => {
  const m = await machine();
  m.sick.add(A);

  const done = await m.run(["deploy", m.shipped(A)]);

  expect(done.out).toContain(`\npreview: unhealthy, with no earlier release to go back to: ${A} is live and failed (smoke: `);
  expect(done.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, A), previous: null });
  expect(m.result()).toMatchObject({ state: "no-way-back", replaced: null, live: { name: A }, rolledBack: false, rollback: null });
});

test("going back to a release made before 2026-11-25: no commit to compare, so the site must have no version document, and the rest is checked the same", async () => {
  const m = await machine();
  // As the old deploy.sh left the machine: a directory under a short SHA, a page with no version document, /srv/pol at it.
  renameSync(m.shipped(A, null), join(m.releases, "5854a0c9"));
  symlinkSync(join(m.releases, "5854a0c9"), join(m.root, "srv/pol"));
  m.sick.add(B);

  const done = await m.run(["deploy", m.shipped(B)]);

  expect(done.out).toContain("ok   no version document, as 5854a0c9 was built without one");
  expect(done.out).toContain(`\npreview: rolled back and healthy: 5854a0c9 is live again; ${B} failed (smoke: `);
  expect(done.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, "5854a0c9"), previous: join(m.releases, B) });
  expect(m.result()).toMatchObject({
    state: "rolled-back",
    replaced: { name: "5854a0c9", commit: null },
    live: { name: "5854a0c9", commit: null },
    rollback: { to: { name: "5854a0c9", commit: null }, check: { ok: true } },
  });
  // The smoke client was run for it too, without a commit: the same lines as for any release, but the version's.
  expect(done.out.match(/ok {3}the city's DID document resolves, marked as a city/g)).toHaveLength(1);
  expect(done.out.match(/ok {3}cache headers/g)).toHaveLength(2);
});

test("switch makes a release kept on the machine live with no install, checked and rolled back like a deploy", async () => {
  const m = await machine();
  for (const commit of [A, B, C]) await m.run(["deploy", m.shipped(commit)]);
  m.asked();

  const back = await m.run(["switch", A]);

  expect(back.out).toContain(`\npreview: new release live: ${A}\n`);
  expect(back.status).toBe(0);
  expect(m.state()).toEqual({ live: join(m.releases, A), previous: join(m.releases, C), nginx: `# nginx of ${A}` });
  expect(m.result()).toMatchObject({ state: "live", deployed: { name: A }, replaced: { name: C }, rolledBack: false });
  expect(m.asked().filter((line) => line.startsWith("npm "))).toEqual([]);

  // A kept release that no longer comes up: the preview returns to the one it was on.
  m.sick.add(B);
  const failed = await m.run(["switch", join(m.releases, B)]);

  expect(failed.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B) });
  expect(m.result()).toMatchObject({ state: "rolled-back", deployed: { name: B }, replaced: { name: A }, live: { name: A } });
});

test("deploy --no-rollback (what reset.sh asks for) leaves a release that fails live, starts no other one, removes nothing and fails", async () => {
  const m = await machine();
  for (const commit of [A, B]) await m.run(["deploy", m.shipped(commit)]);
  m.sick.add(C);

  const done = await m.run(["deploy", m.shipped(C), "--no-rollback"]);

  expect(done.out).toContain(
    `\npreview: unhealthy, and not rolled back, as this run was told (--no-rollback): ${C} is live and failed (smoke: `,
  );
  expect(done.status).toBe(1);
  expect(done.out).not.toContain(`== install.sh activate ${B}`);
  expect(done.out).not.toContain("removed: ");
  expect(m.state()).toEqual({ live: join(m.releases, C), previous: join(m.releases, B), nginx: `# nginx of ${C}` });
  expect(m.result()).toMatchObject({
    state: "no-way-back",
    deployed: { name: C },
    replaced: { name: B },
    live: { name: C },
    check: { ok: false, failed: "smoke" },
    rolledBack: false,
    rollback: null,
    noRollback: true,
  });

  // Passed, it is a deploy like any other.
  m.sick.delete(C);
  const passed = await m.run(["deploy", m.shipped(A), "--no-rollback"]);
  expect(passed.status).toBe(0);
  expect(m.result()).toMatchObject({ state: "live", noRollback: true });

  // Anything else after the release is refused before anything is done.
  const wrong = await m.run(["deploy", m.shipped(B), "--no-rollbak"]);
  expect(wrong.status).toBe(2);
  expect(m.state()).toMatchObject({ live: join(m.releases, A) });
});

test("deploying the commit that is live again, when its check fails, leaves it live: the preview never moves back to an older release", async () => {
  const m = await machine();
  for (const commit of [A, B]) await m.run(["deploy", m.shipped(commit)]);
  // A one-off failure: the release itself is the same, the check does not pass this time.
  m.sick.add(B);

  const again = await m.run(["deploy", m.shipped(B)]);

  expect(again.out).toContain(`installed already, kept as it is: ${m.releases}/${B}`);
  expect(again.out).toContain(`live already: ${m.releases}/${B}`);
  expect(again.out).toContain(
    `\npreview: unhealthy, and live already before this run, so nothing was switched: ${B} is still live and failed (smoke: `,
  );
  expect(again.status).toBe(1);
  expect(m.state()).toEqual({ live: join(m.releases, B), previous: join(m.releases, A), nginx: `# nginx of ${B}` });
  expect(m.result()).toMatchObject({
    state: "no-way-back",
    deployed: { name: B },
    replaced: { name: B },
    live: { name: B },
    rolledBack: false,
    rollback: null,
  });
  expect(again.out).not.toContain(`== install.sh activate ${A}`);

  // The same through `switch`: a release kept on the machine that is the live one.
  const switched = await m.run(["switch", B]);

  expect(switched.status).toBe(1);
  expect(m.state()).toMatchObject({ live: join(m.releases, B), previous: join(m.releases, A) });
  expect(m.result()).toMatchObject({ state: "no-way-back", replaced: { name: B }, rollback: null });
});

test("an activation that stops after the switch (nginx refuses the release's file) is rolled back like a failed check", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);

  const done = await m.run(["deploy", m.shipped(B, B, "# refused by nginx")]);

  expect(done.status).toBe(1);
  expect(m.state()).toEqual({ live: join(m.releases, A), previous: join(m.releases, B), nginx: `# nginx of ${A}` });
  expect(m.result()).toMatchObject({
    state: "rolled-back",
    check: { ok: false, failed: "activation" },
    rollback: { to: { name: A }, check: { ok: true } },
  });
});

test("a run that stops before its switch leaves the preview as it was and no result, not even an earlier run's", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  expect(m.result()).toMatchObject({ state: "live" });
  const before = m.state();

  // Not a release at all: refused before anything is asked of the machine.
  const unknown = await m.run(["switch", C]);

  expect(unknown.out).toContain("is not a release in");
  expect(unknown.status).toBe(1);
  expect(m.result()).toBeNull();
  expect(m.state()).toEqual(before);

  // A release that activate refuses before its switch (a file of this machine is missing from it).
  await m.run(["install", m.shipped(B)]);
  rmSync(join(m.releases, B, "deploy/polis.exe.xyz/pol.service"));
  const refused = await m.run(["switch", B]);

  expect(refused.out).toContain(
    `\npreview: unchanged: ${B} was not made live (activation: install.sh activate stopped before the switch); ${A} is still live\n`,
  );
  expect(refused.status).toBe(1);
  expect(m.result()).toMatchObject({ state: "unchanged", live: { name: A }, rolledBack: false, rollback: null });
  expect(m.state()).toEqual(before);
});

test("the city's data is not read or written by a rollback: it passes with the directory closed", async () => {
  const m = await machine();
  const data = join(m.root, "srv/pol-data");
  mkdirSync(data);
  writeFileSync(join(data, "city.json"), `{"the city's keys":true}`);
  const stamp = statSync(data).mtimeMs;
  await m.run(["deploy", m.shipped(A)]);
  chmodSync(data, 0o000);

  const done = await m.run(["deploy", m.shipped(B, C)]);
  chmodSync(data, 0o700);

  expect(m.result()).toMatchObject({ state: "rolled-back", rollback: { check: { ok: true } } });
  expect(done.status).toBe(1);
  expect(readdirSync(data)).toEqual(["city.json"]);
  expect(readFileSync(join(data, "city.json"), "utf8")).toBe(`{"the city's keys":true}`);
  expect(statSync(data).mtimeMs).toBe(stamp);
});

test("a deploy that rolled back removes no release; the next one that passes keeps five", async () => {
  const m = await machine();
  const names = ["1", "2", "3", "4", "5", "6", "7"].map((digit) => digit.repeat(40));
  for (const name of names.slice(0, 5)) expect((await m.run(["deploy", m.shipped(name)])).status).toBe(0);
  const kept = () =>
    readdirSync(m.releases)
      .filter((name) => !name.startsWith("."))
      .sort();

  // A sixth, whose page says it is the fifth: live, found out, gone back from.
  const failed = await m.run(["deploy", m.shipped(names[5] as string, names[4])]);

  expect(failed.status).toBe(1);
  expect(m.result()).toMatchObject({ state: "rolled-back" });
  expect(failed.out).not.toContain("removed: ");
  expect(kept()).toEqual(names.slice(0, 6));

  const passed = await m.run(["deploy", m.shipped(names[6] as string)]);

  expect(passed.status).toBe(0);
  expect(m.result()).toMatchObject({ state: "live" });
  // By when each was last made live: the seventh, the fifth (gone back to), the sixth, the fourth, the third.
  expect(kept()).toEqual(names.slice(2, 7));
});

test("a rollback runs nothing through sudo that is not a line of `install.sh privileged`", async () => {
  const m = await machine();
  const listed = (await m.run(["privileged"])).out.split("\n").filter(Boolean);
  await m.run(["deploy", m.shipped(A)]);
  m.asked();

  await m.run(["deploy", m.shipped(B, C)]);

  const ran = m.asked().filter((line) => line.startsWith("sudo "));
  // Two activations: the release, and the way back.
  expect(ran.filter((line) => line === "sudo systemctl restart pol")).toHaveLength(2);
  expect(ran.filter((line) => !listed.includes(line.slice("sudo ".length)))).toEqual([]);
});

/** The committed files the check is made of, alone in a directory: a checkout before npm ci, with no node_modules. */
function bareCheckout(at: string): string {
  mkdirSync(join(at, "deploy/polis.exe.xyz"), { recursive: true });
  cpSync(script, join(at, "deploy/polis.exe.xyz/install.sh"));
  cpSync(join(repo, "package.json"), join(at, "package.json"));
  mkdirSync(join(at, "scripts"));
  for (const name of ["preview-rollback.ts", "version.ts", "release-smoke.ts"])
    cpSync(join(repo, "scripts", name), join(at, "scripts", name));
  return join(at, "deploy/polis.exe.xyz/install.sh");
}

test("a checkout with no dependencies installed (a runner's checkout of main) makes a kept release live and checks it", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  await m.run(["install", m.shipped(B)]);
  const bare = bareCheckout(join(dirname(m.root), "bare"));
  expect(existsSync(join(dirname(m.root), "bare/node_modules"))).toBe(false);

  const done = await m.run(["switch", B], bare);

  expect(done.out).toContain("ok   the city's DID document resolves, marked as a city");
  expect(done.out).toContain(`\npreview: new release live: ${B}\n`);
  expect(done.status).toBe(0);
  expect(m.state()).toMatchObject({ live: join(m.releases, B), previous: join(m.releases, A) });
  expect(m.result()).toMatchObject({ state: "live", deployed: { name: B }, replaced: { name: A } });
});

test("a smoke client that does not start is found out before the switch, so nothing is switched", async () => {
  const m = await machine();
  await m.run(["deploy", m.shipped(A)]);
  await m.run(["install", m.shipped(B)]);
  const before = m.state();
  const bare = bareCheckout(join(dirname(m.root), "bare"));
  writeFileSync(join(dirname(m.root), "bare/scripts/release-smoke.ts"), 'import "@pol/no-such-package";\n');

  const done = await m.run(["switch", B], bare);

  expect(done.out).toContain("release-smoke.ts does not start");
  expect(done.out).toContain("Nothing was switched.");
  expect(done.status).toBe(1);
  expect(m.state()).toEqual(before);
  expect(m.result()).toBeNull();
});

test("a proof on a stand-in machine that names no site is refused: the real preview is never asked", async () => {
  const m = await machine();
  await m.run(["install", m.shipped(A)]);

  const done = await m.run(["switch", A], script, ["POL_MACHINE_SITE"]);

  expect(done.out).toContain("install: POL_MACHINE_ROOT stands for the machine, and nothing stands for its site");
  expect(done.status).toBe(1);
  expect(m.state()).toMatchObject({ live: null });
});

test("a host that does not answer within the time it is given fails the check at that step, before anything else is asked", async () => {
  const asked: string[] = [];
  const server = site("/nowhere", (req, res) => {
    asked.push(req.url ?? "");
    res.writeHead(502).end("bad gateway");
  });
  servers.push(server);
  const origin = await listening(server);

  const check = await checkSite(
    { name: A, commit: A },
    { site: origin, directory: `${origin}/directory`, smoke: "/no/smoke/client", wait: 50 },
  );

  expect(check).toEqual({ ok: false, failed: "host", problem: `${origin}/.well-known/zu-svc: 502, 0 s after the restart` });
  expect([...new Set(asked)]).toEqual(["/.well-known/zu-svc"]);
});
