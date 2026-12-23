import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const DEFAULT_WORKSPACE_PREFIXES = ["apps/", "packages/", "market/", "vendor/"] as const;
const NODE_MODULES_SEGMENT = /(?:^|\/)node_modules(?:\/|$)/;

function isPlainObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function collectWorkspaceMatchers(rootEntry: unknown): {
  readonly exact: ReadonlySet<string>;
  readonly prefixes: readonly string[];
} {
  const prefixes = new Set<string>(DEFAULT_WORKSPACE_PREFIXES);
  const exact = new Set<string>([""]);
  if (isPlainObject(rootEntry) && Array.isArray(rootEntry.workspaces)) {
    for (const item of rootEntry.workspaces) {
      if (typeof item !== "string") continue;
      const cleaned = item.replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
      if (cleaned.endsWith("/*")) {
        prefixes.add(cleaned.slice(0, -1));
      } else if (cleaned.endsWith("/**")) {
        prefixes.add(cleaned.slice(0, -2));
      } else if (cleaned !== "") {
        exact.add(cleaned);
      }
    }
  }
  return { exact, prefixes: [...prefixes] };
}

function isWorkspacePackageEntry(
  key: string,
  entry: Readonly<Record<string, unknown>>,
  matchers: { readonly exact: ReadonlySet<string>; readonly prefixes: readonly string[] },
): boolean {
  if (key === "" || entry.link === true) return true;
  if (NODE_MODULES_SEGMENT.test(key)) return false;
  if (matchers.exact.has(key)) return true;
  return matchers.prefixes.some((prefix) => key.startsWith(prefix));
}

function canonicalizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeValue(item));
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizeValue(value[key]);
    }
    return sorted;
  }
  return value;
}

export function normalizeLockfileForDeps(rawJson: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return rawJson;
  }
  if (!isPlainObject(parsed) || !isPlainObject(parsed.packages)) {
    return rawJson;
  }

  const packages = parsed.packages;
  const matchers = collectWorkspaceMatchers(packages[""]);
  const normalizedPackages: Record<string, unknown> = {};

  for (const pkgKey of Object.keys(packages).sort()) {
    const entry = packages[pkgKey];
    if (isPlainObject(entry) && isWorkspacePackageEntry(pkgKey, entry, matchers)) {
      const copy: Record<string, unknown> = {};
      for (const field of Object.keys(entry).sort()) {
        if (field === "version") continue;
        copy[field] = canonicalizeValue(entry[field]);
      }
      normalizedPackages[pkgKey] = copy;
    } else {
      normalizedPackages[pkgKey] = canonicalizeValue(entry);
    }
  }

  const top: Record<string, unknown> = {};
  for (const topKey of Object.keys(parsed).sort()) {
    top[topKey] = topKey === "packages" ? normalizedPackages : canonicalizeValue(parsed[topKey]);
  }
  return JSON.stringify(top);
}

export function externalLockfileDigest(rawJson: string): string {
  return createHash("sha256").update(normalizeLockfileForDeps(rawJson)).digest("hex");
}

if (import.meta.main) {
  const target = process.argv[2] ?? "package-lock.json";
  const raw = readFileSync(target, "utf8");
  console.log(externalLockfileDigest(raw));
}
