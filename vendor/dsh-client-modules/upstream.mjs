import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { startVitest } from "vitest/node";

const [repo] = process.argv.slice(2);
assert.ok(repo, "Pass a local deepseek-harness checkout containing the pinned commit");
const pin = "9e7a0955611d0ce6ad198b8b750cbb90ee1d120b";
const root = "packages/client/modules";
const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
const read = path => git("show", pin + ":" + path);
const same = (file, expected) => assert.ok(readFileSync(file, "utf8") === expected, file + " differs from " + pin);
same("LICENSE", read("LICENSE"));
for (const file of ["document-styles.ts", "style-scope.ts"]) same("src/styles/" + file, read("packages/client/ui-renderer/src/client/styles/" + file));
same("src/client-module.ts", read("packages/util/package-manifest/src/client-module.ts"));
for (const file of git("ls-tree", "-r", "--name-only", pin + ":" + root, "src/client", "src/protocol.ts", "src/chunks.ts").trim().split("\n")) {
  same(file, read(root + "/" + file));
}
const host = read(root + "/src/index.ts").split("\n");
same("src/combo.ts", [...host.slice(229, 232), ...host.slice(267, 286), "", "export { comboReference }", ""].join("\n"));

mkdirSync("dist", { recursive: true });
const suites = ["loader", "chunk-deps", "main-realm"].map(suite => suite + ".client.spec.ts");
for (const file of suites) {
  const test = read(root + "/tests/" + file)
    .replace("@vitest-environment jsdom", "@vitest-environment happy-dom")
    .replace("'@deepseek-ai/cordis'", "'cordis'")
    .replace("apply, createClientModuleSystem", "createClientModuleSystem")
    .replace("'../src/client/index.ts'", "'../lib/client.js'");
  writeFileSync("dist/" + file, file === "loader.client.spec.ts" ? test + "\nimport { apply } from '../src/client/index.ts'\n" : test);
}
const run = await startVitest("test", [], {
  config: false,
  run: true,
  watch: false,
  include: suites.map(file => "dist/" + file),
  exclude: [],
  environmentOptions: { happyDOM: { settings: { handleDisabledFileLoadingAsSuccess: true } } },
});
await run.close();
