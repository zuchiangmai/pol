import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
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

test("the typecheck reports a global that a declaration file no longer has, on every run", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-typecheck-"));
  const write = (name: string, text: string): void => writeFileSync(join(dir, name), text);
  const ok = async (): Promise<boolean> => (await runBuiltinGate(dir, "typecheck")).ok;
  vi.stubEnv("TMPDIR", dir);
  try {
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    symlinkSync(join(import.meta.dirname, "../node_modules/typescript/bin/tsc"), join(dir, "node_modules/.bin/tsc"));
    write("tsconfig.json", JSON.stringify({ compilerOptions: { strict: true, noEmit: true, types: [] }, files: ["env.d.ts", "use.ts"] }));
    write("env.d.ts", "declare const MADE: number;\n");
    write("use.ts", "export const sum: number = MADE + 1;\n");
    expect(await ok()).toBe(true);
    write("env.d.ts", "declare const OTHER: number;\n");
    expect(await ok()).toBe(false);
    expect(await ok()).toBe(false);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

test("two runs on one machine start the typecheck and the lint one after the other", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-static-turn-"));
  const log = join(dir, "log");
  vi.stubEnv("CI", "");
  vi.stubEnv("TMPDIR", dir);
  try {
    mkdirSync(join(dir, "node_modules/.bin"), { recursive: true });
    for (const bin of ["tsc", "biome"]) {
      writeFileSync(join(dir, "node_modules/.bin", bin), `#!/bin/sh\necho start >> "${log}"\nsleep 0.3\necho end >> "${log}"\n`, {
        mode: 0o755,
      });
    }
    const results = await Promise.all(["typecheck", "check", "typecheck", "check"].map((gate) => runBuiltinGate(dir, gate)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["start", "end", "start", "end", "start", "end", "start", "end"]);
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
