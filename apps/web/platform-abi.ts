import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

const WORKSPACE_ROOT = resolve(import.meta.dirname, "..", "..");

const ABI_PACKAGE_DIRS = [
  "packages/zu",
  "packages/contract",
  "packages/app-kit",
  "packages/health-kit",
  "packages/locale",
  "packages/qr",
  "packages/svc-kit",
  "packages/ui",
  "packages/client/ui-kit",
] as const;

const EXCLUDED_SPECIFIERS: ReadonlySet<string> = new Set([
  "@pol/app-kit/platform",
  "@pol/app-kit/testing",
  "@pol/svc-kit",
  "@pol/svc-kit/archive-materials",
  "@pol/ui/modules",
  "@pol/ui/release",
  "@pol/ui/renderer",
  "@pol/ui/testing",
  "@pol/ui-kit/pdf.worker",
]);

const BASELINE_SPECIFIERS = [
  "cordis",
  "@deepseek-ai/cordis",
  "react",
  "react/jsx-runtime",
  "react-dom",
  "react-dom/client",
  "zod",
  "@tanstack/react-virtual",
  "@deepseek-ai/dsh-client-store",
  "@deepseek-ai/dsh-client-ui-slots",
] as const;

interface PackageManifest {
  readonly name: string;
  readonly exports?: string | Readonly<Record<string, unknown>>;
}

function expandWildcardExport(pkgDir: string, pkgName: string, subKey: string, target: string): string[] {
  if (!target.startsWith("./")) return [];
  const fullPattern = resolve(pkgDir, target);
  const baseDir = dirname(fullPattern);
  const filePattern = fullPattern.slice(baseDir.length + 1);
  const escaped = filePattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "([^/]+)");
  const matcher = new RegExp(`^${escaped}$`);
  const out: string[] = [];
  for (const name of readdirSync(baseDir).sort()) {
    const match = matcher.exec(name);
    if (!match?.[1]) continue;
    const expanded = `${pkgName}/${subKey.slice(2).replace("*", match[1])}`;
    if (!expanded.endsWith(".css") && !EXCLUDED_SPECIFIERS.has(expanded)) out.push(expanded);
  }
  return out;
}

function packageSpecifiers(relDir: string): string[] {
  const pkgDir = join(WORKSPACE_ROOT, relDir);
  const manifest = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as PackageManifest;
  const out: string[] = [];
  const rawExports = manifest.exports;
  if (typeof rawExports === "string") {
    if (!rawExports.endsWith(".css") && !EXCLUDED_SPECIFIERS.has(manifest.name)) out.push(manifest.name);
    return out;
  }
  if (!rawExports || typeof rawExports !== "object") return out;
  for (const [subKey, target] of Object.entries(rawExports)) {
    if (subKey.endsWith(".css")) continue;
    if (subKey.includes("*")) {
      if (typeof target === "string") out.push(...expandWildcardExport(pkgDir, manifest.name, subKey, target));
      continue;
    }
    const spec = subKey === "." ? manifest.name : `${manifest.name}/${subKey.slice(2)}`;
    if (!spec.endsWith(".css") && !EXCLUDED_SPECIFIERS.has(spec)) out.push(spec);
  }
  return out;
}

function deriveSpecifiers(): readonly string[] {
  const specs = new Set<string>(BASELINE_SPECIFIERS);
  for (const relDir of ABI_PACKAGE_DIRS) {
    for (const spec of packageSpecifiers(relDir)) specs.add(spec);
  }
  return [...specs].sort();
}

const DERIVED_SPECIFIERS: readonly string[] = deriveSpecifiers();

/** Fixed set of module specifiers shared by the Pol web shell with dynamic DSH plugins (ABI v1). */
export const WEB_PLATFORM_SPECIFIERS: ReadonlySet<string> = new Set(DERIVED_SPECIFIERS);

const localRequire = createRequire(import.meta.url);

function isResolvableInWeb(specifier: string): boolean {
  if (specifier.startsWith("@pol/")) return true;
  try {
    localRequire.resolve(specifier);
    return true;
  } catch {
    return false;
  }
}

/** Sorted subset of `WEB_PLATFORM_SPECIFIERS` resolvable in `apps/web` for emitting shell virtual adapters. */
export const WEB_PLATFORM_RUNTIME_SPECIFIERS: readonly string[] = Object.freeze(
  DERIVED_SPECIFIERS.filter((specifier) => isResolvableInWeb(specifier)),
);
