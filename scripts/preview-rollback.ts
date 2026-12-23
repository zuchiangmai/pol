import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { FULL_SHA, parse, readback, type Version } from "./version.ts";

export interface ReleaseCommit {
  readonly name: string;
  readonly commit: string | null;
}

export function expectedOf(name: string, stamp: Version | undefined): ReleaseCommit {
  if (FULL_SHA.test(name)) return { name, commit: name };
  return { name, commit: stamp?.commit ?? null };
}

export function versionProblem(release: ReleaseCommit, status: number, body: string): string | null {
  if (release.commit !== null) {
    const read = readback(status, body, release.commit);
    return "problem" in read ? read.problem : null;
  }
  const answered = status === 200 ? parse(body) : undefined;
  if (answered === undefined) return null;
  return `built from ${answered.commit}, but ${release.name} was built without a version document: another release is answering`;
}

export interface Before {
  readonly release: string;
  readonly live: string | null;
  readonly releases: readonly string[];
}

export function rollbackTarget(before: Before): string | null {
  const { live } = before;
  if (live === null || live === before.release) return null;
  return before.releases.includes(live) ? live : null;
}

export type Step = "activation" | "host" | "version" | "smoke";

export type Check =
  | { readonly ok: true; readonly failed: null; readonly problem: null }
  | { readonly ok: false; readonly failed: Step; readonly problem: string };

export type State = "live" | "rolled-back" | "rolled-back-unhealthy" | "no-way-back" | "unchanged";

export const FAILED_RELEASES_FILE = ".failed-releases.json";
export const MAX_FAILED_RELEASES = 50;

export interface FailedRelease {
  readonly commit: string;
  readonly at: string;
  readonly state: Exclude<State, "live">;
  readonly failed: Step;
  readonly problem: string;
}

function isFailedState(value: unknown): value is Exclude<State, "live"> {
  return value === "rolled-back" || value === "rolled-back-unhealthy" || value === "no-way-back" || value === "unchanged";
}

function isStep(value: unknown): value is Step {
  return value === "activation" || value === "host" || value === "version" || value === "smoke";
}

function parseFailedReleases(raw: unknown): FailedRelease[] {
  if (!Array.isArray(raw)) return [];
  const entries: FailedRelease[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const commit = "commit" in item ? item.commit : undefined;
    const at = "at" in item ? item.at : undefined;
    const state = "state" in item ? item.state : undefined;
    const step = "failed" in item ? item.failed : undefined;
    const problem = "problem" in item ? item.problem : undefined;
    if (
      typeof commit === "string" &&
      FULL_SHA.test(commit) &&
      typeof at === "string" &&
      isFailedState(state) &&
      isStep(step) &&
      typeof problem === "string"
    ) {
      entries.push({ commit, at, state, failed: step, problem });
    }
  }
  return entries;
}

function writeAtomically(file: string, value: unknown): void {
  writeFileSync(`${file}.part`, `${JSON.stringify(value)}\n`);
  renameSync(`${file}.part`, file);
}

export function readFailedReleaseEntries(releasesDir: string): FailedRelease[] {
  const file = join(releasesDir, FAILED_RELEASES_FILE);
  if (!existsSync(file)) return [];
  try {
    return parseFailedReleases(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return [];
  }
}

export function readFailedReleases(releasesDir: string): ReadonlySet<string> {
  return new Set(readFailedReleaseEntries(releasesDir).map((entry) => entry.commit));
}

export function recordFailedRelease(releasesDir: string, result: Result, max = MAX_FAILED_RELEASES): boolean {
  const commit = result.deployed.commit;
  if (result.state === "live" || commit === null || !FULL_SHA.test(commit)) return false;
  const entry: FailedRelease = {
    commit,
    at: result.at,
    state: result.state,
    failed: result.check.ok ? "smoke" : result.check.failed,
    problem: result.check.ok ? "failed" : result.check.problem,
  };
  const next = [...readFailedReleaseEntries(releasesDir).filter((item) => item.commit !== commit), entry].slice(-Math.max(1, max));
  writeAtomically(join(releasesDir, FAILED_RELEASES_FILE), next);
  return true;
}

export function clearFailedRelease(releasesDir: string, commit: string): boolean {
  if (!FULL_SHA.test(commit)) return false;
  const entries = readFailedReleaseEntries(releasesDir);
  const filtered = entries.filter((entry) => entry.commit !== commit);
  if (filtered.length === entries.length) return false;
  writeAtomically(join(releasesDir, FAILED_RELEASES_FILE), filtered);
  return true;
}

export interface Result {
  readonly at: string;
  readonly state: State;
  readonly deployed: ReleaseCommit;
  readonly replaced: ReleaseCommit | null;
  readonly live: ReleaseCommit | null;
  readonly check: Check;
  readonly rolledBack: boolean;
  readonly rollback: { readonly to: ReleaseCommit; readonly check: Check } | null;
  readonly noRollback: boolean;
}

export interface Machine {
  releases(): readonly string[];
  live(): string | null;
  expected(name: string): ReleaseCommit;
  activate(name: string): Promise<boolean>;
  check(release: ReleaseCommit): Promise<Check>;
}

const NOT_SWITCHED: Check = { ok: false, failed: "activation", problem: "install.sh activate stopped before the switch" };
const NOT_FINISHED: Check = {
  ok: false,
  failed: "activation",
  problem: "install.sh activate stopped after the switch: the release's nginx and systemd files, or the restart of its services",
};

export async function switchTo(
  name: string,
  machine: Machine,
  now: () => Date,
  { rollback: mayGoBack, originalLive }: { readonly rollback: boolean; readonly originalLive?: string | null } = { rollback: true },
): Promise<Result> {
  const before = originalLive === undefined ? machine.live() : originalLive;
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

export interface Asked {
  readonly site: string;
  readonly directory: string;
  readonly smoke: string;
  readonly wait: number;
}

const failed = (step: Step, problem: string): Check => ({ ok: false, failed: step, problem });

export async function waitForHostReady(
  site: string,
  waitMs: number,
  intervalMs = 1000,
): Promise<{ readonly ok: true; readonly url: string } | { readonly ok: false; readonly problem: string }> {
  const ready = `${site}/.well-known/pol-ready`;
  const svc = `${site}/.well-known/zu-svc`;
  const until = Date.now() + waitMs;
  for (;;) {
    let checked = ready;
    let answer: string;
    try {
      const res = await fetch(ready, { signal: AbortSignal.timeout(10_000) });
      await res.body?.cancel().catch(() => {});
      if (res.status === 200) return { ok: true, url: ready };
      if (res.status === 404) {
        checked = svc;
        const fallback = await fetch(svc, { signal: AbortSignal.timeout(10_000) });
        await fallback.body?.cancel().catch(() => {});
        if (fallback.status === 200) return { ok: true, url: svc };
        answer = String(fallback.status);
      } else {
        answer = String(res.status);
      }
    } catch (err) {
      answer = err instanceof Error ? err.message : String(err);
    }
    const left = until - Date.now();
    if (left <= 0) return { ok: false, problem: `${checked}: ${answer}, ${Math.round(waitMs / 1000)} s after the restart` };
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, left)));
  }
}

export async function checkSite(release: ReleaseCommit, asked: Asked, head = false): Promise<Check> {
  const hostReady = await waitForHostReady(asked.site, asked.wait);
  if (!hostReady.ok) return failed("host", hostReady.problem);
  console.log(`ok   the host answers at ${hostReady.url}`);

  const url = `${asked.site}/version.json`;
  let problem: string | null;
  try {
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    problem = versionProblem(release, res.status, await res.text());
    if (problem === null && release.commit !== null && !res.headers.get("cache-control")?.toLowerCase().includes("no-cache")) {
      problem = "expected Cache-Control: no-cache";
    }
  } catch (err) {
    problem = err instanceof Error ? err.message : String(err);
  }
  if (problem !== null) return failed("version", `${url}: ${problem}`);
  console.log(
    release.commit === null
      ? `ok   no version document, as ${release.name} was built without one`
      : `ok   version.json names ${release.commit}`,
  );

  const args = ["check", asked.site, "--directory", asked.directory, "--headers", ...(head ? ["--head"] : [])];
  const smoke = await run(process.execPath, [asked.smoke, ...args]);
  if (smoke.status === 0) return { ok: true, failed: null, problem: null };
  const said = smoke.output.split("\n").findLast((line) => line.startsWith("FAIL "));
  return failed("smoke", said?.slice("FAIL ".length) ?? `release-smoke.ts exited ${smoke.status}`);
}

interface Paths {
  readonly releases: string;
  readonly live: string;
  readonly install: string;
}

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
      return checkSite(release, asked, existsSync(join(releases, release.name, "packages/city-head")));
    },
  };
}

interface Pending {
  readonly release: string;
  readonly before: string | null;
  readonly rollback: boolean;
}

function readPending(file: string): Pending | null {
  if (!existsSync(file)) return null;
  const { release, before, rollback } = JSON.parse(readFileSync(file, "utf8"));
  const name = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{4,40}$/.test(value);
  if (!name(release) || (before !== null && !name(before)) || typeof rollback !== "boolean") {
    throw new Error(`Invalid switch journal: ${file}`);
  }
  return { release, before, rollback };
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
  const smoke = join(import.meta.dirname, "release-smoke.ts");
  const asked: Asked = { site: site.replace(/\/$/, ""), directory: directory.replace(/\/$/, ""), smoke, wait: 60_000 };
  const machine = onMachine({ releases, live, install }, asked);
  const journal = join(releases, ".pending-switch.json");
  const pending = readPending(journal);
  const finish = async (attempt: Pending) => {
    const done = await switchTo(attempt.release, machine, () => new Date(), {
      rollback: attempt.rollback,
      originalLive: attempt.before,
    });
    writeAtomically(result, done);
    if (done.state === "live" && done.deployed.commit !== null) {
      clearFailedRelease(releases, done.deployed.commit);
    } else if (done.state !== "live") {
      recordFailedRelease(releases, done);
    }
    rmSync(journal);
    return done;
  };
  const noRollback = Boolean(values["no-rollback"]);
  if (!noRollback && pending !== null && pending.release !== release && machine.live() === pending.release) {
    const recovered = await finish(pending);
    console.log(`Recovered interrupted switch: ${said(recovered)}`);
  }
  rmSync(result, { force: true });
  const attempt =
    !noRollback && pending?.release === release && machine.live() === release
      ? pending
      : { release, before: machine.live(), rollback: !noRollback };
  writeAtomically(journal, attempt);
  const done = await finish(attempt);
  console.log(`\npreview: ${said(done)}`);
  console.log(`result: ${result}`);
  process.exit(done.state === "live" ? 0 : 1);
}

if (import.meta.main) await main();
