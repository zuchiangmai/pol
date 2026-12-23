import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { buildWeb } from "./web-build.ts";

test("a build with its own directory keeps ui-widgets and its computer and edit screens deferred in route chunks", async () => {
  const out = mkdtempSync(join(tmpdir(), "pol-web-polis-chunks-"));
  vi.stubEnv("VITE_DIRECTORY", "https://devplc.zuzalu.ink");
  vi.stubEnv("VITE_CITY", undefined);
  try {
    const { chunks } = await buildWeb(out);
    const holding = (file: string) =>
      chunks.find((one) => one.moduleIds.some((id) => id.endsWith(`/packages/client/ui-widgets/src/client/${file}`)));
    expect(holding("index.ts")).toBeDefined();
    for (const home of ["wide.tsx", "wide-keys.ts", "wide-shelves.ts", "edit.tsx"]) {
      expect(holding(home)?.fileName).toMatch(/^assets\/routes\//);
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(out, { recursive: true, force: true });
  }
}, 180_000);
