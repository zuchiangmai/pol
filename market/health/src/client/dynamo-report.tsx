import { domain, fmt } from "@pol/locale/words";
import { DEVICE_NAME } from "./device-names.ts";
import { type DynamoTest, pairsOf } from "./dynamo-model.ts";
import { movementName } from "./dynamo-movements.ts";
import { modeText, sideText, withUnit } from "./dynamo-self.tsx";
import { TopBar } from "./parts.tsx";

const t = domain("health");

const when = (ms: number) => fmt.dateTime(ms, { dateStyle: "medium", timeStyle: "short" });

function groupsOf(tests: readonly DynamoTest[]): { key: string; tests: DynamoTest[] }[] {
  const out = new Map<string, DynamoTest[]>();
  for (const x of tests) {
    if (!x.mode) continue;
    const k = `${x.movement ?? ""}:${x.mode}`;
    const g = out.get(k);
    if (g) g.push(x);
    else out.set(k, [x]);
  }
  return [...out].map(([key, tests]) => ({ key, tests }));
}

function Pair({ tests }: { tests: DynamoTest[] }) {
  const first = tests[0];
  if (!first?.mode) return null;
  const mode = first.mode;
  const p = pairsOf(tests);
  return (
    <section className="h-card h-dyn-sides">
      <h2 className="h-dyn-what">
        {movementName(first.movement)} · {modeText(mode)}
      </h2>
      <dl className="h-dyn-figs">
        <div>
          <dt>{t("Left")}</dt>
          <dd>{withUnit(mode, p.left?.best ?? null)}</dd>
        </div>
        <div>
          <dt>{t("Right")}</dt>
          <dd>{withUnit(mode, p.right?.best ?? null)}</dd>
        </div>
        <div>
          <dt>{t("Difference")}</dt>
          <dd>{p.asym === null ? "–" : `${fmt.number(p.asym)}%`}</dd>
        </div>
      </dl>
      <p className="h-note">{t("Latest test of each side. Difference = (larger − smaller) ÷ larger.")}</p>
    </section>
  );
}

function DynamoReportRow({ test }: { test: DynamoTest }) {
  if (!test.mode) return null;
  return (
    <li className="h-dyn-row">
      <div>
        <p className="h-dyn-what">
          {movementName(test.movement)} · {modeText(test.mode)} · {test.side ? sideText(test.side) : "–"}
        </p>
        <p className="h-m">
          {when(test.start_ms)} · {t("{n, plural, one {# rep} other {# reps}}", { n: test.reps })}
        </p>
        {test.bad_s > 0 ? <p className="h-warn">{t("Some data was lost in this test. Consider testing again.")}</p> : null}
      </div>
      <b>{withUnit(test.mode, test.best)}</b>
    </li>
  );
}

export function DynamoHomeRow({ test, go }: { test: DynamoTest; go: (path: string) => void }) {
  if (!test.mode) return null;
  return (
    <button type="button" className="h-report" onClick={() => go("health/dynamo")}>
      <span className="h-report-t">
        <b>{DEVICE_NAME.dynamo}</b>
        <small>
          {fmt.date(test.start_ms, "short")} · {movementName(test.movement)} · {test.side ? sideText(test.side) : "–"}
        </small>
      </span>
      <span className="h-report-v">
        <span>
          <small>{test.mode === "force" ? t("Peak force") : t("Max angle")}</small>
          <b>{withUnit(test.mode, test.best)}</b>
        </span>
      </span>
    </button>
  );
}

export function DynamoReport({ tests, back }: { tests: DynamoTest[] | null; back: () => void }) {
  const list = tests ?? [];
  return (
    <div className="h-page h-dyn">
      <TopBar title={DEVICE_NAME.dynamo} back="page" onBack={back} />
      {tests === null ? <p className="h-note">{t("Loading…")}</p> : null}
      {tests !== null && !list.length ? <p className="h-note">{t("No VALD DynaMo Plus tests yet.")}</p> : null}
      {groupsOf(list).map((g) => (
        <Pair key={g.key} tests={g.tests} />
      ))}
      {list.length ? (
        <ul className="h-rows h-dyn-list">
          {list.map((x) => (
            <DynamoReportRow key={`${x.source_id}:${x.start_ms}`} test={x} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
