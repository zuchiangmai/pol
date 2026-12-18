// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407 (packages/adapters/src/storage/file-handle-path.ts):
// kept Linux `/proc/self/fd` containment; replaced `koffi` native FFI bindings on non-Linux with pure-Node
// FileHandle `stat()` vs `lstat()`/`realpath()` `dev`/`ino` verification so no native dependencies are needed.

import type { FileHandle } from "node:fs/promises";
import { lstat, mkdir, readlink, realpath, rename } from "node:fs/promises";
import path from "node:path";
import { ClientError } from "./client-error.ts";

export class InvalidHomeFileError extends ClientError {
  constructor() {
    super("BAD_REQUEST", "Choose a regular file inside the workspace.");
  }
}

function assertChildName(name: string): void {
  if (!name || name === "." || name === ".." || path.basename(name) !== name || name.includes("\0"))
    throw new InvalidHomeFileError();
}

export async function fileHandlePath(handle: FileHandle, expectedPath?: string): Promise<string> {
  if (process.platform === "linux") {
    return readlink(`/proc/self/fd/${handle.fd}`);
  }
  if (!expectedPath) {
    throw new Error("Cannot resolve the opened home file");
  }
  const [openedStat, candidateStat, resolved] = await Promise.all([
    handle.stat(),
    lstat(expectedPath),
    realpath(expectedPath),
  ]);
  if (
    candidateStat.isSymbolicLink() ||
    openedStat.dev !== candidateStat.dev ||
    openedStat.ino !== candidateStat.ino
  ) {
    throw new InvalidHomeFileError();
  }
  return resolved;
}

export async function mkdirInDirectory(
  parent: FileHandle,
  parentPath: string,
  name: string,
): Promise<void> {
  assertChildName(name);
  if (process.platform === "linux") {
    await mkdir(`/proc/self/fd/${parent.fd}/${name}`);
    return;
  }
  const [parentStat, pathStat] = await Promise.all([parent.stat(), lstat(parentPath)]);
  if (
    pathStat.isSymbolicLink() ||
    !pathStat.isDirectory() ||
    parentStat.dev !== pathStat.dev ||
    parentStat.ino !== pathStat.ino
  ) {
    throw new InvalidHomeFileError();
  }
  await mkdir(path.join(parentPath, name));
}

export async function renameIntoDirectory(
  staged: string,
  parent: FileHandle,
  parentPath: string,
  name: string,
): Promise<void> {
  assertChildName(name);
  if (process.platform === "linux") {
    await rename(staged, `/proc/self/fd/${parent.fd}/${name}`);
    return;
  }
  const [parentStat, pathStat] = await Promise.all([parent.stat(), lstat(parentPath)]);
  if (
    pathStat.isSymbolicLink() ||
    !pathStat.isDirectory() ||
    parentStat.dev !== pathStat.dev ||
    parentStat.ino !== pathStat.ino
  ) {
    throw new InvalidHomeFileError();
  }
  await rename(staged, path.join(parentPath, name));
}
