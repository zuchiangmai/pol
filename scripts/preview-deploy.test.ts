// deploy/polis.exe.xyz/install.sh, the half of the preview's deploy that runs
// on the machine, run for real against a throwaway directory that stands for
// the machine (POL_MACHINE_ROOT). What needs the machine itself (sudo,
// systemctl, nginx, curl, the pinned Node and relay) is stood in for by
// scripts/preview-machine/, which notes what it was asked; npm is stood in for
// here. The releases are tiny trees shaped like the ones build.sh makes. The
// site is stood in for too (preview-machine/site.ts), by one that answers from
// the live release and whose host is healthy, so every `deploy` here passes
// its check; what a release that fails it leads to is in
// preview-rollback.test.ts.

import { spawnSync } from "node:child_process";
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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { started as githubStarted } from "./preview-machine/github.ts";
import { started } from "./preview-machine/site.ts";

const repo = join(import.meta.dirname, "..");
const script = join(repo, "deploy/polis.exe.xyz/install.sh");
const standIns = join(import.meta.dirname, "preview-machine");
const pinned = (name: string): string => {
  const found = readFileSync(script, "utf8").match(new RegExp(`^${name}=(\\S+)$`, "m"));
  if (!found?.[1]) throw new Error(`install.sh pins no ${name}`);
  return found[1];
};

const A = "a".repeat(40);

// Each deploy here runs install.sh, its check after the switch and the smoke
// client as processes of their own; a test of several deploys takes seconds,
// more when the whole suite runs beside it.
vi.setConfig({ testTimeout: 60_000 });

const made: string[] = [];
const sites: { stop(): void }[] = [];
afterEach(() => {
  for (const standIn of sites.splice(0)) standIn.stop();
  for (const dir of made.splice(0)) {
    spawnSync("chmod", ["-R", "u+rwx", dir]);
    rmSync(dir, { recursive: true, force: true });
  }
});

/** A throwaway machine: its root, and install.sh run on it. */
function machine() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pol-preview-")));
  made.push(tmp);
  const root = join(tmp, "machine");
  const releases = join(root, "srv/pol-releases");
  const log = join(tmp, "asked.log");
  const bin = join(tmp, "bin");
  for (const dir of [releases, bin, join(root, "usr/local/bin"), join(root, "etc/nginx/sites-available")]) {
    mkdirSync(dir, { recursive: true });
  }
  mkdirSync(join(root, "etc/nginx/sites-enabled"));
  mkdirSync(join(root, "etc/systemd/system"), { recursive: true });
  cpSync(join(standIns, "iroh-relay"), join(root, "usr/local/bin/iroh-relay"));
  writeFileSync(log, "");
  // npm leaves what it installed from, so a test can tell whose lockfile it was.
  writeFileSync(
    join(bin, "npm"),
    `#!/usr/bin/env bash
echo "npm $*" >>"$POL_STAND_IN_LOG"
mkdir -p node_modules
if [ -e "$POL_STAND_IN_NPM_STOPS" ]; then echo "npm: stopped midway" >&2; exit 1; fi
cp package-lock.json node_modules/.package-lock.json
`,
  );
  chmodSync(join(bin, "npm"), 0o755);
  // df says the disk has 9 GB free, or as many units of 1024 bytes as a test wrote down.
  const freeKb = join(tmp, "free-kb");
  writeFileSync(
    join(bin, "df"),
    `#!/usr/bin/env bash
echo "Filesystem 1024-blocks Used Available Capacity Mounted on"
echo "/dev/vda1 25624756 15169364 $(cat "$POL_STAND_IN_FREE_KB" 2>/dev/null || echo 9413536) 62% /"
`,
  );
  chmodSync(join(bin, "df"), 0o755);
  const standIn = started(root, join(tmp, "site.port"));
  sites.push(standIn);
  const env = {
    ...process.env,
    PATH: `${bin}:${standIns}:${process.env.PATH}`,
    POL_MACHINE_ROOT: root,
    POL_MACHINE_SITE: standIn.origin,
    POL_MACHINE_DIRECTORY: `${standIn.origin}/directory`,
    POL_STAND_IN_LOG: log,
    POL_STAND_IN_NODE: process.execPath,
    POL_STAND_IN_NODE_VERSION: pinned("NODE_VERSION"),
    POL_STAND_IN_IROH_VERSION: pinned("IROH_VERSION"),
    POL_STAND_IN_NPM_STOPS: join(tmp, "npm-stops"),
    POL_STAND_IN_FREE_KB: freeKb,
  };
  return {
    root,
    releases,
    env,
    /** Runs `install.sh <args>`, from this checkout unless another copy of the script is named. */
    run(args: string[], from = script) {
      const done = spawnSync("bash", [from, ...args], { env, encoding: "utf8" });
      return { status: done.status, out: done.stdout + done.stderr };
    },
    /** What the stand-ins were asked since the last call, one command line each. */
    asked(): string[] {
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      writeFileSync(log, "");
      return lines;
    },
    /** From here on the disk has this many megabytes free. */
    free(megabytes: number): void {
      writeFileSync(freeKb, String(megabytes * 1024));
    },
    /** A release as it arrives from build.sh: unpacked under .incoming, named by its commit. */
    shipped(commit: string, asset = `app-${commit.slice(0, 8)}.js`): string {
      const dir = join(releases, ".incoming", commit);
      const files: Record<string, string> = {
        "package.json": `{"name":"pol"}`,
        "package-lock.json": `{"lockfile of":"${commit}"}`,
        "deploy/polis.exe.xyz/nginx.conf": `# nginx of ${commit}\n`,
        "deploy/polis.exe.xyz/pol.service": `# pol.service of ${commit}\n`,
        "deploy/polis.exe.xyz/pol-iroh-relay.service": `# pol-iroh-relay.service of ${commit}\n`,
        "site/index.html": `<!-- page of ${commit} --><script src="/assets/${asset}"></script>`,
        "site/sw.js": "// the worker",
        "site/version.json": JSON.stringify({ commit, builtAt: "2026-11-25T08:30:00.000Z", dirty: false }),
        "site/precache.json": JSON.stringify(["/index.html", `/assets/${asset}`]),
        [`site/assets/${asset}`]: `// script of ${commit}`,
      };
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(dirname(join(dir, path)), { recursive: true });
        writeFileSync(join(dir, path), text);
      }
      committedModules(dir);
      return dir;
    },
  };
}

test("install puts a shipped release among the releases, with the dependencies of its own lockfile", () => {
  const m = machine();
  const incoming = m.shipped(A);

  const done = m.run(["install", incoming]);

  expect(done.out).toContain(`installed: ${m.releases}/${A}`);
  expect(done.status).toBe(0);
  expect(readFileSync(join(m.releases, A, "node_modules/.package-lock.json"), "utf8")).toBe(`{"lockfile of":"${A}"}`);
  expect(m.asked()).toContain("npm ci --omit=dev --no-audit --no-fund");
  expect(existsSync(incoming)).toBe(false);
});

/** What the machine is running: the live release, the one before it, and whose nginx and systemd files are installed. */
function state(m: ReturnType<typeof machine>) {
  const target = (link: string) => (existsSync(join(m.root, link)) ? realpathSync(join(m.root, link)) : null);
  const file = (path: string) => (existsSync(join(m.root, path)) ? readFileSync(join(m.root, path), "utf8").trim() : null);
  return {
    live: target("srv/pol"),
    previous: target("srv/pol-previous"),
    nginx: file("etc/nginx/sites-enabled/pol"),
    pol: file("etc/systemd/system/pol.service"),
    relay: file("etc/systemd/system/pol-iroh-relay.service"),
  };
}

test("activate points the site at the release, installs its nginx and systemd files and restarts the host and the relay", () => {
  const m = machine();
  m.run(["install", m.shipped(A)]);
  m.asked();

  const done = m.run(["activate", join(m.releases, A)]);

  expect(done.out).toContain(`live: ${m.releases}/${A}`);
  expect(done.status).toBe(0);
  expect(state(m)).toEqual({
    live: join(m.releases, A),
    previous: null,
    nginx: `# nginx of ${A}`,
    pol: `# pol.service of ${A}`,
    relay: `# pol-iroh-relay.service of ${A}`,
  });
  const asked = m.asked();
  expect(asked).toEqual(
    expect.arrayContaining(["nginx -t", "systemctl reload nginx", "systemctl restart pol", "systemctl restart pol-iroh-relay"]),
  );
  // The services are restarted after the switch, on the files of the release they now run.
  expect(asked.indexOf("systemctl restart pol")).toBeGreaterThan(asked.indexOf("systemctl daemon-reload"));
});

const B = "b".repeat(40);
const C = "c".repeat(40);

test("a new release goes live over the one before, which is remembered as the previous one", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);

  const done = m.run(["deploy", m.shipped(B)]);

  expect(done.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, B), previous: join(m.releases, A), nginx: `# nginx of ${B}` });
});

test("activating the live release again changes nothing: the same release live, the same one before it, the same files", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  m.run(["deploy", m.shipped(B)]);
  const before = state(m);

  const again = m.run(["activate", B]);
  const andAgain = m.run(["activate", join(m.releases, B)]);

  expect([again.status, andAgain.status]).toEqual([0, 0]);
  expect(andAgain.out).toContain(`live already: ${m.releases}/${B}`);
  expect(state(m)).toEqual(before);
  expect(before.previous).toBe(join(m.releases, A));
});

test("activating an older release puts back its own nginx and systemd files, and the release left behind becomes the previous one", () => {
  const m = machine();
  for (const commit of [A, B, C]) m.run(["deploy", m.shipped(commit)]);

  const done = m.run(["activate", A]);

  expect(done.status).toBe(0);
  expect(state(m)).toEqual({
    live: join(m.releases, A),
    previous: join(m.releases, C),
    nginx: `# nginx of ${A}`,
    pol: `# pol.service of ${A}`,
    relay: `# pol-iroh-relay.service of ${A}`,
  });
});

test("the release live before the last switch can be named by /srv/pol-previous, which is how to go back", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  m.run(["deploy", m.shipped(B)]);

  const done = m.run(["activate", join(m.root, "srv/pol-previous")]);

  expect(done.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B), pol: `# pol.service of ${A}` });
});

test("an install that stops midway leaves no release: nothing to activate, the site as it was, and its leftovers go at the next deploy", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  const before = state(m);
  const stops = join(dirname(m.root), "npm-stops");

  writeFileSync(stops, "");
  const stopped = m.run(["deploy", m.shipped(B)]);
  rmSync(stops);

  expect(stopped.status).not.toBe(0);
  expect(state(m)).toEqual(before);
  expect(existsSync(join(m.releases, B))).toBe(false);
  // Its half-installed tree is there, where nothing counts it, and no activation takes it.
  const leftover = join(m.releases, ".incoming", B);
  expect(existsSync(join(leftover, "node_modules"))).toBe(true);
  for (const name of [B, leftover, ".incoming", join(m.releases, ".incoming")]) {
    const refused = m.run(["activate", name]);
    expect(refused.out).toContain("is not a release in");
    expect(refused.status).toBe(1);
  }
  expect(state(m)).toEqual(before);

  const next = m.run(["deploy", m.shipped(C)]);

  expect(next.status).toBe(0);
  expect(existsSync(leftover)).toBe(false);
  expect(state(m)).toMatchObject({ live: join(m.releases, C), previous: join(m.releases, A) });
});

test("a release shipped again when it is installed already is kept as it is, and can be the live one meanwhile", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  writeFileSync(join(m.releases, A, "node_modules/kept"), "");
  m.asked();

  const done = m.run(["deploy", m.shipped(A)]);

  expect(done.out).toContain(`installed already, kept as it is: ${m.releases}/${A}`);
  expect(done.status).toBe(0);
  expect(existsSync(join(m.releases, A, "node_modules/kept"))).toBe(true);
  expect(m.asked().filter((line) => line.startsWith("npm "))).toEqual([]);
  expect(existsSync(join(m.releases, ".incoming", A))).toBe(false);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), previous: null });
});

test("what is shipped anywhere else, or not under a full commit SHA, is not installed", () => {
  const m = machine();
  const elsewhere = join(dirname(m.root), A);
  cpSync(m.shipped(A), elsewhere, { recursive: true });
  const short = join(m.releases, ".incoming", "abc1234");
  cpSync(m.shipped(A), short, { recursive: true });

  for (const dir of [elsewhere, short, join(m.releases, ".incoming", C)]) {
    const refused = m.run(["install", dir]);
    expect(refused.out).toContain("is not a shipped release");
    expect(refused.status).toBe(1);
  }
});

test("a release made before this work, under a short SHA, is a release: it stays, is the previous one, and can be gone back to", () => {
  const m = machine();
  // As deploy.sh left the machine until 2026-11-25: two directories under short SHAs, /srv/pol at the newer, nothing else.
  for (const name of ["0ld0ld0", "5854a0c9"]) {
    renameSync(m.shipped(A), join(m.releases, name));
    writeFileSync(join(m.releases, name, "deploy/polis.exe.xyz/pol.service"), `# pol.service of ${name}\n`);
  }
  symlinkSync(join(m.releases, "5854a0c9"), join(m.root, "srv/pol"));

  const first = m.run(["deploy", m.shipped(B)]);

  expect(first.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, B), previous: join(m.releases, "5854a0c9") });
  expect(
    readdirSync(m.releases)
      .filter((name) => !name.startsWith("."))
      .sort(),
  ).toEqual(["0ld0ld0", "5854a0c9", B]);

  const back = m.run(["activate", "5854a0c9"]);

  expect(back.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, "5854a0c9"), previous: join(m.releases, B), pol: "# pol.service of 5854a0c9" });
});

test("the files of the build that was live are carried into the release at the switch, so a page opened before it finishes starting", () => {
  const m = machine();
  // Named as a build names its files, with eight characters of hash: the check after a switch asks for one such.
  m.run(["deploy", m.shipped(A, "app-0000000a.js")]);
  m.run(["deploy", m.shipped(B, "app-0000000b.js")]);
  m.run(["deploy", m.shipped(C, "app-0000000c.js")]);
  const assets = (commit: string) => readdirSync(join(m.releases, commit, "site/assets")).sort();

  // One release back, no further: C has B's own files, not the ones B carried from A.
  expect(assets(C)).toEqual(["app-0000000b.js", "app-0000000c.js"]);
  expect(readFileSync(join(m.releases, C, "site/assets/app-0000000b.js"), "utf8")).toBe(`// script of ${B}`);

  // Going back is a switch too: a page opened on C still finds its script when A is live again.
  m.run(["activate", A]);
  expect(assets(A)).toEqual(["app-0000000a.js", "app-0000000c.js"]);
});

test("the city's data is not read or written: install and activation pass with the directory closed", () => {
  const m = machine();
  const data = join(m.root, "srv/pol-data");
  mkdirSync(data);
  writeFileSync(join(data, "city.json"), `{"the city's keys":true}`);
  const stamp = statSync(data).mtimeMs;
  chmodSync(data, 0o000);

  const runs = [m.run(["deploy", m.shipped(A)]), m.run(["deploy", m.shipped(B)]), m.run(["activate", A]), m.run(["activate", A])];
  chmodSync(data, 0o700);

  expect(runs.map((run) => run.status)).toEqual([0, 0, 0, 0]);
  expect(readdirSync(data)).toEqual(["city.json"]);
  expect(readFileSync(join(data, "city.json"), "utf8")).toBe(`{"the city's keys":true}`);
  expect(statSync(data).mtimeMs).toBe(stamp);
});

test("everything run through sudo is a line of `install.sh privileged`, with nothing in it that changes between releases", () => {
  const m = machine();
  const listed = m.run(["privileged"]).out.split("\n").filter(Boolean);
  m.run(["deploy", m.shipped(A)]);
  m.run(["deploy", m.shipped(B)]);
  m.run(["activate", A]);

  const ran = m.asked().filter((line) => line.startsWith("sudo "));

  expect(ran.length).toBeGreaterThan(30);
  expect(ran.filter((line) => !listed.includes(line.slice("sudo ".length)))).toEqual([]);
  expect(listed.filter((line) => line.includes(A) || line.includes(B))).toEqual([]);
  // The list is for the real machine when no stand-in root is given.
  const real = spawnSync("bash", [script, "privileged"], { env: { PATH: process.env.PATH }, encoding: "utf8" }).stdout;
  expect(real).toContain(" /srv/pol-releases/.live.new /srv/pol\n");
  expect(real).toContain("cp /srv/pol/deploy/polis.exe.xyz/pol.service /etc/systemd/system/pol.service\n");
});

test("run from inside the shipped release, as deploy.sh runs it, it installs and activates the directory it was started from", () => {
  const m = machine();
  const shipped = m.shipped(A);
  cpSync(script, join(shipped, "deploy/polis.exe.xyz/install.sh"));
  // A release is the commit's tree: the module the script asks is in it.
  cpSync(join(repo, "scripts/preview-releases.ts"), join(shipped, "scripts/preview-releases.ts"));

  const done = m.run(["deploy", shipped], join(shipped, "deploy/polis.exe.xyz/install.sh"));

  expect(done.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), nginx: `# nginx of ${A}` });
});

// ---- room on the disk, and the releases that are kept -------------------------
// The decisions themselves are scripts/preview-releases.ts, tested beside it;
// here is what install.sh does with them.

test("with too little room on the disk a deploy stops before it installs or switches anything, and says how much is free and how much is needed", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  const before = state(m);
  m.asked();

  m.free(412);
  const stopped = m.run(["deploy", m.shipped(B)]);

  expect(stopped.out).toContain("412 MB free, 1024 MB needed");
  expect(stopped.status).toBe(1);
  expect(state(m)).toEqual(before);
  expect(existsSync(join(m.releases, B))).toBe(false);
  expect(m.asked().filter((line) => line.startsWith("npm ") || line.startsWith("sudo "))).toEqual([]);
  // What was shipped does not stay on a disk that is short of room.
  expect(existsSync(join(m.releases, ".incoming", B))).toBe(false);

  m.free(1024);
  const next = m.run(["deploy", m.shipped(B)]);

  expect(next.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, B), previous: join(m.releases, A) });
});

test("when how much is free cannot be told, a deploy stops before it installs or switches anything, and says so", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  const before = state(m);
  m.asked();

  // df answers, but with no number where the free space is.
  writeFileSync(join(dirname(m.root), "free-kb"), "-");
  const stopped = m.run(["deploy", m.shipped(B)]);

  expect(stopped.out).toContain(
    `install: how much room the disk of ${m.root}/srv/pol-releases has could not be told; nothing installed, nothing switched`,
  );
  expect(stopped.out).not.toContain("too little room");
  expect(stopped.status).toBe(1);
  expect(state(m)).toEqual(before);
  expect(m.asked().filter((line) => line.startsWith("npm ") || line.startsWith("sudo "))).toEqual([]);
});

test("going back takes no room: with too little on the disk, a release that is there is still made live", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  m.run(["deploy", m.shipped(B)]);

  m.free(12);
  const back = m.run(["activate", join(m.root, "srv/pol-previous")]);

  expect(back.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B) });
});

/** The releases on the machine, by name. */
const kept = (m: ReturnType<typeof machine>): string[] =>
  readdirSync(m.releases)
    .filter((name) => !name.startsWith("."))
    .sort();

/** Six commits, deployed in this order by the tests below. */
const [R1, R2, R3, R4, R5, R6] = ["1", "2", "3", "4", "5", "6"].map((digit) => digit.repeat(40)) as [
  string,
  string,
  string,
  string,
  string,
  string,
];

test("five releases are kept: once a sixth is live, the one made live longest ago is removed", () => {
  const m = machine();
  for (const commit of [R1, R2, R3, R4, R5]) m.run(["deploy", m.shipped(commit)]);
  expect(kept(m)).toEqual([R1, R2, R3, R4, R5]);

  const done = m.run(["deploy", m.shipped(R6)]);

  expect(done.out).toContain(`removed: ${m.releases}/${R1}`);
  expect(done.status).toBe(0);
  expect(kept(m)).toEqual([R2, R3, R4, R5, R6]);
  expect(state(m)).toMatchObject({ live: join(m.releases, R6), previous: join(m.releases, R5) });
});

test("a release gone back to is not an old one: what counts is when a release was last made live, not when it was installed", () => {
  const m = machine();
  for (const commit of [R1, R2, R3, R4, R5]) m.run(["deploy", m.shipped(commit)]);
  // Back to the first one, and forward again.
  m.run(["activate", R1]);
  m.run(["activate", R5]);

  const done = m.run(["deploy", m.shipped(R6)]);

  expect(done.status).toBe(0);
  // R2 was live longest ago. R1, installed first, was live after R2, R3 and R4.
  expect(kept(m)).toEqual([R1, R3, R4, R5, R6]);
});

test("the live release and the one live before it are never removed, however old: the short-SHA ones found at the first run too", () => {
  const m = machine();
  // Five releases as the old deploy.sh made them, the oldest of them live: someone went back to it by hand.
  const old = ["0ld0001", "0ld0002", "0ld0003", "0ld0004", "0ld0005"];
  old.forEach((name, index) => {
    renameSync(m.shipped(A), join(m.releases, name));
    const installed = new Date(Date.UTC(2026, 10, index + 1));
    utimesSync(join(m.releases, name), installed, installed);
  });
  symlinkSync(join(m.releases, "0ld0001"), join(m.root, "srv/pol"));

  const first = m.run(["deploy", m.shipped(R1)]);

  expect(first.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, R1), previous: join(m.releases, "0ld0001") });
  // The one before the live one stays, the oldest there is; of the rest, the one installed longest ago goes.
  expect(kept(m)).toEqual(["0ld0001", "0ld0003", "0ld0004", "0ld0005", R1]);

  const second = m.run(["deploy", m.shipped(R2)]);

  // No longer the live one or the one before it, it goes like any other.
  expect(second.status).toBe(0);
  expect(kept(m)).toEqual(["0ld0003", "0ld0004", "0ld0005", R1, R2]);
});

test("a deploy that does not end with its release live removes nothing, and what it left behind is not counted among the five", () => {
  const m = machine();
  for (const commit of [R1, R2, R3, R4, R5]) m.run(["deploy", m.shipped(commit)]);
  const stops = join(dirname(m.root), "npm-stops");

  writeFileSync(stops, "");
  const stopped = m.run(["deploy", m.shipped(R6)]);
  rmSync(stops);

  expect(stopped.status).not.toBe(0);
  expect(kept(m)).toEqual([R1, R2, R3, R4, R5]);
  expect(existsSync(join(m.releases, ".incoming", R6))).toBe(true);
  // And what a removal that stopped midway would leave.
  mkdirSync(join(m.releases, ".removed/node_modules"), { recursive: true });

  const next = m.run(["deploy", m.shipped(A)]);

  // Six releases, one too many: one goes, not two.
  expect(next.status).toBe(0);
  expect(kept(m)).toEqual([R2, R3, R4, R5, A]);
  expect(readdirSync(join(m.releases, ".incoming"))).toEqual([]);
  expect(existsSync(join(m.releases, ".removed"))).toBe(false);
});

/** From here on sudo can remove what the caller cannot, as root can. */
function sudoAsRoot(m: ReturnType<typeof machine>): void {
  writeFileSync(
    join(dirname(m.root), "bin/sudo"),
    `#!/usr/bin/env bash
echo "sudo $*" >>"$POL_STAND_IN_LOG"
if [ "$1" = rm ]; then for path in "$@"; do [ ! -e "$path" ] || chmod -R u+rwx "$path"; done; fi
exec "$@"
`,
  );
  chmodSync(join(dirname(m.root), "bin/sudo"), 0o755);
}

/** The one command line, run through sudo, that removes what is on its way out. */
const removal = (m: ReturnType<typeof machine>): string => `rm -rf ${m.releases}/.removed ${m.releases}/.incoming/.removed`;

test("a release another account installed is removed too: renamed, then removed through sudo by one command line that names no release", () => {
  const m = machine();
  sudoAsRoot(m);
  for (const commit of [R1, R2, R3, R4, R5]) m.run(["deploy", m.shipped(commit)]);
  // Not this account's to change: it cannot remove what is in them.
  for (const commit of [R1, R2]) spawnSync("chmod", ["-R", "a-w", join(m.releases, commit)]);
  expect(spawnSync("rm", ["-rf", join(m.releases, R1)]).status).not.toBe(0);
  m.asked();

  const done = [m.run(["deploy", m.shipped(R6)]), m.run(["deploy", m.shipped(A)])];

  expect(done.map((run) => run.status)).toEqual([0, 0]);
  expect(kept(m)).toEqual([R3, R4, R5, R6, A]);
  expect(m.run(["privileged"]).out.split("\n")).toContain(removal(m));
  expect([...new Set(m.asked().filter((line) => line.startsWith("sudo rm -rf ") && line.includes("pol-releases")))]).toEqual([
    `sudo ${removal(m)}`,
  ]);
});

test("what an install that stopped midway left, under another account, goes at the next deploy all the same", () => {
  const m = machine();
  sudoAsRoot(m);
  m.run(["deploy", m.shipped(A)]);
  // Shipped and half installed by the other account: this one cannot remove what is in it.
  const leftover = m.shipped(B);
  mkdirSync(join(leftover, "node_modules/half"), { recursive: true });
  spawnSync("chmod", ["-R", "a-w", leftover]);
  expect(spawnSync("rm", ["-rf", leftover]).status).not.toBe(0);
  m.asked();

  const next = m.run(["deploy", m.shipped(C)]);

  expect(next.status).toBe(0);
  expect(readdirSync(join(m.releases, ".incoming"))).toEqual([]);
  expect(kept(m)).toEqual([A, C].sort());
  expect(state(m)).toMatchObject({ live: join(m.releases, C), previous: join(m.releases, A) });
  expect(m.asked()).toContain(`sudo ${removal(m)}`);
});

test("a release is made live even when it cannot be written down when: going back does not wait on that", () => {
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  m.run(["deploy", m.shipped(B)]);
  // In the way of the file that is written beside and renamed into place.
  mkdirSync(join(m.releases, ".made-live.json.new/in-the-way"), { recursive: true });

  const back = m.run(["activate", A]);

  expect(back.out).toContain(`install: when ${m.releases}/${A} is made live could not be written down`);
  expect(back.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), previous: join(m.releases, B), nginx: `# nginx of ${A}` });
});

test("when an old release cannot be removed, the deploy ends in failure and says the new release is live", () => {
  const m = machine();
  for (const commit of [R1, R2, R3, R4, R5]) m.run(["deploy", m.shipped(commit)]);
  // The stand-in for sudo has no more rights than the caller, who cannot remove this.
  spawnSync("chmod", ["-R", "a-w", join(m.releases, R1)]);

  const done = m.run(["deploy", m.shipped(R6)]);

  expect(done.out.trimEnd().split("\n").at(-1)).toBe(`install: ${m.releases}/${R6} is live, but the old releases could not be removed`);
  expect(done.status).toBe(1);
  expect(state(m)).toMatchObject({ live: join(m.releases, R6), previous: join(m.releases, R5), nginx: `# nginx of ${R6}` });
  // Renamed before it is removed, it is no release any more.
  expect(kept(m)).toEqual([R2, R3, R4, R5, R6]);
});

// ---- build.sh ---------------------------------------------------------------
// Run in a small repository of its own, so that a commit and a tree with
// uncommitted changes can be made freely. npm and npx (the build of the
// workshop's apps and of the page) are stood in for; ssh, scp and rsync are
// the stand-ins that fail.

/**
 * The modules under scripts/ that install.sh and job.sh run (the decisions,
 * the check after a switch with what it imports, the deploy job's decisions),
 * copied as a commit's tree has them: with no node_modules beside them.
 */
function committedModules(dir: string): void {
  for (const name of ["preview-releases.ts", "preview-rollback.ts", "version.ts", "release-smoke.ts", "preview-job.ts"]) {
    cpSync(join(repo, "scripts", name), join(dir, "scripts", name));
  }
}

/** A repository with build.sh and this machine's files committed, and one commit. */
function checkout() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pol-preview-build-")));
  made.push(tmp);
  const dir = join(tmp, "pol");
  const bin = join(tmp, "bin");
  mkdirSync(join(dir, "deploy"), { recursive: true });
  mkdirSync(bin);
  cpSync(join(repo, "deploy/polis.exe.xyz"), join(dir, "deploy/polis.exe.xyz"), { recursive: true });
  cpSync(join(repo, "scripts/preview-releases.ts"), join(dir, "scripts/preview-releases.ts"));
  writeFileSync(join(dir, "package.json"), `{"name":"pol"}`);
  writeFileSync(join(dir, "package-lock.json"), `{"lockfile":"committed"}`);
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  committedModules(dir);
  writeFileSync(join(bin, "npm"), `#!/usr/bin/env bash\necho "npm $*" >>"$POL_STAND_IN_LOG"\n`);
  // The page's build: what it is asked to build, for which directory, into the directory it is given.
  writeFileSync(
    join(bin, "npx"),
    `#!/usr/bin/env bash
echo "npx $*" >>"$POL_STAND_IN_LOG"
while [ $# -gt 0 ]; do
  if [ "$1" = --outDir ]; then out=$2; fi
  shift
done
mkdir -p "$out/assets"
echo "<!-- built for $VITE_DIRECTORY --><script src=/assets/app-12345678.js></script>" >"$out/index.html"
echo "// app" >"$out/assets/app-12345678.js"
echo "// the worker" >"$out/sw.js"
echo '["/index.html","/assets/app-12345678.js"]' >"$out/precache.json"
echo "{\\"commit\\":\\"$(git rev-parse HEAD)\\",\\"builtAt\\":\\"2026-11-25T08:30:00.000Z\\",\\"dirty\\":false}" >"$out/version.json"
`,
  );
  for (const name of ["npm", "npx"]) chmodSync(join(bin, name), 0o755);
  const log = join(tmp, "asked.log");
  writeFileSync(log, "");
  const env = { ...process.env, PATH: `${bin}:${standIns}:${process.env.PATH}`, POL_STAND_IN_LOG: log };
  const git = (...args: string[]) => {
    const done = spawnSync("git", ["-C", dir, "-c", "user.name=build", "-c", "user.email=build@localhost", ...args], { encoding: "utf8" });
    if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
    return done.stdout.trim();
  };
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "feat: a commit to release");
  return {
    dir,
    out: join(tmp, "out"),
    env,
    commit: git("rev-parse", "HEAD"),
    committed: git("ls-files").split("\n"),
    build(out: string) {
      const done = spawnSync("bash", [join(dir, "deploy/polis.exe.xyz/build.sh"), out], { env, encoding: "utf8" });
      return { status: done.status, out: done.stdout + done.stderr };
    },
    asked: () => readFileSync(log, "utf8").split("\n").filter(Boolean),
  };
}

/** The files in an archive, without the leading ./ and the directories. */
function archived(archive: string): string[] {
  const done = spawnSync("tar", ["-tzf", archive], { encoding: "utf8" });
  return done.stdout
    .split("\n")
    .filter((line) => line !== "" && !line.endsWith("/"))
    .map((line) => line.replace(/^\.\//, ""))
    .sort();
}

test("build makes one archive, named by the full commit SHA: the committed tree and the built page, and reaches no machine", () => {
  const c = checkout();
  // In the working tree, not in the commit: neither goes into the release.
  writeFileSync(join(c.dir, "notes.txt"), "not committed");
  mkdirSync(join(c.dir, "node_modules"));
  writeFileSync(join(c.dir, "node_modules/dev-only.js"), "");

  const done = c.build(c.out);

  const archive = join(c.out, `pol-${c.commit}.tar.gz`);
  expect(done.out.trimEnd().split("\n").at(-1)).toBe(archive);
  expect(done.status).toBe(0);
  expect(c.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(readdirSync(c.out)).toEqual([`pol-${c.commit}.tar.gz`]);
  const page = ["site/assets/app-12345678.js", "site/index.html", "site/precache.json", "site/sw.js", "site/version.json"];
  expect(archived(archive)).toEqual([...c.committed, ...page].sort());
  expect(c.asked().map((line) => line.split(" ")[0])).toEqual(["npm", "npx"]);
  // GNU tar gives the directory it unpacks into the mode of the archive's own top entry: one others can read.
  const top = spawnSync("tar", ["-tvzf", archive], { encoding: "utf8" })
    .stdout.split("\n")
    .find((line) => /\s\.\/$/.test(line));
  expect(top?.split(/\s+/)[0]).toBe("drwxr-xr-x");
});

test("build refuses a tree with uncommitted changes, before it builds anything", () => {
  const c = checkout();
  writeFileSync(join(c.dir, "package.json"), `{"name":"pol","changed":true}`);

  const done = c.build(c.out);

  expect(done.out).toContain("build: commit or stash the changes first; only HEAD is released");
  expect(done.status).toBe(1);
  expect(c.asked()).toEqual([]);
  expect(readdirSync(c.out)).toEqual([]);
});

test("the two halves meet: build's archive, unpacked where a release is shipped, is installed and made live by the script inside it", () => {
  const c = checkout();
  const m = machine();
  const archive = join(c.out, `pol-${c.commit}.tar.gz`);
  expect(c.build(c.out).status).toBe(0);

  // What deploy.sh does over SSH, and a deploy job on the machine does itself.
  const shipped = join(m.releases, ".incoming", c.commit);
  mkdirSync(shipped, { recursive: true });
  expect(spawnSync("tar", ["-xzf", archive, "-C", shipped]).status).toBe(0);
  const done = m.run(["deploy", shipped], join(shipped, "deploy/polis.exe.xyz/install.sh"));

  expect(done.status).toBe(0);
  const release = join(m.releases, c.commit);
  expect(state(m)).toMatchObject({ live: release, nginx: readFileSync(join(repo, "deploy/polis.exe.xyz/nginx.conf"), "utf8").trim() });
  expect(readFileSync(join(release, "site/index.html"), "utf8")).toContain("<!-- built for https://devplc.zuzalu.ink -->");
  expect(readFileSync(join(release, "node_modules/.package-lock.json"), "utf8")).toBe(`{"lockfile":"committed"}`);
  // nginx and the host run as other accounts than the one that installs: they read the release, the page in it too.
  for (const path of [release, join(release, "site"), join(release, "site/index.html")]) {
    expect(`${path} ${(statSync(path).mode & 0o044).toString(8)}`).toBe(`${path} 44`);
  }
});

// ---- the account that ships and installs --------------------------------------
// ship.sh, the half of deploy.sh run on the machine over SSH: as the account
// that owns /srv/pol-releases, so as the SSH account until
// deploy/polis.exe.xyz/runner-setup.sh gives the releases to pol-deploy, and as
// pol-deploy after. Here the account that exists and can own the releases is the
// one running the test, and the SSH account is named otherwise (preview-machine/id).

const ship = join(repo, "deploy/polis.exe.xyz/ship.sh");
const me = userInfo().username;

/** build's archive of a fresh checkout. */
function built() {
  const c = checkout();
  expect(c.build(c.out).status).toBe(0);
  return { ...c, archive: join(c.out, `pol-${c.commit}.tar.gz`) };
}

/** ship.sh run on the machine with the archive on stdin, by the SSH account `ssh` (the real one unless named). */
function shipped(m: ReturnType<typeof machine>, archive: string, commit: string, account: string, ssh?: string) {
  const env = { ...m.env, ...(ssh ? { POL_STAND_IN_ME: ssh } : {}) };
  const done = spawnSync("bash", [ship, commit, account], { env, input: readFileSync(archive), encoding: "utf8" });
  return { status: done.status, out: done.stdout + done.stderr };
}

const asAnother = (m: ReturnType<typeof machine>): string[] => m.asked().filter((line) => line.startsWith("sudo -u "));

test("deploy.sh by hand, on a machine with no account pol-deploy: shipped and installed as the SSH account, as before the runner, and it says so", () => {
  const c = checkout();
  const m = machine();
  expect(spawnSync("id", ["-u", "pol-deploy"]).status).not.toBe(0);

  const done = byHand(c, m);

  expect(done.out).toContain(`== shipped and installed as ${me}, the SSH account: there is no account pol-deploy here yet\n`);
  expect(done.status).toBe(0);
  expect(state(m).live).toBe(join(m.releases, c.commit));
  expect(m.asked().filter((line) => line.startsWith("ssh ") || line.startsWith("sudo -u "))).toEqual(["ssh polis.exe.xyz"]);
});

test("deploy.sh --no-rollback, as reset.sh runs it, leaves the new release live when its check fails: the release before is not started again", () => {
  const c = checkout();
  const m = machine();
  m.run(["deploy", m.shipped(A)]);
  // The page of this commit says it is built from another one: the check after the switch fails at the version.
  const other = "c".repeat(40);
  const npx = join(c.dir, "../bin/npx");
  writeFileSync(npx, readFileSync(npx, "utf8").replace("$(git rev-parse HEAD)", other));
  m.asked();

  const done = byHand(c, m, ["--no-rollback"]);

  expect(done.out).toContain(
    `\npreview: unhealthy, and not rolled back, as this run was told (--no-rollback): ${c.commit} is live and failed (version: `,
  );
  expect(done.status).not.toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, c.commit), previous: join(m.releases, A) });
  expect(JSON.parse(readFileSync(join(m.releases, ".last-deploy.json"), "utf8"))).toMatchObject({
    state: "no-way-back",
    deployed: { name: c.commit },
    replaced: { name: A },
    rollback: null,
    noRollback: true,
  });
  // One activation: the new release. The services were not restarted on the release that was live before.
  expect(m.asked().filter((line) => line === "sudo systemctl restart pol")).toHaveLength(1);

  // Not asked, the same failure goes back to the release that was live before (which fails too: its page names the other commit).
  const c2 = checkout();
  const npx2 = join(c2.dir, "../bin/npx");
  writeFileSync(npx2, readFileSync(npx2, "utf8").replace("$(git rev-parse HEAD)", other));
  writeFileSync(join(c2.dir, "notes.txt"), "another commit");
  spawnSync("git", ["-C", c2.dir, "-c", "user.name=b", "-c", "user.email=b@localhost", "add", "."]);
  spawnSync("git", ["-C", c2.dir, "-c", "user.name=b", "-c", "user.email=b@localhost", "commit", "-qm", "feat: another"]);
  const back = byHand(c2, m);

  expect(back.status).not.toBe(0);
  expect(state(m).live).toBe(join(m.releases, c.commit));
  expect(JSON.parse(readFileSync(join(m.releases, ".last-deploy.json"), "utf8"))).toMatchObject({
    replaced: { name: c.commit },
    rolledBack: true,
    rollback: { to: { name: c.commit } },
    noRollback: false,
  });
});

/** deploy.sh run by hand from checkout `c`, with `ssh` to the machine standing for `m` itself. */
function byHand(c: ReturnType<typeof checkout>, m: ReturnType<typeof machine>, args: string[] = []) {
  // ssh to the machine is the machine here: the command runs on it, with its PATH.
  const ssh = join(c.dir, "..", "ssh-bin");
  mkdirSync(ssh, { recursive: true });
  writeFileSync(join(ssh, "ssh"), `#!/usr/bin/env bash\necho "ssh $1" >>"$POL_STAND_IN_LOG"\nPATH=$POL_REMOTE_PATH exec sh -c "$2"\n`);
  chmodSync(join(ssh, "ssh"), 0o755);
  const env = { ...m.env, PATH: `${ssh}:${c.env.PATH}`, POL_REMOTE_PATH: m.env.PATH };
  const done = spawnSync("bash", [join(c.dir, "deploy/polis.exe.xyz/deploy.sh"), ...args], { env, encoding: "utf8" });
  return { status: done.status, out: done.stdout + done.stderr };
}

test("once the account owns the releases, it ships and installs: the unpacking and install.sh run as it, and it is said", () => {
  const c = built();
  const m = machine();

  const done = shipped(m, c.archive, c.commit, me, "exedev");

  expect(done.out).toContain(`== shipped and installed as ${me}, who owns ${m.releases}\n`);
  expect(done.status).toBe(0);
  expect(state(m).live).toBe(join(m.releases, c.commit));
  const incoming = join(m.releases, ".incoming", c.commit);
  expect(asAnother(m)).toEqual([
    `sudo -u ${me} -H bash -c rm -rf "$1" && mkdir -p "$1" && tar -xz -C "$1" unpack ${incoming}`,
    `sudo -u ${me} -H bash ${incoming}/deploy/polis.exe.xyz/install.sh deploy ${incoming}`,
  ]);
});

test("with the account made but the releases not yet given to it, the SSH account ships and installs, as before: one account installs while it owns them", () => {
  const c = built();
  const m = machine();
  // An account that exists and owns none of the releases: the wizard stopped between making the account and giving it the releases.
  const done = shipped(m, c.archive, c.commit, "nobody");

  expect(done.out).toContain(`== shipped and installed as ${me}, the SSH account: ${m.releases} is not nobody's yet`);
  expect(done.status).toBe(0);
  expect(state(m).live).toBe(join(m.releases, c.commit));
  expect(asAnother(m)).toEqual([]);
});

test("on a machine with no releases yet, the directory is made and given to the account that installs", () => {
  const c = built();
  const m = machine();
  rmSync(m.releases, { recursive: true });

  const done = shipped(m, c.archive, c.commit, me, "exedev");

  expect(done.status).toBe(0);
  expect(
    m
      .asked()
      .filter((line) => line.startsWith("sudo "))
      .slice(0, 2),
  ).toEqual([`sudo mkdir -p ${m.releases}`, `sudo chown ${me}: ${m.releases}`]);
  expect(done.out).toContain(`== shipped and installed as ${me}, who owns ${m.releases}, made now\n`);
  expect(state(m).live).toBe(join(m.releases, c.commit));
});

// ---- the deploy job ---------------------------------------------------------
// deploy/polis.exe.xyz/job.sh, the steps .github/workflows/deploy-preview.yml
// runs on the machine's runner, run as the workflow runs it: from a clone of
// main with its history (the runner's checkout), given the commit CI passed,
// CI's run, and the directory its artifact was downloaded into. Main is a
// repository made here, its releases made by build.sh; GitHub's REST API is
// stood in for (preview-machine/github.ts), with the run's artifact in it.

const REPOSITORY = "zuchiangmai/pol";

/** A main to deploy from, the machine, and the runner's checkout of main. */
function pipeline() {
  const c = checkout();
  const m = machine();
  const tmp = dirname(c.dir);
  const git = (dir: string, ...args: string[]) => {
    const done = spawnSync("git", ["-C", dir, "-c", "user.name=ci", "-c", "user.email=ci@localhost", ...args], { encoding: "utf8" });
    if (done.status !== 0) throw new Error(`git ${args.join(" ")}: ${done.stderr}`);
    return done.stdout.trim();
  };
  git(c.dir, "branch", "-M", "main");
  const runner = join(tmp, "runner/pol");
  const summary = join(tmp, "step-summary.md");
  const output = join(tmp, "step-output");
  let run = 100;
  /** CI's run and its artifact, downloaded where the workflow puts it, for each commit made; and a copy the job does not remove. */
  const ci = new Map<string, { run: string; download: string; kept: string }>();
  /**
   * What actions/checkout (v4, fetch-depth: 0) does: the clone, kept between jobs, fetched again with every
   * branch; then origin/main is set to the run's GITHUB_SHA when main has moved on since (its second, forced
   * fetch), and that commit is checked out. `sha` is that GITHUB_SHA; main's newest commit unless given.
   */
  const checkedOut = (sha?: string): void => {
    if (!existsSync(runner)) spawnSync("git", ["clone", "--quiet", c.dir, runner]);
    git(runner, "fetch", "--quiet", "origin");
    if (sha !== undefined) git(runner, "update-ref", "refs/remotes/origin/main", sha);
    git(runner, "checkout", "--quiet", "--detach", "origin/main");
  };
  /** The stand-in GitHub, holding these artifacts, and what the job is given of GitHub. */
  const github = (artifacts: string[], refuse = false) => {
    const asked = join(tmp, `github-${++run}.log`);
    const stand = githubStarted(join(tmp, `github-${run}.port`), asked, artifacts, refuse);
    sites.push(stand);
    writeFileSync(summary, "");
    writeFileSync(output, "");
    const env = {
      GITHUB_API_URL: stand.api,
      GITHUB_SERVER_URL: "https://github.com",
      GITHUB_REPOSITORY: REPOSITORY,
      GITHUB_TOKEN: "the-job-token",
      GITHUB_STEP_SUMMARY: summary,
      GITHUB_OUTPUT: output,
    };
    return { env, stop: () => stand.stop(), asked: () => readFileSync(asked, "utf8").split("\n").filter(Boolean) };
  };
  return {
    c,
    m,
    /** A commit on main, and CI's release of it: its run, and the directory the artifact is downloaded into. */
    commit(message: string): string {
      git(c.dir, "commit", "--quiet", "--allow-empty", "-m", message);
      const sha = git(c.dir, "rev-parse", "HEAD");
      const download = join(tmp, `download-${sha}`);
      expect(c.build(download).status).toBe(0);
      const kept = join(tmp, `built-${sha}.tar.gz`);
      cpSync(join(download, `pol-${sha}.tar.gz`), kept);
      ci.set(sha, { run: String(++run), download, kept });
      return sha;
    },
    /** A commit on a branch that is not merged into main, pushed with it. */
    offMain(message: string): string {
      git(c.dir, "switch", "--quiet", "-c", `side-${++run}`);
      git(c.dir, "commit", "--quiet", "--allow-empty", "-m", message);
      const sha = git(c.dir, "rev-parse", "HEAD");
      git(c.dir, "switch", "--quiet", "main");
      return sha;
    },
    /** CI's release of `commit`, shipped under the name of `as` instead: its page still says `commit`. */
    misnamed(commit: string, as: string): void {
      const from = ci.get(commit);
      const to = ci.get(as);
      if (!from || !to) throw new Error("both commits are made first");
      rmSync(join(to.download, `pol-${as}.tar.gz`));
      cpSync(from.kept, join(to.download, `pol-${as}.tar.gz`));
    },
    /**
     * job.sh automatic <commit>, from the runner's checkout of main, made for a run whose GITHUB_SHA is `main`
     * (main's newest commit unless given); what the stand-in GitHub was asked. With `killedAt`, the job and
     * everything it started are killed when the stand-in systemctl is asked that command line.
     */
    job(commit: string, more: { refuse?: boolean; env?: Record<string, string>; main?: string; killedAt?: string } = {}) {
      const given = ci.get(commit);
      if (!given) throw new Error(`no CI run made ${commit}`);
      checkedOut(more.main);
      // What actions/download-artifact does for a run again: CI's artifact is still there unless a job deleted it.
      const archive = join(given.download, `pol-${commit}.tar.gz`);
      if (!existsSync(archive)) cpSync(given.kept, archive);
      const asked = join(tmp, `github-${given.run}.log`);
      const portFile = join(tmp, `github-${given.run}-${Date.now()}.port`);
      const github = githubStarted(portFile, asked, [`${given.run}:pol-release-${commit}`], more.refuse);
      sites.push(github);
      writeFileSync(summary, "");
      const kills = join(tmp, "kills");
      rmSync(kills, { force: true });
      if (more.killedAt !== undefined) writeFileSync(kills, more.killedAt);
      const env = {
        ...m.env,
        GITHUB_API_URL: github.api,
        GITHUB_SERVER_URL: "https://github.com",
        GITHUB_REPOSITORY: REPOSITORY,
        GITHUB_TOKEN: "the-job-token",
        GITHUB_STEP_SUMMARY: summary,
        POL_STAND_IN_KILLS: kills,
        ...more.env,
      };
      // In a process group of its own (bash's job control puts a job in one), as the runner starts a step:
      // killing the group kills the job and all it started, and the job's status is 137, 128 + SIGKILL.
      const jobSh = join(runner, "deploy/polis.exe.xyz/job.sh");
      const done = spawnSync(
        "bash",
        ["-c", 'set -m; "$@" & wait "$!"', "job", "bash", jobSh, "automatic", commit, given.run, given.download],
        {
          env,
          encoding: "utf8",
        },
      );
      github.stop();
      return {
        status: done.status,
        out: done.stdout + done.stderr,
        summary: readFileSync(summary, "utf8"),
        github: readFileSync(asked, "utf8").split("\n").filter(Boolean),
        archive,
        run: given.run,
      };
    },
    /**
     * A run started by hand (Run workflow) from main with `typed`, by `someone`: job.sh look, then, unless it
     * failed, job.sh manual, as the workflow runs them, each from the runner's checkout of main. When the
     * look says build=true, or `built` says so, the hosted build is stood in for by CI's release of the commit,
     * downloaded where the workflow puts it.
     */
    byHand(typed: string, more: { built?: boolean; env?: Record<string, string>; between?: () => void } = {}) {
      checkedOut();
      const gh = github([]);
      const thisRun = String(++run);
      const env = { ...m.env, ...gh.env, GITHUB_REF: "refs/heads/main", GITHUB_ACTOR: "someone", GITHUB_RUN_ID: thisRun, ...more.env };
      const looked = spawnSync("bash", [join(runner, "deploy/polis.exe.xyz/job.sh"), "look", typed], { env, encoding: "utf8" });
      gh.stop();
      const said = Object.fromEntries(
        readFileSync(output, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => line.split("=") as [string, string]),
      );
      const look = { status: looked.status, out: looked.stdout + looked.stderr, summary: readFileSync(summary, "utf8"), said };
      if (looked.status !== 0) return { look, manual: null };
      more.between?.();
      const download = join(tmp, `manual-${thisRun}`);
      const built = more.built ?? said.build === "true";
      const artifacts = built ? [`${thisRun}:pol-release-${typed}`] : [];
      if (built) {
        const from = ci.get(typed);
        if (!from) throw new Error(`no release was made of ${typed}`);
        mkdirSync(download);
        // CI's download, as misnamed() may have left it, unless the automatic deploy used it.
        const archive = join(from.download, `pol-${typed}.tar.gz`);
        cpSync(existsSync(archive) ? archive : from.kept, join(download, `pol-${typed}.tar.gz`));
      }
      checkedOut();
      const deploying = github(artifacts);
      const done = spawnSync("bash", [join(runner, "deploy/polis.exe.xyz/job.sh"), "manual", typed, thisRun, download], {
        env: { ...env, ...deploying.env },
        encoding: "utf8",
      });
      deploying.stop();
      return {
        look,
        manual: {
          status: done.status,
          out: done.stdout + done.stderr,
          summary: readFileSync(summary, "utf8"),
          github: deploying.asked(),
          run: thisRun,
          archive: join(download, `pol-${typed}.tar.gz`),
        },
      };
    },
  };
}

/** What the stand-in GitHub is asked when the job deletes the artifact of `commit`. */
const deleting = (run: string, commit: string): string[] => [
  `GET /repos/${REPOSITORY}/actions/runs/${run}/artifacts?name=pol-release-${commit}`,
  `DELETE /repos/${REPOSITORY}/actions/artifacts/1000`,
];

test("the job deploys a commit newer than the live one: installed, made live, checked; the artifact deleted; the summary says so", () => {
  const p = pipeline();
  const first = p.commit("feat: the first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: the second");

  const done = p.job(second);

  expect(done.status, done.out).toBe(0);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, second), previous: join(p.m.releases, first) });
  expect(done.out).toContain(`deploy: ${second} is newer than ${first}, which is live`);
  expect(done.summary.split("\n")[0]).toBe(`### Preview: new release live: ${second}`);
  expect(done.summary).toContain(`| Replaced | \`${first}\` |`);
  expect(done.summary).toContain(`| Release artifact | deleted: pol-release-${second} of run ${done.run} |`);
  expect(done.summary).toContain(`| Run | automatic, after CI passed on main: https://github.com/${REPOSITORY}/actions/runs/${done.run} |`);
  expect(done.github).toEqual(deleting(done.run, second));
  // Nothing of the release is left beside it: the archive, or what it was unpacked into.
  expect(existsSync(done.archive)).toBe(false);
  expect(readdirSync(join(p.m.releases, ".incoming"))).toEqual([]);
});

test("the job skips a commit the live release already contains, installs and switches nothing, deletes the artifact and says what is live", () => {
  const p = pipeline();
  const older = p.commit("feat: the older");
  const newer = p.commit("feat: the newer");
  // CI of the newer commit finished first.
  expect(p.job(newer).status).toBe(0);
  const before = state(p.m);
  p.m.asked();

  const done = p.job(older);

  expect(done.status, done.out).toBe(0);
  expect(state(p.m)).toEqual(before);
  expect(existsSync(join(p.m.releases, older))).toBe(false);
  expect(p.m.asked().filter((line) => line.startsWith("npm ") || line.startsWith("systemctl ") || line.startsWith("sudo mv"))).toEqual([]);
  expect(done.summary.split("\n")[0]).toBe(`### Preview: skipped, ${newer}, which is live, already contains ${older}`);
  expect(done.summary).toContain(`| Live now | \`${newer}\` |`);
  expect(done.summary).toContain(`| Release artifact | deleted: pol-release-${older} of run ${done.run} |`);
  expect(done.github).toEqual(deleting(done.run, older));

  // The same commit again (CI run again): skipped too.
  const again = p.job(newer);
  expect(again.status).toBe(0);
  expect(again.summary.split("\n")[0]).toBe(`### Preview: skipped, ${newer} is live already`);
});

test("a run again of an older commit's deploy, whose checkout has main where that run began, behind the live release, skips it: the preview does not go back", () => {
  const p = pipeline();
  const older = p.commit("feat: the older");
  const newer = p.commit("feat: the newer");
  // Both runs stopped (say, at the sudo rights); once they are made again, the newer one is run again first.
  expect(p.job(newer).status).toBe(0);
  const before = state(p.m);
  p.m.asked();

  // The older one's run again keeps its GITHUB_SHA, main's tip when its CI finished: actions/checkout puts origin/main there.
  const done = p.job(older, { main: older });

  expect(done.status, done.out).toBe(0);
  expect(state(p.m)).toEqual(before);
  expect(existsSync(join(p.m.releases, older))).toBe(false);
  expect(p.m.asked().filter((line) => line.startsWith("npm ") || line.startsWith("systemctl ") || line.startsWith("sudo mv"))).toEqual([]);
  expect(done.summary.split("\n")[0]).toBe(`### Preview: skipped, ${newer}, which is live, already contains ${older}`);
});

/** The job killed by the stand-in systemctl when it restarts the host: after its switch, before its check ended. */
const AFTER_THE_SWITCH = "restart pol";

test("a deploy killed after its switch leaves its release live and unchecked: run again, it is checked, not skipped, and nothing is switched", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: second");

  const killed = p.job(second, { killedAt: AFTER_THE_SWITCH });

  expect(killed.status).toBe(137);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, second), previous: join(p.m.releases, first) });
  expect(existsSync(join(p.m.releases, ".last-deploy.json"))).toBe(false);
  p.m.asked();

  const again = p.job(second);

  expect(again.status, again.out).toBe(0);
  expect(again.out).toContain(
    `check ${second}: ${second} is live, but nothing on the machine says it passed its check: it is checked again, and nothing is switched`,
  );
  expect(again.out).toContain(`== the check of `);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, second), previous: join(p.m.releases, first) });
  expect(p.m.asked().filter((line) => line.startsWith("npm "))).toEqual([]);
  expect(again.summary.split("\n")[0]).toBe(
    `### Preview: live already before this run, and passed its check again: ${second}; nothing was switched`,
  );
  expect(again.summary).toContain("| Check | passed |");
  expect(again.github).toEqual(deleting(again.run, second));

  // Its passed check is on record now: run once more, it skips.
  const once = p.job(second);
  expect(once.status).toBe(0);
  expect(once.summary.split("\n")[0]).toBe(`### Preview: skipped, ${second} is live already`);
});

test("a deploy killed after its switch to a release that is unhealthy: run again, the check finds it, nothing is switched, and the run is red", () => {
  const p = pipeline();
  const good = p.commit("feat: good");
  expect(p.job(good).status).toBe(0);
  const bad = p.commit("feat: bad");
  // Its page says it is `good`: the version read back does not match.
  p.misnamed(good, bad);
  expect(p.job(bad, { killedAt: AFTER_THE_SWITCH }).status).toBe(137);

  const again = p.job(bad);

  expect(again.status).toBe(1);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, bad), previous: join(p.m.releases, good) });
  expect(again.summary.split("\n")[0]).toContain(
    `### Preview: unhealthy, and live already before this run, so nothing was switched: ${bad} is still live and failed (version:`,
  );
  expect(again.summary).toContain("| Rolled back | no: it was live already before this run, so nothing was switched |");
});

test("a commit the live release contains is skipped while that release's check is not on record, and the summary says the run vouches for nothing", () => {
  const p = pipeline();
  const older = p.commit("feat: the older");
  const newer = p.commit("feat: the newer");
  expect(p.job(newer, { killedAt: AFTER_THE_SWITCH }).status).toBe(137);
  const before = state(p.m);

  const done = p.job(older);

  expect(done.status, done.out).toBe(0);
  expect(state(p.m)).toEqual(before);
  expect(done.summary.split("\n")[0]).toBe(
    `### Preview: skipped, ${newer}, which is live, already contains ${older}; no passed check of ${newer} is on record, so this run says nothing of its health`,
  );
});

test("a live release made before 2026-11-25, named by a short SHA, is found in main's history: older commits are skipped, newer deployed", () => {
  const p = pipeline();
  const older = p.commit("feat: the older");
  const live = p.commit("feat: live, deployed by the old deploy.sh");
  const newer = p.commit("feat: the newer");
  // As the old deploy.sh left it: a short name, no version document.
  const short = live.slice(0, 7);
  renameSync(p.m.shipped(live), join(p.m.releases, short));
  rmSync(join(p.m.releases, short, "site/version.json"));
  symlinkSync(join(p.m.releases, short), join(p.m.root, "srv/pol"));

  const skipped = p.job(older);
  expect(skipped.status, skipped.out).toBe(0);
  // Made live before the deploy job: no passed check of it is on record.
  expect(skipped.summary.split("\n")[0]).toBe(
    `### Preview: skipped, ${live}, which is live, already contains ${older}; no passed check of ${short} is on record, so this run says nothing of its health`,
  );
  expect(skipped.summary).toContain(`| Live now | \`${short}\` |`);

  const deployed = p.job(newer);
  expect(deployed.status, deployed.out).toBe(0);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, newer), previous: join(p.m.releases, short) });
});

test("a release that fails its check is rolled back, and the run is red; the artifact, installed, is deleted all the same", () => {
  const p = pipeline();
  const good = p.commit("feat: good");
  expect(p.job(good).status).toBe(0);
  const bad = p.commit("feat: bad");
  // Its page says it is `good`: the version read back does not match.
  p.misnamed(good, bad);

  const done = p.job(bad);

  expect(done.status).toBe(1);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, good), previous: join(p.m.releases, bad) });
  expect(done.summary.split("\n")[0]).toContain(`### Preview: rolled back and healthy: ${good} is live again; ${bad} failed (version:`);
  expect(done.summary).toContain(`| Rolled back | yes, to \`${good}\`, which passed |`);
  expect(done.summary).toContain(`| Deployed | \`${bad}\` |`);
  expect(done.github).toEqual(deleting(done.run, bad));
});

test("with the sudo rights out of date the job stops before anything changes, is red, and keeps the artifact for a run again", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: second");
  const before = state(p.m);
  // sudoers made from an install.sh before the line that makes a release live changed.
  const live = p.m.run(["privileged"]).out.split("\n")[0] ?? "";
  const refused = join(dirname(p.c.dir), "refused");
  writeFileSync(refused, `${live}\n`);
  p.m.asked();

  const done = p.job(second, { env: { POL_STAND_IN_SUDO_REFUSES: refused } });

  expect(done.status).toBe(1);
  expect(done.out).toContain(`install: not allowed: ${live}`);
  expect(state(p.m)).toEqual(before);
  expect(existsSync(join(p.m.releases, ".incoming", second))).toBe(false);
  expect(p.m.asked().filter((line) => !line.startsWith("sudo -n -l "))).toEqual([]);
  expect(done.summary.split("\n")[0]).toMatch(/^### Preview: stopped before the switch: the sudo rights of \S+ are out of date/);
  expect(done.summary).toContain(`| Live now | \`${first}\` |`);
  expect(done.github).toEqual([]);
  expect(existsSync(done.archive)).toBe(true);
});

test("a deploy that stops before its switch (too little room) is red, says so, and keeps the artifact", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: second");
  p.m.free(412);

  const done = p.job(second);

  expect(done.status).toBe(1);
  expect(done.out).toContain("412 MB free, 1024 MB needed");
  expect(state(p.m).live).toBe(join(p.m.releases, first));
  expect(done.summary.split("\n")[0]).toBe(
    "### Preview: stopped before the switch: install.sh deploy exited 1 before it switched anything; see the log",
  );
  expect(done.summary).toContain(`| Release artifact | kept: not installed; GitHub removes it a day after it was uploaded |`);
  expect(done.github).toEqual([]);
  // What was shipped does not stay on the disk; the archive goes with the job's temporary directory.
  expect(readdirSync(join(p.m.releases, ".incoming"))).toEqual([]);
});

test("an install that stops midway (npm ci) is red, and what it unpacked does not wait on the disk for the next install", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: second");
  writeFileSync(join(dirname(p.m.root), "npm-stops"), "");

  const done = p.job(second);

  expect(done.status).toBe(1);
  expect(done.out).toContain("npm: stopped midway");
  expect(state(p.m).live).toBe(join(p.m.releases, first));
  expect(done.summary.split("\n")[0]).toBe(
    "### Preview: stopped before the switch: install.sh deploy exited 1 before it switched anything; see the log",
  );
  expect(done.github).toEqual([]);
  expect(existsSync(done.archive)).toBe(false);
  expect(readdirSync(join(p.m.releases, ".incoming"))).toEqual([]);
});

test("when the artifact cannot be deleted the run says so and warns, and is as green as the deploy", () => {
  const p = pipeline();
  const first = p.commit("feat: first");

  const done = p.job(first, { refuse: true });

  expect(done.status, done.out).toBe(0);
  expect(state(p.m).live).toBe(join(p.m.releases, first));
  expect(done.summary).toContain(
    "| Release artifact | kept: deleting artifact 1000 answered 403; GitHub removes it a day after it was uploaded |",
  );
  expect(done.out).toContain("::warning::the release's artifact was not deleted: kept: deleting artifact 1000 answered 403");
});

test("a checkout without main's history cannot tell what a commit contains: the job stops before anything changes", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const second = p.commit("feat: second");
  // As actions/checkout leaves it with its default depth of 1.
  const runner = join(dirname(p.c.dir), "runner/pol");
  rmSync(runner, { recursive: true });
  spawnSync("git", ["clone", "--quiet", "--depth", "1", `file://${p.c.dir}`, runner]);

  const done = spawnSync(
    "bash",
    [join(runner, "deploy/polis.exe.xyz/job.sh"), "automatic", second, "101", join(dirname(p.c.dir), `download-${second}`)],
    { env: { ...p.m.env, GITHUB_STEP_SUMMARY: join(dirname(p.c.dir), "summary.md") }, encoding: "utf8" },
  );

  expect(done.status).toBe(1);
  expect(done.stdout + done.stderr).toContain("is a shallow clone, which cannot tell what a commit contains");
  expect(state(p.m).live).toBe(join(p.m.releases, first));
  expect(readFileSync(join(dirname(p.c.dir), "summary.md"), "utf8").split("\n")[0]).toBe(
    `### Preview: stopped before the switch: whether ${second} moves the preview forward could not be told; see the log`,
  );
});

// ---- a run started by hand ----------------------------------------------------
// Run workflow with a commit: job.sh look on the machine, the hosted build when
// it said so (stood in for by CI's release of the commit), then job.sh manual.

const RUN_BY_HAND =
  /^\| Run \| by hand \(Run workflow\), started by @someone: https:\/\/github\.com\/zuchiangmai\/pol\/actions\/runs\/\d+ \|$/m;

test("by hand, a commit that is not on main is refused by the look, before anything is built or installed; the run is red", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  expect(p.job(first).status).toBe(0);
  const side = p.offMain("feat: on a branch never merged");
  const before = state(p.m);
  p.m.asked();

  const { look, manual } = p.byHand(side);

  expect(look.status).toBe(1);
  expect(manual).toBeNull();
  expect(look.said).toEqual({});
  expect(look.summary.split("\n")[0]).toBe(
    `### Preview: refused: ${side} is not on main: the preview runs only what main has. A pull request's own commits are not on main once it is merged; the commit its merge made on main is`,
  );
  expect(look.summary).toMatch(RUN_BY_HAND);
  expect(look.summary).toContain(`| Live now | \`${first}\` |`);
  expect(state(p.m)).toEqual(before);
  expect(p.m.asked()).toEqual([]);
});

test("by hand, what was typed is checked to be a full commit SHA before anything uses it, and is not repeated", () => {
  const p = pipeline();
  const marker = join(dirname(p.c.dir), "pwned");
  for (const typed of [`$(touch ${marker})`, `abc; touch ${marker}`, "a".repeat(39), "A".repeat(40), ""]) {
    const { look, manual } = p.byHand(typed);
    expect(look.status, typed).toBe(1);
    expect(manual).toBeNull();
    expect(look.summary.split("\n")[0]).toBe(
      "### Preview: refused: what was typed is not the full SHA of a commit (40 characters, 0-9 and a-f)",
    );
    if (typed !== "") expect(look.summary + look.out).not.toContain(typed);
  }
  expect(existsSync(marker)).toBe(false);
  expect(p.m.asked()).toEqual([]);
});

test("by hand, a run from a branch other than main is refused: the scripts that run are that branch's", () => {
  const p = pipeline();
  const first = p.commit("feat: first");

  const { look } = p.byHand(first, { env: { GITHUB_REF: "refs/heads/feat/x" } });

  expect(look.status).toBe(1);
  expect(look.summary.split("\n")[0]).toBe(
    "### Preview: refused: Run workflow was run from refs/heads/feat/x: run it from main, whose scripts are the ones that deploy",
  );
});

test("by hand, to an older release kept on the machine: made live with no build and no download, checked, green, backwards", () => {
  const p = pipeline();
  const older = p.commit("feat: older");
  expect(p.job(older).status).toBe(0);
  const newer = p.commit("feat: newer");
  expect(p.job(newer).status).toBe(0);
  p.m.asked();

  const { look, manual } = p.byHand(older);

  expect(look.status, look.out).toBe(0);
  expect(look.said).toEqual({ commit: older, build: "false" });
  expect(look.out).toContain(`switch ${older}: the release of ${older} is kept on the machine: it is made live, nothing is built`);
  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status, manual.out).toBe(0);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, older), previous: join(p.m.releases, newer) });
  expect(p.m.asked().filter((line) => line.startsWith("npm "))).toEqual([]);
  expect(manual.summary.split("\n")[0]).toBe(`### Preview: new release live: ${older}`);
  expect(manual.summary).toMatch(RUN_BY_HAND);
  expect(manual.summary).toContain(`| Replaced | \`${newer}\` |`);
  expect(manual.summary).toContain("| Release artifact | none: nothing was built for this run |");
  expect(manual.github).toEqual([]);
});

test("by hand, a commit whose release is no longer on the machine is built, then installed, made live, and its artifact deleted", () => {
  const p = pipeline();
  const gone = p.commit("feat: removed from the machine");
  const live = p.commit("feat: live");
  expect(p.job(live).status).toBe(0);

  const { look, manual } = p.byHand(gone);

  expect(look.said).toEqual({ commit: gone, build: "true" });
  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status, manual.out).toBe(0);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, gone), previous: join(p.m.releases, live) });
  expect(manual.summary).toContain(`| Replaced | \`${live}\` |`);
  expect(manual.summary).toContain(`| Release artifact | deleted: pol-release-${gone} of run ${manual.run} |`);
  expect(manual.github).toEqual(deleting(manual.run, gone));
  expect(existsSync(manual.archive)).toBe(false);
  expect(readdirSync(join(p.m.releases, ".incoming"))).toEqual([]);
});

test("by hand, a release that fails its check is rolled back to the one live before, and the run is red", () => {
  const p = pipeline();
  const good = p.commit("feat: good");
  expect(p.job(good).status).toBe(0);
  const bad = p.commit("feat: bad");
  p.misnamed(good, bad);

  const { manual } = p.byHand(bad);

  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status).toBe(1);
  expect(state(p.m)).toMatchObject({ live: join(p.m.releases, good) });
  expect(manual.summary.split("\n")[0]).toContain(`### Preview: rolled back and healthy: ${good} is live again; ${bad} failed (version:`);
  expect(manual.summary).toContain(`| Rolled back | yes, to \`${good}\`, which passed |`);
});

test("by hand, when a deploy removed the release after the look said it was kept, the run stops before anything changes and says to run it again", () => {
  const p = pipeline();
  const older = p.commit("feat: older");
  expect(p.job(older).status).toBe(0);
  const newer = p.commit("feat: newer");
  expect(p.job(newer).status).toBe(0);
  let before: ReturnType<typeof state> | undefined;

  const { manual } = p.byHand(older, {
    between: () => {
      rmSync(join(p.m.releases, older), { recursive: true });
      before = state(p.m);
    },
  });

  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status).toBe(1);
  expect(state(p.m)).toEqual(before);
  expect(state(p.m).live).toBe(join(p.m.releases, newer));
  expect(manual.summary.split("\n")[0]).toBe(
    `### Preview: stopped before the switch: the release of ${older} is no longer kept on the machine, and this run built none: a deploy removed it after this run looked. Run the workflow again; it builds the release`,
  );
});

test("by hand, when the release was built but a deploy installed it meanwhile, the kept one is made live and the unused artifact deleted", () => {
  const p = pipeline();
  const first = p.commit("feat: first");
  const second = p.commit("feat: second");
  expect(p.job(second).status).toBe(0);

  // Installed, not made live: as a deploy by hand of it that stopped after its install would leave it.
  const { look, manual } = p.byHand(first, { between: () => expect(p.m.run(["install", p.m.shipped(first)]).status).toBe(0) });

  expect(look.said.build).toBe("true");
  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status, manual.out).toBe(0);
  expect(manual.out).toContain(`switch ${first}:`);
  expect(state(p.m).live).toBe(join(p.m.releases, first));
  expect(manual.summary).toContain(`| Release artifact | deleted: pol-release-${first} of run ${manual.run} |`);
});

test("by hand, with the sudo rights out of date the deploy stops before anything changes and keeps the artifact", () => {
  const p = pipeline();
  const gone = p.commit("feat: gone");
  const live = p.commit("feat: live");
  expect(p.job(live).status).toBe(0);
  const before = state(p.m);
  const line = p.m.run(["privileged"]).out.split("\n")[0] ?? "";
  const refused = join(dirname(p.c.dir), "refused");
  writeFileSync(refused, `${line}\n`);

  const { manual } = p.byHand(gone, { env: { POL_STAND_IN_SUDO_REFUSES: refused } });

  if (!manual) throw new Error("the look stopped the run");
  expect(manual.status).toBe(1);
  expect(state(p.m)).toEqual(before);
  expect(manual.summary.split("\n")[0]).toMatch(/^### Preview: stopped before the switch: the sudo rights of \S+ are out of date/);
  expect(manual.github).toEqual([]);
  expect(existsSync(manual.archive)).toBe(true);
});
