import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronRight, HeartPulse, TriangleAlert } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { BoneCard, Placeholder } from "../bones.tsx";
import type { Deps } from "../deps.ts";
import { HeartNotes, Vo2About } from "../devices/bike/bike-vo2.tsx";
import type { Assessment, Flag, InputKey, ModelId, Question, Used } from "../lib/health/score/cvd/assess.ts";
import type { Measure } from "../lib/health/score/cvd/facts.ts";
import { guideOf, type LabRow } from "../lib/health/score/cvd/labs.ts";
import { MODELS } from "../lib/health/score/cvd/registry.ts";
import { recordedOn, unitLabel } from "../model.ts";
import { Failed, TopBar } from "../parts.tsx";
import { srcName } from "../source-name.ts";
import { RiskLine, RiskNumber } from "./cvd-card.tsx";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { CvdInputs, type Enter, lipidText } from "./cvd-inputs.tsx";
import {
  bandLabel,
  bandLines,
  bandNote,
  bandTone,
  countryName,
  groupText,
  inputLabel,
  modelName,
  nudgeText,
  outcomeLabel,
  questionLabel,
  readingsText,
  tileLabel,
} from "./cvd-words.ts";

const t = domain("health");

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="h-sec h-cvd-sec" aria-label={title}>
      <header className="h-sec-h">
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  );
}

const day = (ms: number, tz?: number) => (tz === undefined ? fmt.date(ms, "medium") : recordedOn(ms, tz, "medium"));
const num = (v: number, d = 1) => fmt.number(v, { maximumFractionDigits: d });

function flagText(f: Flag): string {
  switch (f) {
    case "notValidatedHere":
      return t("PREVENT was developed with US data and hasn't been checked for people where you live.");
    case "nice":
      return t("In the UK, NHS guidance uses a different tool, QRISK3.");
    case "lipidMedUnsure":
      return t("If you take medicine to lower cholesterol, this estimate may be lower than your actual risk.");
    default:
      return t("You take medicine to lower cholesterol, so this estimate may be lower than your actual risk.");
  }
}

function usedValue(u: Used, region: string | null): string {
  if (u.key === "age") return t("{n, number} years", { n: u.value });
  if (u.key === "sbp") return `${num(u.value, 0)} ${unitLabel(u.unit)}`;
  if (u.key === "waist") return `${num(u.value)} cm`;
  if (u.key === "egfr") return `${num(u.value, 0)} ${unitLabel(u.unit)}`;
  return lipidText(u.value, guideOf(region));
}

function usedMeta(u: Used): string {
  const parts: string[] = [];
  if (u.key === "sbp" && u.n !== undefined && u.days !== undefined) parts.push(readingsText(u.n, u.days));
  if (u.derived) parts.push(t("calculated from creatinine (CKD-EPI 2021)"));
  if (u.at !== undefined) parts.push(day(u.at, u.tz_min));
  if (u.connector !== undefined && u.source !== undefined)
    parts.push(u.connector ? srcName({ connector: u.connector, sourceName: u.source }) : u.source);
  return parts.join(" · ");
}

function answerLabel(q: Question, v: string | null): string {
  if (v === null) return t("Not answered");
  if (q === "region") return countryName(v);
  switch (v) {
    case "yes":
      return t("Yes");
    case "no":
      return t("No");
    case "north":
      return t("North");
    case "south":
      return t("South");
    case "urban":
      return t("City");
    case "rural":
      return t("Countryside");
    case "current":
      return t("Yes, now");
    case "former":
      return t("I quit");
    case "never":
      return t("Never");
    default:
      return t("Not sure");
  }
}

function labValue(r: LabRow): string {
  const d = r.unit === "mmol/L" || r.unit === "%" ? 1 : 0;
  return `${r.cmp ?? ""}${num(r.value, r.unit === "mmol/L" ? 2 : d)} ${unitLabel(r.unit)}`;
}

function lineText(r: LabRow): string | null {
  if (!r.line) return null;
  const v = `${num(r.line.value, 2)} ${unitLabel(r.line.unit)}`;
  return r.line.below ? t("Guideline line: below {v}", { v }) : t("Guideline line: {v}", { v });
}

function levelText(r: LabRow): string | null {
  if (r.level === "over") return t("At or past the line");
  if (r.level === "near") return t("Close to the line");
  return null;
}

function monitorRow(label: string, m: Measure | null, value: string, meta: string) {
  if (!m) return null;
  return (
    <li className="h-cvd-row">
      <span className="h-cvd-l">{label}</span>
      <span className="h-cvd-v">{value}</span>
      <span className="h-cvd-m">{meta}</span>
    </li>
  );
}

function vo2Rows(view: CvdView) {
  const { bikeVo2, facts } = view;
  return (
    <>
      {bikeVo2 ? (
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("VO2 max, power bike")}</span>
          <span className="h-cvd-v">{num(bikeVo2.value, 0)} mL/kg/min</span>
          <span className="h-cvd-m">
            {t("estimate, {n, plural, one {# ride} other {middle of # rides}}", { n: bikeVo2.n })} · {day(bikeVo2.at)}
            {bikeVo2.rough ? <span className="h-tag">{t("Rough estimate")}</span> : null}
          </span>
        </li>
      ) : null}
      {facts.vo2max
        ? monitorRow(
            t("VO2 max"),
            facts.vo2max,
            `${num(facts.vo2max.value)} mL/kg/min`,
            [
              srcName({ connector: facts.vo2max.connector, sourceName: facts.vo2max.source }),
              day(facts.vo2max.at, facts.vo2max.tz_min),
            ].join(" · "),
          )
        : null}
    </>
  );
}

function Everyday({ view, go }: { view: CvdView; go: (path: string) => void }) {
  const { facts, bikeVo2, now } = view;
  const bp = facts.bp && now - facts.bp.at <= 30 * 86_400_000 ? facts.bp : null;
  const bpMed = facts.answers.bpMed === "yes";
  if (!bp && !facts.restingHr && !facts.hrv && !facts.vo2max && !bikeVo2) return null;
  return (
    <Section title={t("Everyday readings")}>
      <ul className="h-cvd-list">
        {bp
          ? monitorRow(
              t("Blood pressure"),
              bp,
              `${num(bp.value, 0)}/${bp.dbp === null ? "–" : num(bp.dbp, 0)} mmHg`,
              [
                t("average of {n, number} readings over {d, plural, one {# day} other {# days}}", { n: bp.n, d: bp.days }),
                fmt.dateRange(bp.from, bp.at),
              ].join(" · "),
            )
          : null}
        {monitorRow(
          t("Resting heart rate"),
          facts.restingHr,
          t("{n, number} bpm", { n: Math.round(facts.restingHr?.value ?? 0) }),
          t("30-day average"),
        )}
        {monitorRow(t("HRV"), facts.hrv, `${num(facts.hrv?.value ?? 0, 0)} ms`, t("30-day average"))}
        {vo2Rows(view)}
      </ul>
      {bikeVo2 ? (
        <>
          <HeartNotes bpMed={bpMed} pregnant={facts.answers.pregnant === "yes"} />
          <Vo2About bpMed={bpMed} />
          <Button variant="secondary" onClick={() => go("health/bike")}>
            {t("See your rides")}
          </Button>
        </>
      ) : null}
      {bp ? (
        <p className="h-note">
          {t("Guidelines use 135/85 mmHg for home readings taken morning and evening for 3 to 7 days with an upper-arm cuff.")}
        </p>
      ) : null}
      <p className="h-note">
        {t(
          "In studies these readings are linked with heart health, but they aren’t used in the risk estimate. Watch estimates of VO2 max can be far off for one person.",
        )}
      </p>
    </Section>
  );
}

const SURVEY_FIXES: ReadonlySet<string> = new Set(["unanswered", "unsure", "profile"]);

const QUESTION_ORDER: readonly Question[] = ["known", "fh", "pregnant", "diabetes", "ckd", "bpMed", "lipidMed", "smoking", "family"];

export function CvdPageView({ view, go, enter }: { view: CvdView; go: (path: string) => void; enter?: Enter }) {
  const { record, result, labs, facts } = view;
  if (!record.panel)
    return (
      <>
        <Section title={t("Before you start")}>
          <p className="h-help">
            {t(
              "Answer a few questions to start tracking. Guidelines differ by country, so the answers choose the model that fits where you live.",
            )}
          </p>
          <p className="h-note">{t("The result is an estimate from people with similar results.")}</p>
          <Reminders view={view} />
          <Button variant="primary" onClick={() => go("health/cvd/survey")}>
            {t("Start")}
          </Button>
        </Section>
        <Everyday view={view} go={go} />
      </>
    );
  const model = "model" in result ? result.model : null;
  const risk: Extract<Assessment, { kind: "risk" }> | null = result.kind === "risk" ? result : null;
  const answers: [Question, string | null][] = [
    ["region", record.region],
    ...(record.region === "CN"
      ? ([
          ["chinese", record.chinese],
          ["north", record.north],
          ["urban", record.urban],
        ] as [Question, string | null][])
      : []),
    ...QUESTION_ORDER.filter((q) => record.answers[q as keyof typeof record.answers] !== null).map(
      (q) => [q, record.answers[q as keyof typeof record.answers]] as [Question, string | null],
    ),
  ];
  return (
    <>
      <Section title={t("Your estimate")}>
        <RiskLine result={result} />
        <Reminders view={view} />
        {result.kind === "none" && SURVEY_FIXES.has(result.why) ? (
          <Button variant="primary" onClick={() => go("health/cvd/survey")}>
            {result.why === "unsure" ? t("Edit answers") : t("Continue")}
          </Button>
        ) : null}
        {risk ? <p className="h-help">{outcomeLabel(risk.model)}</p> : null}
        {risk?.band ? <p className="h-note">{bandNote(risk.model)}</p> : null}
        {(risk?.flags ?? []).map((f) => (
          <p key={f} className="h-cvd-msg">
            {flagText(f)}
          </p>
        ))}
        {model && record.region ? (
          <p className="h-note">
            {t("Uses {model} because you live in {place}.", { model: modelName(model), place: countryName(record.region) })}
          </p>
        ) : null}
        {risk ? (
          <ul className="h-cvd-list" aria-label={t("Used in the estimate")}>
            {risk.used.map((u) => (
              <li key={u.key} className="h-cvd-row">
                <span className="h-cvd-l">{inputLabel(u.key)}</span>
                <span className="h-cvd-v">{usedValue(u, facts.region)}</span>
                <span className="h-cvd-m">
                  {usedMeta(u)}
                  {u.stale ? <span className="h-tag">{t("Over a year old")}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p className="h-note">
          {t("An estimate from people with similar results. Guidelines suggest discussing your heart health with a doctor.")}
        </p>
      </Section>

      {model && enter && result.kind !== "group" ? <CvdInputs view={view} model={model} enter={enter} /> : null}

      <Section title={t("Lab tests")}>
        {labs.rows.length ? (
          <ul className="h-cvd-list">
            {labs.rows.map((r) => {
              const lv = levelText(r);
              const ln = lineText(r);
              return (
                <li key={r.tile} className="h-cvd-row" data-level={r.level ?? undefined}>
                  <span className="h-cvd-l">{tileLabel(r.tile)}</span>
                  <span className="h-cvd-v">{labValue(r)}</span>
                  <span className="h-cvd-m">
                    {[
                      ...(r.derived ? [t("Calculated from creatinine")] : []),
                      day(r.at, r.tz_min),
                      srcName({ connector: r.connector, sourceName: r.source }),
                    ].join(" · ")}
                    {r.stale ? <span className="h-tag">{t("Over a year old")}</span> : null}
                  </span>
                  {ln || lv ? (
                    <span className="h-cvd-g">
                      {lv ? <b>{lv}</b> : null}
                      {ln}
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : null}
        {labs.missing.length ? (
          <p className="h-help">{t("Not on file in the past 5 years: {list}.", { list: fmt.list(labs.missing.map(tileLabel)) })}</p>
        ) : null}
        <p className="h-note">
          {t(
            "Guidelines suggest checking cholesterol at least yearly from age 40, HbA1c every 3 years, and lipoprotein(a) once in adulthood.",
          )}
        </p>
      </Section>

      <Everyday view={view} go={go} />

      <Section title={t("Your answers")}>
        <ul className="h-cvd-list">
          {answers.map(([q, v]) => (
            <li key={q} className="h-cvd-row">
              <span className="h-cvd-l">{questionLabel(q)}</span>
              <span className="h-cvd-v">{answerLabel(q, v)}</span>
            </li>
          ))}
        </ul>
        {record.answeredAt ? <p className="h-note">{t("Last answered {date}", { date: day(record.answeredAt) })}</p> : null}
        <Button variant="secondary" onClick={() => go("health/cvd/survey")}>
          {t("Edit answers")}
        </Button>
      </Section>

      {model ? <ModelAbout model={model} go={go} /> : null}
    </>
  );
}

const MODEL_INPUTS: Record<ModelId, readonly (InputKey | Question | "sex")[]> = {
  chinaPar: ["age", "sex", "sbp", "bpMed", "tc", "hdl", "waist", "smoking", "diabetes", "north", "urban", "family"],
  score2: ["age", "sex", "smoking", "sbp", "tc", "hdl"],
  score2op: ["age", "sex", "smoking", "sbp", "tc", "hdl"],
  prevent: ["age", "sex", "tc", "hdl", "sbp", "bpMed", "lipidMed", "diabetes", "smoking", "egfr"],
};

const INPUT_KEYS = new Set<string>(["age", "sbp", "tc", "hdl", "waist", "egfr"]);

function modelAbout(m: ModelId): string {
  switch (m) {
    case "chinaPar":
      return t(
        "Built from long-term studies of Chinese adults. Chinese guidelines use it to assess the risk of heart attack and stroke for people in China.",
      );
    case "score2":
      return t(
        "Built from large European studies and adjusted to the risk level of each group of countries. The European Society of Cardiology (ESC) uses it for people without heart disease or diabetes.",
      );
    case "score2op":
      return t(
        "The version of SCORE2 for people aged 70 and over. It allows for the higher chance of dying from other causes at older ages.",
      );
    default:
      return t(
        "Built by the American Heart Association from US data on more than 6 million adults. It includes kidney function and doesn't use race.",
      );
  }
}

function ModelAbout({ model, go }: { model: ModelId; go: (path: string) => void }) {
  const m = MODELS[model];
  const uses = MODEL_INPUTS[model].map((k) =>
    k === "sex" ? t("Sex") : INPUT_KEYS.has(k) ? inputLabel(k as InputKey) : questionLabel(k as Question),
  );
  return (
    <Section title={t("About {model}", { model: m.name })}>
      <p className="h-help">{modelAbout(model)}</p>
      <ul className="h-cvd-list">
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("Estimates")}</span>
          <span className="h-cvd-m">{outcomeLabel(model)}</span>
        </li>
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("Ages")}</span>
          <span className="h-cvd-v">{t("{min}–{max}", { min: m.ages[0], max: m.ages[1] })}</span>
        </li>
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("Uses")}</span>
          <span className="h-cvd-m">{fmt.list(uses)}</span>
        </li>
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("Version")}</span>
          <span className="h-cvd-m">{m.version}</span>
        </li>
        <li className="h-cvd-row">
          <span className="h-cvd-l">{t("Source")}</span>
          <span className="h-cvd-m">{m.source}</span>
        </li>
      </ul>
      <Button variant="secondary" onClick={() => go("health/references")}>
        {t("References")}
      </Button>
    </Section>
  );
}

export function CvdPage({
  deps,
  back,
  go,
  stamp,
  on,
  changed,
}: {
  deps: Pick<Deps, "db" | "profile" | "shell">;
  back: () => void;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  changed: () => void;
}) {
  const { view, failed, reload } = useCvd(deps, stamp, on);
  const seen = view?.nudges.join(",") ?? "";
  const marked = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    if (!view || !seen) return;
    const at = Math.max(Date.now(), view.now);
    const values: Record<string, number> = {};
    for (const n of seen.split(",")) values[`cvd.nudge.${n}`] = at;
    void deps.db.rpc.setSettings({ values }).then(
      () => {
        marked.current = true;
        if (left.current) tell.current();
      },
      () => undefined,
    );
  }, [deps, seen, view]);
  const tell = useRef(changed);
  tell.current = changed;
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      if (marked.current) tell.current();
    };
  }, []);
  return (
    <div className="h-page h-cvd-page">
      <TopBar title={t("Cardiovascular risk")} back="page" onBack={back} />
      {view ? (
        <CvdPageView
          view={view}
          go={go}
          enter={async (entries) => {
            try {
              const r = await deps.db.rpc.enterManual({ entries });
              reload();
              changed();
              if (Object.keys(r.rejected).length) return "rejected";
            } catch {
              return "failed";
            }
            deps.shell.toast(t("Saved"));
            return "ok";
          }}
        />
      ) : failed ? (
        <Failed title={t("Can’t read the data.")} retry={reload} />
      ) : (
        <Placeholder shape="heart">
          <BoneCard h={210} />
          <BoneCard h={393} />
        </Placeholder>
      )}
    </div>
  );
}

function Reminders({ view }: { view: CvdView }) {
  return view.reminders.map((n) => (
    <p key={n} className="h-cvd-msg h-cvd-flag" data-tone="warn">
      <TriangleAlert aria-hidden="true" />
      {nudgeText(n)}
    </p>
  ));
}

const hasRisk = (view: CvdView): boolean => view.result.kind === "risk" || (view.result.kind === "group" && view.result.why !== "pregnant");

export const hasBoardCard = (view: CvdView): boolean => hasRisk(view) || !!view.bikeVo2 || !!view.facts.vo2max || view.nudges.length > 0;

function Scale({ model, age, pct }: { model: Extract<Assessment, { kind: "risk" }>["model"]; age: number; pct: number }) {
  const scale = bandLines(model, age);
  if (!scale) return null;
  const [lo, hi] = scale.lines;
  const at = Math.min(pct, 2 * hi) / (2 * hi);
  const marks = [t("<{n, number}%", { n: lo }), t("≥{n, number}%", { n: lo }), t("≥{n, number}%", { n: hi })];
  return (
    <div className="h-cvd-scale" aria-hidden="true">
      <div className="h-cvd-bar">
        {scale.bands.map((b, i) => (
          <span key={b} data-tone={bandTone(model, b)} style={{ flexGrow: i === 0 ? lo : i === 1 ? hi - lo : hi }} />
        ))}
        <i style={{ insetInlineStart: `${at * 100}%` }} />
      </div>
      <div className="h-cvd-ticks">
        {scale.bands.map((b, i) => (
          <span key={b}>
            {bandLabel(b)} {marks[i]}
          </span>
        ))}
      </div>
    </div>
  );
}

export function CvdBoardCard({ view, go }: { view: CvdView; go: (path: string) => void }) {
  const { result, labs, facts } = view;
  const risk = result.kind === "risk" ? result : null;
  const group = result.kind === "group" && result.why !== "pregnant" ? result : null;
  if (!hasBoardCard(view)) return null;
  const scored = hasRisk(view);
  const title = scored ? t("Cardiovascular risk") : t("Cardiovascular", { $ctx: "health tracking" });
  return (
    <section className="h-cat h-sl-tap h-cvd" data-cat="cardio" aria-label={title}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          <HeartPulse />
        </span>
        <h2>
          <button type="button" className="h-sl-open" onClick={() => go("health/cvd")}>
            {title}
          </button>
        </h2>
        {risk ? <span className="h-cat-d">{modelName(risk.model)}</span> : null}
        <ChevronRight className="h-sl-go" aria-hidden="true" />
      </header>
      {risk ? (
        <div className="h-cvd-risk">
          <RiskNumber risk={risk} />
          <p className="h-cvd-sub">{t("10-year risk estimate")}</p>
          {facts.age !== null ? <Scale model={risk.model} age={facts.age} pct={risk.pct} /> : null}
        </div>
      ) : null}
      {risk ? (
        <ul className="h-cvd-list" aria-label={t("Used in the estimate")}>
          {risk.used.map((u) => (
            <li key={u.key} className="h-cvd-row">
              <span className="h-cvd-l">{inputLabel(u.key)}</span>
              <span className="h-cvd-v">{usedValue(u, facts.region)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {group ? (
        <div className="h-cvd-risk">
          <p className="h-cvd-num">
            <span className="h-cvd-band" data-tone="bad">
              {t("Higher risk group")}
            </span>
          </p>
          <p className="h-cvd-msg">{groupText(group.why)}</p>
        </div>
      ) : null}
      {view.bikeVo2 || facts.vo2max ? (
        <>
          <ul className="h-cvd-list" aria-label={t("VO2 max")}>
            {vo2Rows(view)}
          </ul>
          {view.bikeVo2 ? <HeartNotes bpMed={facts.answers.bpMed === "yes"} pregnant={facts.answers.pregnant === "yes"} /> : null}
        </>
      ) : null}
      <Reminders view={view} />
      {scored ? (
        <p className="h-cvd-sub">
          {t("{n, number} of {total, number} heart-related lab tests on file", {
            n: labs.rows.length,
            total: labs.rows.length + labs.missing.length,
          })}
        </p>
      ) : null}
    </section>
  );
}
