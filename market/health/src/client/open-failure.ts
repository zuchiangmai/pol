import type { OpenFailure } from "./face.ts";
import { isLate } from "./lib/limits.ts";

const missing = new WeakSet<Error>();
const IMPORT_FAILED = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export function filesMissing(e: unknown): never {
  const err = e instanceof Error ? e : new Error(String(e));
  missing.add(err);
  throw err;
}

export const failureOf = (e: unknown): OpenFailure =>
  isLate(e) || (e instanceof Error && (missing.has(e) || IMPORT_FAILED.test(e.message))) ? "files" : "page";
