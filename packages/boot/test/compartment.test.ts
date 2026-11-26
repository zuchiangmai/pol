// An app plugin in an SES compartment: no browser or Node powers, no changing
// shared objects, no clock, imports only from the shared list; its ctx still
// works. The probes run in a child process (see fixtures/compartment-child.ts).

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

const child = fileURLToPath(new URL("./fixtures/compartment-child.ts", import.meta.url));

test("a compartment has no ambient powers, and its plugin still works through ctx", () => {
  const out = execFileSync(process.execPath, [child], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const results = JSON.parse(out.trim().split("\n").at(-1) ?? "{}") as Record<string, string>;
  expect(results.fetch).toMatch(/^TypeError: fetch is not a function/);
  expect(results.indexedDB).toMatch(/^TypeError/);
  expect(results.globalThisFetch).toMatch(/^TypeError: globalThis.fetch is not a function/);
  expect(results.prototype).toMatch(/read only property 'push'/);
  expect(results.importing).toBe("SandboxError: probe may not import node:fs");
  expect(results.clock).toMatch(/%SharedDate%\.now\(\) throws/);
  expect(results.app).toBe("minutes: hi from a compartment | undefined,SandboxError,null,undefined");
});
