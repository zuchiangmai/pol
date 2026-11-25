// What the preview (deploy/polis.exe.xyz) does after a release is made live:
// the check of what the site answers, and the way back when it fails.
// deploy/polis.exe.xyz/install.sh runs it (`install.sh switch`), on the
// machine; it runs install.sh's `activate` for each switch it makes.
//
//   node scripts/preview-rollback.ts switch <release> --releases <dir> --live <link> --install <install.sh>
//       --site <url> --directory <url> --result <file> [--no-rollback]
//
//   1. the way back is chosen: the release that is live now, unless that is
//      <release> itself (rollbackTarget); with --no-rollback there is none;
//   2. `install.sh activate <release>`;
//   3. the check of the site at <url>, which now should answer from the
//      release: the host answers there (up to a minute is waited for it), the
//      version document names the release's commit (expectedOf), and the
//      release smoke client passes, read-only, with the cache headers
//      (scripts/release-smoke.ts check <url> --directory <url> --headers);
//   4. when the activation did not finish or the check failed:
//      `install.sh activate` of the release chosen in 1, and the same check
//      of that one.
//
// --no-rollback is for deploy/polis.exe.xyz/reset.sh, which has just set the
// city's data aside: the release that was live before ran on data that is no
// longer in place, so a release that fails stays live and the run fails.
//
// What happened is written to <file> (Result below) and said in one line. It
// exits 0 only when the release is live and passed; 1 in every other state.
//
// The check needs nothing but Node: this file, version.ts and the smoke
// client's read-only check import only Node's own modules. So it is run from
// any checkout, dependencies installed or not: the copy inside a release, a
// laptop's, or a runner's checkout of main that activates a release kept on
// the machine. Before anything is switched it makes sure the smoke client
// starts, so a check that cannot run never sends the preview back.

import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { FULL_SHA, parse, readback, type Version } from "./version.ts";

/** A release, and the commit its page is expected to say it is built from. */
export interface ReleaseCommit {
  /** Its name in /srv/pol-releases. */
  readonly name: string;
  /** The full commit SHA; null when there is none to compare. */
  readonly commit: string | null;
}

/**
 * What is expected of a release when it is live. A release is named by the
 * commit it was shipped as, and that is the commit its page must name: the
 * stamp in its own page (`stamp`, site/version.json) is what is being checked,
 * so it is not asked. A release made before 2026-11-25 carries a short SHA and
 * a page built without a version document: there is no commit to compare, and
 * the site is expected to have no version document (versionProblem). Should
 * such a release carry a stamp, that is its commit.
 */
export function expectedOf(name: string, stamp: Version | undefined): ReleaseCommit {
  if (FULL_SHA.test(name)) return { name, commit: name };
  return { name, commit: stamp?.commit ?? null };
}

/** What the site's /version.json answered, judged for the release that should be live: null when it is that release's. */
export function versionProblem(release: ReleaseCommit, status: number, body: string): string | null {
  if (release.commit !== null) {
    const read = readback(status, body, release.commit);
    return "problem" in read ? read.problem : null;
  }
  const answered = status === 200 ? parse(body) : undefined;
  if (answered === undefined) return null;
  return `built from ${answered.commit}, but ${release.name} was built without a version document: another release is answering`;
}

/** What is known when a release is about to be made live. */
export interface Before {
  /** The release about to be made live: its name in /srv/pol-releases. */
  readonly release: string;
  /** The release /srv/pol points at; null when nothing is live. */
  readonly live: string | null;
  /** The releases on the machine. */
  readonly releases: readonly string[];
}

/**
 * The release to go back to when `release` does not come up healthy; null
 * when there is none. It is the release that was live before the switch.
 * When the live release itself is activated again (a redeploy of the live
 * commit, which is what reset.sh usually does; a switch to the release that is
 * already live; a deploy stopped after its switch and run again) the release
 * live before the run is that same one: there is no way back. It stays live,
 * nothing is switched, and a failed check fails the run. An older release is
 * never made live in its place: a one-off failure of the check would otherwise
 * move the preview backwards.
 */
export function rollbackTarget(before: Before): string | null {
  const { live } = before;
  if (live === null || live === before.release) return null;
  return before.releases.includes(live) ? live : null;
}

/** The steps of the check of a live release, in the order they are taken. */
export type Step = "activation" | "host" | "version" | "smoke";

/** The check of a release after it was made live: passed, or the first step that failed and what it said. */
export type Check =
  | { readonly ok: true; readonly failed: null; readonly problem: null }
  | { readonly ok: false; readonly failed: Step; readonly problem: string };

/**
 * Where the preview ended:
 *   live                   the release is live and passed its check
 *   rolled-back            it failed; the release that was live before is live again and passed
 *   rolled-back-unhealthy  it failed; the release that was live before is live again and failed too
 *   no-way-back            it failed and is still live: there was no earlier release, it was the live one already
 *                          before the run (a redeploy: replaced is deployed, nothing was switched), or going back
 *                          did not switch
 *   unchanged              it was never live: the activation stopped before the switch
 */
export type State = "live" | "rolled-back" | "rolled-back-unhealthy" | "no-way-back" | "unchanged";

/** What a switch did, as it is left on the machine for whoever reports it (a deploy job's run summary). */
export interface Result {
  /** When the switch ended: ISO 8601, UTC. */
  readonly at: string;
  readonly state: State;
  /** The release that was to be made live. */
  readonly deployed: ReleaseCommit;
  /** The release that was live before; null when nothing was. */
  readonly replaced: ReleaseCommit | null;
  /** The release that is live now. */
  readonly live: ReleaseCommit | null;
  /** The check of the deployed release. */
  readonly check: Check;
  /** The preview was switched back to an earlier release. */
  readonly rolledBack: boolean;
  /** The way back, when one was tried: the release, and its check. */
  readonly rollback: { readonly to: ReleaseCommit; readonly check: Check } | null;
  /** The run was told not to go back (--no-rollback, reset.sh): a release that fails stays live. */
  readonly noRollback: boolean;
}

/** The machine a switch is made on: install.sh's activate, and the site as it answers. */
export interface Machine {
  /** The names of the releases on the machine. */
  releases(): readonly string[];
  /** The release that is live; null when none is. */
  live(): string | null;
  /** What is expected of a release when it is live. */
  expected(name: string): ReleaseCommit;
  /** install.sh activate: whether it ran to its end. Whether it switched is read from live(). */
  activate(name: string): Promise<boolean>;
  /** The check of the site, which should be answering from this release. */
  check(release: ReleaseCommit): Promise<Check>;
}

const NOT_SWITCHED: Check = { ok: false, failed: "activation", problem: "install.sh activate stopped before the switch" };
const NOT_FINISHED: Check = {
  ok: false,
  failed: "activation",
  problem: "install.sh activate stopped after the switch: the release's nginx and systemd files, or the restart of its services",
};

/**
 * Makes `name` live, checks it, and goes back to the release that was live
 * when the check fails; that one is checked the same way. The way back is
 * chosen before the switch. Told `rollback: false`, there is none.
 */
export async function switchTo(
  name: string,
  machine: Machine,
  now: () => Date,
  { rollback: mayGoBack }: { readonly rollback: boolean } = { rollback: true },
): Promise<Result> {
  const before = machine.live();
  const target = mayGoBack ? rollbackTarget({ release: name, live: before, releases: machine.releases() }) : null;
  const deployed = machine.expected(name);
  const replaced = before === null ? null : machine.expected(before);
  const end = (state: State, check: Check, rollback: Result["rollback"]): Result => {
    const live = machine.live();
    return {
      at: now().toISOString(),
      state,
      deployed,
      replaced,
      live: live === null ? null : machine.expected(live),
      check,
      rolledBack: state === "rolled-back" || state === "rolled-back-unhealthy",
      rollback,
      noRollback: !mayGoBack,
    };
  };

  const finished = await machine.activate(name);
  if (machine.live() !== name) return end("unchanged", NOT_SWITCHED, null);
  const check = finished ? await machine.check(deployed) : NOT_FINISHED;
  if (check.ok) return end("live", check, null);
  if (target === null) return end("no-way-back", check, null);

  const to = machine.expected(target);
  const back = await machine.activate(target);
  if (machine.live() !== target) return end("no-way-back", check, { to, check: NOT_SWITCHED });
  const again = back ? await machine.check(to) : NOT_FINISHED;
  return end(again.ok ? "rolled-back" : "rolled-back-unhealthy", check, { to, check: again });
}

const why = (check: Check): string => (check.ok ? "passed" : `${check.failed}: ${check.problem}`);

/** One line that says which state the preview ended in. */
export function said(result: Result): string {
  const { deployed, live, check, rollback } = result;
  const replaced = result.replaced;
  const failed = `${deployed.name} failed (${why(check)})`;
  switch (result.state) {
    case "live":
      return replaced?.name === deployed.name
        ? `live already before this run, and passed its check again: ${deployed.name}; nothing was switched`
        : `new release live: ${deployed.name}`;
    case "rolled-back":
      return `rolled back and healthy: ${live?.name} is live again; ${failed}`;
    case "rolled-back-unhealthy":
      return `rolled back and still unhealthy: ${live?.name} is live again and failed too (${rollback ? why(rollback.check) : ""}); ${failed}`;
    case "no-way-back":
      if (rollback !== null) {
        return `unhealthy, and the way back to ${rollback.to.name} was not taken (${why(rollback.check)}): ${deployed.name} is live and failed (${why(check)})`;
      }
      if (replaced?.name === deployed.name) {
        return `unhealthy, and live already before this run, so nothing was switched: ${deployed.name} is still live and failed (${why(check)})`;
      }
      if (result.noRollback && replaced !== null) {
        return `unhealthy, and not rolled back, as this run was told (--no-rollback): ${deployed.name} is live and failed (${why(check)}); ${replaced.name} was live before`;
      }
      return `unhealthy, with no earlier release to go back to: ${deployed.name} is live and failed (${why(check)})`;
    case "unchanged":
      return `unchanged: ${deployed.name} was not made live (${why(check)}); ${live === null ? "nothing is live" : `${live.name} is still live`}`;
  }
}

// ---- the machine itself -----------------------------------------------------

/** Runs a command with its output passed through; its exit status, and what it wrote. */
function run(command: string, args: readonly string[]): Promise<{ status: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stdout.write(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      process.stderr.write(chunk);
    });
    child.on("error", (err) => resolve({ status: 127, output: err.message }));
    child.on("close", (status) => resolve({ status: status ?? 1, output }));
  });
}

/** Where a site is asked, and with what. */
export interface Asked {
  /** The preview as it answers from outside. */
  readonly site: string;
  /** The did:zu directory the preview's city is in. */
  readonly directory: string;
  /** The release smoke client: scripts/release-smoke.ts of a tree that has its dependencies. */
  readonly smoke: string;
  /** How long the host may take to answer after its restart, in milliseconds. */
  readonly wait: number;
}

const failed = (step: Step, problem: string): Check => ({ ok: false, failed: step, problem });

/** The check of the site, which should be answering from `release`. */
export async function checkSite(release: ReleaseCommit, asked: Asked): Promise<Check> {
  // The host was restarted a moment ago: behind nginx it is a 502 until it listens.
  const svc = `${asked.site}/.well-known/zu-svc`;
  const until = Date.now() + asked.wait;
  for (;;) {
    let answer: string;
    try {
      const res = await fetch(svc, { signal: AbortSignal.timeout(10_000) });
      if (res.status === 200) break;
      answer = String(res.status);
    } catch (err) {
      answer = err instanceof Error ? err.message : String(err);
    }
    const left = until - Date.now();
    if (left <= 0) return failed("host", `${svc}: ${answer}, ${Math.round(asked.wait / 1000)} s after the restart`);
    await new Promise((r) => setTimeout(r, Math.min(1000, left)));
  }
  console.log(`ok   the host answers at ${svc}`);

  const url = `${asked.site}/version.json`;
  let problem: string | null;
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    problem = versionProblem(release, res.status, await res.text());
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  if (problem !== null) return failed("version", `${url}: ${problem}`);
  console.log(
    release.commit === null
      ? `ok   no version document, as ${release.name} was built without one`
      : `ok   version.json names ${release.commit}`,
  );

  const args = ["check", asked.site, "--directory", asked.directory, "--headers"];
  if (release.commit !== null) args.push("--commit", release.commit);
  const smoke = await run(process.execPath, [asked.smoke, ...args]);
  if (smoke.status === 0) return { ok: true, failed: null, problem: null };
  const said = smoke.output.split("\n").findLast((line) => line.startsWith("FAIL "));
  return failed("smoke", said?.slice("FAIL ".length) ?? `release-smoke.ts exited ${smoke.status}`);
}

interface Paths {
  /** /srv/pol-releases. */
  readonly releases: string;
  /** /srv/pol. */
  readonly live: string;
  /** The install.sh whose `activate` makes each switch. */
  readonly install: string;
}

/** The preview machine, through install.sh and the site. */
function onMachine(paths: Paths, asked: Asked): Machine {
  const releases = realpathSync(paths.releases);
  const isRelease = (dir: string): boolean =>
    dirname(dir) === releases && !basename(dir).startsWith(".") && existsSync(dir) && statSync(dir).isDirectory();
  const named = (link: string): string | null => {
    let dir: string;
    try {
      dir = realpathSync(link);
    } catch {
      return null;
    }
    return isRelease(dir) ? basename(dir) : null;
  };
  return {
    releases: () => readdirSync(releases).filter((name) => isRelease(join(releases, name))),
    live: () => named(paths.live),
    expected(name) {
      const file = join(releases, name, "site/version.json");
      return expectedOf(name, existsSync(file) ? parse(readFileSync(file, "utf8")) : undefined);
    },
    async activate(name) {
      console.log(`\n== install.sh activate ${name}`);
      return (await run("bash", [paths.install, "activate", name])).status === 0;
    },
    check(release) {
      console.log(`\n== the check of ${asked.site}, which should answer from ${release.name}`);
      return checkSite(release, asked);
    },
  };
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      releases: { type: "string" },
      live: { type: "string" },
      install: { type: "string" },
      site: { type: "string" },
      directory: { type: "string" },
      result: { type: "string" },
      "no-rollback": { type: "boolean", default: false },
    },
  });
  const [command, release] = positionals;
  const { releases, live, install, site, directory, result } = values;
  if (
    command !== "switch" ||
    release === undefined ||
    releases === undefined ||
    live === undefined ||
    install === undefined ||
    site === undefined ||
    directory === undefined ||
    result === undefined
  ) {
    console.error(
      "usage: preview-rollback.ts switch <release> --releases <dir> --live <link> --install <install.sh> --site <url> --directory <url> --result <file> [--no-rollback]",
    );
    process.exit(2);
  }
  // A result left by an earlier switch must not pass for this one's.
  rmSync(result, { force: true });
  const smoke = join(import.meta.dirname, "release-smoke.ts");
  // Asked for nothing, the smoke client says how it is used and exits 2; one that cannot be loaded exits otherwise.
  const starts = await new Promise<number>((resolve) => {
    const child = spawn(process.execPath, [smoke], { stdio: "ignore" });
    child.on("error", () => resolve(127));
    child.on("close", (status) => resolve(status ?? 1));
  });
  if (starts !== 2) {
    console.error(
      `preview-rollback: ${smoke} does not start (node ${process.version}, exit ${starts}), so no release could be checked. Nothing was switched.`,
    );
    process.exit(1);
  }
  const asked: Asked = { site: site.replace(/\/$/, ""), directory: directory.replace(/\/$/, ""), smoke, wait: 60_000 };
  const done = await switchTo(release, onMachine({ releases, live, install }, asked), () => new Date(), {
    rollback: !values["no-rollback"],
  });
  writeFileSync(`${result}.part`, `${JSON.stringify(done, null, 2)}\n`, { mode: 0o644 });
  renameSync(`${result}.part`, result);
  console.log(`\npreview: ${said(done)}`);
  console.log(`result: ${result}`);
  process.exit(done.state === "live" ? 0 : 1);
}

if (import.meta.main) await main();
