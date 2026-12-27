import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { FD_BY_TEST } from "../../lib/health/metrics/fd.ts";
import { digits, unitLabel } from "../../model.ts";
import { metricName } from "../../names.ts";
import { ChangeCard } from "../change-card.tsx";
import { Delta } from "../delta.tsx";
import { deviceTitle } from "../registry.tsx";
import { ReportPage, usePicked } from "../report-page.tsx";
import { ResultCard } from "../result-card.tsx";
import { tested } from "../station-time.ts";
import { TRACKED } from "../tracked.ts";
import { deltaOf, type FdSession, figureOf, isSound, KEY, readingsOf, startOf, zoneOf } from "./fd-model.ts";

const t = domain("health");

const keyOf = (s: FdSession): string => `${s.device}|${s.test}|${startOf(s)}`;
const testLabel = (test: string) => (test === "cmj" ? t("Countermovement jump (CMJ)") : test.toUpperCase());
const show = (v: number) => fmt.number(v, digits(v));

const unitOf = (test: string): string => FD_BY_TEST[test]?.find(([c]) => c === KEY[test])?.[2] ?? "";

function keyText(s: FdSession, k: number): string {
  const code = KEY[s.test];
  const tr = s.trials[k];
  const v = code ? figureOf(tr, code) : null;
  if (!code || v === null) return "–";
  return `${show(v)} ${unitLabel(unitOf(s.test))}`.trim();
}

function changeOf(v: number | null, d: number | null, unit: string) {
  if (v === null || d === null) return null;
  const text = fmt.number(Math.abs(d), digits(v));
  if (/^[0.,\s]*$/.test(text)) return null;
  return { up: d > 0, text, signed: `${fmt.number(d, { ...digits(v), signDisplay: "exceptZero" })} ${unit}`.trim() };
}

export function FdReport({ sessions, back, start }: { sessions: readonly FdSession[] | null; back: () => void; start?: () => void }) {
  const [jump, setJump] = useState<number | null>(null);
  const list = sessions ?? [];
  const [at, setI] = usePicked(list.map(keyOf));
  const cur = list[at];
  const k = cur ? (jump !== null && jump < cur.trials.length ? jump : cur.best) : 0;
  const tr = cur?.trials[k];
  const onBest = !!cur && k === cur.best;
  const rows = (cur ? (FD_BY_TEST[cur.test] ?? []) : []).flatMap(([code, name, unit]) => {
    const v = figureOf(tr, code);
    if (v === null) return [];
    const d = onBest && code !== KEY[cur?.test ?? ""] ? deltaOf(list, at, code) : null;
    return [{ code, name: metricName(code, name), v, unit: unitLabel(unit), change: changeOf(v, d, unitLabel(unit)) }];
  });
  const past = cur?.test === "cmj" ? readingsOf(list, at, KEY.cmj as string) : [];
  const headline = cur ? figureOf(tr, KEY[cur.test] ?? "") : null;
  const history = <ChangeCard lines={[{ key: "cmj", label: t("Jump height"), readings: past }]} latest={at === 0} rule={TRACKED.fd} />;
  const pick = (n: number) => {
    setI(n);
    setJump(null);
  };
  return (
    <ReportPage
      kind="fd"
      className="h-fd"
      past={
        sessions &&
        list.map((s) => ({
          key: keyOf(s),
          at: startOf(s),
          tz: zoneOf(s),
          title: tested(startOf(s), zoneOf(s), "minute"),
          note: `${testLabel(s.test)} · ${t("{n, number} jumps", { n: s.trials.length })} · ${keyText(s, s.best)}`,
        }))
      }
      shown={at}
      pick={pick}
      listName={t("Test Records")}
      count={(x) => t("{n, number} tests", { n: x })}
      viewing={(date) => t("Viewing the test from {date}", { date })}
      empty={{
        title: t("No VALD ForceDecks tests yet"),
        body: t("After a VALD ForceDecks test in the testing room, the results appear here."),
      }}
      back={back}
      start={start}
    >
      {cur && tr ? (
        <>
          <ResultCard
            kind="fd"
            at={startOf(cur)}
            title={headline === null ? testLabel(cur.test) : t("Jump height")}
            {...(headline === null ? {} : { abbr: testLabel(cur.test) })}
            {...(headline === null
              ? {}
              : {
                  about: [
                    t("How high your body’s center of mass rises, worked out from the force plates. It reflects the power of your legs."),
                    t("Comparisons use the best jump from each test."),
                  ],
                })}
            value={headline === null ? null : show(headline)}
            unit={unitLabel(unitOf(cur.test))}
            label={
              cur.trials.length > 1
                ? `${t("Jump {k, number}", { k: k + 1 })} · ${onBest && headline !== null ? t("Best") : tested(tr.start_ms, tr.tz_min, "clock")}`
                : t("One jump in this test")
            }
          >
            {isSound(tr, cur.test) ? null : (
              <p className="h-note">
                {t("The two ways of working out this jump’s height disagree, so it isn’t compared with other tests.")}
              </p>
            )}
            {cur.trials.length > 1 ? (
              <ul className="h-fd-jumps" aria-label={t("Each Jump")}>
                {cur.trials.map((x, n) => (
                  <li key={x.start_ms}>
                    <Button
                      variant={n === k ? "secondary" : "ghost"}
                      aria-pressed={n === k}
                      onClick={() => setJump(n === cur.best ? null : n)}
                    >
                      <small>
                        {t("Jump {k, number}", { k: n + 1 })}
                        {n === cur.best ? ` · ${t("Best")}` : null}
                      </small>
                      <span>{keyText(cur, n)}</span>
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </ResultCard>
          {history}
          {rows.some((r) => r.code !== KEY[cur.test]) ? (
            <section className="h-sec" aria-label={t("All Metrics")}>
              <header className="h-sec-h">
                <h2>{t("All Metrics")}</h2>
                {rows.some((r) => r.change) ? <span className="h-sec-ab">{t("vs. last time")}</span> : null}
              </header>
              <dl className="h-fd-vals">
                {rows.map(({ code, name, v, unit, change }) => (
                  <div key={code} data-key={code === KEY[cur.test] ? "" : undefined}>
                    <dt>{name}</dt>
                    <dd>
                      {show(v)}
                      {unit ? <small> {unit}</small> : null}
                      {change ? <Delta {...change} label={false} /> : null}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ) : null}
        </>
      ) : null}
    </ReportPage>
  );
}

export function FdReportRow({ session, go }: { session: FdSession; go: (path: string) => void }) {
  return (
    <button type="button" className="h-report" onClick={() => go("health/fd")}>
      <span className="h-report-t">
        <b>{deviceTitle("fd")}</b>
        <small>
          {tested(startOf(session), zoneOf(session))} · {t("{n, number} jumps", { n: session.trials.length })}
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
