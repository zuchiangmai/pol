import { spawnSync } from "node:child_process";
import { expect, test } from "vitest";

const root = new URL("../../..", import.meta.url).pathname;

test("the Traditional Chinese packs hold every sentence of pol's own, as the script makes them", () => {
  const run = spawnSync(process.execPath, ["scripts/hant-words.ts", "--check"], { cwd: root, encoding: "utf8" });
  expect(run.stderr.replace(/^.*ExperimentalWarning.*\n|^.*--trace-warnings.*\n/gm, "")).toBe("");
  expect(run.status).toBe(0);
});
