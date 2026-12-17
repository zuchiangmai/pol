const TIME_KEY = /^(start|end|at|date|time|due|deadline)$|(At|_at|Time|Since)$/;
const ZONE_KEYS = ["tz", "timezone", "timeZone", "zone"] as const;
const EARLIEST_MS = Date.UTC(2000, 0, 1);
const LATEST_MS = Date.UTC(2100, 0, 1);

function validZone(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return value;
  } catch {
    return undefined;
  }
}

function formatAt(ms: number, zone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(ms)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} (${parts.weekday}) ${parts.hour}:${parts.minute} ${zone}`;
}

export function readableTimes(value: unknown, zone = "UTC"): unknown {
  if (Array.isArray(value)) return value.map((item) => readableTimes(item, zone));
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const own = ZONE_KEYS.map((key) => validZone(record[key])).find((found) => found !== undefined) ?? zone;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(record)) {
    const isTime = typeof field === "number" && Number.isInteger(field) && field >= EARLIEST_MS && field < LATEST_MS && TIME_KEY.test(key);
    out[key] = isTime ? formatAt(field, own) : readableTimes(field, own);
  }
  return out;
}
