import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { APP_ART } from "@pol/contract/market";
import { type AstNode, memberPropName, parseModule, staticStringValue, unwrapExpr, walkAst } from "./ast.ts";
import { localeHashId } from "./i18n-audit.ts";

const FEATURE_MAP_PATH = "docs/feature-map.json";
const EN_PACK_PATH = "packages/locale/src/locale/l10n/packs/en.json";
const CATEGORY_EN: Readonly<Record<string, string>> = {
  活动: "Events",
  记录: "Records",
  AI: "AI",
  空间: "Spaces",
  工具: "Tools",
};

type EnPack = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** Shell route entry in `docs/feature-map.json`. */
export interface ShellFeature {
  readonly package: string;
  readonly source: string;
  readonly routes: readonly string[];
  readonly slots: readonly string[];
}

/** Workshop application entry in `docs/feature-map.json`. */
export interface AppFeature {
  readonly id: string;
  readonly package: string;
  readonly route: string;
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly audience: readonly string[];
  readonly defaultInstalled: boolean;
  readonly bundledClient: boolean;
  readonly offlineReady: boolean;
}

/** Complete structured feature map of `pol` user-facing surfaces. */
export interface FeatureMap {
  readonly shell: readonly ShellFeature[];
  readonly apps: readonly AppFeature[];
}

function collectSrcFiles(root: string, relDir: string, out: string[] = []): string[] {
  const full = join(root, relDir);
  if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) return out;
  for (const name of readdirSync(full)) {
    if (name === "node_modules" || name === "dist" || name === "test") continue;
    const rel = `${relDir}/${name}`;
    if (statSync(join(root, rel)).isDirectory()) collectSrcFiles(root, rel, out);
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".d.ts")) out.push(rel);
  }
  return out;
}

function extractStringArrayProp(obj: AstNode, propName: string, constStrings: ReadonlyMap<string, string>): string[] {
  const out: string[] = [];
  const props = (obj.properties as unknown[] | undefined) ?? [];
  for (const raw of props) {
    const p = raw as AstNode | undefined;
    if (p?.type !== "Property") continue;
    const key = p.key as AstNode | undefined;
    const matched = (!p.computed && key?.type === "Identifier" && key.name === propName) || staticStringValue(key) === propName;
    if (!matched) continue;
    const val = unwrapExpr(p.value);
    if (val?.type !== "ArrayExpression") continue;
    for (const el of (val.elements as unknown[] | undefined) ?? []) {
      const inner = unwrapExpr(el);
      const str = staticStringValue(inner);
      if (str !== undefined) out.push(str);
      else if (inner?.type === "Identifier" && typeof inner.name === "string") {
        const resolved = constStrings.get(inner.name);
        if (resolved !== undefined) out.push(resolved);
      } else if (inner?.type === "TemplateLiteral") {
        const exprs = (inner.expressions as AstNode[] | undefined) ?? [];
        const quasis = (inner.quasis as AstNode[] | undefined) ?? [];
        if (exprs.length === 1 && quasis.length === 2 && exprs[0]?.type === "Identifier") {
          const base = constStrings.get(exprs[0].name as string);
          const q0 = (quasis[0]?.value as { cooked?: string } | undefined)?.cooked ?? "";
          const q1 = (quasis[1]?.value as { cooked?: string } | undefined)?.cooked ?? "";
          if (base !== undefined) out.push(`${q0}${base}${q1}`);
        }
      }
    }
  }
  return out;
}

function discoverShellFeatures(root: string): ShellFeature[] {
  const features: ShellFeature[] = [];
  for (const group of ["packages", "packages/client"]) {
    const gPath = join(root, group);
    if (!statSync(gPath, { throwIfNoEntry: false })?.isDirectory()) continue;
    for (const sub of readdirSync(gPath)) {
      const pkgDir = `${group}/${sub}`;
      if (pkgDir === "packages/page-testing" || pkgDir === "packages/client/ui-layout") continue;
      const pkgJsonPath = join(root, pkgDir, "package.json");
      if (!statSync(pkgJsonPath, { throwIfNoEntry: false })?.isFile()) continue;
      const pkgName = (JSON.parse(readFileSync(pkgJsonPath, "utf8")) as { name?: string }).name ?? pkgDir;
      const files = collectSrcFiles(root, `${pkgDir}/src`);
      const constStrings = new Map<string, string>();
      for (const file of files) {
        let ast: AstNode;
        try {
          ast = parseModule(readFileSync(join(root, file), "utf8"), file);
        } catch {
          continue;
        }
        walkAst(ast, (node) => {
          if (node.type === "VariableDeclarator") {
            const id = node.id as AstNode | undefined;
            const val = staticStringValue(node.init);
            if (id?.type === "Identifier" && typeof id.name === "string" && val !== undefined) {
              constStrings.set(id.name, val);
            }
          }
        });
      }

      for (const file of files) {
        let ast: AstNode;
        try {
          ast = parseModule(readFileSync(join(root, file), "utf8"), file);
        } catch {
          continue;
        }
        let hasLayoutPage = false;
        const routes = new Set<string>();
        const slots = new Set<string>();
        const helperFns = new Set<string>();

        walkAst(ast, (node) => {
          if (node.type === "VariableDeclarator") {
            const id = node.id as AstNode | undefined;
            const init = unwrapExpr(node.init);
            if (id?.type === "Identifier" && typeof id.name === "string" && init?.type === "ArrowFunctionExpression") {
              let wrapsPage = false;
              walkAst(init, (inner) => {
                if (inner.type === "CallExpression") {
                  const callee = unwrapExpr(inner.callee);
                  if (callee?.type === "MemberExpression" && memberPropName(callee) === "page") {
                    const obj = unwrapExpr(callee.object);
                    if (
                      (obj?.type === "Identifier" && obj.name === "layout") ||
                      (obj?.type === "MemberExpression" && memberPropName(obj) === "layout")
                    ) {
                      wrapsPage = true;
                    }
                  }
                }
              });
              if (wrapsPage) helperFns.add(id.name);
            }
          }
        });

        walkAst(ast, (node) => {
          if (node.type !== "CallExpression") return;
          const callee = unwrapExpr(node.callee);
          if (callee?.type === "MemberExpression" && memberPropName(callee) === "page") {
            const obj = unwrapExpr(callee.object);
            const isLayout =
              (obj?.type === "Identifier" && obj.name === "layout") ||
              (obj?.type === "MemberExpression" && memberPropName(obj) === "layout");
            if (!isLayout) return;
            hasLayoutPage = true;
            const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
            if (first?.type === "ObjectExpression") {
              for (const r of extractStringArrayProp(first, "exact", constStrings)) routes.add(r);
              for (const p of extractStringArrayProp(first, "prefixes", constStrings)) routes.add(`${p}*`);
            }
          } else if (callee?.type === "Identifier" && helperFns.has(callee.name as string)) {
            hasLayoutPage = true;
            const second = staticStringValue((node.arguments as unknown[] | undefined)?.[1]);
            if (second !== undefined) routes.add(second);
          } else if (callee?.type === "MemberExpression" && memberPropName(callee) === "register") {
            const first = unwrapExpr((node.arguments as unknown[] | undefined)?.[0]);
            if (first?.type === "ObjectExpression") {
              for (const raw of (first.properties as unknown[] | undefined) ?? []) {
                const prop = raw as AstNode | undefined;
                if (prop?.type !== "Property") continue;
                const k = prop.key as AstNode | undefined;
                if ((!prop.computed && k?.type === "Identifier" && k.name === "name") || staticStringValue(k) === "name") {
                  const slotName = staticStringValue(prop.value);
                  if (slotName !== undefined) slots.add(slotName);
                }
              }
            }
          }
        });

        if (hasLayoutPage) {
          features.push({
            package: pkgName,
            source: file,
            routes: [...routes].sort(),
            slots: [...slots].sort(),
          });
        }
      }
    }
  }
  return features.sort((a, b) => (a.package < b.package ? -1 : a.package > b.package ? 1 : a.source.localeCompare(b.source)));
}

function discoverBundledModules(root: string): { readonly main: Set<string>; readonly client: Set<string> } {
  const modPath = join(root, "packages/bundle-page/src/modules.ts");
  const main = new Set<string>();
  const client = new Set<string>();
  if (!statSync(modPath, { throwIfNoEntry: false })?.isFile()) return { main, client };
  const ast = parseModule(readFileSync(modPath, "utf8"), "packages/bundle-page/src/modules.ts");
  walkAst(ast, (node) => {
    if (node.type !== "Property") return;
    const key = staticStringValue(node.key);
    if (!key?.startsWith("@pol-market/")) return;
    if (key.endsWith("/client")) {
      client.add(key.slice("@pol-market/".length, -"/client".length));
    } else {
      main.add(key.slice("@pol-market/".length));
    }
  });
  return { main, client };
}

const HOME_APP_MARKS: ReadonlySet<string> = new Set(["p-passport", "p-pithos"]);

function discoverDeviceMarketModules(root: string): Set<string> | undefined {
  const modPath = join(root, "packages/bundle-device/src/modules.ts");
  if (!statSync(modPath, { throwIfNoEntry: false })?.isFile()) return undefined;
  const out = new Set<string>();
  const ast = parseModule(readFileSync(modPath, "utf8"), "packages/bundle-device/src/modules.ts");
  walkAst(ast, (node) => {
    if (node.type !== "Property") return;
    const key = staticStringValue(node.key);
    if (key?.startsWith("@pol-market/") && !key.endsWith("/client")) {
      out.add(key.slice("@pol-market/".length));
    }
  });
  return out;
}

function discoverShippedRoutes(root: string): Set<string> | undefined {
  const routesPath = join(root, "packages/contract/src/routes.ts");
  if (!statSync(routesPath, { throwIfNoEntry: false })?.isFile()) return undefined;
  const out = new Set<string>();
  const ast = parseModule(readFileSync(routesPath, "utf8"), "packages/contract/src/routes.ts");
  walkAst(ast, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    if (id?.type !== "Identifier" || (id.name !== "V02_APPS" && id.name !== "SHIPPED_APPS")) return;
    const init = unwrapExpr(node.init);
    if (init?.type !== "NewExpression") return;
    const arg = unwrapExpr((init.arguments as unknown[] | undefined)?.[0]);
    if (arg?.type !== "ArrayExpression") return;
    for (const el of (arg.elements as unknown[] | undefined) ?? []) {
      const tuple = unwrapExpr(el);
      if (tuple?.type !== "ArrayExpression") continue;
      const name = staticStringValue((tuple.elements as unknown[] | undefined)?.[0]);
      if (name !== undefined) out.add(name);
    }
  });
  return out;
}

function discoverUpgradeApps(root: string): Set<string> | undefined {
  const recordsPath = join(root, "packages/upgrade/src/records.ts");
  if (!statSync(recordsPath, { throwIfNoEntry: false })?.isFile()) return undefined;
  const out = new Set<string>();
  const ast = parseModule(readFileSync(recordsPath, "utf8"), "packages/upgrade/src/records.ts");
  walkAst(ast, (node) => {
    if (node.type !== "VariableDeclarator") return;
    const id = node.id as AstNode | undefined;
    if (id?.type !== "Identifier" || id.name !== "POL_APPS") return;
    const init = unwrapExpr(node.init);
    if (init?.type !== "ArrayExpression") return;
    for (const el of (init.elements as unknown[] | undefined) ?? []) {
      const name = staticStringValue(el);
      if (name !== undefined) out.add(name);
    }
  });
  return out;
}

function checkShippedIcons(root: string): string[] {
  const marketDir = join(root, "market");
  if (!statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const artSet: ReadonlySet<string> = new Set(APP_ART);
  const seen = new Map<string, string>();
  const problems: string[] = [];
  for (const sub of readdirSync(marketDir).sort()) {
    const pkgJsonPath = join(marketDir, sub, "package.json");
    if (!statSync(pkgJsonPath, { throwIfNoEntry: false })?.isFile()) continue;
    const raw = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      pol?: { name?: string; icon?: string };
    };
    if (!raw.pol || typeof raw.pol.icon !== "string") continue;
    const id = raw.pol.name ?? sub;
    const icon = raw.pol.icon;
    if (HOME_APP_MARKS.has(icon)) {
      problems.push(
        `market/${sub}/package.json: icon "${icon}" is reserved for home built-in apps — Fix: pick an unused APP_ART picture from packages/contract/src/market.ts`,
      );
      continue;
    }
    if (!artSet.has(icon)) {
      problems.push(
        `market/${sub}/package.json: built-in market app icon "${icon}" is not in APP_ART — Fix: pick an unused APP_ART picture from packages/contract/src/market.ts`,
      );
      continue;
    }
    const owner = seen.get(icon);
    if (owner !== undefined) {
      problems.push(
        `market/${sub}/package.json: icon "${icon}" is already used by built-in market app "${owner}" — Fix: pick an unused APP_ART picture from packages/contract/src/market.ts`,
      );
    } else {
      seen.set(icon, id);
    }
  }
  return problems;
}

function loadEnPack(root: string): EnPack {
  const packPath = join(root, EN_PACK_PATH);
  if (!statSync(packPath, { throwIfNoEntry: false })?.isFile()) return {};
  return JSON.parse(readFileSync(packPath, "utf8")) as EnPack;
}

function resolveEnText(pack: EnPack, domain: string, src: string, ctx: string): string {
  if (src === "") return "";
  const key = localeHashId(src, ctx);
  return pack[domain]?.[key] ?? pack.os?.[key] ?? src;
}

function discoverAppFeatures(root: string): AppFeature[] {
  const marketDir = join(root, "market");
  if (!statSync(marketDir, { throwIfNoEntry: false })?.isDirectory()) return [];
  const bundled = discoverBundledModules(root);
  const enPack = loadEnPack(root);
  const apps: AppFeature[] = [];
  for (const sub of readdirSync(marketDir).sort()) {
    const pkgJsonPath = join(marketDir, sub, "package.json");
    if (!statSync(pkgJsonPath, { throwIfNoEntry: false })?.isFile()) continue;
    const raw = JSON.parse(readFileSync(pkgJsonPath, "utf8")) as {
      name?: string;
      pol?: {
        name?: string;
        title?: string;
        summary?: string;
        category?: string;
        for?: string[];
        default?: boolean;
      };
    };
    if (!raw.pol) continue;
    const id = raw.pol.name ?? sub;
    const rawCategory = raw.pol.category ?? "";
    apps.push({
      id,
      package: raw.name ?? `@pol-market/${id}`,
      route: `/${id}`,
      title: resolveEnText(enPack, id, raw.pol.title ?? "", "manifest.name"),
      summary: resolveEnText(enPack, id, raw.pol.summary ?? "", "manifest.about"),
      category: CATEGORY_EN[rawCategory] ?? rawCategory,
      audience: [...(raw.pol.for ?? ["resident"])],
      defaultInstalled: raw.pol.default === true,
      bundledClient: bundled.client.has(id),
      offlineReady: true,
    });
  }
  return apps.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Build the authoritative `FeatureMap` from `root`'s shell plugins and `market/*` manifests. */
export function buildFeatureMap(root: string): FeatureMap {
  return {
    shell: discoverShellFeatures(root),
    apps: discoverAppFeatures(root),
  };
}

/** Verify `docs/feature-map.json` matches the live routes, slots, and workshop manifests in `root`. */
export function check(root: string, write = false): string[] {
  const expected = buildFeatureMap(root);
  const mapFile = join(root, FEATURE_MAP_PATH);
  if (write) {
    mkdirSync(dirname(mapFile), { recursive: true });
    writeFileSync(mapFile, `${JSON.stringify(expected, null, 2)}\n`);
    return [];
  }
  if (!statSync(mapFile, { throwIfNoEntry: false })?.isFile()) {
    return [
      `${FEATURE_MAP_PATH}: missing structured feature map — Fix: run 'node scripts/check-features.ts --write' to generate ${FEATURE_MAP_PATH}`,
    ];
  }
  let actual: FeatureMap;
  try {
    actual = JSON.parse(readFileSync(mapFile, "utf8")) as FeatureMap;
  } catch {
    return [`${FEATURE_MAP_PATH}: invalid JSON — Fix: run 'node scripts/check-features.ts --write' to regenerate ${FEATURE_MAP_PATH}`];
  }

  const problems: string[] = [];
  const actualShellBySrc = new Map((actual.shell ?? []).map((s) => [s.source, s]));
  const expectedShellBySrc = new Map(expected.shell.map((s) => [s.source, s]));

  for (const [src, exp] of expectedShellBySrc) {
    const act = actualShellBySrc.get(src);
    if (!act) {
      problems.push(
        `${FEATURE_MAP_PATH}: shell feature "${exp.package}" (${src}) is missing — Fix: run 'node scripts/check-features.ts --write' to sync ${FEATURE_MAP_PATH}`,
      );
      continue;
    }
    if (JSON.stringify(act) !== JSON.stringify(exp)) {
      problems.push(
        `${FEATURE_MAP_PATH}: shell feature "${exp.package}" (${src}) drifted from source routes/slots — Fix: run 'node scripts/check-features.ts --write'`,
      );
    }
  }
  for (const src of actualShellBySrc.keys()) {
    if (!expectedShellBySrc.has(src)) {
      problems.push(
        `${FEATURE_MAP_PATH}: stale shell feature "${src}" no longer registers layout.page — Fix: run 'node scripts/check-features.ts --write'`,
      );
    }
  }

  const bundled = discoverBundledModules(root);
  const deviceBundled = discoverDeviceMarketModules(root);
  const shippedRoutes = discoverShippedRoutes(root);
  const upgradeApps = discoverUpgradeApps(root);
  const actualApps = new Map((actual.apps ?? []).map((a) => [a.id, a]));
  const expectedApps = new Map(expected.apps.map((a) => [a.id, a]));
  for (const [id, exp] of expectedApps) {
    const hasClientDir = statSync(join(root, `market/${id}/src/client/index.ts`), { throwIfNoEntry: false })?.isFile() === true;
    if (hasClientDir && !bundled.main.has(id)) {
      problems.push(
        `market/${id}/src/index.ts: dual-surface app main module is not registered in packages/bundle-page/src/modules.ts — Fix: add "@pol-market/${id}" to pageModules`,
      );
    }
    if (hasClientDir && !exp.bundledClient) {
      problems.push(
        `market/${id}/src/client/index.ts: client plugin is not registered in packages/bundle-page/src/modules.ts — Fix: add "@pol-market/${id}/client" to pageModules`,
      );
    }
    if (deviceBundled !== undefined && !deviceBundled.has(id)) {
      problems.push(
        `market/${id}/src/index.ts: built-in market app is not registered in packages/bundle-device/src/modules.ts — Fix: add "@pol-market/${id}" to marketObjectModules and packages/bundle-device/package.json`,
      );
    }
    if (shippedRoutes !== undefined && !shippedRoutes.has(id)) {
      problems.push(
        `market/${id}/package.json: built-in market app "${id}" is missing from SHIPPED_APPS in packages/contract/src/routes.ts — Fix: add ["${id}", "<title>"] to SHIPPED_APPS`,
      );
    }
    if (upgradeApps !== undefined && !upgradeApps.has(id)) {
      problems.push(
        `market/${id}/package.json: built-in market app "${id}" is missing from POL_APPS in packages/upgrade/src/records.ts — Fix: add "${id}" to POL_APPS`,
      );
    }
    const act = actualApps.get(id);
    if (!act) {
      problems.push(
        `${FEATURE_MAP_PATH}: workshop app "${id}" is missing from feature map — Fix: run 'node scripts/check-features.ts --write'`,
      );
      continue;
    }
    if (JSON.stringify(act) !== JSON.stringify(exp)) {
      problems.push(
        `${FEATURE_MAP_PATH}: workshop app "${id}" metadata drifted from market/${id}/package.json — Fix: run 'node scripts/check-features.ts --write'`,
      );
    }
  }
  for (const id of actualApps.keys()) {
    if (!expectedApps.has(id)) {
      problems.push(
        `${FEATURE_MAP_PATH}: stale workshop app "${id}" no longer exists under market/ — Fix: run 'node scripts/check-features.ts --write'`,
      );
    }
  }
  problems.push(...checkShippedIcons(root));

  return problems;
}

if (import.meta.main) {
  const root = join(import.meta.dirname, "..");
  const write = process.argv.includes("--write");
  const problems = check(root, write);
  if (write) {
    const map = buildFeatureMap(root);
    console.log(`wrote ${FEATURE_MAP_PATH}: ${map.shell.length} shell surfaces, ${map.apps.length} workshop apps`);
    process.exit(0);
  }
  for (const p of problems) console.error(`BAD ${p}`);
  if (problems.length > 0) process.exit(1);
  console.log(`ok  ${FEATURE_MAP_PATH} matches all shell routes and workshop apps`);
}
