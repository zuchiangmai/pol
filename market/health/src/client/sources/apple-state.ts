import type { AppleImportResult } from "../db/handlers.ts";

export type AppleState = { s: "idle" } | { s: "running"; pct: number } | { s: "done"; r: AppleImportResult } | { s: "fail"; code: string };
