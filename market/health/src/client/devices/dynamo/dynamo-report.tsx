import { domain, fmt } from "@pol/locale/words";
import { useEffect, useMemo, useState } from "react";
import { TopBar } from "../../parts.tsx";
import { ChangeCard } from "../change-card.tsx";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { ReportWait } from "../report-wait.tsx";
import { compareOf, type DynamoMode, type DynamoSide, type DynamoTest, groupsOf } from "./dynamo-model.ts";
import { movementName } from "./dynamo-movements.ts";
import { Choice, sideText, withUnit } from "./dynamo-self.tsx";

const t = domain("health");

type Series = (test: DynamoTest & { mode: DynamoMode }) => Promise<[number, number][]>;

const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
const keyOf = (x: DynamoTest) => `${x.source_id}:${x.start_ms}`;
const metricText = (mode: DynamoMode) => (mode === "force" ? t("Peak force") : t("Max angle"));

function deltaText(mode: DynamoMode, d: number | null): string | null {
  if (d === null) return null;
  if (Math.round(d) === 0) return t("Same as last time");
  return t("{value} vs last time", { value: `${d > 0 ? "+" : ""}${withUnit(mode, d)}` });
}

const GRIP_NOISE = { share: 0.059 };

const hands = (tests: readonly DynamoTest[]) =>
  (["left", "right"] as const).map((side) => ({
    key: side,
    label: sideText(side),
    readings: tests.flatMap((x) => (x.side === side && x.best !== null ? [{ v: x.best, at: x.start_ms, tz: x.tz_min }] : [])),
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

function Compare({ mode, tests }: { mode: DynamoMode; tests: DynamoTest[] }) {
  const c = compareOf(tests);
  const top = Math.max(c.left?.test.best ?? 0, c.right?.test.best ?? 0) || 1;
  return (
    <section className="h-card h-dyn-cmp" aria-label={t("Left and right")}>
      <p className="h-dyn-cap">{metricText(mode)}</p>
      <p className="h-dyn-verdict">{verdictText(mode, c.stronger, c.asym)}</p>
      <div className="h-dyn-bars">
        {(["left", "right"] as const).map((side) => {
          const v = c[side];
          const best = v?.test.best ?? null;
          const delta = deltaText(mode, v?.delta ?? null);
          return (
            <div key={side} className="h-dyn-bar" data-side={side} data-top={c.stronger === side ? "" : undefined}>
              <span className="h-dyn-bar-l">{sideText(side)}</span>
              <span className="h-dyn-bar-t">
                {best === null ? null : <span style={{ inlineSize: `${Math.max(2, (best / top) * 100)}%` }} />}
              </span>
              <b>{withUnit(mode, best)}</b>
              <small>{v ? (delta ?? fmt.date(v.test.start_ms, "short")) : t("Not tested yet")}</small>
            </div>
          );
        })}
      </div>
      <p className="h-note">{t("Latest test of each side. Difference = (larger − smaller) ÷ larger.")}</p>
    </section>
  );
}

function linesOf(points: readonly [number, number][], from: number, span: number, lo: number, hi: number): string {
  const h = hi - lo || 1;
  return points.map(([at, v]) => `${(((at - from) / span) * 100).toFixed(2)},${(100 - ((v - lo) / h) * 100).toFixed(2)}`).join(" ");
}

function Curves({ mode, shown, series }: { mode: DynamoMode; shown: DynamoTest[]; series: Series }) {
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
  if (!data?.length) return null;
  const span = Math.max(...data.map((d) => d.test.end_ms - d.test.start_ms), 1000);
  const vs = data.flatMap((d) => d.points.map(([, v]) => v));
  const lo = Math.min(0, ...vs);
  const hi = Math.max(...vs);
  return (
    <figure className="h-card h-dyn-curve" aria-label={t("{name} curve", { name: metricText(mode) })}>
      <figcaption>
        {data.map((d) => (
          <span key={keyOf(d.test)} className="h-dyn-key" data-side={d.test.side ?? undefined}>
            {d.test.side ? sideText(d.test.side) : "–"} · {when(d.test.start_ms)}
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

function History({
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
    <section className="h-card h-dyn-hist">
      <h2>{t("All tests")}</h2>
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
                  <span>{when(x.start_ms)}</span>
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
        <b>{deviceTitle("dynamo")}</b>
        <small>
          {fmt.date(test.start_ms, "short")} · {movementName(test.movement)} · {test.side ? sideText(test.side) : "–"}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{metricText(test.mode)}</small>
          <b>{withUnit(test.mode, test.best)}</b>
        </span>
      </span>
    </button>
  );
}

export function DynamoReport({ tests, series, back }: { tests: DynamoTest[] | null; series: Series; back: () => void }) {
  const groups = groupsOf(tests ?? []);
  const [key, setKey] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const g = groups.find((x) => x.key === key) ?? groups[0];
  const one = picked ? g?.tests.find((x) => keyOf(x) === picked) : undefined;
  const c = g ? compareOf(g.tests) : null;
  const left = c?.left?.test;
  const right = c?.right?.test;
  const shown = useMemo(() => (one ? [one] : [left, right].filter((x): x is DynamoTest => !!x)), [one, left, right]);
  return (
    <div className="h-page h-dyn h-dyn-report">
      <TopBar title={deviceTitle("dynamo")} sub={DEVICE_MODEL.dynamo} back="page" onBack={back} />
      {tests === null ? <ReportWait kind="dynamo" /> : null}
      {tests !== null && !g ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No grip strength tests yet.")}</p>
          <p className="h-note">{t("Scan the code on the device in the testing room to start a test.")}</p>
        </div>
      ) : null}
      {g ? (
        <>
          {groups.length > 1 ? (
            <Choice
              label={t("Movement")}
              options={groups.map((x) => x.key)}
              value={g.key}
              onChange={(k) => {
                setKey(k);
                setPicked(null);
              }}
              text={(k) => movementName(groups.find((x) => x.key === k)?.movement ?? null)}
              disabled={false}
            />
          ) : null}
          {groups.length > 1 ? null : <h2 className="h-dyn-head">{movementName(g.movement)}</h2>}
          {g.movement === "grip" && g.mode === "force" ? (
            <ChangeCard name={t("Grip strength")} lines={hands(g.tests)} pick="best" noise={GRIP_NOISE} unit="N" digits={0} />
          ) : null}
          <Compare mode={g.mode} tests={g.tests} />
          <Curves mode={g.mode} shown={shown} series={series} />
          <History mode={g.mode} tests={g.tests} picked={picked} pick={setPicked} />
        </>
      ) : null}
    </div>
  );
}
