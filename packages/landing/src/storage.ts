// Storage helpers, visit tracking, retry-once guard, and city resolution for @pol/landing.
// Uses pol.* keys with a one-time fallback read of legacy sibian-os:* keys on boot.

export const KEYS = {
  city: "pol.city",
  langs: "pol.langs",
  l10nOs: "pol.l10n-os",
  l10n: "pol.l10n",
  citySeed: "pol.city-seed",
  visits: "pol.visits",
  landedDay: "pol.landed-day",
  bootRetry: "pol.boot-retry",
} as const;

export const LEGACY_KEYS = {
  langs: "sibian-os:langs",
  /** V0.2's older one language, "zh" or "en", read as @pol/locale reads it. */
  lang: "sibian-os:lang",
  l10nOs: "sibian-os:l10n-os",
  l10n: "sibian-os:l10n",
  citySeed: "sibian-os:city-seed",
  visits: "sibian-os:visits",
  landedDay: "sibian-os:landed-day",
} as const;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface PolCity {
  readonly did: string;
  readonly name: string;
}

export interface Where {
  readonly seed: number;
  readonly grow: number;
  name: string;
  readonly device: boolean;
}

export interface VisitState {
  readonly seed: number;
  readonly visits: number;
  readonly firstToday: boolean;
}

/** Medium city density beyond the base 28 residential buildings until pol.city tracks resident count. */
const CITY_GROW = 20;

export function safeStorage(kind: "localStorage" | "sessionStorage"): StorageLike | undefined {
  try {
    return globalThis[kind];
  } catch {
    return undefined;
  }
}

function getItem(storage: StorageLike | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function setItem(storage: StorageLike | undefined, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // Storage may be unavailable or full; fall back to session-only defaults.
  }
}

function removeItem(storage: StorageLike | undefined, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Ignore storage removal failures.
  }
}

/** Reads `key` first, falling back once to `legacyKey` if `key` is absent. */
export function readWithLegacy(storage: StorageLike | undefined, key: string, legacyKey?: string): string | null {
  const current = getItem(storage, key);
  if (current !== null) return current;
  if (!legacyKey) return null;
  return getItem(storage, legacyKey);
}

/** Reads `key`, migrating a legacy value from `legacyKey` into `key` once on boot when present. */
export function migrateOnce(storage: StorageLike | undefined, key: string, legacyKey: string): string | null {
  const current = getItem(storage, key);
  if (current !== null) return current;
  const legacy = getItem(storage, legacyKey);
  if (legacy !== null) setItem(storage, key, legacy);
  return legacy;
}

/** Reads `key` (or `legacyKey` on first boot), computes the next value, and persists it under `key`. */
export function remember(
  storage: StorageLike | undefined,
  key: string,
  legacyKey: string | undefined,
  next: (previous: string | null) => string,
): string {
  const old = readWithLegacy(storage, key, legacyKey);
  const value = next(old);
  setItem(storage, key, value);
  return value;
}

/** Parses JSON stored under `key` (with optional legacy fallback), returning null on invalid data. */
export function readJson(storage: StorageLike | undefined, key: string, legacyKey?: string): unknown {
  const raw = readWithLegacy(storage, key, legacyKey);
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed;
  } catch {
    return null;
  }
}

/** Reads the cached city record written by apps/web (`pol.city`). */
export function readPolCity(storage: StorageLike | undefined): PolCity | null {
  const raw = readJson(storage, KEYS.city);
  if (!raw || typeof raw !== "object") return null;
  const did = "did" in raw && typeof raw.did === "string" ? raw.did : "";
  if (!did) return null;
  const name = "name" in raw && typeof raw.name === "string" ? raw.name : "";
  return { did, name };
}

/** Deterministic FNV-1a seed from a city DID so the same city renders identically on every device. */
export function seedOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h | 1) >>> 0;
}

/** Reads and updates device seed, visit count, and first-opening-today flag. */
export function readVisitState(storage: StorageLike | undefined, now: Date = new Date()): VisitState {
  const seed = Number(remember(storage, KEYS.citySeed, LEGACY_KEYS.citySeed, (o) => o || String(1 + Math.floor(Math.random() * 2 ** 30))));
  const visits = Number(remember(storage, KEYS.visits, LEGACY_KEYS.visits, (o) => String(Number(o || 0) + 1)));
  const today = now.toDateString();
  let lastDay = "";
  remember(storage, KEYS.landedDay, LEGACY_KEYS.landedDay, (o) => {
    lastDay = o || "";
    return today;
  });
  return {
    seed: Number.isFinite(seed) && seed > 0 ? seed : 1,
    visits: Number.isFinite(visits) && visits > 0 ? visits : 1,
    firstToday: visits === 1 || lastDay !== today,
  };
}

/** Resolves which city the landing animation descends onto: pol's cached city, else the device's own growing city. */
export function resolveWhere(storage: StorageLike | undefined, visit: VisitState): Where {
  const kept = readPolCity(storage);
  if (kept) return { seed: seedOf(kept.did), grow: CITY_GROW, name: kept.name, device: false };
  return { seed: visit.seed, grow: visit.visits, name: "", device: true };
}

export interface RetryGuard {
  /** Schedules a single automatic reload on transient boot failure; returns true if reloading. */
  retryOnce(): boolean;
  /** Clears the retry marker after a successful boot. */
  clearRetry(): void;
}

/** Guards transient boot/chunk failures with at most one automatic reload per tab session. */
export function createRetryGuard(
  session: StorageLike | undefined = safeStorage("sessionStorage"),
  reload: () => void = () => globalThis.location?.reload(),
  delayMs = 600,
): RetryGuard {
  return {
    retryOnce(): boolean {
      let alreadyTried = false;
      if (!session) {
        alreadyTried = true;
      } else {
        try {
          alreadyTried = session.getItem(KEYS.bootRetry) === "1";
          session.setItem(KEYS.bootRetry, "1");
        } catch {
          alreadyTried = true;
        }
      }
      if (!alreadyTried) setTimeout(reload, delayMs);
      return !alreadyTried;
    },
    clearRetry(): void {
      removeItem(session, KEYS.bootRetry);
    },
  };
}
