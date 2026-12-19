import type { AirNight, RoomNight } from "../lib/health/score/room/report.ts";

const safe = (s: string): string => s.replace(/[|"\n<>]/g, " ").trim();
const clock = (ms: number, tz: number): string => new Date(ms + tz * 60_000).toISOString().slice(11, 16);
const hm = (ms: number): string => {
  const m = Math.round(ms / 60_000);
  return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} min`;
};
const one = (v: number): string => String(Math.round(v * 10) / 10);

const AIR: Record<string, [name: string, unit: string]> = {
  "x:room_temperature": ["Room temperature", "°C"],
  "x:room_humidity": ["Room humidity", "%"],
  "x:room_co2": ["Room CO2", "ppm"],
  "x:room_pm25": ["Room PM2.5", "µg/m³"],
};
const VITAL = {
  hr: ["Average heart rate during sleep", "bpm"],
  low: ["Lowest heart rate during sleep (5-minute average)", "bpm"],
  hrv: ["HRV (RMSSD) during sleep", "ms"],
  breath: ["Breathing rate during sleep", "/min"],
} as const;

function airRow(a: AirNight, tz: number): string {
  const [name, unit] = AIR[a.code] ?? [a.code, ""];
  const worst = a.worst
    ? `; longest ${a.worst.way === "over" ? "above" : "below"} range ${clock(a.worst.from, tz)}-${clock(a.worst.to, tz)}`
    : "";
  return `| ${name} | avg ${one(a.avg)} ${unit}, min ${one(a.min)}, max ${one(a.max)} | ${Math.round(a.share * 100)}% of ${hm(a.ms)} with data in the comfortable range${worst}${a.enough ? "" : "; too little data to conclude"} |`;
}

export function roomNightData(n: RoomNight, room: string): string {
  const { start, end, tz } = n.window;
  const rows: string[] = [];
  const row = (metric: string, value: string, note = "") => rows.push(`| ${metric} | ${value} | ${note} |`);
  if (n.sleep) {
    if (n.sleep.asleepMs !== null) row("Time asleep", hm(n.sleep.asleepMs), `source: ${safe(n.source ?? "")}`);
    row("Time in bed", hm(n.sleep.bedMs));
    if (n.sleep.efficiency !== null) row("Sleep efficiency", `${Math.round(n.sleep.efficiency)} %`);
    if (n.sleep.stages) {
      row("Deep sleep", hm(n.sleep.stages.deep));
      row("REM sleep", hm(n.sleep.stages.rem));
    }
    if (n.wakes !== null) row("Times awake for 2 minutes or more", String(n.wakes));
  } else
    row(
      "Sleep",
      "not recorded",
      n.kind === "stay"
        ? "the window is the stay, at most its last 24 h, not the time asleep"
        : "the window is a fixed 22:00-07:00, not the time asleep",
    );
  if (n.bedAsleepMs !== null) row("Time asleep by Eight Sleep", hm(n.bedAsleepMs), "the person's own device is used above");
  for (const v of n.vitals) {
    const [name, unit] = VITAL[v.key];
    row(
      name,
      `${one(v.value)} ${unit}`,
      n.brief
        ? "Eight Sleep; from a sleep under 3 h, not compared with earlier nights"
        : v.usual === null
          ? `Eight Sleep; no usual range yet (${v.nights} earlier nights)`
          : `Eight Sleep; median of ${v.nights} earlier nights ${one(v.usual)}${v.off ? `; unusual for ${v.run} night(s) in a row` : ""}`,
    );
  }
  rows.push(...n.air.map((a) => airRow(a, tz)));
  return [
    `<room-night room="${safe(room)}" day="${n.day}" kind="${n.kind}" from="${clock(start, tz)}" to="${clock(end, tz)}"${n.early ? ' status="early, may change"' : ""}>`,
    "Eight Sleep data belongs to whoever slept in this bed and may not be the user. Its heart rate isn't the same as a watch reading. Nothing here is a diagnosis.",
    "| Metric | Value | Note |",
    "| --- | --- | --- |",
    ...rows,
    "</room-night>",
  ].join("\n");
}
