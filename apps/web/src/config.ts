export const DEV_DIRECTORY = "http://127.0.0.1:4101";
export const DEV_CITY_INDEX = "http://127.0.0.1:4103/cities";
export const DEV_CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const DIRECTORY_KEPT = "pol.directory";
export const DIRECTORY_RELOAD_KEPT = "pol.directory-reload";

export interface RuntimePolConfig {
  readonly did?: string;
  readonly directory?: string;
  readonly cityIndex?: string;
}

export interface ConfigEnv {
  readonly VITE_DIRECTORY?: string | undefined;
  readonly VITE_CITY?: string | undefined;
  readonly VITE_CITY_INDEX?: string | undefined;
  readonly DEV?: boolean | undefined;
}

export interface ConfigSource {
  readonly runtime?: RuntimePolConfig | undefined;
  readonly env?: ConfigEnv | undefined;
  readonly storage?: Pick<Storage, "getItem"> | undefined;
  readonly session?: Pick<Storage, "getItem"> | undefined;
  readonly hostname?: string | undefined;
}

export interface ResolvedConfig {
  readonly directory: string | undefined;
  readonly cityIndex: string | undefined;
  readonly explicitCityIndex: string | undefined;
  readonly city: string | undefined;
  readonly dev: boolean;
  readonly local: boolean;
  readonly usedLocalDefault: boolean;
  readonly hasExplicitEnvDirectory: boolean;
}

function nonEmpty(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function validDirectoryUrl(value: unknown): string | undefined {
  const text = nonEmpty(value);
  if (!text) return undefined;
  try {
    const url = new URL(text);
    if (url.protocol !== "https:" && url.protocol !== "http:") return undefined;
    return text.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

export function isLocalHostname(hostname: string | undefined): boolean {
  if (!hostname) return false;
  const lower = hostname.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]" || lower.endsWith(".localhost");
}

export function readRuntimeConfig(
  doc: Pick<Document, "getElementById"> | null | undefined = typeof document === "undefined" ? undefined : document,
): RuntimePolConfig {
  const raw = doc?.getElementById("pol-config")?.textContent;
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const record = parsed as Record<string, unknown>;
    const did = nonEmpty(record.did);
    const directory = validDirectoryUrl(record.directory);
    const cityIndex = validDirectoryUrl(record.cityIndex);
    return {
      ...(did ? { did } : {}),
      ...(directory ? { directory } : {}),
      ...(cityIndex ? { cityIndex } : {}),
    };
  } catch {
    return {};
  }
}

export function readCachedDirectory(storage: Pick<Storage, "getItem"> | undefined): string | undefined {
  if (!storage) return undefined;
  try {
    const direct = validDirectoryUrl(storage.getItem(DIRECTORY_KEPT));
    if (direct) return direct;
    const cityRaw = storage.getItem("pol.city");
    if (!cityRaw) return undefined;
    const parsed: unknown = JSON.parse(cityRaw);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return validDirectoryUrl((parsed as Record<string, unknown>).directory);
    }
  } catch {}
  return undefined;
}

export function readSessionDirectory(session: Pick<Storage, "getItem"> | undefined): string | undefined {
  if (!session) return undefined;
  try {
    return validDirectoryUrl(session.getItem(DIRECTORY_RELOAD_KEPT));
  } catch {
    return undefined;
  }
}

export function rememberDirectory(storage: Pick<Storage, "setItem"> | undefined, directory: string | undefined): void {
  const valid = validDirectoryUrl(directory);
  if (!storage || !valid) return;
  try {
    storage.setItem(DIRECTORY_KEPT, valid);
  } catch {}
}

export interface DirectorySyncOptions {
  readonly askedDirectory: unknown;
  readonly activeDirectory: string | undefined;
  readonly hasExplicitEnvDirectory: boolean;
  readonly storage?: Pick<Storage, "setItem"> | undefined;
  readonly session?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | undefined;
}

export function clearDirectoryReloadGuard(
  session: Pick<Storage, "getItem" | "removeItem"> | undefined,
  activeDirectory: string | undefined,
): void {
  const valid = validDirectoryUrl(activeDirectory);
  if (!session || !valid) return;
  try {
    if (session.getItem(DIRECTORY_RELOAD_KEPT) === valid) {
      session.removeItem(DIRECTORY_RELOAD_KEPT);
    }
  } catch {}
}

export function syncAskedDirectory(options: DirectorySyncOptions): boolean {
  const askedDir = validDirectoryUrl(options.askedDirectory);
  if (!askedDir) return false;

  rememberDirectory(options.storage, askedDir);

  const activeDir = validDirectoryUrl(options.activeDirectory);
  if (activeDir === undefined || options.hasExplicitEnvDirectory) {
    return false;
  }

  if (askedDir === activeDir) {
    clearDirectoryReloadGuard(options.session, askedDir);
    return false;
  }

  let previousTarget: string | null = null;
  if (options.session) {
    try {
      previousTarget = options.session.getItem(DIRECTORY_RELOAD_KEPT);
    } catch {}
  }
  if (previousTarget === askedDir) {
    return false;
  }

  let guarded = false;
  if (options.session) {
    try {
      options.session.setItem(DIRECTORY_RELOAD_KEPT, askedDir);
      guarded = options.session.getItem(DIRECTORY_RELOAD_KEPT) === askedDir;
    } catch {}
  }

  return guarded;
}

export function cityIndexFor(directory: string, explicitCityIndex?: string, useDevDefault = false): string {
  if (explicitCityIndex) return explicitCityIndex;
  if (useDevDefault && directory === DEV_DIRECTORY) return DEV_CITY_INDEX;
  return `${directory.replace(/\/+$/, "")}/cities`;
}

export function resolveConfig(source: ConfigSource): ResolvedConfig {
  const dev = source.env?.DEV === true;
  const local = isLocalHostname(source.hostname);
  const runtimeDid = nonEmpty(source.runtime?.did);
  const runtimeDir = validDirectoryUrl(source.runtime?.directory);
  const runtimeIndex = validDirectoryUrl(source.runtime?.cityIndex);
  const envDid = nonEmpty(source.env?.VITE_CITY);
  const envDir = validDirectoryUrl(source.env?.VITE_DIRECTORY);
  const envIndex = validDirectoryUrl(source.env?.VITE_CITY_INDEX);
  const cachedDir = readCachedDirectory(source.storage) ?? readSessionDirectory(source.session);

  const city = runtimeDid ?? envDid ?? (dev ? DEV_CITY : undefined);
  const explicitCityIndex = runtimeIndex ?? envIndex;
  const knownDirectory = runtimeDir ?? envDir ?? cachedDir;
  const usedLocalDefault = knownDirectory === undefined && dev;
  const directory = knownDirectory ?? (usedLocalDefault ? DEV_DIRECTORY : undefined);
  const useDevCityIndex = dev && runtimeDir === undefined && envDir === undefined && directory === DEV_DIRECTORY;
  const cityIndex = directory !== undefined ? cityIndexFor(directory, explicitCityIndex, useDevCityIndex) : explicitCityIndex;

  return {
    directory,
    cityIndex,
    explicitCityIndex,
    city,
    dev,
    local,
    usedLocalDefault,
    hasExplicitEnvDirectory: runtimeDir === undefined && envDir !== undefined,
  };
}

export interface DirectoryFallbackOptions {
  readonly initial: string | undefined;
  readonly asked?: { readonly directory?: unknown } | undefined;
  readonly inFlight?: Promise<{ readonly directory?: unknown } | undefined> | undefined;
  readonly fetchCity: () => Promise<{ readonly directory?: unknown } | undefined>;
  readonly allowLocalFallback: boolean;
  readonly sleep: (ms: number) => Promise<void>;
}

export async function resolveDirectory(
  options: DirectoryFallbackOptions,
): Promise<{ readonly directory: string; readonly usedLocalDefault: boolean }> {
  const initial = validDirectoryUrl(options.initial);
  if (initial) return { directory: initial, usedLocalDefault: false };

  const fromAsked = validDirectoryUrl(options.asked?.directory);
  if (fromAsked) return { directory: fromAsked, usedLocalDefault: false };

  if (options.inFlight) {
    const first = validDirectoryUrl((await options.inFlight)?.directory);
    if (first) return { directory: first, usedLocalDefault: false };
    if (options.allowLocalFallback) return { directory: DEV_DIRECTORY, usedLocalDefault: true };
  }

  for (let wait = 1000; ; wait = Math.min(wait * 2, 8000)) {
    const res = await options.fetchCity();
    const discovered = validDirectoryUrl(res?.directory);
    if (discovered) return { directory: discovered, usedLocalDefault: false };
    if (options.allowLocalFallback) return { directory: DEV_DIRECTORY, usedLocalDefault: true };
    await options.sleep(wait);
  }
}

const initialStorage = ((): Pick<Storage, "getItem"> | undefined => {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
})();

const initialSession = ((): Pick<Storage, "getItem"> | undefined => {
  try {
    return globalThis.sessionStorage;
  } catch {
    return undefined;
  }
})();

const resolved = resolveConfig({
  runtime: readRuntimeConfig(),
  env: {
    VITE_DIRECTORY: import.meta.env.VITE_DIRECTORY,
    VITE_CITY: import.meta.env.VITE_CITY,
    VITE_CITY_INDEX: import.meta.env.VITE_CITY_INDEX,
    DEV: import.meta.env.DEV,
  },
  storage: initialStorage,
  session: initialSession,
  hostname: typeof location === "undefined" ? undefined : location.hostname,
});

export const DIRECTORY: string | undefined = resolved.directory;
export const CITY_INDEX: string | undefined = resolved.cityIndex;
export const EXPLICIT_CITY_INDEX: string | undefined = resolved.explicitCityIndex;
export const HOST: string = typeof location === "undefined" ? "" : location.origin;
export const CITY: string | undefined = resolved.city;
export const DEV: boolean = resolved.dev;
export const LOCAL_HOST: boolean = resolved.local;
export const USED_LOCAL_DEFAULT: boolean = resolved.usedLocalDefault;
export const HAS_EXPLICIT_ENV_DIRECTORY: boolean = resolved.hasExplicitEnvDirectory;
