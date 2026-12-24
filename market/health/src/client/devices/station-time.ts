import { clockOpts, fmt } from "@pol/locale/words";

const DAY = { year: "numeric", month: "short", day: "numeric" } as const;

export const tested = (at: number, tz: number, style: "day" | "minute" | "clock" = "day"): string =>
  fmt.dateTime(at + tz * 60_000, {
    ...(style === "clock" ? {} : DAY),
    ...(style === "day" ? {} : clockOpts()),
    timeZone: "UTC",
  });
