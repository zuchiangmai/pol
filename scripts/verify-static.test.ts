import { join } from "node:path";
import { expect, test } from "vitest";
import { parseGateArgs, runBuiltinGate } from "./verify-static.ts";

test("parseGateArgs extracts npm script names while preserving bare gate names", () => {
  expect(parseGateArgs(["npm run check:ui", "npm run check:docs", "check:words"])).toEqual(["check:ui", "check:docs", "check:words"]);
});

test("runBuiltinGate executes check:docs and check:entrypoints in-process cleanly", async () => {
  const root = join(import.meta.dirname, "..");
  const docs = await runBuiltinGate(root, "check:docs");
  expect(docs.ok).toBe(true);
  const entry = await runBuiltinGate(root, "check:entrypoints");
  expect(entry.ok).toBe(true);
});
