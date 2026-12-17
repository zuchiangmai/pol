import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  check,
  checkCliCatalogSync,
  checkCommandMetadataDebtShrink,
  countAsUnknown,
  type ExplicitExempt,
  exportedUnitNames,
  exportedValueNames,
  extractCliCatalogEntries,
  extractDefinedCommandNames,
  findBareDateNow,
  findCommandDocViolations,
  findCommandMetadataViolations,
  findMarketAmbientAccess,
  findModelCommandShadows,
  findRequiredSvcInject,
  findVolatileStartupCache,
  hasDomainWatch,
  hasProjectionSettledCall,
  isUnitCheckedInTests,
  LEGACY_COMMAND_METADATA_DEBT,
  mixesPluginExportShape,
  registeredUnitCalleeNames,
  writesGlobalThis,
} from "./check-explicit.ts";

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

function fixture(files: Record<string, string>, exempt: ExplicitExempt[] = []): string {
  dir = mkdtempSync(join(tmpdir(), "pol-explicit-"));
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "scripts/check-explicit-exempt.json"), JSON.stringify(exempt, null, 2));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

describe("explicitness matchers", () => {
  test("repository check-explicit-exempt.json has reached zero legacy exemptions", () => {
    const raw = JSON.parse(readFileSync(join(import.meta.dirname, "check-explicit-exempt.json"), "utf8")) as unknown[];
    expect(raw).toEqual([]);
  });

  test("counts as unknown outside line comments", () => {
    expect(countAsUnknown("const x = a as unknown as B;\n// as unknown comment\nconst y = c as unknown;")).toBe(2);
  });

  test("detects domain store.watch and store/* listeners", () => {
    expect(hasDomainWatch("ctx.store.watch({}, reload);")).toBe(true);
    expect(hasDomainWatch("store?.watch({ type: 'a/b' }, fn);")).toBe(true);
    expect(hasDomainWatch('ctx.on("store/batch", fn);')).toBe(true);
    expect(hasDomainWatch("ctx.projections.register(unit);")).toBe(false);
  });

  test("detects mixed default and named apply exports", () => {
    expect(mixesPluginExportShape("export default class S {}\nexport function apply() {}")).toBe(true);
    expect(mixesPluginExportShape("export const name = 'a';\nexport function apply() {}")).toBe(false);
    expect(mixesPluginExportShape("export default class S {}")).toBe(false);
  });

  test("detects globalThis writes but ignores reads", () => {
    expect(writesGlobalThis("globalThis.foo = 1;")).toBe(true);
    expect(writesGlobalThis("globalThis['bar'] = {};")).toBe(true);
    expect(writesGlobalThis("const d = globalThis.document; if (globalThis.x === 1) {}")).toBe(false);
  });

  test("extractsruntime value export names while ignoring export type", () => {
    const code = `
      export type { Foo } from "./model.ts";
      export { type Bar, types } from "./types.ts";
      export const { name, inject, grants, apply } = makeEntry();
      export function leakHelper() {}
    `;
    expect(exportedValueNames(code).sort()).toEqual(["apply", "grants", "inject", "leakHelper", "name", "types"]);
  });

  test("detects projection .settled() calls while allowing city/services/cities.settled()", () => {
    expect(hasProjectionSettledCall("await slice.settled();")).toBe(true);
    expect(hasProjectionSettledCall("await ctx.city.settled(); await ctx.services.settled();")).toBe(false);
    expect(hasProjectionSettledCall("// await slice.settled();")).toBe(false);
  });

  test("extracts exported Unit names and registeredUnitCalleeNames", () => {
    const code = `
      export function demoUnit(city: string): Unit<Map<string, number>, number[]> { return null!; }
      export const fixedUnit: Unit<number, number> = null!;
      ctx.projections.register(unannotatedUnit(city));
      ctx.projections.register(boardConstUnit);
    `;
    expect(exportedUnitNames(code)).toEqual(["demoUnit", "fixedUnit"]);
    expect(registeredUnitCalleeNames(code)).toEqual(["unannotatedUnit", "boardConstUnit"]);
  });

  test("verifies direct or bound checkUnit invocation per unit", () => {
    expect(isUnitCheckedInTests("checkUnit(demoUnit(), []);", "demoUnit")).toBe(true);
    expect(isUnitCheckedInTests("const u = demoUnit('c'); checkUnit(u, []);", "demoUnit")).toBe(true);
    expect(isUnitCheckedInTests("const x = demoUnit(); checkUnit(otherUnit(), []);", "demoUnit")).toBe(false);
  });

  test("detects ambient browser/clock/random globals while ignoring types, properties, and local bindings", () => {
    const violations = findMarketAmbientAccess(`
      export async function bad() {
        await fetch("https://evil.example");
        indexedDB.open("pol");
        const title = document.title;
        await navigator.storage.getDirectory();
        localStorage.getItem("k");
        sessionStorage.setItem("k", "v");
        crypto.randomUUID();
        setTimeout(() => {}, 10);
        setInterval(() => {}, 10);
        const now = Date.now();
        const r = Math.random();
        const f = globalThis["fetch"];
        const { indexedDB: idb, localStorage: ls } = window;
        const { storage } = globalThis.navigator;
        return [title, now, r, f, idb, ls, storage];
      }
    `);
    expect(violations.map((v) => v.target)).toEqual([
      "fetch",
      "indexedDB",
      "document",
      "navigator.storage",
      "localStorage",
      "sessionStorage",
      "crypto",
      "setTimeout",
      "setInterval",
      "Date.now",
      "Math.random",
      "fetch",
      "indexedDB",
      "localStorage",
      "navigator.storage",
    ]);

    const clean = findMarketAmbientAccess(`
      export type FetchFn = typeof fetch;
      export function ok(fetch: () => void, api: { fetch(): void; document: string; now(): number }) {
        const meta = { document: "allowed", indexedDB: false, localStorage: false };
        fetch();
        api.fetch();
        return [meta, api.document, api.now(), "fetch indexedDB document localStorage Date.now Math.random"];
      }
    `);
    expect(clean).toEqual([]);
  });
});

describe("check ratchet and plugin gates", () => {
  test("rejects unlisted domain-watch, mixed export shape, and growing as-unknown", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export default class Bad {}
          export function apply(ctx: any) {
            ctx.store.watch({}, () => {});
            return ctx as unknown as number;
          }
        `,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.includes("plugin-export-shape"))).toBe(true);
    expect(problems.some((p) => p.includes("entry-exports"))).toBe(true);
    expect(problems.some((p) => p.includes("domain-watch"))).toBe(true);
    expect(problems.some((p) => p.includes("as-unknown"))).toBe(true);
  });

  test("enforces entry-exports whitelist on market/src/index.ts and src/client/index.ts", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export const name = "demo";
          export const Records = {};
          export function apply() {}
        `,
        "market/demo/src/client/index.ts": `
          export const inject = ["slots"];
          export function internalHelper() {}
          export function apply() {}
        `,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.includes("market/demo/src/index.ts: entry-exports") && p.includes("Records"))).toBe(true);
    expect(problems.some((p) => p.includes("market/demo/src/client/index.ts: entry-exports") && p.includes("internalHelper"))).toBe(true);
  });

  test("enforces no-market-settled and unit-tested checkUnit coverage for exported, registered, and inline Units", () => {
    const rootUntested = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/units.ts": `export function demoUnit(): Unit<number, number> { return null!; }`,
        "market/demo/src/model.ts": `
          export async function act(slice: any, ctx: any) {
            ctx.projections.register(privateUnit());
            await slice.settled();
          }
        `,
        "market/demo/test/demo.test.ts": `import { demoUnit } from "../src/units.ts"; checkUnit(otherUnit(), []);`,
      },
      [],
    );
    const problems = check(rootUntested, []);
    expect(problems.some((p) => p.includes("no-market-settled"))).toBe(true);
    expect(problems.some((p) => p.includes('unit-tested: Unit "demoUnit" is not passed to checkUnit'))).toBe(true);
    expect(problems.some((p) => p.includes('unit-tested: registered Unit "privateUnit" must be exported'))).toBe(true);

    const rootTested = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/units.ts": `
          export function demoUnit(): Unit<number, number> { return null!; }
          export function registeredUnit() { return null!; }
        `,
        "market/demo/src/model.ts": `export function open(ctx: any) { return ctx.projections.register(registeredUnit()); }`,
        "market/demo/test/demo.test.ts": `
          import { demoUnit, registeredUnit } from "../src/units.ts";
          checkUnit(demoUnit(), []);
          const u = registeredUnit();
          checkUnit(u, []);
        `,
      },
      [],
    );
    expect(check(rootTested, []).filter((p) => p.includes("unit-tested") || p.includes("no-market-settled"))).toEqual([]);
  });

  test("requires tightening when as-unknown count drops and rejects raising max above origin/main", () => {
    const before: ExplicitExempt[] = [{ file: "market/demo/src/index.ts", rule: "as-unknown", max: 2, why: "legacy" }];
    const rootLoose = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": "export const apply = () => (1 as unknown);",
      },
      before,
    );
    expect(check(rootLoose, before).some((p) => p.includes("tighten max"))).toBe(true);

    const rootRaised = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": "export const apply = () => [1 as unknown, 2 as unknown, 3 as unknown];",
      },
      [{ file: "market/demo/src/index.ts", rule: "as-unknown", max: 3, why: "legacy" }],
    );
    expect(check(rootRaised, before).some((p) => p.includes("ratchet only shrinks"))).toBe(true);
  });

  test("enforces standing doc size budgets", () => {
    const root = fixture(
      {
        "ARCHITECTURE.md": `${"x".repeat(23_000)}\n`,
        "docs/plugin-guide.md": `${"x".repeat(21_000)}\n`,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.startsWith("ARCHITECTURE.md: doc-budget"))).toBe(true);
    expect(problems.some((p) => p.startsWith("docs/plugin-guide.md: doc-budget"))).toBe(true);
  });

  test("enforces no-market-ambient on market/*/src/ object layers with Fix remediation while allowing src/client/", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export const name = "demo";
          export function apply() {
            void fetch("https://example.com");
            void navigator.storage.getDirectory();
          }
        `,
        "market/demo/src/client/page.tsx": `
          export function Page() {
            return String(document.title);
          }
        `,
      },
      [],
    );
    const problems = check(root, []);
    const ambient = problems.filter((p) => p.startsWith("[no-market-ambient]"));
    expect(ambient).toHaveLength(2);
    expect(ambient[0]).toContain("market/demo/src/index.ts:");
    expect(ambient[0]).toContain("Fix: inject capabilities via ctx");
    expect(problems.some((p) => p.includes("src/client/page.tsx"))).toBe(false);
  });

  test("applies the same ambient access rules to reviewed device modules, including nested files", () => {
    const root = fixture(
      {
        "packages/bundle-device/package.json": JSON.stringify({ name: "@pol/bundle-device" }),
        "packages/bundle-device/src/workshop/app/record/index.ts": "export function apply() { void fetch('/api'); }",
        "packages/bundle-device/src/workshop/app/record/nested.ts": "export function read() { return navigator.storage; }",
      },
      [],
    );
    const ambient = check(root, []).filter((problem) => problem.startsWith("[no-market-ambient]"));
    expect(ambient).toHaveLength(2);
  });

  test("enforces optional-svc-inject on market/*/src/index.ts while allowing inject.optional", () => {
    expect(findRequiredSvcInject('export const inject = [...PAGE_SERVICES, "svc.ai"] as const;').map((h) => h.service)).toEqual(["svc.ai"]);
    expect(
      findRequiredSvcInject('export const inject = { required: ["store", "svc.link"], optional: ["svc.ai"] } as const;').map(
        (h) => h.service,
      ),
    ).toEqual(["svc.link"]);
    expect(findRequiredSvcInject('export const inject = { required: PAGE_SERVICES, optional: ["svc.ai", "svc.stt"] } as const;')).toEqual(
      [],
    );
    expect(findRequiredSvcInject('export const inject = { "svc.ai": { required: false } } as const;')).toEqual([]);
    expect(findRequiredSvcInject('export const inject = { "svc.ai": { required: true } } as const;').map((h) => h.service)).toEqual([
      "svc.ai",
    ]);

    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/index.ts": `
          export const name = "demo";
          export const inject = ["store", "svc.ai"] as const;
          export function apply() {}
        `,
      },
      [],
    );
    const problems = check(root, []);
    expect(problems.some((p) => p.startsWith("[optional-svc-inject]") && p.includes("svc.ai"))).toBe(true);
  });

  test("enforces [command-boundary-types] on src/commands.ts against DOM types and Promise<boolean>", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo" }),
        "market/demo/src/commands.ts": `
          export interface LegacyApi {
            save(id: string): Promise<boolean>;
            fn: (id: string) => Promise<boolean>;
          }
          export async function upload(file: File, blob: Blob, el: HTMLElement, ev: Event): Promise<boolean> {
            return Boolean(file && blob && el && ev);
          }
        `,
      },
      [],
    );
    const problems = check(root, []).filter((p) => p.startsWith("[command-boundary-types]"));
    expect(problems).toHaveLength(7);
    expect(problems.every((p) => p.includes("Fix:"))).toBe(true);
  });

  test("enforces [command-file-required] on all non-health plugins while exempting health and health-desk", () => {
    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/index.ts": "export const name = 'demo'; export function apply() {}",
        "packages/app-demo/package.json": JSON.stringify({ name: "@pol/app-demo" }),
        "packages/app-demo/src/index.ts": "export const name = 'demo'; export function apply() {}",
        "market/health/package.json": JSON.stringify({ name: "@pol-market/health", pol: { name: "health" } }),
        "market/health/src/index.ts": "export const name = 'health'; export function apply() {}",
        "market/health-desk/package.json": JSON.stringify({ name: "@pol-market/health-desk", pol: { name: "health-desk" } }),
        "market/health-desk/src/index.ts": "export const name = 'health-desk'; export function apply() {}",
      },
      [],
    );
    const problems = check(root, []).filter((p) => p.startsWith("[command-file-required]"));
    expect(problems.some((p) => p.includes("market/demo"))).toBe(true);
    expect(problems.some((p) => p.includes("packages/app-demo"))).toBe(true);
    expect(problems.some((p) => p.includes("market/health"))).toBe(false);
    expect(problems.some((p) => p.includes("market/health-desk"))).toBe(false);
  });

  test("enforces [no-bare-date-now] across plugin domain src while exempting client, health, clock providers, and shadowed Date", () => {
    expect(
      findBareDateNow(`
        const a = Date.now();
        const b = Date["now"]();
        const c = globalThis.Date.now();
        const d = window.Date.now();
        const { now } = Date;
        export { a, b, c, d, now };
      `),
    ).toHaveLength(5);

    expect(
      findBareDateNow(`
        export type ClockFn = typeof Date.now;
        export function ok(Date: { now(): number }, clock: { now(): number }) {
          return [Date.now(), clock.now(), "Date.now()"];
        }
      `),
    ).toEqual([]);

    const root = fixture(
      {
        "packages/app-notes/package.json": JSON.stringify({ name: "@pol/app-notes" }),
        "packages/app-notes/src/commands.ts": "export const commands = {};",
        "packages/app-notes/src/index.ts": "export const bad = () => Date.now();",
        "packages/app-notes/src/client/view.tsx": "export const uiNow = () => Date.now();",
        "packages/upgrade/package.json": JSON.stringify({ name: "@pol/upgrade" }),
        "packages/upgrade/src/commands.ts": "export const commands = {};",
        "packages/upgrade/src/host.ts": "export const badHost = () => globalThis.Date.now();",
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": "export const commands = {};",
        "market/demo/src/logic.ts": "export const badMarket = () => Date.now();",
        "market/health/package.json": JSON.stringify({ name: "@pol-market/health", pol: { name: "health" } }),
        "market/health/src/index.ts": "export const okHealth = () => Date.now();",
        "packages/device/package.json": JSON.stringify({ name: "@pol/device" }),
        "packages/device/src/clock.ts": "export const okClock = () => Date.now();",
        "packages/app-kit/package.json": JSON.stringify({ name: "@pol/app-kit" }),
        "packages/app-kit/src/time.ts": "export const okTime = () => Date.now();",
      },
      [],
    );
    const problems = check(root, []).filter((p) => p.startsWith("[no-bare-date-now]"));
    expect(problems).toHaveLength(3);
    expect(problems.some((p) => p.includes("packages/app-notes/src/index.ts"))).toBe(true);
    expect(problems.some((p) => p.includes("packages/upgrade/src/host.ts"))).toBe(true);
    expect(problems.some((p) => p.includes("market/demo/src/logic.ts"))).toBe(true);
    expect(problems.some((p) => p.includes("src/client/"))).toBe(false);
    expect(problems.some((p) => p.includes("market/health"))).toBe(false);
    expect(problems.some((p) => p.includes("packages/device/src/clock.ts"))).toBe(false);
    expect(problems.some((p) => p.includes("packages/app-kit/src/time.ts"))).toBe(false);
    expect(problems.every((p) => p.includes("Fix:"))).toBe(true);
  });

  test("enforces [no-model-command-shadow] across model interfaces, type aliases, and ctx.provide objects while exempting health plugins", () => {
    const defined = extractDefinedCommandNames(`
      import { defineCommands } from "@pol/app-kit";
      export const demoCommands = () =>
        defineCommands({
          list: { summary: "List", args: {}, returns: {}, run: async () => ({ ok: true, data: [] }) },
          create: { summary: "Create", args: {}, returns: {}, run: async () => ({ ok: true, data: {} }) },
          remove: { summary: "Remove", args: {}, returns: {}, run: async () => ({ ok: true, data: {} }) },
        });
    `);
    expect([...defined].sort()).toEqual(["create", "list", "remove"]);

    expect(
      findModelCommandShadows(
        `
          export interface DemoModel extends Model {
            readonly sources: { readonly items: Source<string[]> };
            readonly commands: DemoCommands;
            readonly tile: Source<number>;
            attachTransport(t: unknown): void;
          }
        `,
        defined,
        "market/demo/src/model.ts",
      ),
    ).toEqual([]);

    expect(
      findModelCommandShadows(
        `
          export type DemoModel = Model & {
            readonly sources: { readonly items: Source<string[]> };
            readonly commands: DemoCommands;
            remove(id: string): Promise<void>;
          };
        `,
        defined,
        "market/demo/src/model.ts",
      ).map((h) => h.name),
    ).toEqual(["remove"]);

    const rootBad = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const demoCommands = () =>
            defineCommands({
              list: { run: async () => ({ ok: true, data: [] }) },
              create: { run: async () => ({ ok: true, data: {} }) },
            });
        `,
        "market/demo/src/model.ts": `
          export interface DemoModel extends Model {
            readonly sources: { readonly items: unknown };
            readonly commands: unknown;
            create(text: string): Promise<void>;
          }
        `,
        "market/demo/src/index.ts": `
          export const name = "demo";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            const sources = {};
            const commands = {};
            const create = async () => {};
            ctx.provide("model.demo", { sources, commands, create });
          }
        `,
        "packages/app-demo/package.json": JSON.stringify({ name: "@pol/app-demo" }),
        "packages/app-demo/src/commands.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const appCommands = () =>
            defineCommands({
              write: { run: async () => ({ ok: true, data: {} }) },
            });
        `,
        "packages/app-demo/src/index.ts": `
          export const name = "app-demo";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            const model = { sources: {}, commands: {}, write: async () => {} };
            ctx.provide("model.demo", model);
          }
        `,
        "market/health/package.json": JSON.stringify({ name: "@pol-market/health", pol: { name: "health" } }),
        "market/health/src/commands.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const healthCommands = () => defineCommands({ record: { run: async () => ({ ok: true, data: {} }) } });
        `,
        "market/health/src/model.ts": `
          export interface HealthModel extends Model {
            readonly sources: {};
            readonly commands: {};
            record(): Promise<void>;
          }
        `,
        "market/health-desk/package.json": JSON.stringify({ name: "@pol-market/health-desk", pol: { name: "health-desk" } }),
        "market/health-desk/src/commands.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const deskCommands = () => defineCommands({ triage: { run: async () => ({ ok: true, data: {} }) } });
        `,
        "market/health-desk/src/index.ts": `
          export const name = "health-desk";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            ctx.provide("model.health-desk", { sources: {}, commands: {}, triage: async () => {} });
          }
        `,
      },
      [],
    );
    const badProblems = check(rootBad, []).filter((p) => p.startsWith("[no-model-command-shadow]"));
    expect(badProblems).toHaveLength(3);
    expect(
      badProblems.some(
        (p) =>
          p.includes("market/demo/src/model.ts:") &&
          p.includes('model exposes "create" which shadows command "create" in src/commands.ts.') &&
          p.includes('Fix: remove "create" from the model surface and call model.commands.create.run(...) instead.'),
      ),
    ).toBe(true);
    expect(
      badProblems.some(
        (p) =>
          p.includes("market/demo/src/index.ts:") &&
          p.includes('model exposes "create" which shadows command "create" in src/commands.ts.'),
      ),
    ).toBe(true);
    expect(
      badProblems.some(
        (p) =>
          p.includes("packages/app-demo/src/index.ts:") &&
          p.includes('model exposes "write" which shadows command "write" in src/commands.ts.'),
      ),
    ).toBe(true);
    expect(badProblems.some((p) => p.includes("market/health"))).toBe(false);
    expect(badProblems.some((p) => p.includes("market/health-desk"))).toBe(false);

    const rootClean = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const demoCommands = () =>
            defineCommands({
              list: { run: async () => ({ ok: true, data: [] }) },
              create: { run: async () => ({ ok: true, data: {} }) },
            });
        `,
        "market/demo/src/model.ts": `
          export interface DemoModel {
            readonly sources: { readonly items: unknown };
            readonly commands: unknown;
            readonly tile: unknown;
            attachTransport(t: unknown): void;
          }
        `,
        "market/demo/src/index.ts": `
          export const name = "demo";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            ctx.provide("model.demo", { sources: {}, commands: {}, tile: {}, attachTransport() {} });
          }
        `,
      },
      [],
    );
    expect(check(rootClean, []).filter((p) => p.startsWith("[no-model-command-shadow]"))).toEqual([]);
  });

  test("enforces [cli-catalog-sync] for registered, missing, dangling, and duplicate apps", () => {
    const cleanRoot = fixture(
      {
        "packages/bundle-cli/package.json": JSON.stringify({ name: "@pol/bundle-cli" }),
        "packages/bundle-cli/src/catalog.ts": `
          const APP_SPECS = [
            { app: "demo", loadCommands: () => import("../../../market/demo/src/commands.ts") },
            { app: "notes", loadCommands: () => import("../../../packages/app-notes/src/commands.ts") },
            { app: "upgrade", loadCommands: () => import("../../../packages/upgrade/src/commands.ts") },
          ];
          export { APP_SPECS };
        `,
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          export const demoCommands = () => defineCommands({
            list: { doc: "List demo items.", effect: "read", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
        "packages/app-notes/package.json": JSON.stringify({ name: "@pol/app-notes" }),
        "packages/app-notes/src/commands.ts": `
          export const notesCommands = () => defineCommands({
            add: { doc: "Add note.", effect: "write", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
        "packages/upgrade/package.json": JSON.stringify({ name: "@pol/upgrade" }),
        "packages/upgrade/src/commands.ts": `
          export const upgradeCommands = () => defineCommands({
            status: { doc: "Inspect upgrade state.", effect: "read", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
        "market/health/package.json": JSON.stringify({ name: "@pol-market/health", pol: { name: "health" } }),
        "market/health/src/commands.ts": "export const healthCommands = () => ({});",
        "packages/app-kit/package.json": JSON.stringify({ name: "@pol/app-kit" }),
        "packages/app-kit/src/commands.ts": "export function defineCommands<T>(spec: T) { return spec; }",
      },
      [],
    );
    expect(check(cleanRoot, []).filter((p) => p.startsWith("[cli-catalog-sync]"))).toEqual([]);

    const parsed = extractCliCatalogEntries(`
      const APP_SPECS = [
        { app: "bulletin", loadCommands: () => import("../../../market/bulletin/src/commands.ts") },
        { app: "notes", loadCommands: () => import("../../../packages/app-notes/src/commands.ts") },
        { app: "upgrade", loadCommands: () => import("../../../packages/upgrade/src/commands.ts") },
      ];
    `);
    expect(parsed.found).toBe(true);
    expect(parsed.entries.map((e) => ({ app: e.app, pkgDir: e.pkgDir }))).toEqual([
      { app: "bulletin", pkgDir: "market/bulletin" },
      { app: "notes", pkgDir: "packages/app-notes" },
      { app: "upgrade", pkgDir: "packages/upgrade" },
    ]);

    const missingRoot = fixture(
      {
        "packages/bundle-cli/package.json": JSON.stringify({ name: "@pol/bundle-cli" }),
        "packages/bundle-cli/src/catalog.ts": `
          const APP_SPECS = [
            { app: "demo", loadCommands: () => import("../../../market/demo/src/commands.ts") },
          ];
          export { APP_SPECS };
        `,
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          export const demoCommands = () => defineCommands({
            list: { doc: "List demo items.", effect: "read", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
        "market/unlisted/package.json": JSON.stringify({ name: "@pol-market/unlisted", pol: { name: "unlisted" } }),
        "market/unlisted/src/commands.ts": `
          export const unlistedCommands = () => defineCommands({
            list: { doc: "List unlisted items.", effect: "read", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
      },
      [],
    );
    const missingProblems = check(missingRoot, []).filter((p) => p.startsWith("[cli-catalog-sync]"));
    expect(missingProblems).toHaveLength(1);
    expect(missingProblems[0]).toContain("market/unlisted");
    expect(missingProblems[0]).toContain("Fix:");

    const brokenCatalogRoot = fixture(
      {
        "packages/bundle-cli/package.json": JSON.stringify({ name: "@pol/bundle-cli" }),
        "packages/bundle-cli/src/catalog.ts": `
          const APP_SPECS = [
            { app: "demo", loadCommands: () => import("../../../market/demo/src/commands.ts") },
            { app: "demo", loadCommands: () => import("../../../market/demo/src/commands.ts") },
            { app: "ghost", loadCommands: () => import("../../../market/ghost/src/commands.ts") },
          ];
          export { APP_SPECS };
        `,
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          export const demoCommands = () => defineCommands({
            list: { doc: "List demo items.", effect: "read", args: {}, run: async () => ({ ok: true, data: {} }) },
          });
        `,
      },
      [],
    );
    const brokenProblems = check(brokenCatalogRoot, []).filter((p) => p.startsWith("[cli-catalog-sync]"));
    expect(brokenProblems).toHaveLength(2);
    expect(brokenProblems.some((p) => p.includes("duplicate APP_SPECS entry for app 'demo'"))).toBe(true);
    expect(brokenProblems.some((p) => p.includes("market/ghost/src/commands.ts"))).toBe(true);
    expect(brokenProblems.every((p) => p.includes("Fix:"))).toBe(true);
  });

  test("enforces [command-doc-required] on direct and helper-wrapped defineCommands specs", () => {
    const clean = findCommandDocViolations(`
      const cmd = (effect: "read" | "write", doc: string) => ({ doc, effect });
      export const okCommands = () => defineCommands({
        list: { doc: "List all entries.", effect: "read" },
        keep: { doc: "Keep an unpublished draft.", effect: "draft" },
        create: cmd("write", "Create an entry."),
      });
    `);
    expect(clean).toEqual([]);

    const bad = findCommandDocViolations(`
      const cmd = (effect: string, doc: string) => ({ doc, effect });
      export const badCommands = () => defineCommands({
        noDoc: { effect: "read" },
        emptyDoc: { doc: "   ", effect: "write" },
        oneWordStub: { doc: "List.", effect: "read" },
        publishStub: { doc: "Publish.", effect: "write" },
        twoWordStub: { doc: "List services.", effect: "read" },
        shortThreeWord: { doc: "Do a job.", effect: "write" },
        noEffect: { doc: "Read current state." },
        badEffect: { doc: "Delete current state.", effect: "delete" },
        helperEmptyDoc: cmd("read", ""),
        helperStubDoc: cmd("write", "Publish."),
        helperBadEffect: cmd("mutate", "Mutate current state."),
      });
    `);
    expect(bad.map((h) => `${h.command}:${h.kind}`)).toEqual([
      "noDoc:missing-doc",
      "emptyDoc:empty-doc",
      "oneWordStub:stub-doc",
      "publishStub:stub-doc",
      "twoWordStub:stub-doc",
      "shortThreeWord:stub-doc",
      "noEffect:missing-effect",
      "badEffect:invalid-effect",
      "helperEmptyDoc:empty-doc",
      "helperStubDoc:stub-doc",
      "helperBadEffect:invalid-effect",
    ]);

    const root = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          export const demoCommands = () => defineCommands({
            missingDoc: { effect: "read" },
            emptyDoc: { doc: "", effect: "write" },
            listStub: { doc: "List.", effect: "read" },
            publishStub: { doc: "Publish.", effect: "write" },
            missingEffect: { doc: "Inspect demo state." },
          });
        `,
      },
      [],
    );
    const problems = check(root, []).filter((p) => p.startsWith("[command-doc-required]"));
    expect(problems).toHaveLength(5);
    expect(problems.some((p) => p.includes("'missingDoc'") && p.includes("missing a 'doc'"))).toBe(true);
    expect(problems.some((p) => p.includes("'emptyDoc'") && p.includes("empty or non-literal 'doc'"))).toBe(true);
    expect(
      problems.some(
        (p) =>
          p.includes("'listStub'") &&
          p.includes('command doc "List." is a 1-2 word stub; write a concise action sentence (>= 3 words, >= 12 chars)'),
      ),
    ).toBe(true);
    expect(
      problems.some(
        (p) =>
          p.includes("'publishStub'") &&
          p.includes('command doc "Publish." is a 1-2 word stub; write a concise action sentence (>= 3 words, >= 12 chars)'),
      ),
    ).toBe(true);
    expect(problems.some((p) => p.includes("'missingEffect'") && p.includes("missing an explicit 'effect'"))).toBe(true);
    expect(problems.every((p) => p.includes("Fix:"))).toBe(true);
  });

  test("repository passes [cli-catalog-sync] and [command-doc-required] cleanly", () => {
    const repoRoot = join(import.meta.dirname, "..");
    expect(checkCliCatalogSync(repoRoot)).toEqual([]);
    const catalog = extractCliCatalogEntries(readFileSync(join(repoRoot, "packages/bundle-cli/src/catalog.ts"), "utf8"));
    expect(catalog.found).toBe(true);
    expect(catalog.entries.length).toBeGreaterThan(0);
    for (const entry of catalog.entries) {
      expect(entry.commandsPath).toBeTruthy();
      const text = readFileSync(join(repoRoot, entry.commandsPath ?? ""), "utf8");
      expect(findCommandDocViolations(text, entry.commandsPath)).toEqual([]);
    }
  });

  test("catches [no-model-command-shadow] across re-exported commands, spreads, Object.assign, factories, export const model, and class models", () => {
    const reexportNamed = fixture(
      {
        "market/reexp/package.json": JSON.stringify({ name: "@pol-market/reexp", pol: { name: "reexp" } }),
        "market/reexp/src/commands.ts": `export { reexpCommands } from "./cmd-impl.ts";`,
        "market/reexp/src/cmd-impl.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const reexpCommands = () => defineCommands({ publish: { run: async () => ({ ok: true, data: {} }) } });
        `,
        "market/reexp/src/index.ts": `
          export const name = "reexp";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            ctx.provide("model.reexp", { sources: {}, commands: {}, publish: async () => {} });
          }
        `,
      },
      [],
    );
    const reexpNamedHits = check(reexportNamed, []).filter((p) => p.startsWith("[no-model-command-shadow]"));
    expect(reexpNamedHits).toHaveLength(1);
    expect(reexpNamedHits[0]).toContain('shadows command "publish"');

    const reexportStar = fixture(
      {
        "market/star/package.json": JSON.stringify({ name: "@pol-market/star", pol: { name: "star" } }),
        "market/star/src/commands.ts": `export * from "./cmd-star.ts";`,
        "market/star/src/cmd-star.ts": `
          import { defineCommands } from "@pol/app-kit";
          export const starCommands = () => defineCommands({ archive: { run: async () => ({ ok: true, data: {} }) } });
        `,
        "market/star/src/index.ts": `
          export const name = "star";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            ctx.provide("model.star", { sources: {}, commands: {}, archive: async () => {} });
          }
        `,
      },
      [],
    );
    const reexpStarHits = check(reexportStar, []).filter((p) => p.startsWith("[no-model-command-shadow]"));
    expect(reexpStarHits).toHaveLength(1);
    expect(reexpStarHits[0]).toContain('shadows command "archive"');

    const cmdSet = new Set(["create", "remove", "sync"]);

    const spreadHits = findModelCommandShadows(
      `
        export function apply(ctx: { provide(k: string, v: unknown): void }) {
          const actions = { create: async () => {}, refresh: () => {} };
          ctx.provide("model.demo", { sources: {}, commands: {}, ...actions, ...{ remove: async () => {} } });
        }
      `,
      cmdSet,
      "market/demo/src/index.ts",
    );
    expect(spreadHits.map((h) => h.name).sort()).toEqual(["create", "remove"]);

    const assignHits = findModelCommandShadows(
      `
        export function apply(ctx: { provide(k: string, v: unknown): void }) {
          const extra = { sync: async () => {} };
          ctx.provide("model.demo", Object.assign({ sources: {}, commands: {} }, { create: async () => {} }, extra));
          const mutated = { sources: {}, commands: {} };
          Object.assign(mutated, { remove: async () => {} });
          ctx.provide("model.other", mutated);
        }
      `,
      cmdSet,
      "market/demo/src/index.ts",
    );
    expect(assignHits.map((h) => h.name).sort()).toEqual(["create", "remove", "sync"]);

    const factoryAndExportFiles = new Map<string, string>([
      [
        "market/demo/src/factory.ts",
        `
          export function makeModel() {
            const inner = { sources: {}, commands: {}, create: async () => {} };
            return inner;
          }
          export const model = { sources: {}, commands: {}, remove: async () => {} };
        `,
      ],
      [
        "market/demo/src/index.ts",
        `
          import { makeModel } from "./factory.ts";
          export function apply(ctx: { provide(k: string, v: unknown): void }) {
            const built = makeModel();
            ctx.provide("model.demo", built);
          }
        `,
      ],
    ]);
    const indexFactoryHits = findModelCommandShadows(
      factoryAndExportFiles.get("market/demo/src/index.ts") ?? "",
      cmdSet,
      "market/demo/src/index.ts",
      undefined,
      factoryAndExportFiles,
    );
    expect(indexFactoryHits.map((h) => h.name)).toEqual(["create"]);

    const exportConstHits = findModelCommandShadows(
      factoryAndExportFiles.get("market/demo/src/factory.ts") ?? "",
      cmdSet,
      "market/demo/src/factory.ts",
      undefined,
      factoryAndExportFiles,
    );
    expect(exportConstHits.map((h) => h.name)).toEqual(["remove"]);

    const classHits = findModelCommandShadows(
      `
        class BaseModel {
          sync() {}
        }
        class DemoModelImpl extends BaseModel {
          readonly sources = {};
          readonly commands = {};
          remove = async () => {};
          static create() {}
          private createInternal() {}
          #create() {}
          create() {}
          refresh() {}
        }
        export function apply(ctx: { provide(k: string, v: unknown): void }) {
          const instance = new DemoModelImpl();
          ctx.provide("model.demo", instance);
        }
      `,
      cmdSet,
      "market/demo/src/index.ts",
    );
    expect(classHits.map((h) => h.name).sort()).toEqual(["create", "remove", "sync"]);

    const cleanClassHits = findModelCommandShadows(
      `
        class CleanModel {
          readonly sources = {};
          readonly commands = {};
          static create() {}
          private create() {}
          #remove() {}
          refresh() {}
        }
        export const model = new CleanModel();
        export function apply(ctx: { provide(k: string, v: unknown): void }) {
          ctx.provide("model.demo", model);
        }
      `,
      cmdSet,
      "market/demo/src/index.ts",
    );
    expect(cleanClassHits).toEqual([]);
  });

  test("enforces [no-volatile-startup-cache] for direct and aliased .get() in top-level apply() while allowing nested callbacks", () => {
    const directHits = findVolatileStartupCache(`
      import { field, fields, type LiveFields, type Volatile } from "@pol/boot/config";
      export interface Config {
        readonly limit: Volatile<number>;
        readonly enabled: Volatile<boolean>;
      }
      export const Config = fields<Config>({
        limit: field.volatile(field.integer(1, 100, 10)),
        enabled: field.volatile(field.boolean(true)),
      });
      export function apply(ctx: { get(k: string): unknown }, config: LiveFields<Config>) {
        const startupLimit = config.limit.get();
        if (config.enabled.get()) {
          ctx.get("clock");
        }
        return startupLimit;
      }
    `);
    expect(directHits.map((h) => h.field)).toEqual(["limit", "enabled"]);

    const aliasedHits = findVolatileStartupCache(`
      import type { Volatile } from "cordis";
      export interface Config {
        readonly limit: Volatile<number>;
        readonly timeoutMs: Volatile<number>;
        readonly retries: Volatile<number>;
      }
      export function apply(ctx: unknown, config: Config) {
        const cfg = config;
        const n = cfg.limit.get();
        const box = config.timeoutMs;
        const t = box.get();
        const { retries: retryBox } = cfg;
        const r = retryBox.get();
        return [n, t, r];
      }
    `);
    expect(aliasedHits.map((h) => h.field)).toEqual(["limit", "timeoutMs", "retries"]);

    const destructuredParamHits = findVolatileStartupCache(`
      import type { Volatile } from "@pol/boot/config";
      interface Config {
        readonly batchSize: Volatile<number>;
      }
      export function apply(ctx: unknown, { batchSize }: Config) {
        return batchSize.get();
      }
    `);
    expect(destructuredParamHits.map((h) => h.field)).toEqual(["batchSize"]);

    const allowedNested = findVolatileStartupCache(`
      import { field, fields, type LiveFields, type Volatile } from "@pol/boot/config";
      export interface Config {
        readonly limit: Volatile<number>;
      }
      export const Config = fields<Config>({
        limit: field.volatile(field.integer(1, 100, 10)),
      });
      export function apply(
        ctx: { get(k: string): Map<string, number>; effect(fn: () => () => void): void; on(e: string, cb: () => void): void },
        config: LiveFields<Config>,
      ) {
        const store = ctx.get("clock");
        const fromMap = store.get("now");
        const retained = config.limit;
        ctx.effect(() => {
          const cur = retained.get();
          return () => void cur;
        });
        ctx.on("change", () => {
          void config.limit.get();
        });
        class Helper {
          read() {
            return config.limit.get();
          }
        }
        return {
          helper: new Helper(),
          fromMap,
          get currentLimit() {
            return config.limit.get();
          },
          run() {
            return config.limit.get();
          },
        };
      }
    `);
    expect(allowedNested).toEqual([]);

    const root = fixture(
      {
        "packages/svc-demo/package.json": JSON.stringify({ name: "@pol/svc-demo" }),
        "packages/svc-demo/src/index.ts": `
          import { field, fields, type Volatile } from "@pol/boot/config";
          export interface Config {
            readonly rate: Volatile<number>;
          }
          export const Config = fields<Config>({
            rate: field.volatile(field.integer(1, 60, 10)),
          });
          export function apply(ctx: unknown, config: Config) {
            const cachedRate = config.rate.get();
            return cachedRate;
          }
        `,
      },
      [],
    );
    const problems = check(root, []).filter((p) => p.startsWith("[no-volatile-startup-cache]"));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^\[no-volatile-startup-cache\] packages\/svc-demo\/src\/index\.ts:\d+:\d+ — /);
    expect(problems[0]).toContain(
      "Fix: retain the Volatile<T> handle and call .get() inside each command, listener, or operation so hot updates take effect",
    );
  });

  test("enforces [command-ret-required] and [command-confirm-required] with a strict monotonic ratchet baseline", () => {
    const violations = findCommandMetadataViolations(
      `
      import { defineCommands, s } from "@pol/app-kit";
      const transcriptExport = () => ({ ret: s.object({ body: s.string() }) });
      const cmd = <T>(spec: T) => spec;
      const defs = {
        status: {
          doc: "Read plugin readiness without host.",
          effect: "read",
          args: s.object({}),
          ret: s.object({ ready: s.boolean() }),
          async run() { return { ok: true, data: { ready: true } }; },
        },
        missingRetRead: {
          doc: "Read status without declaring return schema.",
          effect: "read",
          args: s.object({}),
          async run() { return { ok: true, data: {} }; },
        },
        removeRecord: {
          doc: "Delete record without confirm flag.",
          effect: "write",
          args: s.object({ id: s.text(32) }),
          ret: s.object({ removed: s.boolean() }),
          async run() { return { ok: true, data: { removed: true } }; },
        },
        deleteItem: cmd({
          doc: "Delete item with false confirm.",
          effect: "write",
          confirm: false,
          args: s.object({ id: s.text(32) }),
          ret: s.object({ deleted: s.boolean() }),
          async run() { return { ok: true, data: { deleted: true } }; },
        }),
        revokeGrant: {
          doc: "Revoke grant safely with confirmation.",
          effect: "write",
          confirm: true,
          args: s.object({ id: s.text(32) }),
          ret: s.object({ revoked: s.boolean() }),
          async run() { return { ok: true, data: { revoked: true } }; },
        },
        withdrawPreview: {
          doc: "Preview withdrawal without write confirmation.",
          effect: "read",
          args: s.object({}),
          ret: s.object({ ok: s.boolean() }),
          async run() { return { ok: true, data: { ok: true } }; },
        },
        exportSrt: cmd({
          doc: "Export captions through spread ret helper.",
          effect: "read",
          ...transcriptExport(),
        }),
      };
      export const demoCommands = () => defineCommands(defs);
    `,
      "market/demo/src/commands.ts",
    );
    expect(violations.map((v) => `${v.command}:${v.kind}`)).toEqual([
      "missingRetRead:missing-ret",
      "removeRecord:missing-confirm",
      "deleteItem:missing-confirm",
    ]);

    const debt = {
      "market/demo/src/commands.ts": {
        missingRet: ["legacyRead"],
        missingConfirm: ["removeLegacy"],
      },
    };
    const rootCompliantWithDebt = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          import { defineCommands, s } from "@pol/app-kit";
          export const demoCommands = () => defineCommands({
            legacyRead: {
              doc: "Read legacy item without return schema.",
              effect: "read",
              args: s.object({}),
              async run() { return { ok: true, data: {} }; },
            },
            removeLegacy: {
              doc: "Remove legacy entry without confirmation flag.",
              effect: "write",
              args: s.object({ id: s.text(32) }),
              ret: s.object({ removed: s.boolean() }),
              async run() { return { ok: true, data: { removed: true } }; },
            },
          });
        `,
      },
      [],
    );
    expect(
      check(rootCompliantWithDebt, [], debt).filter(
        (p) => p.startsWith("[command-ret-required]") || p.startsWith("[command-confirm-required]"),
      ),
    ).toEqual([]);

    const rootDebtShrunk = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          import { defineCommands, s } from "@pol/app-kit";
          export const demoCommands = () => defineCommands({
            legacyRead: {
              doc: "Read legacy item with added return schema.",
              effect: "read",
              args: s.object({}),
              ret: s.object({ count: s.int() }),
              async run() { return { ok: true, data: { count: 0 } }; },
            },
            removeLegacy: {
              doc: "Remove legacy entry with added confirmation flag.",
              effect: "write",
              confirm: true,
              args: s.object({ id: s.text(32) }),
              ret: s.object({ removed: s.boolean() }),
              async run() { return { ok: true, data: { removed: true } }; },
            },
          });
        `,
      },
      [],
    );
    expect(
      check(rootDebtShrunk, [], debt).filter((p) => p.startsWith("[command-ret-required]") || p.startsWith("[command-confirm-required]")),
    ).toEqual([]);

    const rootNewRegression = fixture(
      {
        "market/demo/package.json": JSON.stringify({ name: "@pol-market/demo", pol: { name: "demo" } }),
        "market/demo/src/commands.ts": `
          import { defineCommands, s } from "@pol/app-kit";
          export const demoCommands = () => defineCommands({
            freshNoRet: {
              doc: "Read fresh command without ret schema.",
              effect: "read",
              args: s.object({}),
              async run() { return { ok: true, data: {} }; },
            },
            expelMember: {
              doc: "Expel member without confirm guard.",
              effect: "write",
              args: s.object({ who: s.text(32) }),
              ret: s.object({ expelled: s.boolean() }),
              async run() { return { ok: true, data: { expelled: true } }; },
            },
          });
        `,
      },
      [],
    );
    const regressionProblems = check(rootNewRegression, [], debt).filter(
      (p) => p.startsWith("[command-ret-required]") || p.startsWith("[command-confirm-required]"),
    );
    expect(regressionProblems).toHaveLength(2);
    expect(regressionProblems.some((p) => p.includes("[command-ret-required]") && p.includes("freshNoRet"))).toBe(true);
    expect(regressionProblems.some((p) => p.includes("[command-confirm-required]") && p.includes("expelMember"))).toBe(true);

    expect(checkCommandMetadataDebtShrink({}, debt)).toEqual([]);
    expect(
      checkCommandMetadataDebtShrink(
        {
          ...debt,
          "market/other/src/commands.ts": { missingRet: ["inspect"] },
        },
        debt,
      ),
    ).toHaveLength(1);
    expect(
      checkCommandMetadataDebtShrink(
        {
          "market/demo/src/commands.ts": { missingRet: ["legacyRead", "added"], missingConfirm: ["removeLegacy", "deleteOther"] },
        },
        debt,
      ),
    ).toHaveLength(2);
  });

  test("repository passes [no-volatile-startup-cache], [command-ret-required], and [command-confirm-required]", () => {
    const repoRoot = join(import.meta.dirname, "..");
    const problems = check(repoRoot, []);
    expect(
      problems.filter(
        (p) =>
          p.startsWith("[no-volatile-startup-cache]") ||
          p.startsWith("[command-ret-required]") ||
          p.startsWith("[command-confirm-required]"),
      ),
    ).toEqual([]);
    for (const file of Object.keys(LEGACY_COMMAND_METADATA_DEBT)) {
      expect(readFileSync(join(repoRoot, file), "utf8").length).toBeGreaterThan(0);
    }
  }, 15_000);
});
