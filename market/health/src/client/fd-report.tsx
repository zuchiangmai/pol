import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ArrowDown, ArrowUp, Check, ChevronRight, History } from "lucide-react";
import { useState } from "react";
import { deltaOf, type FdSession, figureOf, KEY, startOf, trendOf } from "./fd-model.ts";
import { FD_BY_TEST } from "./lib/health/metrics/fd.ts";
import { digits, unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { TopBar } from "./parts.tsx";
import { TREND_MIN, trendXY } from "./seca-model.ts";

const t = domain("health");

const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });
const clock = (ms: number) => fmt.dateTime(ms, { timeStyle: "short" });
const testLabel = (test: string) => (test === "cmj" ? t("Countermovement jump (CMJ)") : test.toUpperCase());
const show = (v: number) => fmt.number(v, digits(v));

function keyText(s: FdSession, k: number): string {
  const code = KEY[s.test];
  const tr = s.trials[k];
  const v = code ? figureOf(tr, code) : null;
  if (!code || v === null) return "–";
  const row = FD_BY_TEST[s.test]?.find(([c]) => c === code);
  return `${show(v)} ${unitLabel(row?.[2] ?? "")}`.trim();
}

function Delta({ d, unit }: { d: number | null; unit: string }) {
  if (d === null) return null;
  if (/^[0.,\s]*$/.test(show(Math.abs(d)))) return null;
  const signed = fmt.number(d, { ...digits(d), signDisplay: "exceptZero" });
  return (
    <span
      className="h-sec-d"
      data-dir={d > 0 ? "up" : "down"}
      role="img"
      aria-label={t("Compared with last time: {d}", { d: `${signed} ${unit}`.trim() })}
    >
      <span className="h-sec-dl">{t("vs. last time")}</span>
      {d > 0 ? <ArrowUp /> : <ArrowDown />}
      {show(Math.abs(d))}
    </span>
  );
}

function Trend({ sessions, i, code }: { sessions: readonly FdSession[]; i: number; code: string }) {
  const pts = trendOf(sessions, i, code);
  if (pts.length < TREND_MIN) return null;
  const xy = trendXY(pts.map((p) => p.v));
  const line = xy.map((p) => `${p.x},${p.y}`).join(" ");
  const last = xy.length - 1;
  return (
    <figure className="h-sec-trend" aria-label={t("Trend over {n, number} measurements", { n: pts.length })}>
      <div className="h-sec-plot">
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <polygon points={`${(xy[0] as { x: number }).x},100 ${line} ${(xy[last] as { x: number }).x},100`} className="h-sec-area" />
          <polyline
            points={line}
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            vectorEffect="non-scaling-stroke"
            strokeLinejoin="round"
          />
        </svg>
        {xy.map((p, k) => (
          <span
            key={(pts[k] as { at: number }).at}
            className="h-sec-dot"
            data-now={k === last ? "" : undefined}
            style={{ insetInlineStart: `${p.x}%`, insetBlockStart: `${p.y}%` }}
          />
        ))}
      </div>
      <figcaption>
        <small>{fmt.date((pts[0] as { at: number }).at, "short")}</small>
        <small>{t("This time")}</small>
      </figcaption>
    </figure>
  );
}

export function FdReport({ sessions, back }: { sessions: readonly FdSession[] | null; back: () => void }) {
  const [i, setI] = useState(0);
  const [jump, setJump] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const list = sessions ?? [];
  const at = Math.min(i, Math.max(0, list.length - 1));
  const cur = list[at];
  const k = cur ? (jump !== null && jump < cur.trials.length ? jump : cur.best) : 0;
  const tr = cur?.trials[k];
  const onBest = !!cur && k === cur.best;
  const rows = cur ? (FD_BY_TEST[cur.test] ?? []) : [];
  const pick = (n: number) => {
    setI(n);
    setJump(null);
    setOpen(false);
  };
  return (
    <div className="h-page h-seca h-fd">
      <TopBar
        title={t("VALD ForceDecks Tests")}
        sub={cur ? `VALD ForceDecks · ${when(startOf(cur))}` : undefined}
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
      {sessions === null ? <p className="h-note">{t("Opening…")}</p> : null}
      {sessions && !list.length ? (
        <div className="h-notice">
          <p className="h-notice-t">{t("No VALD ForceDecks tests yet")}</p>
          <p className="h-note">{t("After a VALD ForceDecks test in the testing room, the results appear here.")}</p>
        </div>
      ) : null}
      {open && list.length ? (
        <section className="h-sec-hist" aria-label={t("Test Records")}>
          <p className="h-note">{t("{n, number} tests", { n: list.length })}</p>
          <ul>
            {list.map((s, n) => (
              <li key={`${s.device}|${s.test}|${startOf(s)}`}>
                <Button variant="ghost" className="h-sec-hi" aria-current={n === at ? "true" : undefined} onClick={() => pick(n)}>
                  <span>{when(startOf(s))}</span>
                  <span className="h-note">
                    {testLabel(s.test)} · {t("{n, number} jumps", { n: s.trials.length })} · {keyText(s, s.best)}
                  </span>
                  {n === 0 ? <span className="h-tag">{t("Latest")}</span> : null}
                  {n === at ? <Check /> : null}
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {cur && at > 0 ? (
        <div className="h-banner" data-tone="info" role="status">
          <span className="h-banner-t">{t("Viewing the test from {date}", { date: when(startOf(cur)) })}</span>
          <Button variant="ghost" onClick={() => pick(0)}>
            {t("Back to Latest")}
          </Button>
        </div>
      ) : null}
      {cur && tr ? (
        <>
          <section className="h-sec" aria-label={testLabel(cur.test)}>
            <header className="h-sec-h">
              <h2>{testLabel(cur.test)}</h2>
              <span className="h-sec-ab">{t("{n, number} jumps", { n: cur.trials.length })}</span>
            </header>
            <p className="h-note">
              {onBest
                ? cur.trials.length > 1
                  ? t("Below is the best jump from this test (jump {k, number}).", { k: k + 1 })
                  : t("One jump in this test")
                : t("Below is jump {k, number}, {time}", { k: k + 1, time: clock(tr.start_ms) })}
            </p>
            {cur.trials.length > 1 ? (
              <ul className="h-fd-jumps" aria-label={t("Each Jump")}>
                {cur.trials.map((x, n) => (
                  <li key={x.start_ms}>
                    <Button
                      variant={n === k ? "secondary" : "ghost"}
                      aria-pressed={n === k}
                      onClick={() => setJump(n === cur.best ? null : n)}
                    >
                      {t("Jump {k, number}", { k: n + 1 })} · {keyText(cur, n)}
                      {n === cur.best ? <span className="h-tag">{t("Best")}</span> : null}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
          <section className="h-sec" aria-label={t("All Metrics")}>
            <dl className="h-fd-vals">
              {rows.map(([code, name, unit]) => {
                const v = figureOf(tr, code);
                const u = unitLabel(unit);
                return (
                  <div key={code} data-key={code === KEY[cur.test] ? "" : undefined}>
                    <dt>{metricName(code, name)}</dt>
                    <dd>
                      {v === null ? "–" : show(v)}
                      {v !== null && u ? <small> {u}</small> : null}
                      {onBest ? <Delta d={deltaOf(list, at, code)} unit={u} /> : null}
                    </dd>
                    {onBest && code === KEY[cur.test] ? <Trend sessions={list} i={at} code={code} /> : null}
                  </div>
                );
              })}
            </dl>
          </section>
          <p className="h-note">{t("Comparisons use the best jump from each test.")}</p>
        </>
      ) : null}
    </div>
  );
}

/** 首页「力量与跳跃」卡里的一行：最近一次上 ForceDecks，跳了几下、最好的一跳，点进测试记录 */
export function FdReportRow({ session, go }: { session: FdSession; go: (path: string) => void }) {
  return (
    <button type="button" className="h-report" onClick={() => go("health/fd")}>
      <span className="h-report-t">
        <b>{t("VALD ForceDecks Test Records")}</b>
        <small>
          VALD ForceDecks · {fmt.date(startOf(session), "short")} · {t("{n, number} jumps", { n: session.trials.length })}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{t("Best Jump")}</small>
          <b>{keyText(session, session.best)}</b>
        </span>
      </span>
      <ChevronRight aria-hidden="true" className="h-report-go" />
    </button>
  );
}
