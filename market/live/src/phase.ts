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
/** Start date of rooms that require approved sign-up. */
export const RULES_FROM = Date.UTC(2026, 11, 1);
