// Checks every workshop app as the device will run it:
// 1. Built and evaluated inside a real `lockdown()` SES compartment (no fetch,
//    no document, no timers, no clock, frozen intrinsics).
// 2. Manifest, audience, icon, and global record-type ownership table (`0168`).
// 3. Dead-host local-first readiness gate (`hangHost: true`): while `city.refresh`,
//    `ProjectionSource.settled()` (`initialSync`), `garden.*`, and all injected
//    `svc.*` services hang forever (`status.syncing: true`), every model source
//    must finish folding local records, populate its local city/identity fields
//    (never stuck on `EMPTY` behind `await city.refresh()` or `await settled()`),
//    and clear its readiness flags (`ready`, `loaded`, `read`, `settled`, `status`).
// 4. Cold-start visitor gate (`me: ""`, `cityLoaded: false`, `hangHost: true`)
//    and clean fiber disposal (`0` active projection units, `0` shown views).
//
// Run by `npm run verify`, or for one app: `node scripts/check-market.ts garden`.

import "ses";
import { isModel, type Model } from "@pol/app-kit";
import { evaluateBundle } from "@pol/boot/sandbox";
import { APP_ART, APP_ICONS, AUDIENCES, MARKET_SHARED, manifestOf } from "@pol/device";
import { type AppModule, start } from "../packages/app-kit/src/testing.ts";
import { POL_TYPES, type TypeDecl, typeTable } from "../packages/app-kit/src/types.ts";
import { buildAll } from "./build-market.ts";

const built = await buildAll(process.argv.slice(2));
lockdown({ errorTaming: "unsafe", consoleTaming: "unsafe" });

const TEST_CITY = "did:zu:city";
const TEST_ME = "did:zu:me";

/** Verifies every source of `model` has reached its local-first ready state while host services hang. */
function assertModelReady(appName: string, model: Model, options: { readonly allowEmptyMe?: boolean } = {}): void {
  const entries = Object.entries(model.sources);
  for (const [key, source] of entries) {
    const snap = source.getSnapshot();
    if (snap === undefined) {
      throw new Error(`model source "${key}" returned undefined`);
    }
    if (snap !== null && typeof snap === "object" && !Array.isArray(snap)) {
      const rec = snap as Record<string, unknown>;
      if (rec.ready === false) {
        throw new Error(`model source "${key}" stayed ready=false while host hung`);
      }
      if (rec.loaded === false) {
        throw new Error(`model source "${key}" stayed loaded=false while host hung`);
      }
      if (rec.read === false || (rec.read === null && rec.may !== false)) {
        throw new Error(`model source "${key}" stayed unready (read=${String(rec.read)}) while host hung`);
      }
      if (rec.settled === false) {
        throw new Error(`model source "${key}" stayed settled=false while host hung`);
      }
      if (rec.loading === true || rec.status === "loading" || rec.state === "loading") {
        throw new Error(`model source "${key}" stayed in loading state while host hung`);
      }
      // Catch sources stuck on initial `EMPTY` (`me: ""` or `city: null` / `""`) because an async loop awaited `city.refresh()` or `settled()`.
      if (!options.allowEmptyMe && typeof rec.me === "string" && rec.me === "" && appName !== "health-desk") {
        throw new Error(`model source "${key}" left me="" instead of reading local identity (${TEST_ME}) while host hung`);
      }
      if (
        rec.city === "" ||
        (rec.city === null && Object.hasOwn(rec, "notices")) ||
        (rec.city === null && Object.hasOwn(rec, "reviewer"))
      ) {
        throw new Error(`model source "${key}" left city empty instead of reading local city (${TEST_CITY}) while host hung`);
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
    const exports = evaluateBundle(app.name, app.code, { shared: MARKET_SHARED, print: () => {} }) as AppModule;

    // 1. Seeded coordinator on a dead/502 host (both offline and navigator.onLine=true while host hangs).
    const device = start(exports, { me: TEST_ME, city: TEST_CITY, roles: ["coordinator"], offline: true, hangHost: true });
    device.seed(TEST_CITY, {
      type: "city/role",
      key: "boot-coord",
      to: TEST_CITY,
      body: { who: TEST_ME, kind: "coordinator", ok: true },
    });
    device.seed(TEST_CITY, {
      type: "city/role",
      key: "boot-res",
      to: TEST_CITY,
      body: { who: TEST_ME, kind: "resident", ok: true },
    });
    const handed = device.allShown().find((s) => s.view === app.name);

    if (handed && isModel(handed.api)) {
      const model = handed.api;
      await device.settle();
      assertModelReady(app.name, model);
      if (app.name === "archive") {
        // Cross-compartment Cid regression gate: `device.ctx.files.put` returns a kernel `Cid` inside `BlobRef`,
        // while `archive` validates the record body with its own SES-bundled `isValueMap` (`RecordType.put`).
        const arc = model as Model & {
          newChannel(title: string): Promise<string>;
          addItem(
            chanId: string,
            item: {
              readonly kind: "image";
              readonly picture: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
            },
          ): Promise<string>;
        };
        const chanId = await arc.newChannel("Gate");
        await arc.addItem(chanId, {
          kind: "image",
          picture: { bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png", w: 2, h: 2 },
        });
        if (device.records("arc/file").length !== 1) {
          throw new Error("archive failed to write an image arc/file across compartment boundary while offline");
        }
      }
      device.online(true);
      await device.settle();
      assertModelReady(app.name, model);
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

    // 2. Cold-start visitor with `cityLoaded: false` and dead host: must reach local ready state and not leak on unload.
    const cold = start(exports, { me: "", resident: false, residents: [], cityLoaded: false, offline: true, hangHost: true });
    await cold.settle();
    const coldHanded = cold.allShown().find((s) => s.view === app.name);
    if (coldHanded && isModel(coldHanded.api)) {
      assertModelReady(app.name, coldHanded.api, { allowEmptyMe: true });
    }
    cold.dispose();
    if (cold.activeUnits() !== 0 || cold.allShown().length !== 0) {
      throw new Error("leaked projection units or views on cold-start visitor dispose");
    }

    const types = (manifest.grants as { keys?: { types?: string[] } }).keys?.types ?? [];
    const data = (manifest.grants as { data?: { read?: string[]; write?: string[] } }).data ?? {};
    if (whole && table) {
      const undeclared = [...new Set([...types, ...(data.read ?? []), ...(data.write ?? [])])].filter((type) => !table?.has(type));
      if (undeclared.length > 0) throw new Error(`is granted ${undeclared.join(", ")}, which no app declares (src/types.ts)`);
      const wrong = [...new Set([...(data.read ?? []), ...(data.write ?? [])])].filter((type) => {
        const reach = table?.get(type)?.reach;
        return reach !== "device" && reach !== "self";
      });
      if (wrong.length > 0) throw new Error(`keeps ${wrong.join(", ")} on the device or sealed to the person, declared otherwise`);
    }
    console.log(`ok  ${app.name.padEnd(12)} ${app.version}`);
  } catch (err) {
    failed += 1;
    console.error(`BAD ${app.name}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
if (failed > 0) process.exit(1);
