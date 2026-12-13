const reserved = new Set([
  "json",
  "dry-run",
  "local",
  "no-local",
  "daemon",
  "no-daemon",
  "schema",
  "list",
  "yes",
  "help",
  "dir",
  "city",
  "pass",
  "input",
  "out",
  "idempotency-key",
  "fields",
  "max-items",
  "read-timeout-ms",
  "version",
  "profile",
]);

export const DEFAULT_READ_TIMEOUT_MS = 10_000;
export const MAX_READ_TIMEOUT_MS = 60_000;
export const READ_TIMEOUT_HINT = `expects a whole number of milliseconds from 1 to ${MAX_READ_TIMEOUT_MS}.`;

export function readTimeoutValue(raw: string | number): number | undefined {
  if (typeof raw === "string" && !/^\d+$/.test(raw.trim())) return undefined;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= MAX_READ_TIMEOUT_MS ? value : undefined;
}

export function toKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function commandFlag(name: string): string {
  const key = toKebab(name);
  return reserved.has(key) || key.startsWith("arg-") ? `--arg-${key}` : `--${key}`;
}
