import { domain, fmt } from "@pol/locale/words";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Bar, Placeholder } from "../../bones.tsx";
import type { BikeRide, BikeSeries } from "../../lib/health/lab/bike.ts";
import { dailyOf } from "../../lib/health/score/change.ts";
import { Failed } from "../../parts.tsx";
import { ChangeCard } from "../change-card.tsx";
import { clockOf } from "../clock.ts";
import { deviceTitle } from "../registry.tsx";
import { ReportPage, usePicked } from "../report-page.tsx";
import { tested } from "../station-time.ts";
import { TRACKED } from "../tracked.ts";
import { type Rider, RideVo2, rideVo2, vo2Readings, vo2Text } from "./bike-vo2.tsx";

const t = domain("health");

const GAP_MS = 2_000;
const keyOf = (r: BikeRide): string => `${r.source_id}|${r.start_ms}`;
const num = (v: number | null | undefined, digits = 0): string =>
  v === null || v === undefined ? "–" : fmt.number(v, { maximumFractionDigits: digits });
const withW = (v: number | null | undefined, digits = 0): string => (v === null || v === undefined ? "–" : `${num(v, digits)} W`);

function figures(r: BikeRide): [string, string, string][] {
  const v = r.values;
  const km = v["x:bike/distance"];
  return [
    [t("Duration"), clockOf(r.end_ms - r.start_ms), ""],
    [t("Average power"), num(v["x:bike/power_avg"], 1), "W"],
    [t("Max power"), num(v["x:bike/power_max"]), "W"],
    [t("Normalized power (NP)"), num(r.np), "W"],
    [t("Average cadence"), num(v["x:bike/cadence_avg"], 1), t("rpm")],
    [t("Average heart rate"), num(v["x:bike/hr_avg"], 1), t("/min")],
    [t("Max heart rate"), num(v["x:bike/hr_max"]), t("/min")],
    [t("Distance"), km === null || km === undefined ? "–" : fmt.number(km / 1000, { maximumFractionDigits: 2 }), "km"],
    [t("Work"), num(v["x:bike/work"], 2), "kJ"],
  ];
}

function curvesOf(points: readonly [number, number][], start: number, end: number): string[] {
  if (points.length < 2 || end <= start) return [];
  const vs = points.map(([, v]) => v);
  const lo = Math.min(...vs);
  const span = Math.max(...vs) - lo || 1;
  const out: string[][] = [];
  let prev = Number.NEGATIVE_INFINITY;
  for (const [at, v] of points) {
    if (at - prev > GAP_MS || !out.length) out.push([]);
    prev = at;
    (out.at(-1) as string[]).push(`${(((at - start) / (end - start)) * 100).toFixed(2)},${(100 - ((v - lo) / span) * 100).toFixed(2)}`);
  }
  return out.filter((l) => l.length > 1).map((l) => l.join(" "));
}

function Curve({ label, unit, points, ride }: { label: string; unit: string; points: [number, number][]; ride: BikeRide }) {
  const lines = curvesOf(points, ride.start_ms, ride.end_ms);
  if (!lines.length) return null;
  const vs = points.map(([, v]) => v);
  return (
    <figure className="h-bike-curve" aria-label={t("{name} curve", { name: label })}>
      <figcaption>
        <span>{label}</span>
        <span>
          {num(Math.min(...vs))}–{num(Math.max(...vs))} {unit}
        </span>
      </figcaption>
      <div className="h-bike-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {lines.map((line) => (
            <polyline key={line} points={line} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      </div>
    </figure>
  );
}

export function BikeReport({
  rides,
  series,
  rider,
  go,
  back,
  start,
}: {
  rides: BikeRide[] | null;
  series: (r: BikeRide) => Promise<BikeSeries | null>;
  rider: Rider | null;
  go: (path: string) => void;
  back: () => void;
  start?: (() => void) | undefined;
}) {
  const list = rides ?? [];
  const [at, setAt] = usePicked(list.map(keyOf));
  const [curves, setCurves] = useState<BikeSeries | "failed" | null>(null);
  const [again, setAgain] = useState(0);
  const cur = list[at];
  // biome-ignore lint/correctness/useExhaustiveDependencies: `again` is how Try Again asks once more
  useEffect(() => {
    if (!cur) return;
    let live = true;
    setCurves(null);
    void series(cur)
      .then((s) => live && setCurves(s ?? { power: [], cadence: [], hr: [] }))
      .catch(() => live && setCurves("failed"));
    return () => {
      live = false;
    };
  }, [cur, series, again]);
  const vo2At = (r: BikeRide) => (rider ? rideVo2(r, list, rider) : null);
  const vo2 = useMemo(() => (cur && rider ? rideVo2(cur, rides ?? [], rider) : null), [cur, rides, rider]);
  const inList = (r: BikeRide): string => {
    const v = vo2At(r);
    return v?.ok ? ` · ${t("VO2 max {v}", { v: vo2Text(v.value) })}` : "";
  };
  const past = useMemo(() => (cur && rider ? vo2Readings(cur, rides ?? [], rider) : []), [cur, rides, rider]);
  const redone = past.some(({ at: start, v }) => {
    const own = list.find((r) => r.start_ms === start);
    const was = own ? vo2At(own) : null;
    return was?.ok && vo2Text(was.value) !== vo2Text(v);
  });
  const result =
    cur && vo2 && rider ? <RideVo2 result={vo2} rider={rider} recent={Date.now() - cur.start_ms < 90 * 86_400_000} go={go} /> : null;
  const lone = dailyOf(past, TRACKED.bike.pick).length < 2;
  const history =
    cur && rider ? (
      <ChangeCard
        lines={[{ key: "vo2", label: t("VO2 max"), readings: past }]}
        latest={at === 0}
        rule={TRACKED.bike}
        note={redone ? t("Earlier rides are worked out again with the same max heart rate, so they compare fairly.") : null}
      />
    ) : null;
  return (
    <ReportPage
      kind="bike"
      className="h-bike"
      past={
        rides &&
        list.map((r) => ({
          key: keyOf(r),
          at: r.start_ms,
          tz: r.tz_min,
          title: tested(r.start_ms, r.tz_min, "minute"),
          note: `${clockOf(r.end_ms - r.start_ms)} · ${withW(r.values["x:bike/power_avg"], 1)}${inList(r)}`,
        }))
      }
      shown={at}
      pick={setAt}
      listName={t("Rides")}
      count={(n) => t("{n, plural, one {# ride} other {# rides}}", { n })}
      viewing={(date) => t("Viewing the ride from {date}", { date })}
      empty={{ title: t("No rides yet"), body: t("Rides on the testing room’s power bike show up here.") }}
      back={back}
      start={start}
    >
      {lone ? null : history}
      {vo2?.ok ? result : null}
      {lone ? history : null}
      {cur ? (
        <section className="h-sec">
          <header className="h-sec-h">
            <h2>{t("Ride details")}</h2>
          </header>
          <dl className="h-bike-figs">
            {figures(cur)
              .filter(([, v]) => v !== "–")
              .map(([label, v, unit]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    <b>{v}</b> {unit}
                  </dd>
                </div>
              ))}
          </dl>
          {curves === null ? (
            <Placeholder>
              <Bar h={124} />
              <Bar h={124} />
            </Placeholder>
          ) : curves === "failed" ? (
            <Failed title={t("Can’t read the data.")} retry={() => setAgain((n) => n + 1)} />
          ) : (
            <>
              <Curve label={t("Power")} unit="W" points={curves.power} ride={cur} />
              <Curve label={t("Heart rate")} unit={t("/min")} points={curves.hr} ride={cur} />
            </>
          )}
        </section>
      ) : null}
      {vo2?.ok ? null : result}
    </ReportPage>
  );
}

export function BikeReportRow({ ride, go }: { ride: BikeRide; go: (path: string) => void }) {
  return (
    <button type="button" className="h-report" onClick={() => go("health/bike")}>
      <span className="h-report-t">
        <b>{deviceTitle("bike")}</b>
        <small>
          {tested(ride.start_ms, ride.tz_min)} · {clockOf(ride.end_ms - ride.start_ms)}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{t("Average power")}</small>
          <b>{withW(ride.values["x:bike/power_avg"], 1)}</b>
        </span>
        {ride.np === null || ride.np === undefined ? null : (
          <span>
            <small>NP</small>
            <b>{withW(ride.np)}</b>
          </span>
        )}
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}
