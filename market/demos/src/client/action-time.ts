import { formatEventTime } from "@pol/app-kit";
import { scheduleZone, wholeDays } from "@pol/ui-kit/generative";
import type { CardForm } from "../interaction-loop.ts";

type Previous = Partial<Pick<CardForm, "start" | "end" | "tz" | "allDay">>;

function instant(value: unknown) {
  return typeof value === "number" && Number.isFinite(new Date(value).getTime()) ? value : undefined;
}

export function actionTime(values: Record<string, unknown>, previous?: Previous) {
  const tz = scheduleZone(values.tz ?? previous?.tz);
  const allDay = (values.allDay ?? previous?.allDay) === true;
  const from = instant(Object.hasOwn(values, "start") ? values.start : previous?.start);
  const until = instant(Object.hasOwn(values, "end") ? values.end : previous?.end);
  const range = allDay && from !== undefined ? wholeDays(from, until, tz) : { start: from, end: until };
  const expiry = (key: "start" | "end") => {
    const time = range[key];
    const was = previous?.[key];
    if (time === undefined) return Infinity;
    if (allDay) {
      if (was !== undefined && formatEventTime(was, scheduleZone(previous?.tz)).slice(0, 10) === formatEventTime(time, tz).slice(0, 10))
        return Infinity;
      const end = wholeDays(time, undefined, tz).end;
      return end === undefined ? Infinity : end + 60_000;
    }
    return time === was ? Infinity : (Math.floor(time / 60_000) + 1) * 60_000;
  };
  const startExpiry = expiry("start");
  const endExpiry = expiry("end");
  const now = Date.now();
  const past: "start" | "end" | undefined = now >= startExpiry ? "start" : now >= endExpiry ? "end" : undefined;
  return { ...range, tz, allDay, past, expires: Math.min(startExpiry, endExpiry) };
}
