// The part of V0.2's lib/ev.js 现场's page uses: where an event stands at a
// moment, and who hosts or moderates it. The event is the model's
// (model.ts LiveEvent); pol's events record no 下一环节 presses, so the
// clock and the host's start and end are all there is. Pure: the time is
// given.

import type { LiveEvent } from "../../model.ts";

export const HOUR = 3_600_000;
/** Started by its host and never ended: half a day past its end it is past, not under way for ever. */
const LIVE_GRACE = 12 * HOUR;

/** On the city's calendar: one for those with the link only, or of no city, need not pass its review. */
export const listed = (e: LiveEvent): boolean => e.review === "" || e.review === "ok";

/** Where the event stands at `now`: what its host pressed, else the clock. */
export function phase(e: LiveEvent, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > e.end + LIVE_GRACE ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

/** Over at `now`: ended by its host or by the clock, or cancelled and past its end. */
export const over = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > e.end);
};

/** The day of it: under way, or from two hours before it starts. */
export const going = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR);
};

/** After it: what the event's page shows once it is over (V0.2's moment "after"). */
export const after = (e: LiveEvent, now: number): boolean => phase(e, now) !== "cancelled" && over(e, now);

export const isHost = (e: LiveEvent, who: string): boolean => who !== "" && e.hosts.includes(who);
/** Who may hide in it: its hosts, the moderators they named, and the city's reviewers in office. */
export const moderates = (e: LiveEvent, who: string): boolean => isHost(e, who) || (who !== "" && e.mods.includes(who));
