import { resolve } from "node:path";
import { buildSinglePlugin } from "../apps/web/plugin-build.ts";

function parseArgs(argv: readonly string[]): { readonly name: string; readonly outDir: string; readonly compress: boolean } {
  let name = "";
  let outDir = resolve(import.meta.dirname, "..", "apps", "web", "dist-plugin");
  let compress = true;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? "";
    if (arg === "--out") {
      const value = argv[i + 1];
      if (!value) throw new Error("Missing value for --out");
      outDir = resolve(value);
      i += 1;
    } else if (arg === "--no-compress") {
      compress = false;
    } else if (arg.startsWith("-")) {
      throw new Error(`Unknown flag ${arg}`);
    } else if (!name) {
      name = arg;
    } else {
      throw new Error(`Unexpected argument ${arg}`);
    }
  }
  if (!name) throw new Error("Usage: node scripts/build-plugin.ts <name> [--out <dir>] [--no-compress]");
  return { name, outDir, compress };
}

if (import.meta.main) {
  const { name, outDir, compress } = parseArgs(process.argv.slice(2));
  const started = Date.now();
  const descriptor = await buildSinglePlugin(name, outDir, { compress });
  const elapsed = ((Date.now() - started) / 1000).toFixed(2);
  console.log(
    `${descriptor.name} rev=${descriptor.rev} abi=${descriptor.abi} files=${Object.keys(descriptor.files).length} (${elapsed}s) -> ${outDir}/plugins/entries/${descriptor.name}.json`,
  );
}
