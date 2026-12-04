import {
  type CityHold,
  type CitySpace,
  effectiveSpaceEnd,
  findSpaceConflict as findHoldConflict,
  matchCitySpace,
  type SpaceSlot,
  type SpaceTranslate,
} from "@pol/app-kit";
import { shiftDay, zoned } from "./ev.ts";

export { effectiveSpaceEnd, matchCitySpace };

/** The time that is taken, as the form may say it: when, never whose it is or what for. */
export interface SpaceConflictInfo {
  readonly start: number;
  readonly end: number;
  readonly timeText: string;
  readonly message: string;
  readonly day?: string;
}

export function findSpaceConflict(
  t: SpaceTranslate,
  holds: readonly CityHold[],
  space: CitySpace | undefined,
  slots: readonly SpaceSlot[],
  tz: string,
  ignoreEventRef?: string,
): SpaceConflictInfo | undefined {
  const hit = findHoldConflict(t, holds, space, slots, tz, ignoreEventRef, { anonymous: true });
  if (!hit) return undefined;
  return {
    start: hit.hold.start,
    end: hit.hold.end,
    timeText: hit.timeText,
    message: hit.message,
    ...(hit.day === undefined ? {} : { day: hit.day }),
  };
}

/** What choosing this space means before the event is saved: one an officer approves says so; one booked directly says nothing. */
export function spaceRuleHint(t: SpaceTranslate, space: CitySpace | undefined): string | undefined {
  if (!space || space.rule === "direct") return undefined;
  return t("This space needs a space officer’s approval. Until then you can still save the event and share it in the city.");
}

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
