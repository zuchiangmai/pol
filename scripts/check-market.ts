// Checks every workshop app as the device will run it: built, evaluated in an
// SES compartment after lockdown() (no fetch, no document, no clock, frozen
// intrinsics), its manifest read, and started on a test device. An app
// written after DeepSeek Harness (packages/ui/README.md) hands the page a
// model under its own name: its sources are read, and read again once its
// records changed. Any other app draws its first page, and the page is told
// that its records changed (it hears that inside its compartment, where there
// is no timer). A failure names the app. Run by `npm run verify`.

import "ses";
import { isModel } from "@pol/app-kit";
import { evaluateBundle } from "@pol/boot/sandbox";
import { APP_ART, APP_ICONS, AUDIENCES, manifestOf } from "@pol/device";
import { type AppModule, start } from "../packages/app-kit/src/testing.ts";
import { POL_TYPES, type TypeDecl, typeTable } from "../packages/app-kit/src/types.ts";
import { buildAll } from "./build-market.ts";

// With names, only those apps: `node scripts/check-market.ts bulletin`.
const built = await buildAll(process.argv.slice(2));
lockdown({ errorTaming: "unsafe", consoleTaming: "unsafe" });

let failed = 0;
// The table of types (zumind 0168): pol's own and what each app declares. A type two apps declare, and a type an app
// is granted that nobody declares, fail the check. Run for some apps only, the others' declarations are not at hand.
const whole = process.argv.length <= 2;
const declared: Record<string, readonly TypeDecl[]> = { pol: POL_TYPES };
for (const app of built) {
  try {
    declared[app.name] = manifestOf(app.code).types as unknown as TypeDecl[];
  } catch {
    // said below, where the app is checked
  }
}
let table: ReturnType<typeof typeTable> | undefined;
try {
  table = typeTable(declared);
} catch (err) {
  failed += 1;
  console.error(`BAD types: ${err instanceof Error ? err.message : String(err)}`);
}
for (const app of built) {
  try {
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(app.name)) throw new Error(`"${app.name}" is not a short name`);
    if (app.title === "" || app.summary === "") throw new Error("package.json pol needs a title and a summary");
    if (![...APP_ICONS, ...APP_ART].includes(app.icon as (typeof APP_ICONS)[number])) {
      throw new Error(`"${app.icon}" is not one of the page's icons or pictures`);
    }
    // A kind the device does not know would be dropped there, and the app would be shown to everyone.
    const unknown = app.for.filter((kind) => !(AUDIENCES as readonly string[]).includes(kind));
    if (unknown.length > 0) throw new Error(`"for" names ${unknown.join(", ")}, not one of ${AUDIENCES.join(", ")}`);
    const manifest = manifestOf(app.code);
    const exports = evaluateBundle(app.name, app.code, { print: () => {} }) as AppModule;
    const device = start(exports, { roles: ["coordinator"] });
    const handed = device.allShown().find((s) => s.view === app.name);
    if (handed && isModel(handed.api)) {
      // Its model: every source answers, and answers again once what waited is delivered and its records changed.
      const model = handed.api;
      await device.settle();
      const read = (): number => Object.values(model.sources).filter((source) => source.getSnapshot() !== undefined).length;
      if (read() !== Object.keys(model.sources).length) throw new Error("a source of its model answers nothing");
      device.online(true);
      await device.settle();
      read();
    } else {
      await device.open();
      const text = await device.text();
      if (text === "") throw new Error("its first page is empty");
      // What waited is delivered: the page's own code hears that its records changed, and reads again.
      device.online(true);
      await device.text();
    }
    const types = (manifest.grants as { keys?: { types?: string[] } }).keys?.types ?? [];
    const data = (manifest.grants as { data?: { read?: string[]; write?: string[] } }).data ?? {};
    if (whole && table) {
      const undeclared = [...new Set([...types, ...(data.read ?? []), ...(data.write ?? [])])].filter((type) => !table?.has(type));
      if (undeclared.length > 0) throw new Error(`is granted ${undeclared.join(", ")}, which no app declares (src/types.ts)`);
      // What is kept on the device is declared so, and nothing sealed or public is asked for as device data.
      const wrong = [...new Set([...(data.read ?? []), ...(data.write ?? [])])].filter((type) => table?.get(type)?.reach !== "device");
      if (wrong.length > 0) throw new Error(`keeps ${wrong.join(", ")} on the device, declared otherwise`);
    }
    const kind = handed && isModel(handed.api) ? "hands its model" : "draws its page";
    console.log(`ok  ${app.name} ${app.version}  ${(app.code.length / 1024).toFixed(1)} KB  signs ${types.length} types  ${kind}`);
  } catch (err) {
    failed += 1;
    console.error(`BAD ${app.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
if (failed > 0) process.exit(1);
