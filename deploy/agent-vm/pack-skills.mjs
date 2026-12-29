import { cpSync, mkdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { rolldown } from "rolldown";

const output = process.argv[2];
if (!output) throw Error("Usage: node pack-skills.mjs <new directory>");
const root = resolve(import.meta.dirname, "../..");
const source = join(root, ".agents/skills/garden-creator-site");
const kit = resolve(output, "garden-creator-site");
mkdirSync(output);
const portable = join(root, "packages/srv-demos/skills");
cpSync(portable, output, {
  recursive: true,
  filter: (path) => path !== join(portable, "garden-creator-site") && !["__pycache__", ".DS_Store"].includes(basename(path)),
});
cpSync(join(import.meta.dirname, "skills/garden-creator-site"), kit, { recursive: true });
for (const file of ["scripts/site.mjs", "scripts/check.mjs", "assets/preview.html", "assets/language.html"])
  cpSync(join(source, file), join(kit, file));
const bundle = await rolldown({
  cwd: root,
  input: {
    baker: "market/garden/src/static-baker.ts",
    live: "market/garden/src/live-template.ts",
    preview: "market/garden/src/site-assets.ts",
  },
  platform: "node",
  treeshake: { moduleSideEffects: false },
});
await bundle.write({
  dir: join(kit, "scripts"),
  entryFileNames: "[name].mjs",
  chunkFileNames: "[name]-[hash].mjs",
  format: "esm",
  minify: true,
});
await bundle.close();
