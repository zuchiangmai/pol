// How the Apple Health import runs and how it ended, kept with the page's wiring (wire.ts) so that moving to another
// page and back shows the import still running, and does not start it twice.

import type { AppleImportResult } from "./db/handlers.ts";

export type AppleState = { s: "idle" } | { s: "running"; pct: number } | { s: "done"; r: AppleImportResult } | { s: "fail"; code: string };
