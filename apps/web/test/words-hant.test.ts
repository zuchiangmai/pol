// pol's own sentences in Traditional Chinese: made from the source text by
// scripts/hant-words.ts, as V0.2 made its own. A sentence added or changed
// without running the script would be read in Simplified Chinese by a person
// who chose Traditional, in the middle of a page that is otherwise theirs.

import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const root = new URL("../../..", import.meta.url).pathname;

test("the Traditional Chinese packs hold every sentence of pol's own, as the script makes them", () => {
  const run = spawnSync(process.execPath, ["scripts/hant-words.ts", "--check"], { cwd: root, encoding: "utf8" });
  expect(run.stderr.replace(/^.*ExperimentalWarning.*\n|^.*--trace-warnings.*\n/gm, "")).toBe("");
  expect(run.status).toBe(0);
});
