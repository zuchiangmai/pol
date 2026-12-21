import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { rolldown } from "rolldown";

const bundle = await rolldown({ input: "entry.ts", platform: "browser", experimental: { attachDebugInfo: "none" } });
const { output } = await bundle.generate({ format: "esm", comments: false });
await bundle.close();
assert.equal(output.length, 1);
const [client] = output;
assert.deepEqual(client.imports, []);
assert.deepEqual(client.dynamicImports, []);
const file = "lib/client.js";
if (process.argv.includes("--check")) {
  assert.ok(readFileSync(file, "utf8") === client.code, "Run npm run build -w @deepseek-ai/dsh-client-modules");
} else {
  mkdirSync("lib", { recursive: true });
  writeFileSync(file, client.code);
}
