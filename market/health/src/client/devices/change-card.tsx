import { domain, fmt } from "@pol/locale/words";
import { type PointerEvent, useId, useState } from "react";
import { changeOf, dailyOf, heightsOf, isHighest, type Reading } from "../lib/health/score/change.ts";
import { SURE_DAYS, sayOf } from "./change-words.ts";
import { LEAST } from "./spark.tsx";
import { tested } from "./station-time.ts";
import type { Tracked } from "./tracked.ts";

const t = domain("health");

const EDGE = 3;

interface Line {
  key: string;
  label: string;
  readings: readonly Reading[];
}

const dateOf = (r: Reading): string => tested(r.at, r.tz);

function Pairs({ lines, show }: { lines: readonly (Line & { days: readonly Reading[] })[]; show: (v: number) => string }) {
  const top = Math.max(...lines.flatMap(({ days }) => days.map((r) => r.v))) || 1;
  return (
    <div className="h-chg-two">
      {lines.map(({ key, label, days }) => (
        <ul key={key} data-side={key} aria-label={label}>
          {days.map((r, i) => (
            <li key={r.at} data-now={i === days.length - 1 ? "" : undefined}>
              <span>{dateOf(r)}</span>
              <i aria-hidden="true">
                <u style={{ inlineSize: `${Math.max(2, (r.v / top) * 100)}%` }} />
              </i>
              <b>{show(r.v)}</b>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function ChangeCard({
  lines,
  latest,
  rule,
  note,
}: {
  lines: readonly Line[];
  latest: boolean;
  rule: Tracked;
  note?: string | null;
}) {
  const { pick, noise, unit, digits } = rule;
  const id = useId();
  const [picked, setPicked] = useState<number | null>(null);
  const show = (v: number): string => `${fmt.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`;
  const dated = lines.map((line) => ({ ...line, days: dailyOf(line.readings, pick) }));
  const shown = dated.flatMap((line) => {
    const change = changeOf(line.days, noise);
    return change ? [{ ...line, change }] : [];
  });
  if (!shown.length) {
    const first = dated.flatMap(({ days, ...line }) => (days[0] ? [{ ...line, r: days[0] }] : []));
    return latest && first.length ? (
      <section className="h-sec h-chg" aria-labelledby={id}>
        <header className="h-sec-h">
          <h2 id={id}>{t("Over time")}</h2>
        </header>
        <ul className="h-chg-l">
          {first.map(({ key, label, r }) => (
            <li key={key} data-side={key}>
              <span className="h-chg-k">{label}</span>
              <b>{show(r.v)}</b>
              <span>{t("Starting point, {date}", { date: dateOf(r) })}</span>
            </li>
          ))}
        </ul>
        <p className="h-note">{t("Your next test will be compared with this one.")}</p>
      </section>
    ) : null;
  }

  const all = shown.flatMap((s) => s.days);
  const from = Math.min(...all.map((r) => r.at));
  const to = Math.max(...all.map((r) => r.at));
  const y = heightsOf(
    all.map((r) => r.v),
    noise,
  );
  const x = (at: number): number => EDGE + ((at - from) / (to - from || 1)) * (100 - 2 * EDGE);
  const drawn = shown.some((s) => s.days.length >= LEAST);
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
              {latest && !dayOf && change.way !== "down" && isHighest(days, digits) ? (
                <span className="h-tag">{t("Highest so far")}</span>
              ) : null}
            </li>
          );
        })}
      </ul>
      {drawn ? null : <Pairs lines={shown} show={show} />}
      {drawn ? (
        <>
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
                  {days.length < LEAST ? null : (
                    <polyline points={days.map((r) => `${x(r.at).toFixed(2)},${y(r.v).toFixed(2)}`).join(" ")} />
                  )}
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
        </>
      ) : null}
      {hints.length ? <p className="h-note">{hints.reduce((first, next) => t("{first} {next}", { first, next }))}</p> : null}
    </section>
  );
}
