import { domain, fmt, lang as locale } from "@pol/locale/words";
import type { RoomReading } from "../lib/health/db/room.ts";
import { holdOf, isNightly } from "../lib/health/metrics/bed.ts";
import { type AirLevel, airLevel } from "../lib/health/score/room/bands.ts";
import type { Finding, NightWindow, RoomStage, VitalKey } from "../lib/health/score/room/report.ts";
import { withUnit, zoneOf } from "./room-chart.tsx";

const t = domain("health");

type Tone = "ok" | "fair" | "poor" | "info";

interface Said {
  tone: Tone;
  title: string;
  body: string;
}

const ORDER = ["x:room_pm25", "x:room_co2", "x:room_temperature", "x:room_humidity"];

export const standing = (readings: RoomReading[], heard: number | null): RoomReading[] =>
  heard === null ? readings : readings.filter((r) => isNightly(r.code) || heard - r.at <= holdOf(r.code));

export function levelsOf(readings: readonly RoomReading[], was: Readonly<Record<string, AirLevel>>): Record<string, AirLevel> {
  const out: Record<string, AirLevel> = {};
  for (const code of ORDER) {
    const r = readings.find((x) => x.side === null && x.code === code);
    const level = r?.value == null ? null : airLevel(code, r.value, was[code]);
    if (level) out[code] = level;
  }
  return out;
}

export function nowText(levels: Readonly<Record<string, AirLevel>>): Said | null {
  const code = ORDER.find((c) => levels[c] && levels[c] !== "ok");
  if (!code)
    return Object.keys(levels).length
      ? { tone: "ok", title: t("The room is comfortable"), body: t("Everything measured is in the comfortable range.") }
      : null;
  const level = levels[code];
  const tone = level === "poor" ? "poor" : "fair";
  switch (code) {
    case "x:room_pm25":
      return {
        tone,
        title: t("There is fine dust in the air"),
        body: t("Keep the windows closed. If the room has an air purifier, turn it on."),
      };
    case "x:room_co2":
      return {
        tone,
        title: level === "poor" ? t("The air is stuffy") : t("CO₂ is building up"),
        body: t("Turn on the ventilation. Open a window only when the outdoor air is good."),
      };
    case "x:room_temperature":
      return level === "low"
        ? { tone, title: t("The room is cool for sleeping"), body: t("Raise the air conditioning a little, or add a blanket.") }
        : { tone, title: t("The room is warm for sleeping"), body: t("Lower the air conditioning a little.") };
    default:
      return level === "low"
        ? { tone, title: t("The air is dry"), body: t("Keep some water by the bed, and turn down the air conditioning if you can.") }
        : { tone, title: t("The air is humid"), body: t("The air conditioning’s dry mode can help.") };
  }
}

export const stageName = (s: RoomStage): string =>
  s === "awake" ? t("Awake") : s === "rem" ? t("REM") : s === "light" ? t("Light") : t("Deep");

export function vitalName(k: VitalKey): string {
  switch (k) {
    case "hr":
      return t("Average heart rate during sleep");
    case "low":
      return t("Lowest heart rate during sleep");
    case "hrv":
      return t("HRV (RMSSD), during sleep");
    default:
      return t("Breathing rate during sleep");
  }
}

export const vitalValue = (k: VitalKey, v: number): string =>
  k === "hrv"
    ? t("{n, number} ms", { n: Math.round(v) })
    : k === "breath"
      ? t("{n, number} /min", { n: Math.round(v * 10) / 10 })
      : t("{n, number} bpm", { n: Math.round(v) });

export const shortDay = (day: string): string =>
  fmt.dateTime(Date.parse(`${day}T12:00:00Z`), { month: "numeric", day: "numeric", timeZone: "UTC" });

export const dayText = (day: string): string =>
  fmt.dateTime(Date.parse(`${day}T12:00:00Z`), { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });

export const spanClock = (from: number, to: number, zone: string): string =>
  t("{from} – {to}", { from: fmt.clock(from, zone), to: fmt.clock(to, zone) });

export const zoneOfNight = (w: NightWindow): string => zoneOf(w.tz);

function vitalPart(key: VitalKey, way: "up" | "down", delta: number): string {
  const by = vitalValue(key, Math.abs(delta));
  if (key === "hrv") return way === "up" ? t("HRV was {by} higher", { by }) : t("HRV was {by} lower", { by });
  if (key === "breath") return way === "up" ? t("breathing was {by} faster", { by }) : t("breathing was {by} slower", { by });
  return way === "up" ? t("heart rate was {by} higher", { by }) : t("heart rate was {by} lower", { by });
}

function airTitle(code: string, way: "over" | "under"): string {
  switch (code) {
    case "x:room_pm25":
      return t("Fine dust was high much of the time");
    case "x:room_co2":
      return t("CO₂ was high much of the time");
    case "x:room_temperature":
      return way === "over" ? t("The room was warm much of the time") : t("The room was cool much of the time");
    default:
      return way === "over" ? t("The air was humid much of the time") : t("The air was dry much of the time");
  }
}

function airTip(code: string, way: "over" | "under"): string {
  switch (code) {
    case "x:room_pm25":
      return t(
        "The average was above 15 µg/m³, the WHO guideline for a full day. Keep windows closed and use an air purifier if there is one.",
      );
    case "x:room_co2":
      return t("In a study, sleep was a little less efficient when CO₂ averaged 1,000 ppm. More ventilation can help.");
    case "x:room_temperature":
      return way === "over"
        ? t("Most people sleep better in a cooler room. Try setting the air conditioning lower.")
        : t("If you feel cold, try a warmer setting or another blanket.");
    default:
      return t("This is about comfort: one study found no link between humidity and sleep efficiency.");
  }
}

export const together = (first: string, next: string): string => t("{first} {next}", { first, next });

export function findingText(f: Finding, zone: string): Said {
  switch (f.id) {
    case "vitals": {
      const list = new Intl.ListFormat(locale(), { type: "conjunction" }).format(f.items.map((i) => vitalPart(i.key, i.way, i.delta)));
      const lasting = f.run >= 3;
      return {
        tone: "fair",
        title: lasting
          ? t("Different from your usual for {n, number} nights in a row", { n: f.run })
          : t("Night measures were different from your usual"),
        body: [
          t("Compared with your usual: {list}.", { list }),
          t(
            "Common reasons are alcohol, a late meal, caffeine, hard exercise, stress, travel, the first nights in a new place, the menstrual cycle, a warm bed or feeling unwell.",
          ),
          lasting ? t("If you don’t feel well, talk to a doctor.") : "",
          t("This isn’t a diagnosis."),
        ]
          .filter(Boolean)
          .reduce(together),
      };
    }
    case "short":
      return {
        tone: "fair",
        title: t("A short night"),
        body: t("Most adults need 7 hours or more. Going to bed a little earlier tonight helps you catch up."),
      };
    case "restless":
      return {
        tone: "fair",
        title: t("Asleep for {n, number}% of the time in bed", { n: Math.round(f.efficiency) }),
        body: t("85% or more is usual. The timeline shows when you were awake and what the room was like then."),
      };
    case "calm":
      return { tone: "ok", title: t("The room stayed comfortable"), body: t("Nothing measured stayed out of range for long.") };
    case "steady":
      return {
        tone: "ok",
        title: t("Your night measures were close to your usual"),
        body: t("Compared with your own nights on an Eight Sleep."),
      };
    default: {
      const peak = t("Longest stretch: {span}. Average: {avg}.", {
        span: spanClock(f.from, f.to, zone),
        avg: withUnit(f.code, f.avg),
      });
      const awake =
        f.awake === null
          ? ""
          : t("You were awake for {n, number}% of that stretch, more than over the whole period.", { n: Math.round(f.awake * 100) });
      return { tone: "fair", title: airTitle(f.code, f.way), body: [peak, awake, airTip(f.code, f.way)].filter(Boolean).reduce(together) };
    }
  }
}
