import { lstatSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { type ExecutionEnv, err, FileError, ok, type WatchTarget } from "@earendil-works/pi-durable/env";

const isWithin = (root: string, path: string): boolean => path === root || path.startsWith(root + sep);

function realTarget(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    if (lstatSync(path, { throwIfNoEntry: false })) return undefined;
    const parent = dirname(path);
    return parent === path ? path : realTarget(parent);
  }
}

/**
 * The full path of `path` in the folder `root`. Throws when it, or a link on the way, leaves the folder: a Bot writes
 * the paths and can make the links.
 */
export function pathInside(root: string, path: string): string {
  const full = resolve(root, path);
  const real = path.includes("\0") ? undefined : realTarget(full);
  if (real === undefined || !isWithin(realpathSync(root), real)) {
    throw new FileError("permission_denied", `Outside this Bot's workspace: ${path}`, path);
  }
  return full;
}

const ONE_PATH = new Set<PropertyKey>([
  "absolutePath",
  "readTextFile",
  "openTextLineReader",
  "readTextLines",
  "readBinaryFile",
  "openBinaryReader",
  "writeFile",
  "appendFile",
  "truncateFile",
  "flushFile",
  "flushDir",
  "fileInfo",
  "listDir",
  "listFiles",
  "openFileSearch",
  "openDirReader",
  "canonicalPath",
  "exists",
  "createDir",
  "remove",
]);

export function confineFiles(inner: ExecutionEnv, opts: { readonly root: string; readonly mountedAt: string }): ExecutionEnv {
  const { root, mountedAt } = opts;
  const inside = (path: string) =>
    pathInside(root, path === mountedAt || path.startsWith(`${mountedAt}/`) ? join(root, path.slice(mountedAt.length)) : path);
  const refuse = (error: unknown) => {
    if (error instanceof FileError) return err<never, FileError>(error);
    throw error;
  };
  const guarded =
    (fn: (...args: unknown[]) => unknown, paths: number) =>
    async (...args: unknown[]) => {
      try {
        return await fn(...args.map((arg, i) => (i < paths ? inside(String(arg)) : arg)));
      } catch (error) {
        return refuse(error);
      }
    };
  const makeTempDir = (prefix: string | undefined): string => {
    const parent = inside(".tmp");
    mkdirSync(parent, { recursive: true });
    return mkdtempSync(join(parent, prefix?.replace(/[^\w-]/g, "_") || "tmp-"));
  };
  const own: Partial<ExecutionEnv> = {
    async createTempDir(prefix) {
      return ok(makeTempDir(prefix));
    },
    async createTempFile(options) {
      const name = `${options?.prefix ?? "tmp-"}file${options?.suffix ?? ""}`.replace(/[^\w.-]/g, "_");
      const path = join(makeTempDir(undefined), name);
      writeFileSync(path, "");
      return ok(path);
    },
    async watch(targets: readonly WatchTarget[], onChange, context: Context) {
      try {
        return await inner.watch(
          targets.map((target) => ({ ...target, path: inside(target.path) })),
          onChange,
          context,
        );
      } catch (error) {
        return refuse(error);
      }
    },
  };
  return new Proxy(inner, {
    get(target, prop) {
      if (Object.hasOwn(own, prop)) return Reflect.get(own, prop);
      const value = Reflect.get(target, prop, target);
      if (typeof value !== "function") return value;
      const fn = value.bind(target);
      if (ONE_PATH.has(prop)) return guarded(fn, 1);
      return prop === "renameFile" ? guarded(fn, 2) : fn;
    },
  });
}
