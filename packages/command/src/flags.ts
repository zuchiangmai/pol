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
  "version",
  "profile",
]);

export function toKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

export function commandFlag(name: string): string {
  const key = toKebab(name);
  return reserved.has(key) || key.startsWith("arg-") ? `--arg-${key}` : `--${key}`;
}
