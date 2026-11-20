// What the recorder's page computes from an event and the desk (V0.2's
// lib/ev.js, the part its recorder drew with): an event's wall-clock time in
// its zone, where it stands now, where in its running order it is, and what
// the person may do with it. Pure functions of the model's desk (model.ts)
// and the time. pol's events record no 下一环节 presses, so where an event is
// in its running order goes by the clock alone.

import { fmt } from "@pol/ui/helpers";
import type { TapeDesk, TapeEvent } from "../../model.ts";

export const HOUR = 3_600_000;
/** How long after its end an event a host started still counts as under way. */
export const LIVE_GRACE = 12 * HOUR;

/** A wall clock: year, month, day, hour, minute. */
export interface Wall {
  readonly y: number;
  readonly mo: number;
  readonly d: number;
  readonly h: number;
  readonly mi: number;
}

const fmts = new Map<string, Intl.DateTimeFormat>();
const fmtOf = (tz: string | undefined): Intl.DateTimeFormat => {
  const key = tz ?? "";
  let f = fmts.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    fmts.set(key, f);
  }
  return f;
};

/** The wall clock in `tz` at `ts`; the device's own zone when the event names none. */
export function wall(ts: number, tz: string | undefined): Wall {
  const p = Object.fromEntries(
    fmtOf(tz)
      .formatToParts(ts)
      .map((x) => [x.type, x.value]),
  );
  return { y: Number(p.year), mo: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}

/** A wall clock's time as a person reads it, one way everywhere (fmt.clock): 下午7:30, 7:30 PM, 9:30. */
export const timeOf = (w: Wall): string => fmt.clock(Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi), "UTC");

/** Where the event stands at `now`: what a host did with it, else the clock. */
export function phase(e: TapeEvent, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > e.end + LIVE_GRACE ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

/** Whether `who` hosts the event (its hosts as they are now). */
export const isHost = (e: TapeEvent, who: string): boolean => who !== "" && e.hosts.includes(who);

/** Which step of the running order the event is on at `now`; -1 unless it is under way or due. */
export function nowIn(e: TapeEvent, now: number): number {
  const at = phase(e, now);
  if (at !== "live" && at !== "due") return -1;
  let i = -1;
  e.agenda.forEach((x, n) => {
    if (x.at <= now) i = n;
  });
  return i;
}

/** The events the person may record, their own (hosted or recorded) first, then those nearest `now`. */
export function candidatesOf(desk: TapeDesk, now: number): TapeEvent[] {
  const mineFirst = (e: TapeEvent): number => Number(isHost(e, desk.me) || e.crew.includes(desk.me));
  return [...desk.candidates].sort(
    (a, b) => mineFirst(b) - mineFirst(a) || Math.abs(a.start - now) - Math.abs(b.start - now) || a.start - b.start,
  );
}

/** Whether the city's host keeps the event's recordings: it belongs to the city and the person lives there. */
export const storable = (desk: TapeDesk, e: TapeEvent): boolean => e.polis === desk.city && desk.resident;

/** Whether the city's speech-to-text service writes the event's parts down: it runs, and keeps the files. */
export const sttOn = (desk: TapeDesk, e: TapeEvent): boolean => desk.stt && storable(desk, e);

/** Whether the person runs the event's live page: its host or a moderator. */
export const moderates = (desk: TapeDesk, e: TapeEvent): boolean => isHost(e, desk.me) || e.mods.includes(desk.me);
