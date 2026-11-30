import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Check, ChevronRight, History } from "lucide-react";
import { useEffect, useState } from "react";
import type { BikeRide, BikeSeries } from "./bike-model.ts";
import { clockOf } from "./bike-self.tsx";
import { TopBar } from "./parts.tsx";

const t = domain("health");

const GAP_MS = 2_000;
const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
const num = (v: number | null | undefined, digits = 0): string =>
  v === null || v === undefined ? "–" : fmt.number(v, { maximumFractionDigits: digits });

function figures(r: BikeRide): [string, string, string][] {
  const v = r.values;
  const km = v["x:bike/distance"];
  return [
    [t("时长"), clockOf(r.end_ms - r.start_ms), ""],
    [t("平均功率"), num(v["x:bike/power_avg"], 1), "W"],
    [t("最大功率"), num(v["x:bike/power_max"]), "W"],
    [t("标准化功率（NP）"), num(r.np), "W"],
    [t("平均踏频"), num(v["x:bike/cadence_avg"], 1), t("转/分")],
    [t("平均心率"), num(v["x:bike/hr_avg"], 1), t("次/分")],
    [t("最高心率"), num(v["x:bike/hr_max"]), t("次/分")],
    [t("距离"), km === null || km === undefined ? "–" : fmt.number(km / 1000, { maximumFractionDigits: 2 }), "km"],
    [t("做功"), num(v["x:bike/work"], 2), "kJ"],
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
    <figure className="h-bike-curve" aria-label={t("{name}曲线", { name: label })}>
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
  back,
}: {
  rides: BikeRide[] | null;
  series: (r: BikeRide) => Promise<BikeSeries | null>;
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
  const pick = (n: number) => {
    setAt(n);
    setOpen(false);
  };
  return (
    <div className="h-page h-seca h-bike">
      <TopBar
        title={t("功率自行车")}
        sub={cur ? when(cur.start_ms) : undefined}
        back="page"
        onBack={back}
        right={
          list.length ? (
            <Button variant={open ? "secondary" : "ghost"} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              <History /> {t("历史")}
            </Button>
          ) : null
        }
      />
      {rides === null ? <p className="h-note">{t("正在打开…")}</p> : null}
      {rides && !list.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("暂无骑行记录")}</p>
          <p className="h-note">{t("在检测室骑过功率自行车以后，记录会显示在这里")}</p>
        </div>
      ) : null}
      {open && list.length ? (
        <section className="h-sec-hist" aria-label={t("骑行记录")}>
          <p className="h-note">{t("{n, number} 次骑行", { n: list.length })}</p>
          <ul>
            {list.map((r, n) => (
              <li key={`${r.source_id}|${r.start_ms}`}>
                <Button variant="ghost" className="h-sec-hi" aria-current={n === at ? "true" : undefined} onClick={() => pick(n)}>
                  <span>{when(r.start_ms)}</span>
                  <span className="h-note">
                    {clockOf(r.end_ms - r.start_ms)} · {num(r.values["x:bike/power_avg"], 1)} W
                  </span>
                  {n === 0 ? <span className="h-tag">{t("最新")}</span> : null}
                  {n === at ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur ? (
        <section className="h-card">
          <dl className="h-bike-figs">
            {figures(cur).map(([label, v, unit]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>
                  <b>{v}</b> {unit}
                </dd>
              </div>
            ))}
          </dl>
          {curves ? (
            <>
              <Curve label={t("功率")} unit="W" points={curves.power} ride={cur} />
              <Curve label={t("心率")} unit={t("次/分")} points={curves.hr} ride={cur} />
            </>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

export function BikeReportRow({ ride, go }: { ride: BikeRide; go: (path: string) => void }) {
  return (
    <button type="button" className="h-report" onClick={() => go("health/bike")}>
      <span className="h-report-t">
        <b>{t("骑行记录")}</b>
        <small>
          {fmt.date(ride.start_ms, "short")} · {clockOf(ride.end_ms - ride.start_ms)}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{t("平均功率")}</small>
          <b>{num(ride.values["x:bike/power_avg"], 1)} W</b>
        </span>
        <span>
          <small>NP</small>
          <b>{num(ride.np)} W</b>
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}
