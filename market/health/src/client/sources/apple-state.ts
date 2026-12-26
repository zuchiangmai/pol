import type { AppleImportResult } from "../lib/health/db/apple-import.ts";

export type AppleState = { s: "idle" } | { s: "running"; pct: number } | { s: "done"; r: AppleImportResult } | { s: "fail"; code: string };
