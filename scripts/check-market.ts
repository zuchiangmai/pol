import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { isModel, type Model } from "@pol/app-kit";
import { evaluateBundle } from "@pol/boot/sandbox";
import { CATEGORIES, COLORS, RESERVED_NAMES } from "@pol/contract/market";
import { APP_ART, APP_ICONS, AUDIENCES, MARKET_SHARED, manifestOf } from "@pol/device";
import { type AppModule, checkCommandSchemas, checkCommandsOffline, start } from "../packages/app-kit/src/testing.ts";
import { POL_TYPES, type TypeDecl, typeTable } from "../packages/app-kit/src/types.ts";
import { type Built, buildAll } from "./build-market.ts";

const TEST_CITY = "did:zu:city";
const TEST_ME = "did:zu:me";
const SUMMARY_MAX_CHARS = 40;
export const CLI_FIRST_EXEMPT_MARKET: ReadonlySet<string> = new Set(["health", "health-desk"]);
export const LEGACY_HUNG_OFFLINE_WRITES: Readonly<Record<string, ReadonlySet<string>>> = {
  clock: new Set(["probe"]),
  post: new Set(["refreshConnections", "refreshReplies"]),
  sola: new Set(["connectWallet", "logout"]),
  zutalk: new Set(["refresh"]),
};

export function requiredCityServicesOf(inject: unknown): string[] {
  const req = Array.isArray(inject)
    ? inject
    : inject !== null && typeof inject === "object"
      ? "required" in inject || "optional" in inject
        ? Array.isArray((inject as { required?: unknown }).required)
          ? (inject as { required: unknown[] }).required
          : []
        : Object.entries(inject as Record<string, unknown>)
            .filter(([, cfg]) => !(typeof cfg === "object" && cfg !== null && (cfg as { required?: unknown }).required === false))
            .map(([name]) => name)
      : [];
  return req.filter((name): name is string => typeof name === "string" && name.startsWith("svc."));
}

export function checkMarketManifest(
  app: Pick<Built, "name" | "title" | "summary" | "category" | "icon" | "color" | "for">,
  inject: unknown,
): string[] {
  const problems: string[] = [];
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(app.name)) problems.push(`"${app.name}" is not a short name`);
  if (RESERVED_NAMES.has(app.name)) problems.push(`"${app.name}" is in RESERVED_NAMES and cannot be a workshop app short name`);
  if (app.title === "" || app.summary === "") problems.push("package.json pol needs a title and a summary");
  if ([...app.summary].length > SUMMARY_MAX_CHARS) {
    problems.push(`summary has ${[...app.summary].length} chars; maximum is ${SUMMARY_MAX_CHARS}`);
  }
  if (!(CATEGORIES as readonly string[]).includes(app.category)) {
    problems.push(`category "${app.category}" is not one of ${CATEGORIES.join(", ")}`);
  }
  if (!(COLORS as readonly string[]).includes(app.color)) {
    problems.push(`color "${app.color}" is not one of ${COLORS.join(", ")}`);
  }
  if (![...APP_ICONS, ...APP_ART].includes(app.icon as (typeof APP_ICONS)[number])) {
    problems.push(`"${app.icon}" is not one of the page's icons or pictures`);
  }
  const unknown = app.for.filter((kind) => !(AUDIENCES as readonly string[]).includes(kind));
  if (unknown.length > 0) problems.push(`"for" names ${unknown.join(", ")}, not one of ${AUDIENCES.join(", ")}`);
  const reqSvc = requiredCityServicesOf(inject);
  if (reqSvc.length > 0) {
    problems.push(`declares required host service(s) [${reqSvc.join(", ")}]; move svc.* to inject.optional so the app boots offline`);
  }
  return problems;
}

const HOME_APP_MARKS: ReadonlySet<string> = new Set(["p-passport", "p-pithos"]);

export function checkBuiltInIcon(appName: string, icon: string, allIcons: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  if (HOME_APP_MARKS.has(icon)) {
    problems.push(`icon "${icon}" is reserved for home built-in apps; pick an unused APP_ART picture`);
    return problems;
  }
  if (!(APP_ART as readonly string[]).includes(icon)) {
    problems.push(`built-in market app icon "${icon}" is not in APP_ART; pick an unused APP_ART picture`);
    return problems;
  }
  const collisions = [...allIcons.entries()]
    .filter(([other, otherIcon]) => other !== appName && otherIcon === icon)
    .map(([other]) => other);
  if (collisions.length > 0) {
    problems.push(`icon "${icon}" collides with built-in market app(s) [${collisions.join(", ")}]; pick an unused APP_ART picture`);
  }
  return problems;
}

function readMarketIcons(root: string): Map<string, string> {
  const marketDir = join(root, "market");
  const out = new Map<string, string>();
  if (!statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const sub of readdirSync(marketDir).sort()) {
    const pkgPath = join(marketDir, sub, "package.json");
    if (!statSync(pkgPath, { throwIfNoEntry: false })?.isFile()) continue;
    const raw = JSON.parse(readFileSync(pkgPath, "utf8")) as { pol?: { name?: string; icon?: string } };
    if (raw.pol && typeof raw.pol.icon === "string") {
      out.set(raw.pol.name ?? sub, raw.pol.icon);
    }
  }
  return out;
}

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

export async function checkAllMarket(only: readonly string[] = []): Promise<number> {
  const built = await buildAll(only);
  let failed = 0;
  const whole = only.length === 0;
  const declared: Record<string, readonly TypeDecl[]> = { pol: POL_TYPES };
  for (const app of built) {
    try {
      declared[app.name] = manifestOf(app.code).types as TypeDecl[];
    } catch {}
  }
  let table: ReturnType<typeof typeTable> | undefined;
  try {
    table = typeTable(declared);
  } catch (err) {
    failed += 1;
    console.error(`BAD types: ${err instanceof Error ? err.message : String(err)}`);
  }

  const allIcons = readMarketIcons(join(import.meta.dirname, ".."));

  for (const app of built) {
    try {
      const manifest = manifestOf(app.code);
      const exports = evaluateBundle(app.name, app.code, { shared: MARKET_SHARED, print: () => {} }) as AppModule & { inject?: unknown };
      const manifestProblems = [...checkMarketManifest(app, exports.inject), ...checkBuiltInIcon(app.name, app.icon, allIcons)];
      if (manifestProblems.length > 0) throw new Error(manifestProblems.join("; "));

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
        if (model.commands !== undefined) {
          const schemaProblems = checkCommandSchemas(app.name, model.commands);
          if (schemaProblems.length > 0) throw new Error(schemaProblems.join("\n"));
          const allowHungWrites = LEGACY_HUNG_OFFLINE_WRITES[app.name];
          const offlineProblems = await checkCommandsOffline(app.name, model.commands, undefined, {
            probeWrites: true,
            ...(allowHungWrites ? { allowHungWrites } : {}),
          });
          if (offlineProblems.length > 0) throw new Error(offlineProblems.join("\n"));
        } else if (!CLI_FIRST_EXEMPT_MARKET.has(app.name)) {
          throw new Error(
            `[command-schema-valid] market/${app.name}: model.${app.name} must expose commands (only health apps are exempt)\n  Fix: declare commands in market/${app.name}/src/commands.ts with defineCommands(...) and attach them to ctx.provide('model.${app.name}', { sources, commands })`,
          );
        }
        if (
          !CLI_FIRST_EXEMPT_MARKET.has(app.name) &&
          !statSync(join(import.meta.dirname, "..", "market", app.name, "src", "commands.ts"), { throwIfNoEntry: false })?.isFile()
        ) {
          throw new Error(
            `[command-file-required] market/${app.name}/src/commands.ts is missing\n  Fix: move commands into market/${app.name}/src/commands.ts using defineCommands(...) from @pol/app-kit`,
          );
        }
        if (app.name === "archive") {
          const arc = model as Model & {
            readonly commands: {
              readonly newChannel: {
                run(args: { readonly title: string }): Promise<{ readonly ok: boolean; readonly data?: { readonly id: string } }>;
              };
              readonly addItem: {
                run(args: {
                  readonly channel: string;
                  readonly kind: "image";
                  readonly picture: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
                }): Promise<{ readonly ok: boolean }>;
              };
            };
          };
          const created = await arc.commands.newChannel.run({ title: "Gate" });
          if (!created.ok || !created.data?.id) throw new Error("archive failed to create a channel while offline");
          const added = await arc.commands.addItem.run({
            channel: created.data.id,
            kind: "image",
            picture: { bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png", w: 2, h: 2 },
          });
          if (!added.ok || device.records("arc/file").length !== 1) {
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
  return failed;
}

if (import.meta.main) {
  if ((await checkAllMarket(process.argv.slice(2))) > 0) process.exit(1);
}
