import type { RoomNight } from "../lib/health/score/room/report.ts";

const MIN = 60_000;
const ARRIVED_MS = 30 * MIN;
const RECENT_MS = 12 * 60 * MIN;
const DAWN = 5 * 60;
const NOON = 12 * 60;
const EVENING = 21 * 60;
const PACE: readonly [number, number] = [6, 30];

export type GreetingKind = "arrive" | "morning" | "evening" | "late" | null;

export function greetingOf({ from, now, minute }: { from: number; now: number; minute: number }): GreetingKind {
  if (now - from < ARRIVED_MS) return "arrive";
  if (minute < DAWN) return "late";
  if (minute >= EVENING) return "evening";
  return minute < NOON && from < now - (minute - DAWN) * MIN ? "morning" : null;
}

export const isRecent = (n: Pick<RoomNight, "window">, now: number): boolean => now - n.window.end <= RECENT_MS;

export type Morning = "side" | "wait" | "note" | "early" | "air" | "calm";

export function morningOf(night: RoomNight | undefined, unsure: boolean, now: number): Morning {
  if (unsure) return "side";
  if (!night || !isRecent(night, now)) return "wait";
  if (night.findings.some((f) => f.id === "vitals")) return "note";
  if (night.early) return "early";
  return night.findings.some((f) => f.id.startsWith("air:")) ? "air" : "calm";
}

export function paceOf(night: RoomNight): number | null {
  const pace = night.vitals.find((v) => v.key === "breath")?.value ?? null;
  return pace !== null && pace >= PACE[0] && pace <= PACE[1] ? pace : null;
}
