import { effectiveSpaceEnd, findSpaceConflict, matchCitySpace, type SpaceConflictInfo, type SpaceSlot } from "@pol/app-kit";
import { shiftDay, zoned } from "./ev.ts";

export { effectiveSpaceEnd, findSpaceConflict, matchCitySpace, type SpaceConflictInfo };

const DAY_MS = 86_400_000;

export function buildDraftSpaceSlots(
  draft: { readonly start: string; readonly end: string; readonly tz: string; readonly allDay?: boolean },
  activeDays: readonly string[],
): readonly SpaceSlot[] {
  const [sDay = "", sTime = "19:00"] = draft.start.split("T");
  const baseStart = draft.allDay ? zoned(`${sDay}T00:00`, draft.tz) : zoned(draft.start, draft.tz);
  if (!Number.isFinite(baseStart)) return [];
  const eDayRaw = (draft.end.split("T")[0] ?? "") || sDay;
  const eTime = draft.end.split("T")[1] ?? "";
  const baseEnd = draft.allDay ? zoned(`${eDayRaw}T23:59`, draft.tz) : draft.end ? zoned(draft.end, draft.tz) : Number.NaN;
  const hasExplicitEnd = Number.isFinite(baseEnd);
  if (activeDays.length <= 1) {
    return [{ ...(sDay ? { day: sDay } : {}), start: baseStart, end: hasExplicitEnd ? baseEnd : null }];
  }
  const spanDays = Math.max(0, Math.round((Date.parse(`${eDayRaw}T00:00Z`) - Date.parse(`${sDay}T00:00Z`)) / DAY_MS));
  return activeDays.map((occDay) => {
    const occStart = draft.allDay ? zoned(`${occDay}T00:00`, draft.tz) : zoned(`${occDay}T${sTime}`, draft.tz);
    const occEndDay = spanDays > 0 ? shiftDay(occDay, spanDays) : occDay;
    const occEnd = draft.allDay ? zoned(`${occEndDay}T23:59`, draft.tz) : hasExplicitEnd ? zoned(`${occEndDay}T${eTime}`, draft.tz) : null;
    return { day: occDay, start: occStart, end: occEnd };
  });
}
