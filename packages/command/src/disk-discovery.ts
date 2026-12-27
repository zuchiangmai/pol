import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { podRecordFileName, podScope } from "@pol/contract/pod";
import { cacheCityResolution, cliAppsFile, readActiveDid } from "./config-store.ts";

export interface ResolvedCityInfo {
  readonly did: string;
  readonly label: string;
  readonly origin?: string;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isRegularFile(path: string): boolean {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(st && !st.isSymbolicLink() && st.isFile());
}

export function readSavedCity(dataDir: string): ResolvedCityInfo | undefined {
  const file = join(dataDir, "cli-city.json");
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { did?: unknown; label?: unknown; origin?: unknown };
    if (typeof raw.did !== "string" || raw.did === "") return undefined;
    return {
      did: raw.did,
      label: typeof raw.label === "string" && raw.label !== "" ? raw.label : raw.did,
      ...(typeof raw.origin === "string" && raw.origin !== "" ? { origin: raw.origin } : {}),
    };
  } catch {
    return undefined;
  }
}

export function localCity(candidate: string, dataDir: string): ResolvedCityInfo {
  const saved = readSavedCity(dataDir);
  if (!candidate) return saved ?? { did: "", label: "Polis" };
  if (candidate === saved?.did) return saved;
  if (!candidate.startsWith("http://") && !candidate.startsWith("https://")) return { did: candidate, label: candidate };
  const origin = new URL(candidate).origin;
  if (saved?.origin === origin) return saved;
  return cacheCityResolution(dataDir, { did: "", label: origin, origin });
}

function hasListing(recordsDbPath: string): boolean {
  if (!isRegularFile(recordsDbPath)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(recordsDbPath, { readOnly: true });
    const row = db.prepare("SELECT 1 AS ok FROM records WHERE type IN ('app/listing','city/role') LIMIT 1").get();
    return row !== undefined;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

/** Checks whether `dataDir` contains persisted third-party apps or local listings and city roles affecting the app catalog. */
export function hasMarketplaceStateOnDisk(dataDir: string, rawCity?: string): boolean {
  const city = localCity(rawCity?.trim() || process.env.POL_CITY?.trim() || "", dataDir).did;
  const scope = podScope(readActiveDid(dataDir), city, false);
  for (const key of new Set([scope.appsKey, podScope(scope.did, city, true).appsKey])) {
    if (!key) continue;
    const cliAppsPath = join(dataDir, cliAppsFile(key));
    if (!isRegularFile(cliAppsPath)) continue;
    try {
      const parsed = JSON.parse(readFileSync(cliAppsPath, "utf8")) as { apps?: unknown };
      if (
        Array.isArray(parsed.apps) &&
        parsed.apps.some((entry) => isPlainRecord(entry) && typeof entry.publisher === "string" && entry.publisher !== "pol")
      ) {
        return true;
      }
    } catch {}
  }
  return hasListing(join(dataDir, podRecordFileName(scope.store.name))) || hasListing(join(dataDir, podRecordFileName("pol-records")));
}
