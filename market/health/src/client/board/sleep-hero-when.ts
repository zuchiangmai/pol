import type { RoomNight } from "../lib/health/score/room/report.ts";
import type { Summary } from "../lib/health/score/sleep/summary.ts";
import { USUAL_MIN } from "../lib/health/score/usual.ts";
import { type GreetingKind, isRecent } from "../room/greeting-when.ts";

type HeroLead = "night" | "room";

export function heroOf({
  uneasy,
  night,
  greeting,
  now,
}: {
  uneasy: boolean;
  night: RoomNight | null | undefined;
  greeting: GreetingKind;
  now: number;
}): HeroLead {
  if (uneasy || greeting !== "morning") return "room";
  return night === null || (night?.sleep && isRecent(night, now)) ? "night" : "room";
}

const SAME_MIN = 10;

type Against = { way: "same" | "more" | "less"; min: number };

export function againstUsual(
  { sleep: night, early, brief, cut }: Pick<RoomNight, "sleep" | "early" | "brief" | "cut">,
  trend: Summary["trend"],
): Against | null {
  if (!night || !trend || early || brief || cut) return null;
  const bedOnly = night.asleepMs === null;
  const past = trend.filter((n) => n.day !== night.day && (n.asleep === null) === bedOnly).map((n) => n.asleep ?? n.bed);
  if (past.length < USUAL_MIN) return null;
  const d = Math.round((night.asleepMs ?? night.bedMs) / 60_000 - past.reduce((a, v) => a + v, 0) / past.length);
  return { way: Math.abs(d) < SAME_MIN ? "same" : d > 0 ? "more" : "less", min: Math.abs(d) };
}
