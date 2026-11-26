// Checks every workshop app as the device will run it:
// 1. Built and evaluated inside a real `lockdown()` SES compartment (no fetch,
//    no document, no clock, frozen intrinsics).
// 2. Manifest, audience, icon, and global record-type ownership table (`0168`).
// 3. Dead-host local-first readiness gate: started offline while `city.refresh`,
//    `garden.*`, and all injected `svc.*` services hang forever (`hangHost: true`),
//    every model source must settle and flip its readiness flags (`ready`,
//    `loaded`, `read`, `settled`) purely from local device storage.
// 4. Clean fiber disposal: unloading the app leaves 0 active projection units
//    and 0 registered views/models.
//
// Run by `npm run verify`, or for one app: `node scripts/check-market.ts bulletin`.

import "ses";
import { isModel, type Model } from "@pol/app-kit";
import { evaluateBundle } from "@pol/boot/sandbox";
import { APP_ART, APP_ICONS, AUDIENCES, manifestOf } from "@pol/device";
import { type AppModule, start } from "../packages/app-kit/src/testing.ts";
import { POL_TYPES, type TypeDecl, typeTable } from "../packages/app-kit/src/types.ts";
import { buildAll } from "./build-market.ts";

const built = await buildAll(process.argv.slice(2));
lockdown({ errorTaming: "unsafe", consoleTaming: "unsafe" });

/** Verifies every source of `model` has reached its local-first ready state without waiting on host calls. */
function assertModelReady(model: Model): void {
  const entries = Object.entries(model.sources);
  for (const [key, source] of entries) {
    const snap = source.getSnapshot();
    if (snap === undefined) {
      throw new Error(`model source "${key}" returned undefined`);
    }
    if (snap !== null && typeof snap === "object" && !Array.isArray(snap)) {
      const rec = snap as Record<string, unknown>;
      if (rec.ready === false) {
        throw new Error(`model source "${key}" stayed ready=false while host services hung (must be local-first)`);
      }
      if (rec.loaded === false) {
        throw new Error(`model source "${key}" stayed loaded=false while host services hung (must be local-first)`);
      }
      if (rec.read === false || rec.read === null) {
        throw new Error(`model source "${key}" stayed unready (read=${String(rec.read)}) while host services hung`);
      }
      if (rec.settled === false) {
        throw new Error(`model source "${key}" stayed settled=false while host services hung (must be local-first)`);
      }
    }
  }
}

let failed = 0;
const whole = process.argv.length <= 2;
const declared: Record<string, readonly TypeDecl[]> = { pol: POL_TYPES };
for (const app of built) {
  try {
    declared[app.name] = manifestOf(app.code).types as TypeDecl[];
  } catch {
    // Reported below when the app itself is checked.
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
    const unknown = app.for.filter((kind) => !(AUDIENCES as readonly string[]).includes(kind));
    if (unknown.length > 0) throw new Error(`"for" names ${unknown.join(", ")}, not one of ${AUDIENCES.join(", ")}`);

    const manifest = manifestOf(app.code);
    const exports = evaluateBundle(app.name, app.code, { print: () => {} }) as AppModule;
    const device = start(exports, { roles: ["coordinator"], offline: true, hangHost: true });
    const handed = device.allShown().find((s) => s.view === app.name);

    if (handed && isModel(handed.api)) {
      const model = handed.api;
      await device.settle();
      assertModelReady(model);
      device.online(true);
      await device.settle();
      assertModelReady(model);
    } else {
      await device.open();
      const text = await device.text();
      if (text === "") throw new Error("its first page is empty");
      device.online(true);
      await device.text();
    }

    device.dispose();
    if (device.activeUnits() !== 0) {
      throw new Error(`leaked ${device.activeUnits()} projection unit(s) after fiber dispose`);
    }
    if (device.allShown().length !== 0) {
      throw new Error(`leaked ${device.allShown().length} shown view(s) after fiber dispose`);
    }

    const types = (manifest.grants as { keys?: { types?: string[] } }).keys?.types ?? [];
    const data = (manifest.grants as { data?: { read?: string[]; write?: string[] } }).data ?? {};
    if (whole && table) {
      const undeclared = [...new Set([...types, ...(data.read ?? []), ...(data.write ?? [])])].filter((type) => !table?.has(type));
      if (undeclared.length > 0) throw new Error(`is granted ${undeclared.join(", ")}, which no app declares (src/types.ts)`);
      const wrong = [...new Set([...(data.read ?? []), ...(data.write ?? [])])].filter((type) => table?.get(type)?.reach !== "device");
      if (wrong.length > 0) throw new Error(`keeps ${wrong.join(", ")} on the device, declared otherwise`);
    }
    console.log(`ok  ${app.name.padEnd(12)} ${app.version}`);
  } catch (err) {
    failed += 1;
    console.error(`BAD ${app.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
if (failed > 0) process.exit(1);
