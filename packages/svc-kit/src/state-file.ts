// A service's state kept as one JSON file in the host's data folder, written
// so that a crash never leaves half a file and a file that cannot be read is
// never taken for an empty one.
//
// Writing: the new state goes to a file beside it, which is flushed to disk
// and then renamed over the old one; the old one is kept as `<file>.bak`
// first (a second name for the same bytes, so nothing is copied). The folder
// is flushed after the rename.
//
// Reading: a file that does not parse, or does not hold what the service
// keeps, is moved aside as `<file>.bad-<time>` and the backup is read
// instead. When the backup cannot be read either, nothing is moved and
// nothing is written: every read and write fails with StateBroken, which
// says which file to look at, until the operator has.

import {
  closeSync,
  copyFileSync,
  existsSync,
  fchmodSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { SvcFailure } from "./provider.ts";

/** A state file that cannot be read, with no good copy left: answered `busy`, and nothing is written over it. */
export class StateBroken extends SvcFailure {
  override name = "StateBroken";
  readonly file: string;
  constructor(file: string, why: string) {
    super("busy", `the host cannot read ${file} (${why}); nothing is written over it until the operator looks`);
    this.file = file;
  }
}

export interface StateFileOptions<T> {
  /** What a file read back holds; undefined when it is not what the service keeps. */
  readonly read: (value: unknown) => T | undefined;
  /** The state when there is no file yet. */
  readonly empty: () => T;
  /** The file's mode; 0600 when left out: only the host reads it. */
  readonly mode?: number;
  /** Told when a file is moved aside, read from its backup, or cannot be read at all. */
  readonly warn?: (message: string) => void;
  readonly now?: () => number;
}

type Attempt<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly missing: boolean; readonly why: string };

/** Writes `text` to `file` as one step: a crash leaves the old file or the new one, never a mix. Keeps the old as `<file>.bak` when `backup`. */
export function writeAtomic(file: string, text: string, options: { mode?: number; backup?: boolean } = {}): void {
  const mode = options.mode ?? 0o600;
  const dir = dirname(file);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  const fd = openSync(tmp, "w", mode);
  try {
    writeSync(fd, text);
    fchmodSync(fd, mode);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (options.backup && existsSync(file)) {
    const bak = `${file}.bak`;
    rmSync(bak, { force: true });
    try {
      linkSync(file, bak);
    } catch {
      copyFileSync(file, bak);
    }
  }
  renameSync(tmp, file);
  try {
    const d = openSync(dir, "r");
    try {
      fsyncSync(d);
    } finally {
      closeSync(d);
    }
  } catch {
    // A folder cannot be opened for flushing everywhere (Windows); the rename has been made all the same.
  }
}

/** One service's state in one JSON file; see the top of this file. */
export class StateFile<T> {
  readonly path: string;
  private readonly options: StateFileOptions<T>;
  private cached: T | undefined;
  private broken: StateBroken | undefined;

  constructor(path: string, options: StateFileOptions<T>) {
    this.path = path;
    this.options = options;
  }

  /** The state as last written; throws StateBroken when neither the file nor its backup can be read. */
  load(): T {
    if (this.broken) throw this.broken;
    if (this.cached !== undefined) return this.cached;
    const main = this.attempt(this.path);
    if (main.ok) {
      this.cached = main.value;
      return main.value;
    }
    const bak = `${this.path}.bak`;
    const backup = this.attempt(bak);
    if (!backup.ok) {
      if (main.missing && backup.missing) {
        this.cached = this.options.empty();
        return this.cached;
      }
      const why = main.missing
        ? `it is missing, and its backup ${backup.why}`
        : `${main.why}; its backup ${backup.missing ? "is missing" : backup.why}`;
      this.broken = new StateBroken(main.missing ? bak : this.path, why);
      this.options.warn?.(this.broken.message);
      throw this.broken;
    }
    if (main.missing) this.options.warn?.(`${this.path} is missing; read its backup ${bak}`);
    else {
      const aside = `${this.path}.bad-${(this.options.now ?? Date.now)()}`;
      renameSync(this.path, aside);
      this.options.warn?.(`${this.path} could not be read (${main.why}): moved aside to ${aside}, read its backup ${bak}`);
    }
    this.cached = backup.value;
    return backup.value;
  }

  /**
   * Writes the state; throws StateBroken when the file could not be read, so that nothing is written over it. The
   * state in memory is the new one even when writing fails (a full disk): what was done is not done again.
   */
  save(value: T): void {
    if (this.broken) throw this.broken;
    this.cached = value;
    writeAtomic(this.path, `${JSON.stringify(value)}\n`, {
      backup: true,
      ...(this.options.mode === undefined ? {} : { mode: this.options.mode }),
    });
  }

  private attempt(file: string): Attempt<T> {
    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return { ok: false, missing: true, why: "it is missing" };
      return { ok: false, missing: false, why: err instanceof Error ? err.message : String(err) };
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { ok: false, missing: false, why: `it is not JSON: ${err instanceof Error ? err.message : String(err)}` };
    }
    const value = this.options.read(parsed);
    return value === undefined ? { ok: false, missing: false, why: "it does not hold what the service keeps" } : { ok: true, value };
  }
}
