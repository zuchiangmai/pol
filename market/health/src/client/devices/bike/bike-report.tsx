import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Check, ChevronRight, History } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Flower } from "../../flower/flower.tsx";
import { TopBar } from "../../parts.tsx";
import { ChangeCard } from "../change-card.tsx";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { ReportWait } from "../report-wait.tsx";
import type { BikeRide, BikeSeries } from "./bike-model.ts";
import { type Rider, RideVo2, rideVo2, vo2Readings, vo2Text } from "./bike-vo2.tsx";
import { clockOf } from "./clock.ts";

const t = domain("health");

const GAP_MS = 2_000;
const VO2_NOISE = { fixed: 2.5 };
const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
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
}: {
  rides: BikeRide[] | null;
  series: (r: BikeRide) => Promise<BikeSeries | null>;
  rider: Rider | null;
  go: (path: string) => void;
  back: () => void;
}) {
  const list = rides ?? [];
  const [at, setAt] = useState(0);
  const [open, setOpen] = useState(false);
  const [curves, setCurves] = useState<BikeSeries | null>(null);
  const cur = list[at] ?? list[0];
  useEffect(() => {
    if (!cur) return;
    let live = true;
    setCurves(null);
    void series(cur)
      .then((s) => live && setCurves(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [cur, series]);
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
  const pick = (n: number) => {
    setAt(n);
    setOpen(false);
  };
  return (
    <div className="h-page h-seca h-bike">
      <TopBar
        title={deviceTitle("bike")}
        sub={cur ? `${DEVICE_MODEL.bike} · ${when(cur.start_ms)}` : DEVICE_MODEL.bike}
        back="page"
        onBack={back}
        right={
          list.length ? (
            <Button variant={open ? "secondary" : "ghost"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <History /> {t("History")}
            </Button>
          ) : null
        }
      />
      {rides === null ? <ReportWait kind="bike" /> : null}
      {rides && !list.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No rides yet")}</p>
          <p className="h-note">{t("Rides on the testing room’s power bike show up here.")}</p>
        </div>
      ) : null}
      {open && list.length ? (
        <section className="h-sec-hist" aria-label={t("Rides")}>
          <p className="h-note">{t("{n, plural, one {# ride} other {# rides}}", { n: list.length })}</p>
          <ul>
            {list.map((r, n) => (
              <li key={`${r.source_id}|${r.start_ms}`}>
                <Button variant="ghost" className="h-sec-hi" aria-current={n === at ? "true" : undefined} onClick={() => pick(n)}>
                  <span>{when(r.start_ms)}</span>
                  <span className="h-note">
                    {clockOf(r.end_ms - r.start_ms)} · {withW(r.values["x:bike/power_avg"], 1)}
                    {inList(r)}
                  </span>
                  {n === 0 ? <span className="h-tag">{t("Latest")}</span> : null}
                  {n === at ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur && rider ? (
        <ChangeCard
          name={t("VO2 max")}
          lines={[{ key: "vo2", readings: past }]}
          pick="last"
          noise={VO2_NOISE}
          unit="mL/kg/min"
          digits={0}
          note={redone ? t("Earlier rides are worked out again with the same max heart rate, so they compare fairly.") : null}
        />
      ) : null}
      {cur ? (
        <section className="h-card">
          <dl className="h-bike-figs">
            {figures(cur).map(([label, v, unit]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <b>{v}</b> {v === "–" ? null : unit}
                </dd>
              </div>
            ))}
          </dl>
          {curves ? (
            <>
              <Curve label={t("Power")} unit="W" points={curves.power} ride={cur} />
              <Curve label={t("Heart rate")} unit={t("/min")} points={curves.hr} ride={cur} />
            </>
          ) : null}
        </section>
      ) : null}
      {cur && vo2 && rider ? (
        <RideVo2 result={vo2} rider={rider} recent={Date.now() - cur.start_ms < 90 * 86_400_000} go={go} circle={<Flower size={96} />} />
      ) : null}
    </div>
  );
}

export function BikeReportRow({ ride, go }: { ride: BikeRide; go: (path: string) => void }) {
  return (
    <button type="button" className="h-report" onClick={() => go("health/bike")}>
      <span className="h-report-t">
        <b>{deviceTitle("bike")}</b>
        <small>
          {fmt.date(ride.start_ms, "short")} · {clockOf(ride.end_ms - ride.start_ms)}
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
