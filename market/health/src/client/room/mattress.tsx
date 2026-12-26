import { domain, fmt } from "@pol/locale/words";
import { Activity, BedDouble, Gauge as Dial, HeartPulse, Hourglass, Moon, Power, Star, Thermometer, Wind } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import { BoneCard, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import type { RoomReading, RoomSeries } from "../lib/health/db/room.ts";
import type { BedNights } from "../lib/health/db/sleep-night.ts";
import { BED_LIVE, BED_NIGHT } from "../lib/health/metrics/bed.ts";
import { metricName } from "../names.ts";
import { Duration } from "../value.tsx";
import { BedSleep, useBedNights } from "./bed-sleep.tsx";
import { num, stampIn, summaryOf, unitOf } from "./room-chart.tsx";
import { bucketsOf, quantize, type RoomSpan, type Side, sizeFor, Trend, useSeries } from "./room-self.tsx";

const t = domain("health");

const DAY_MS = 86_400_000;
const SAME_NIGHT_MS = DAY_MS / 2;
const CHARTED: ReadonlySet<string> = new Set(["loinc:8867-4", "x:bed_target_temperature", "x:bed_level", "x:bed_level_temperature"]);
const STATES: ReadonlySet<string> = new Set(["x:bed_occupied", "x:bed_sleep_stage", "x:bed_mode"]);
const NIGHT: ReadonlySet<string> = new Set(BED_NIGHT);
const SHOWN: ReadonlySet<string> = new Set([...BED_LIVE, ...BED_NIGHT]);

const ICONS: Record<string, ReactNode> = {
  "x:bed_occupied": <BedDouble />,
  "x:bed_sleep_stage": <Moon />,
  "loinc:8867-4": <HeartPulse />,
  "x:bed_target_temperature": <Thermometer />,
  "x:bed_level": <Dial />,
  "x:bed_level_temperature": <Thermometer />,
  "x:bed_mode": <Power />,
  "x:bed_time_slept": <Hourglass />,
  "x:bed_sleep_fitness_score": <Star />,
  "x:bed_sleep_quality_score": <Star />,
  "x:bed_sleep_routine_score": <Star />,
  "x:daily_sleep_avg_hrv": <Activity />,
  "x:daily_sleep_respiratory_rate": <Wind />,
};

export function stateText(code: string, v: number): string | null {
  if (code === "x:bed_occupied") return v === 1 ? t("In bed", { $ctx: "mattress" }) : t("Not in bed");
  if (code === "x:bed_sleep_stage") return [t("Awake"), t("Light"), t("Deep"), t("REM")][v] ?? null;
  if (code === "x:bed_mode") return v === 0 ? t("Off") : v === 4 ? t("Timer") : t("Smart schedule");
  return null;
}

const SCORES = new Set(["x:bed_sleep_fitness_score", "x:bed_sleep_quality_score", "x:bed_sleep_routine_score"]);

function Value({ code, value }: { code: string; value: number }) {
  const state = STATES.has(code) ? stateText(code, value) : null;
  if (state !== null) return <b className="h-air-v h-air-tx">{state}</b>;
  if (code === "x:bed_time_slept")
    return (
      <b className="h-air-v">
        <Duration ms={value * 1000} />
      </b>
    );
  const u = SCORES.has(code) ? null : unitOf(code);
  return (
    <b className="h-air-v">
      {num(value)}
      {u ? <small>{u === "%" ? "%" : ` ${u}`}</small> : null}
    </b>
  );
}

function Tile({
  icon,
  name,
  note,
  picked,
  pick,
  children,
}: {
  icon: ReactNode;
  name: string;
  note?: string | undefined;
  picked?: boolean;
  pick?: (() => void) | undefined;
  children: ReactNode;
}) {
  const inner = (
    <>
      <span className="h-air-i" aria-hidden="true">
        {icon}
      </span>
      <span className="h-air-n">{name}</span>
      {children}
      {note ? <small className="h-air-at">{note}</small> : null}
    </>
  );
  return (
    <li>
      {pick ? (
        <button type="button" className="h-air-b" aria-expanded={picked} onClick={pick}>
          {inner}
        </button>
      ) : (
        <div className="h-air-b">{inner}</div>
      )}
    </li>
  );
}

function inBedMs(series: RoomSeries[] | null, side: Side | null): number {
  return bucketsOf(series, "x:bed_occupied", side).reduce((s, b) => s + b.avg * b.ms, 0);
}

const inBedGap = (series: RoomSeries[] | null, side: Side | null): boolean =>
  !!series?.some((s) => s.code === "x:bed_occupied" && s.side === side && s.gaps?.length);

function Panel({
  deps,
  stay,
  side,
  title,
  readings,
  series,
  past,
  bed,
}: {
  deps: Deps;
  stay: RoomSpan;
  side: Side | null;
  title: string;
  readings: RoomReading[];
  series: RoomSeries[] | null;
  past: boolean;
  bed: BedNights | undefined;
}) {
  const id = useId();
  const [picked, setPicked] = useState<string | null>(null);
  const valueFor = (code: string): { value: number | null; at: number } | null => {
    if (!past || NIGHT.has(code)) return readings.find((r) => r.side === side && r.code === code) ?? null;
    if (STATES.has(code)) return null;
    const avg = summaryOf(bucketsOf(series, code, side))?.avg;
    return avg === undefined ? null : { value: avg, at: 0 };
  };
  const rowsOf = (codes: readonly string[]) =>
    codes.flatMap((code) => {
      const r = valueFor(code);
      return r ? [{ code, ...r }] : [];
    });
  const live = rowsOf(BED_LIVE);
  const results = rowsOf(BED_NIGHT).filter((r) => bed?.nights.some((n) => r.at >= n.start && r.at - n.end < SAME_NIGHT_MS));
  const newest = Math.max(...results.map((r) => (r.value === null ? 0 : r.at)), 0);
  const night = newest ? results.map((r) => ({ ...r, value: newest - r.at < SAME_NIGHT_MS ? r.value : null })) : [];
  const bedMs = inBedMs(series, side);
  const partial = inBedGap(series, side);
  const chart = live.some((r) => r.code === picked) ? picked : null;
  if (!live.length && !night.length && !bedMs && !bed) return null;
  return (
    <section className="h-matt" aria-labelledby={`${id}-h`}>
      <h3 id={`${id}-h`}>{title}</h3>
      {live.length || bedMs ? (
        <ul className="h-air">
          {live.map((r) => (
            <Tile
              key={r.code}
              icon={ICONS[r.code]}
              name={metricName(r.code, r.code)}
              note={
                past || r.value === null
                  ? undefined
                  : r.code === "loinc:8867-4"
                    ? fmt.ago(r.at)
                    : r.code === "x:bed_occupied"
                      ? partial
                        ? t("Eight Sleep can take up to 30 minutes to notice a change.")
                        : t("Since {time}. Eight Sleep can take up to 30 minutes to notice a change.", {
                            time: fmt.clock(r.at, stay.tz ?? undefined),
                          })
                      : undefined
              }
              picked={chart === r.code}
              pick={CHARTED.has(r.code) ? () => setPicked(chart === r.code ? null : r.code) : undefined}
            >
              {r.value === null ? (
                <span className="h-air-none">{t("No reading from Eight Sleep")}</span>
              ) : (
                <Value code={r.code} value={r.value} />
              )}
            </Tile>
          ))}
          {bedMs >= 60_000 ? (
            <Tile
              icon={<Hourglass />}
              name={past ? t("Time in bed, this stay") : t("Time in bed, last 24 hours")}
              note={partial ? t("May be too short: Eight Sleep disconnected for part of this time.") : undefined}
            >
              <b className="h-air-v">
                <Duration ms={bedMs} />
              </b>
            </Tile>
          ) : null}
        </ul>
      ) : null}
      {chart ? <Trend key={chart} deps={deps} stay={stay} code={chart} side={side} readings={readings} past={past} /> : null}
      {night.length ? (
        <>
          <h4>{past ? t("Last night of this stay") : t("Eight Sleep results")}</h4>
          <ul className="h-air">
            {night.map((r) => (
              <Tile
                key={r.code}
                icon={ICONS[r.code]}
                name={metricName(r.code, r.code)}
                note={
                  r.value !== null
                    ? t("Updated {time}", { time: stampIn(r.at, stay.tz) })
                    : SCORES.has(r.code)
                      ? t("Eight Sleep doesn’t send a score again when it’s the same as the night before.")
                      : undefined
                }
              >
                {r.value === null ? <span className="h-air-none">{t("No new result")}</span> : <Value code={r.code} value={r.value} />}
              </Tile>
            ))}
          </ul>
          <p className="h-note">
            {t("Eight Sleep works these out from the whole night. They belong to whoever slept in the bed, and aren’t a diagnosis.")}
          </p>
        </>
      ) : null}
      {bed ? <BedSleep bed={bed} /> : null}
    </section>
  );
}

type MattressProps = { deps: Deps; stay: RoomSpan; until?: number | null; readings: RoomReading[]; past?: boolean };

export function Mattress(p: MattressProps) {
  return p.readings.some((r) => SHOWN.has(r.code) && r.at >= p.stay.from) ? <Panels {...p} /> : null;
}

function Panels({ deps, stay, until, readings, past = false }: MattressProps) {
  const now = quantize(stay.to ?? Date.now());
  const end = until ? Math.min(now, quantize(until)) : now;
  const from = past ? stay.from : Math.max(stay.from, end - DAY_MS);
  const { series, failed: lost } = useSeries(deps, stay.room, from, end, sizeFor(end - from), readings, stay.winTo);
  const { nights, failed } = useBedNights(deps, stay, readings);
  const mine = readings.filter((r) => r.at >= stay.from && (stay.to === null || r.at <= stay.to));
  return (
    <>
      {failed ? <p className="h-note">{t("Can’t read the sleep data for this bed.")}</p> : null}
      {end > from && !series && !lost ? (
        <Placeholder night>
          <BoneCard h={260} />
        </Placeholder>
      ) : null}
      {([null, "left", "right"] as const).map((side) => (
        <Panel
          key={side ?? "bed"}
          deps={deps}
          stay={stay}
          side={side}
          title={side === "left" ? t("Eight Sleep, left side") : side === "right" ? t("Eight Sleep, right side") : "Eight Sleep"}
          readings={mine}
          series={series}
          past={past}
          bed={nights.find((b) => b.side === side)}
        />
      ))}
    </>
  );
}
