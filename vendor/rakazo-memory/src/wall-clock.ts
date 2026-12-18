// Adapted from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407 (packages/core/src/primitives/time.ts):
// implemented pure wallClock and validTimezoneOrUtc using built-in Intl.DateTimeFormat without cron dependencies.

export function validTimezoneOrUtc(timezone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format();
    return timezone;
  } catch {
    return "UTC";
  }
}

/** The local date and time of `instant` in `timezone`. */
export function wallClock(instant: Date, timezone = "UTC"): string {
  const zone = validTimezoneOrUtc(timezone);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(instant);
  const values = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") values.set(part.type, part.value);
  }
  const year = values.get("year") ?? "0000";
  const month = values.get("month") ?? "01";
  const day = values.get("day") ?? "01";
  const hour = values.get("hour") ?? "00";
  const minute = values.get("minute") ?? "00";
  const second = values.get("second") ?? "00";
  return `${year}-${month}-${day}T${hour}:${minute}:${second}`;
}
