import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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

test("the typecheck keeps its state, and still reports an old error and an error that a change causes in another file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-typecheck-"));
  const write = (name: string, text: string): void => writeFileSync(join(dir, name), text);
  const ok = async (): Promise<boolean> => (await runBuiltinGate(dir, "typecheck")).ok;
  try {
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    symlinkSync(join(import.meta.dirname, "../node_modules/typescript/bin/tsc"), join(dir, "node_modules/.bin/tsc"));
    write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, files: ["use.ts"] }));
    write("made.ts", "export const made = 1;\n");
    write("use.ts", 'import { made } from "./made";\nexport const sum: number = made + 1;\n');
    expect(await ok()).toBe(true);
    expect(existsSync(join(dir, "node_modules/.cache/pol-static/tsconfig.tsbuildinfo"))).toBe(true);
    write("made.ts", 'export const made = "1";\n');
    expect(await ok()).toBe(false);
    expect(await ok()).toBe(false);
    write("made.ts", "export const made = 2;\n");
    expect(await ok()).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);
