// Pure disk and retention decisions, with a small CLI for install.sh.

import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

/** How many releases stay on the machine. */
export const KEEP = 5;

/** A release, and when it was installed. */
export interface ReleaseLiveAt {
  readonly name: string;
  /** Milliseconds since 1970. */
  readonly at: number;
}

/**
 * The releases to remove, oldest first. `keep` stay: the live one and the one
 * live before it whatever their age, then the ones installed most recently. Throws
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

function releasesIn(releases: string): ReleaseLiveAt[] {
  return readdirSync(releases, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
    .map(({ name }) => ({ name, at: statSync(join(releases, name)).mtimeMs }));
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
    console.error(
      "usage: preview-releases.ts room <what `df -Pk <releases>` printed> | outdated <releases> <the live release> <the one before>",
    );
    process.exit(2);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
}
