// Checks every workshop app as the device will run it: built, evaluated in an
// SES compartment after lockdown() (no fetch, no document, no clock, frozen
// intrinsics), its manifest read, its first page drawn on a test device, and
// the page told that its records changed (it hears that inside its
// compartment, where there is no timer). A failure names the app. Run by
// `npm run verify`.

import "ses";
import { evaluateBundle } from "@pol/boot/sandbox";
import { APP_ART, APP_ICONS, AUDIENCES, manifestOf } from "@pol/device";
import { type AppModule, start } from "../packages/app-kit/src/testing.ts";
import { buildAll } from "./build-market.ts";

// With names, only those apps: `node scripts/check-market.ts bulletin`.
const built = await buildAll(process.argv.slice(2));
lockdown({ errorTaming: "unsafe", consoleTaming: "unsafe" });

let failed = 0;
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
    await device.open();
    const text = await device.text();
    if (text === "") throw new Error("its first page is empty");
    // What waited is delivered: the page's own code hears that its records changed, and reads again.
    device.online(true);
    await device.text();
    const types = (manifest.grants as { keys?: { types?: string[] } }).keys?.types ?? [];
    console.log(`ok  ${app.name} ${app.version}  ${(app.code.length / 1024).toFixed(1)} KB  signs ${types.length} types`);
  } catch (err) {
    failed += 1;
    console.error(`BAD ${app.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
if (failed > 0) process.exit(1);
