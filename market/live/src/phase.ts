import { LIVE_GRACE_MS } from "@pol/app-kit";
import type { LiveEvent } from "./model.ts";

const HOUR = 3_600_000;

/** On the city's calendar: one for those with the link only, or of no city, need not pass its review. */
export const listed = (e: LiveEvent): boolean => e.review === "" || e.review === "ok";

function phase(e: LiveEvent, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > e.end + LIVE_GRACE_MS ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

/** Over at `now`: ended by its host or by the clock, or cancelled and past its end. */
export const over = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > e.end);
};

/** Over for its summary at `now`: over (by its host or the clock), or past its planned end while a host has not ended it. */
export const finished = (e: LiveEvent, now: number): boolean => over(e, now) || now > e.end;

/** The day of it: under way, or from two hours before it starts. */
export const going = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR);
};

/** Whether thoughts may be written at `now`: not yet (before it starts and a host has not started it), open, or no more (over or cancelled). */
export function stage(e: LiveEvent, now: number): "early" | "open" | "over" {
  if (e.state === "cancelled" || over(e, now)) return "over";
  return e.state === "live" || now >= e.start ? "open" : "early";
}

export const isHost = (e: LiveEvent, who: string): boolean => who !== "" && e.hosts.includes(who);
/** Who may hide in it: its hosts, the moderators they named, and the city's reviewers in office. */
export const moderates = (e: LiveEvent, who: string): boolean => isHost(e, who) || (who !== "" && e.mods.includes(who));
/** Rooms of events that start from here on admit only hosts and approved guests; earlier rooms keep admitting the city's residents (2026-12-01 UTC). */
export const RULES_FROM = Date.UTC(2026, 11, 1);
/**
 * Who may write and like in its room: its hosts, and those whose sign-up was approved and who are checked in where the
 * event checks people in. A room of an event that started before RULES_FROM also admits `residents`, as it did then.
 */
export const writes = (e: LiveEvent, who: string, residents?: ReadonlySet<string>): boolean => {
  if (who === "") return false;
  if (isHost(e, who)) return true;
  if (e.start < RULES_FROM && residents?.has(who) === true) return true;
  return e.approved.has(who) && (!e.checkin || e.here.has(who));
};
