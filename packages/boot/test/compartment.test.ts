import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const child = fileURLToPath(new URL("./fixtures/compartment-child.ts", import.meta.url));

test("host realm stays unfrozen without SES, third-party workers have no ambient powers, and first-party facade guards ctx", () => {
  const out = execFileSync(process.execPath, [child], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const results = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, string | boolean>;
  expect(results.unfrozenRealm).toBe(true);
  expect(results.fetch).toMatch(/^(ReferenceError|TypeError)/);
  expect(results.indexedDB).toMatch(/^(ReferenceError|TypeError)/);
  expect(results.globalThisFetch).toMatch(/^TypeError: globalThis\.fetch is not a function/);
  expect(results.importing).toBe("SandboxError: probe may not import node:fs");
  expect(results.clock).toBe("loaded");
  expect(results.app).toBe("minutes: hi from a compartment | undefined,SandboxError,null,undefined");
});
