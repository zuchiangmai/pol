import { domain, fmt } from "@pol/locale/words";
import { type PointerEvent, useId, useState } from "react";
import { type Change, changeOf, dailyOf, errorOf, type Noise, type Reading } from "../lib/health/score/change.ts";
import { tested } from "./station-time.ts";

const t = domain("health");

const SURE_DAYS = 6;
const EDGE = 3;

interface Line {
  key: string;
  label: string;
  readings: readonly Reading[];
}

const dateOf = (r: Reading): string => tested(r.at, r.tz);

function sayOf(c: Change, d: string): string {
  if (c.days === 2)
    return c.way === "same"
      ? t("About the same as last time.")
      : c.way === "up"
        ? t("About {d} higher than last time.", { d })
        : t("About {d} lower than last time.", { d });
  if (c.days < SURE_DAYS)
    return c.way === "same"
      ? t("About the same as before.")
      : c.way === "up"
        ? t("About {d} higher than before.", { d })
        : t("About {d} lower than before.", { d });
  return c.way === "same"
    ? t("About the same as when you started.")
    : c.way === "up"
      ? t("About {d} higher than when you started.", { d })
      : t("About {d} lower than when you started.", { d });
}

export function ChangeCard({
  lines,
  latest,
  pick,
  noise,
  unit,
  digits,
  note,
}: {
  lines: readonly Line[];
  latest: boolean;
  pick: "last" | "best";
  noise: Noise;
  unit: string;
  digits: number;
  note?: string | null;
}) {
  const id = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const dated = lines.map((line) => ({ ...line, days: dailyOf(line.readings, pick) }));
  const shown = dated.flatMap((line) => {
    const change = changeOf(line.days, noise);
    return change ? [{ ...line, change }] : [];
  });
  if (!shown.length) {
    const last = dated.flatMap(({ days }) => days).reduce<Reading | null>((a, r) => (a && a.at > r.at ? a : r), null);
    return latest && last ? (
      <section className="h-sec h-chg" aria-labelledby={id}>
        <header className="h-sec-h">
          <h2 id={id}>{t("Over time")}</h2>
        </header>
        <p className="h-chg-none">{t("Only one day of data so far, so there’s no trend to show yet")}</p>
        <div className="h-chg-one">
          <i aria-hidden="true" />
          <span>{dateOf(last)}</span>
        </div>
      </section>
    ) : null;
  }

  const all = shown.flatMap((s) => s.days);
  const from = Math.min(...all.map((r) => r.at));
  const to = Math.max(...all.map((r) => r.at));
  const vals = all.map((r) => r.v);
  const low = Math.min(...vals);
  const high = Math.max(...vals);
  const span = Math.max(high - low, 4 * errorOf(noise, (low + high) / 2)) * 1.2 || 1;
  const floor = (low + high) / 2 - span / 2;
  const x = (at: number): number => EDGE + ((at - from) / (to - from || 1)) * (100 - 2 * EDGE);
  const y = (v: number): number => 100 - ((v - floor) / span) * 100;
  const show = (v: number): string => `${fmt.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`;

  const stamps = [...new Set(all.map((r) => r.at))];
  const near = (e: PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    if (!box.width) return;
    const at = ((e.clientX - box.left) / box.width) * 100;
    setPicked(stamps.reduce((a, b) => (Math.abs(x(b) - at) < Math.abs(x(a) - at) ? b : a)));
  };
  const chosen = picked === null ? undefined : all.find((r) => r.at === picked);
  const dayOf = chosen ? dateOf(chosen) : null;
  const ends = all.reduce<[Reading, Reading]>(([a, b], r) => [r.at < a.at ? r : a, r.at > b.at ? r : b], [all[0], all[0]] as [
    Reading,
    Reading,
  ]);
  const fewest = Math.min(...shown.map((s) => s.change.days));
  const hints = [
    shown.some((s) => s.change.way !== "same" && s.change.days < SURE_DAYS) ? t("A few more tests will make it clearer.") : null,
    fewest <= 3 ? t("Tests compare best at the same time of day and in the same state.") : null,
    note ?? null,
  ].filter((h) => h !== null);

  return (
    <section className="h-sec h-chg" aria-labelledby={id}>
      <header className="h-sec-h">
        <h2 id={id}>{t("Over time")}</h2>
      </header>
      <ul className="h-chg-l">
        {shown.map(({ key, label, days, change }) => {
          const r = dayOf ? days.find((d) => dateOf(d) === dayOf) : days.at(-1);
          return (
            <li key={key} data-side={key}>
              <span className="h-chg-k">{label}</span>
              <b>{r ? show(r.v) : "–"}</b>
              <span>{sayOf(change, show(change.by))}</span>
            </li>
          );
        })}
      </ul>
      <div
        className="h-chg-plot"
        aria-hidden="true"
        onPointerDown={near}
        onPointerMove={near}
        onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
      >
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {shown.map(({ key, days, change }) => (
            <g key={key} data-side={key}>
              {change.start !== null ? <line className="h-chg-from" x1={0} x2={100} y1={y(change.start)} y2={y(change.start)} /> : null}
              {change.now !== null && change.recent > 1 ? (
                <line
                  className="h-chg-now"
                  x1={x((days.at(-change.recent) as Reading).at)}
                  x2={x((days.at(-1) as Reading).at)}
                  y1={y(change.now)}
                  y2={y(change.now)}
                />
              ) : null}
              <polyline points={days.map((r) => `${x(r.at).toFixed(2)},${y(r.v).toFixed(2)}`).join(" ")} />
            </g>
          ))}
        </svg>
        {shown.map(({ key, days }) =>
          days.map((r, i) => (
            <i
              key={`${key}${r.at}`}
              data-side={key}
              data-now={(dayOf ? dateOf(r) === dayOf : i === days.length - 1) ? "" : undefined}
              style={{ left: `${x(r.at)}%`, top: `${y(r.v)}%` }}
            />
          )),
        )}
        {shown.length === 1 && shown[0]?.change.start != null ? (
          <small style={{ top: `${y(shown[0].change.start)}%` }}>{t("Start", { $ctx: "first level on a chart" })}</small>
        ) : null}
      </div>
      <p className="h-chg-d" aria-hidden="true">
        {dayOf ? <span>{dayOf}</span> : [<span key="a">{dateOf(ends[0])}</span>, <span key="b">{dateOf(ends[1])}</span>]}
      </p>
      <ul className="visually-hidden">
        {shown.flatMap(({ key, label, days }) =>
          days.map((r) => (
            <li key={`${key}${r.at}`}>
              {label} {dateOf(r)} {show(r.v)}
            </li>
          )),
        )}
      </ul>
      {hints.length ? <p className="h-note">{hints.reduce((first, next) => t("{first} {next}", { first, next }))}</p> : null}
    </section>
  );
}
