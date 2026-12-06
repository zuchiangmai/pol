import { LIVE_GRACE_MS } from "@pol/app-kit";
import type { LiveEvent } from "./model.ts";

const HOUR = 3_600_000;

export const listed = (e: LiveEvent): boolean => e.review === "" || e.review === "ok";

function phase(e: LiveEvent, now: number): "cancelled" | "ended" | "past" | "live" | "due" | "upcoming" {
  if (e.state === "cancelled" || e.state === "ended") return e.state;
  if (e.state === "live") return now > e.end + LIVE_GRACE_MS ? "past" : "live";
  if (now > e.end) return "past";
  if (now >= e.start) return "due";
  return "upcoming";
}

export const over = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "ended" || p === "past" || (e.state === "cancelled" && now > e.end);
};

export const finished = (e: LiveEvent, now: number): boolean => over(e, now) || now > e.end;

export const going = (e: LiveEvent, now: number): boolean => {
  const p = phase(e, now);
  return p === "live" || p === "due" || (p === "upcoming" && e.start - now <= 2 * HOUR);
};

export function stage(e: LiveEvent, now: number): "early" | "open" | "over" {
  if (e.state === "cancelled" || over(e, now)) return "over";
  return e.state === "live" || now >= e.start ? "open" : "early";
}

export const isHost = (e: LiveEvent, who: string): boolean => who !== "" && e.hosts.includes(who);
export const moderates = (e: LiveEvent, who: string): boolean => isHost(e, who) || (who !== "" && e.mods.includes(who));
export const RULES_FROM = Date.UTC(2026, 11, 1);
