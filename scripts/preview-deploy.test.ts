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
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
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
  };
  return {
    root,
    releases,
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
      // The committed tree has the scripts the check after a switch is made of.
      if (!existsSync(join(dir, "scripts"))) symlinkSync(join(repo, "scripts"), join(dir, "scripts"));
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

  const done = m.run(["deploy", shipped], join(shipped, "deploy/polis.exe.xyz/install.sh"));

  expect(done.status).toBe(0);
  expect(state(m)).toMatchObject({ live: join(m.releases, A), nginx: `# nginx of ${A}` });
});

// ---- build.sh ---------------------------------------------------------------
// Run in a small repository of its own, so that a commit and a tree with
// uncommitted changes can be made freely. npm and npx (the build of the
// workshop's apps and of the page) are stood in for; ssh, scp and rsync are
// the stand-ins that fail.

/** A repository with build.sh and this machine's files committed, and one commit. */
function checkout() {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "pol-preview-build-")));
  made.push(tmp);
  const dir = join(tmp, "pol");
  const bin = join(tmp, "bin");
  mkdirSync(join(dir, "deploy"), { recursive: true });
  mkdirSync(bin);
  cpSync(join(repo, "deploy/polis.exe.xyz"), join(dir, "deploy/polis.exe.xyz"), { recursive: true });
  writeFileSync(join(dir, "package.json"), `{"name":"pol"}`);
  writeFileSync(join(dir, "package-lock.json"), `{"lockfile":"committed"}`);
  writeFileSync(join(dir, ".gitignore"), "node_modules/\n");
  // Committed, as the scripts a release is checked with are.
  symlinkSync(join(repo, "scripts"), join(dir, "scripts"));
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
