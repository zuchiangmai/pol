// What the preview's deploy (deploy/polis.exe.xyz/install.sh) decides about
// the releases on the machine: whether the disk has room for a deploy, and
// which releases go once a new one is live. The shell asks here and does what
// it is told; it decides neither itself. It imports nothing but Node's own
// modules, since a release on a machine has no development dependencies.
//
//   node scripts/preview-releases.ts room "$(df -Pk <releases>)"
//       prints "<n> MB free, <n> MB needed". Exits 0 when there is room for
//       a deploy (ROOM below), 1 when there is not, 2 when what df printed
//       cannot be read.
//   node scripts/preview-releases.ts live <releases> <name>
//       writes down that this release is made live now, in
//       <releases>/.made-live.json.
//   node scripts/preview-releases.ts outdated <releases> <the live release> <the one before it>
//       prints the names of the releases to remove, one a line, oldest
//       first. The last two are the directories /srv/pol and
//       /srv/pol-previous lead to; either may be empty.
//
// KEEP releases stay. They are counted from the one made live most recently,
// so a release gone back to is as new as the day it was gone back to. A
// release never made live since this was written down (the ones found on the
// machine at the first run, one installed and not activated) counts from the
// time of its directory, which is when it was installed. The live release and
// the one live before it stay whatever their time.
//
// <releases> is /srv/pol-releases. A release is a directory there whose name
// has no leading dot, as install.sh has it: what is still being installed
// (.incoming) or being removed (.removed) is not counted.

import { readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** How many releases stay on the machine. */
export const KEEP = 5;

/** A release, and when it was last made live; when it was installed, for one never made live. */
export interface ReleaseLiveAt {
  readonly name: string;
  /** Milliseconds since 1970. */
  readonly at: number;
}

/**
 * The releases to remove, oldest first. `keep` stay: the live one and the one
 * live before it whatever their age, then the ones live most recently. Throws
 * when the live release is not among them: which one must stay is then not
 * known.
 */
export function outdated(releases: readonly ReleaseLiveAt[], live: string, previous: string | null, keep = KEEP): string[] {
  if (!releases.some((release) => release.name === live)) {
    throw new Error("the live release is not one of the releases; nothing is removed");
  }
  // Of two with the same time, the later name counts as the newer.
  const newestFirst = [...releases].sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1));
  const kept = new Set(newestFirst.filter((release) => release.name === live || release.name === previous).map((release) => release.name));
  for (const release of newestFirst) {
    if (kept.size >= keep) break;
    kept.add(release.name);
  }
  return newestFirst
    .filter((release) => !kept.has(release.name))
    .map((release) => release.name)
    .reverse();
}

const MB = 1024 * 1024;

/**
 * The bytes that must be free on the releases' disk before a release is
 * installed or made live. Installing one takes under half of it (its
 * dependencies, 136 MB, and what npm keeps of them); the rest is for the host
 * and the daily backup, which write to the same disk.
 */
export const ROOM = 1024 * MB;

/** Whether a deploy may go ahead on a disk with `free` bytes, and the words for it either way. */
export function room(free: number, needed = ROOM): { enough: boolean; says: string } {
  return { enough: free >= needed, says: `${Math.floor(free / MB)} MB free, ${Math.floor(needed / MB)} MB needed` };
}

/**
 * The bytes an unprivileged account may still write, from what `df -Pk
 * <directory>` printed: a line of titles, then one line whose columns end
 * "<free, in units of 1024 bytes> <used>% <where it is mounted>".
 */
export function free(df: string): number {
  const fields = df.trim().split("\n")[1]?.trim().split(/\s+/) ?? [];
  const capacity = fields.findIndex((field) => /^\d+%$/.test(field));
  const kilobytes = fields[capacity - 1];
  if (capacity < 1 || kilobytes === undefined || !/^\d+$/.test(kilobytes)) {
    throw new Error(`df -Pk did not say how much is free: ${JSON.stringify(df)}`);
  }
  return Number(kilobytes) * 1024;
}

/** The file, beside the releases, that says when each was last made live: {"<name>": "<ISO 8601 time>"}. */
const MADE_LIVE = ".made-live.json";

/** The names of the releases in the directory that holds them: its own directories, but for the ones named with a leading dot. */
function namesIn(releases: string): string[] {
  return readdirSync(releases, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map((entry) => entry.name);
}

/**
 * When each release was last made live, as far as it was written down. A file
 * that is not there, or not what `madeLive` writes, says nothing: the releases
 * then count from when they were installed, and the live one and the one
 * before it stay all the same.
 */
function writtenDown(releases: string): Map<string, number> {
  const times = new Map<string, number>();
  let said: unknown;
  try {
    said = JSON.parse(readFileSync(join(releases, MADE_LIVE), "utf8"));
  } catch {
    return times;
  }
  if (typeof said !== "object" || said === null) return times;
  for (const [name, at] of Object.entries(said)) {
    const time = typeof at === "string" ? Date.parse(at) : Number.NaN;
    if (!Number.isNaN(time)) times.set(name, time);
  }
  return times;
}

/**
 * Writes down that a release is made live at this time, and forgets the
 * releases that are gone. The file is written beside and renamed into place,
 * which an account can do over a file another account wrote.
 */
function madeLive(releases: string, name: string, at: Date): void {
  const before = writtenDown(releases);
  const times: Record<string, string> = {};
  for (const other of namesIn(releases).sort()) {
    const time = other === name ? at.getTime() : before.get(other);
    if (time !== undefined) times[other] = new Date(time).toISOString();
  }
  const beside = join(releases, `${MADE_LIVE}.new`);
  rmSync(beside, { force: true });
  writeFileSync(beside, `${JSON.stringify(times, null, 2)}\n`);
  renameSync(beside, join(releases, MADE_LIVE));
}

/** The releases there are, each with the time it was last made live, or the time of its directory when that was never written down. */
function releasesIn(releases: string): ReleaseLiveAt[] {
  const times = writtenDown(releases);
  return namesIn(releases).map((name) => ({ name, at: times.get(name) ?? statSync(join(releases, name)).mtimeMs }));
}

/** The name of the release a path leads to; null when it leads to none of this directory's. */
function named(releases: string, path: string): string | null {
  return path !== "" && dirname(path) === releases ? basename(path) : null;
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  try {
    if (command === "room" && args.length === 1) {
      const { enough, says } = room(free(args[0] ?? ""));
      console.log(says);
      process.exit(enough ? 0 : 1);
    }
    if (command === "outdated" && args.length === 3) {
      const [releases = "", live = "", previous = ""] = args;
      for (const name of outdated(releasesIn(releases), named(releases, live) ?? "", named(releases, previous))) console.log(name);
      process.exit(0);
    }
    if (command === "live" && args.length === 2) {
      const [releases = "", name = ""] = args;
      if (!namesIn(releases).includes(name)) throw new Error(`${name} is not a release in ${releases}`);
      madeLive(releases, name, new Date());
      process.exit(0);
    }
    console.error(
      "usage: preview-releases.ts room <what `df -Pk <releases>` printed> | live <releases> <name> | outdated <releases> <the live release> <the one before>",
    );
    process.exit(2);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
