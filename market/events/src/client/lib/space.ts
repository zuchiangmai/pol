import { type CityHold, type CitySpace, DEFAULT_SPACE_HOLD_MS, matchCitySpace, spaceConflict } from "@pol/app-kit";
import { shiftDay, zoned } from "./ev.ts";

export { matchCitySpace };

export type SpaceTranslate = (s: string, values?: Record<string, string | number>) => string;

interface SpaceSlot {
  readonly day?: string;
  readonly start: number;
  readonly end?: number | null;
}

/** One taken time of the day, as the form may show it: when and how it stands, never whose it is or what for. */
interface DayHoldBar {
  readonly id: string;
  readonly start: number;
  readonly end: number;
  readonly leftPct: number;
  readonly widthPct: number;
  readonly timeText: string;
  readonly pending: boolean;
  readonly conflicting: boolean;
}

interface DaySchedule {
  readonly day: string;
  readonly dayStartMs: number;
  readonly dayEndMs: number;
  readonly zone: string;
  readonly items: readonly DayHoldBar[];
  readonly pick: { readonly leftPct: number; readonly widthPct: number } | null;
}

/** The time that is taken, as the form may say it: when, never whose it is or what for. */
export interface SpaceConflictInfo {
  readonly start: number;
  readonly end: number;
  readonly timeText: string;
  readonly message: string;
  readonly day?: string;
}

const DAY_MS = 86_400_000;

function safeZone(zone: string | undefined): string {
  const candidate = zone?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: candidate });
    return candidate;
  } catch {
    return "UTC";
  }
}

function zoneParts(ms: number, zone: string): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: safeZone(zone),
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const out: Record<string, string> = {};
  for (const part of fmt.formatToParts(ms)) {
    if (part.type !== "literal") out[part.type] = part.value;
  }
  return out;
}

function clockInZone(ms: number, zone: string): string {
  const p = zoneParts(ms, zone);
  return `${p.hour}:${p.minute}`;
}

function dayInZone(ms: number, zone: string): string {
  const p = zoneParts(ms, zone);
  return `${p.year}-${p.month}-${p.day}`;
}

function formatHoldSpan(start: number, end: number, zone: string): string {
  return `${clockInZone(start, zone)}–${clockInZone(end, zone)}`;
}

export function effectiveSpaceEnd(startMs: number, endMs?: number | null): number {
  if (!Number.isFinite(startMs)) return Number.NaN;
  if (endMs !== undefined && endMs !== null && Number.isFinite(endMs)) return endMs;
  return startMs + DEFAULT_SPACE_HOLD_MS;
}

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

export function findSpaceConflict(
  t: SpaceTranslate,
  holds: readonly CityHold[],
  space: CitySpace | undefined,
  slots: readonly SpaceSlot[],
  tz: string,
  ignoreEventRef?: string,
): SpaceConflictInfo | undefined {
  if (!space || holds.length === 0) return undefined;
  const ignore = ignoreEventRef ? { eventRef: ignoreEventRef } : undefined;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    if (!slot || !Number.isFinite(slot.start)) continue;
    const hit = spaceConflict(holds, space.id, slot.start, slot.end, ignore);
    if (!hit) continue;
    const zone = safeZone(tz || hit.tz);
    const timeText = formatHoldSpan(hit.start, hit.end, zone);
    const message =
      i > 0 && slot.day
        ? t("{date} 该时段已被占用（{time}）", { date: slot.day, time: timeText })
        : t("该时段已被占用（{time}）", { time: timeText });
    return {
      start: hit.start,
      end: hit.end,
      timeText,
      message,
      ...(slot.day === undefined ? {} : { day: slot.day }),
    };
  }
  return undefined;
}

export function buildDaySchedule(
  space: CitySpace | undefined,
  holds: readonly CityHold[],
  startMs: number,
  endMs: number | null | undefined,
  tz: string,
  ignoreEventRef?: string,
): DaySchedule | null {
  if (!space || !Number.isFinite(startMs)) return null;
  const zone = safeZone(tz);
  const day = dayInZone(startMs, zone);
  const nextDay = shiftDay(day, 1);
  const rawStart = zoned(`${day}T00:00`, zone);
  const rawEnd = zoned(`${nextDay}T00:00`, zone);
  const dayStartMs = Number.isFinite(rawStart) ? rawStart : startMs;
  const dayEndMs = Number.isFinite(rawEnd) && rawEnd > dayStartMs ? rawEnd : dayStartMs + DAY_MS;
  const span = dayEndMs - dayStartMs;
  const slotEnd = effectiveSpaceEnd(startMs, endMs);
  const hasSlot = Number.isFinite(slotEnd) && slotEnd > startMs;

  const dayHolds = holds
    .filter(
      (h) =>
        h.space === space.id &&
        h.standing !== "no" &&
        h.end > h.start &&
        (ignoreEventRef === undefined || (h.ref !== ignoreEventRef && h.id !== `ev:${ignoreEventRef}`)) &&
        h.end > dayStartMs &&
        h.start < dayEndMs,
    )
    .sort((a, b) => a.start - b.start || a.end - b.end || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const items: DayHoldBar[] = dayHolds.map((hold, i) => {
    const s = Math.max(hold.start, dayStartMs);
    const e = Math.min(hold.end, dayEndMs);
    const leftPct = ((s - dayStartMs) / span) * 100;
    const widthPct = Math.max(1.5, ((e - s) / span) * 100);
    const conflicting = hold.standing === "ok" && hasSlot && startMs < hold.end && slotEnd > hold.start;
    return {
      id: `${hold.start}-${hold.end}-${i}`,
      start: hold.start,
      end: hold.end,
      leftPct,
      widthPct,
      timeText: formatHoldSpan(hold.start, hold.end, zone),
      pending: hold.standing === "wait",
      conflicting,
    };
  });

  let pick: { readonly leftPct: number; readonly widthPct: number } | null = null;
  if (hasSlot && slotEnd > dayStartMs && startMs < dayEndMs) {
    const ps = Math.max(startMs, dayStartMs);
    const pe = Math.min(slotEnd, dayEndMs);
    pick = {
      leftPct: ((ps - dayStartMs) / span) * 100,
      widthPct: Math.max(1.5, ((pe - ps) / span) * 100),
    };
  }

  return { day, dayStartMs, dayEndMs, zone, items, pick };
}

/** What choosing this space means before the event is saved: one an officer approves says so; one booked directly says nothing. */
export function spaceRuleHint(t: SpaceTranslate, space: CitySpace | undefined): string | undefined {
  if (!space || space.rule === "direct") return undefined;
  return t("该空间需空间管理员审批，审批前活动仍可保存并在城内分享");
}
