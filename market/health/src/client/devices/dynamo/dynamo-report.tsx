import { domain, fmt } from "@pol/locale/words";
import { ChevronRight } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Bar, BoneCard, Placeholder } from "../../bones.tsx";
import type { DynamoMode, DynamoSide, DynamoTest } from "../../lib/health/lab/dynamo.ts";
import { localDay } from "../../lib/health/score/sleep/clock.ts";
import { ChangeCard } from "../change-card.tsx";
import { Delta } from "../delta.tsx";
import { deviceTitle } from "../registry.tsx";
import { ReportPage, usePicked } from "../report-page.tsx";
import { ResultCard } from "../result-card.tsx";
import { Choice } from "../station-parts.tsx";
import { tested } from "../station-time.ts";
import { TRACKED } from "../tracked.ts";
import { compareOf, groupsOf, handReadings } from "./dynamo-model.ts";
import { movementName } from "./dynamo-movements.ts";
import { sideText, withUnit } from "./dynamo-self.tsx";

const t = domain("health");

type Series = (test: DynamoTest & { mode: DynamoMode }) => Promise<[number, number][]>;

const clock = (x: DynamoTest) => tested(x.start_ms, x.tz_min, "clock");
const when = (x: DynamoTest, day: string) => (dayOf(x) === day ? clock(x) : tested(x.start_ms, x.tz_min, "minute"));
const keyOf = (x: DynamoTest) => `${x.source_id}:${x.start_ms}`;
const metricText = (mode: DynamoMode) => (mode === "force" ? t("Peak force") : t("Max angle"));

function changeOf(mode: DynamoMode, d: number | null) {
  if (d === null || Math.round(d) === 0) return null;
  return { up: d > 0, text: withUnit(mode, Math.abs(d)), signed: `${d > 0 ? "+" : ""}${withUnit(mode, d)}` };
}

const dayOf = (x: DynamoTest) => localDay(x.start_ms, x.tz_min);

interface Day {
  day: string;
  at: number;
  tz: number;
  tests: DynamoTest[];
}

function daysOf(tests: readonly DynamoTest[]): Day[] {
  const out = new Map<string, Day>();
  for (const x of tests) {
    const day = dayOf(x);
    const had = out.get(day);
    if (had) had.tests.push(x);
    else out.set(day, { day, at: x.start_ms, tz: x.tz_min, tests: [x] });
  }
  return [...out.values()].sort((a, b) => (a.day < b.day ? 1 : -1));
}

function sidesText(mode: DynamoMode, tests: readonly DynamoTest[]): string {
  const c = compareOf(tests);
  return (["left", "right"] as const)
    .flatMap((side) => (c[side] ? [`${sideText(side)} ${withUnit(mode, c[side].test.best)}`] : []))
    .join(" · ");
}

const hands = (tests: readonly DynamoTest[]) =>
  (["left", "right"] as const).map((side) => ({
    key: side,
    label: sideText(side),
    readings: handReadings(tests, side),
  }));

function verdictText(mode: DynamoMode, stronger: DynamoSide | "even" | null, asym: number | null): string {
  if (stronger === null || asym === null) return t("Test the other side to see the difference.");
  if (stronger === "even") return t("Left and right are even.");
  if (mode === "force")
    return stronger === "left"
      ? t("Left is {n, number}% stronger than right.", { n: asym })
      : t("Right is {n, number}% stronger than left.", { n: asym });
  return stronger === "left"
    ? t("Left moves {n, number}% further than right.", { n: asym })
    : t("Right moves {n, number}% further than left.", { n: asym });
}

function Compare({
  mode,
  movement,
  tests,
  today,
  tracked,
}: {
  mode: DynamoMode;
  movement: string | null;
  tests: DynamoTest[];
  today: Day;
  tracked: boolean;
}) {
  const c = compareOf(tests);
  const top = Math.max(c.left?.test.best ?? 0, c.right?.test.best ?? 0) || 1;
  const best = today.tests.reduce<DynamoTest | null>(
    (a, x) => (x.best !== null && x.best > (a?.best ?? Number.NEGATIVE_INFINITY) ? x : a),
    null,
  );
  const both = new Set(today.tests.flatMap((x) => x.side ?? [])).size > 1;
  const unit = mode === "force" ? "N" : "°";
  const side = !best?.side ? null : both ? (best.side === "right" ? t("Right, best") : t("Left, best")) : sideText(best.side);
  return (
    <ResultCard
      kind="dynamo"
      at={today.at}
      title={metricText(mode)}
      {...(movement === "grip" ? { abbr: movementName(movement) } : {})}
      about={[
        mode === "force"
          ? t("The highest force you reached in one squeeze or push.")
          : t("The furthest angle you reached in one movement."),
        t("Left and right are compared by each side’s best test that day. Difference = (larger − smaller) ÷ larger."),
      ]}
      value={best?.best == null ? null : fmt.number(best.best, { maximumFractionDigits: 0 })}
      unit={unit}
      label={[movement === "grip" ? null : movementName(movement), side].filter(Boolean).join(" · ")}
    >
      <p className="h-dyn-verdict">{verdictText(mode, c.stronger, c.asym)}</p>
      <div className="h-dyn-bars">
        {(["left", "right"] as const).map((side) => {
          const v = c[side];
          const best = v?.test.best ?? null;
          const change = tracked ? null : changeOf(mode, v?.delta ?? null);
          const older = v && dayOf(v.test) !== today.day ? tested(v.test.start_ms, v.test.tz_min) : null;
          return (
            <div key={side} className="h-dyn-bar" data-side={side} data-top={c.stronger === side ? "" : undefined}>
              <span className="h-dyn-bar-l">{sideText(side)}</span>
              <span className="h-dyn-bar-t">
                {best === null ? null : <span style={{ inlineSize: `${Math.max(2, (best / top) * 100)}%` }} />}
              </span>
              <b>{withUnit(mode, best)}</b>
              {v && !change && !older ? null : (
                <small>
                  {v ? null : t("Not tested yet")}
                  {change ? <Delta {...change} /> : null}
                  {older}
                </small>
              )}
            </div>
          );
        })}
      </div>
    </ResultCard>
  );
}

function linesOf(points: readonly [number, number][], from: number, span: number, lo: number, hi: number): string {
  const h = hi - lo || 1;
  return points.map(([at, v]) => `${(((at - from) / span) * 100).toFixed(2)},${(100 - ((v - lo) / h) * 100).toFixed(2)}`).join(" ");
}

function Curves({ mode, day, shown, series }: { mode: DynamoMode; day: string; shown: DynamoTest[]; series: Series }) {
  const [data, setData] = useState<{ test: DynamoTest; points: [number, number][] }[] | null>(null);
  useEffect(() => {
    let live = true;
    setData(null);
    void Promise.all(shown.map(async (test) => ({ test, points: await series({ ...test, mode }).catch(() => []) })))
      .then((d) => live && setData(d.filter((x) => x.points.length > 1)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [shown, mode, series]);
  if (!data)
    return (
      <Placeholder>
        <BoneCard h={251}>
          <Bar h={150} />
        </BoneCard>
      </Placeholder>
    );
  if (!data.length) return null;
  const span = Math.max(...data.map((d) => d.test.end_ms - d.test.start_ms), 1000);
  const vs = data.flatMap((d) => d.points.map(([, v]) => v));
  const lo = Math.min(0, ...vs);
  const hi = Math.max(...vs);
  return (
    <figure className="h-sec h-dyn-curve" aria-label={t("{name} curve", { name: metricText(mode) })}>
      <figcaption>
        <h2>{t("{name} curve", { name: metricText(mode) })}</h2>
        {data.map((d) => (
          <span key={keyOf(d.test)} className="h-dyn-key" data-side={d.test.side ?? undefined}>
            {d.test.side ? sideText(d.test.side) : "–"} · {when(d.test, day)}
          </span>
        ))}
      </figcaption>
      <div className="h-dyn-plot">
        <span className="h-dyn-axis" data-at="top">
          {withUnit(mode, hi)}
        </span>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {data.map((d) => (
            <polyline
              key={keyOf(d.test)}
              data-side={d.test.side ?? undefined}
              points={linesOf(d.points, d.test.start_ms, span, lo, hi)}
              fill="none"
              strokeWidth="2"
              vectorEffect="non-scaling-stroke"
            />
          ))}
        </svg>
        <span className="h-dyn-axis" data-at="end">
          {t("{n, number} s", { n: Math.round(span / 1000) })}
        </span>
      </div>
    </figure>
  );
}

function DayTests({
  mode,
  tests,
  picked,
  pick,
}: {
  mode: DynamoMode;
  tests: DynamoTest[];
  picked: string | null;
  pick: (k: string | null) => void;
}) {
  return (
    <section className="h-sec h-dyn-hist">
      <header className="h-sec-h">
        <h2>{t("Tests on this day")}</h2>
      </header>
      <ul>
        {tests.map((x) => {
          const k = keyOf(x);
          return (
            <li key={k}>
              <button type="button" className="h-dyn-item" aria-pressed={picked === k} onClick={() => pick(picked === k ? null : k)}>
                <span className="h-dyn-side" data-side={x.side ?? undefined}>
                  {x.side ? sideText(x.side) : "–"}
                </span>
                <span className="h-dyn-item-t">
                  <span>{clock(x)}</span>
                  <small>
                    {t("{n, plural, one {# rep} other {# reps}}", { n: x.reps })}
                    {x.bad_s > 0 ? <span className="h-dyn-lost"> · {t("Some data was lost")}</span> : null}
                  </small>
                </span>
                <b>{withUnit(mode, x.best)}</b>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function DynamoHomeRow({ test, go }: { test: DynamoTest; go: (path: string) => void }) {
  if (!test.mode) return null;
  return (
    <button type="button" className="h-report" onClick={() => go("health/dynamo")}>
      <span className="h-report-t">
        <b>{test.movement === "grip" ? deviceTitle("dynamo") : movementName(test.movement)}</b>
        <small>
          {tested(test.start_ms, test.tz_min)} · {test.side ? sideText(test.side) : "–"}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{metricText(test.mode)}</small>
          <b>{withUnit(test.mode, test.best)}</b>
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}

export function DynamoReport({
  tests,
  series,
  back,
  start,
}: {
  tests: DynamoTest[] | null;
  series: Series;
  back: () => void;
  start?: () => void;
}) {
  const groups = groupsOf(tests ?? []);
  const [key, setKey] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const g = groups.find((x) => x.key === key) ?? groups[0];
  const days = g ? daysOf(g.tests) : [];
  const [at, setN] = usePicked(days.map((d) => d.day));
  const cur = days[at];
  const upTo = g && cur ? g.tests.filter((x) => dayOf(x) <= cur.day) : [];
  const one = picked ? cur?.tests.find((x) => keyOf(x) === picked) : undefined;
  const c = compareOf(upTo);
  const left = c.left?.test;
  const right = c.right?.test;
  const shown = useMemo(() => (one ? [one] : [left, right].filter((x): x is DynamoTest => !!x)), [one, left, right]);
  const tracked = g?.movement === "grip" && g.mode === "force";
  const lines = tracked ? hands(upTo) : [];
  const history = <ChangeCard lines={lines} latest={at === 0} rule={TRACKED.dynamo} />;
  const pick = (k: number) => {
    setN(k);
    setPicked(null);
  };
  return (
    <ReportPage
      kind="dynamo"
      className="h-dyn h-dyn-report"
      past={
        tests &&
        days.map((d) => ({
          key: d.day,
          at: d.at,
          tz: d.tz,
          title: tested(d.at, d.tz),
          note: sidesText(g?.mode ?? "force", d.tests),
        }))
      }
      shown={at}
      pick={pick}
      listName={t("Test Records")}
      count={(k) => t("{n, plural, one {Tests on # day} other {Tests on # days}}", { n: k })}
      viewing={(date) => t("Viewing the test from {date}", { date })}
      empty={{
        title: t("No grip strength tests yet."),
        body: t("Scan the code on the device in the testing room to start a test."),
      }}
      back={back}
      start={start}
    >
      {g && cur ? (
        <>
          {groups.length > 1 ? (
            <Choice
              label={t("Movement")}
              options={groups.map((x) => x.key)}
              value={g.key}
              onChange={(k) => {
                setKey(k);
                pick(0);
              }}
              text={(k) => movementName(groups.find((x) => x.key === k)?.movement ?? null)}
            />
          ) : null}
          <Compare mode={g.mode} movement={g.movement} tests={upTo} today={cur} tracked={tracked} />
          {history}
          <Curves mode={g.mode} day={cur.day} shown={shown} series={series} />
          <DayTests mode={g.mode} tests={cur.tests} picked={picked} pick={setPicked} />
        </>
      ) : null}
    </ReportPage>
  );
}
