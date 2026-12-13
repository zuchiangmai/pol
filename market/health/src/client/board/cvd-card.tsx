import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronRight, HeartPulse } from "lucide-react";
import type { Deps } from "../deps.ts";
import type { Assessment } from "../lib/health/score/cvd/assess.ts";
import type { LabRow } from "../lib/health/score/cvd/labs.ts";
import { MODELS, RELEASE } from "../lib/health/score/cvd/registry.ts";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { bandLabel, groupText, modelName, noneText, nudgeText, tileLabel } from "./cvd-words.ts";

const t = domain("health");

const TILE_COUNT = 8;

function pctText(pct: number): string {
  return pct < 0.05 ? "<0.1" : fmt.number(pct, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function RiskLine({ result, showRisk }: { result: Assessment; showRisk: boolean }) {
  if (result.kind === "risk" && showRisk)
    return (
      <div className="h-cvd-risk">
        <p className="h-cvd-num">
          <b>
            {pctText(result.pct)}
            <small>%</small>
          </b>
          {result.band ? (
            <span className="h-cvd-band" data-band={result.band}>
              {bandLabel(result.band)}
            </span>
          ) : null}
        </p>
        <p className="h-cvd-sub">{t("10-year estimate · {model}", { model: modelName(result.model) })}</p>
      </div>
    );
  if (result.kind === "risk")
    return (
      <p className="h-cat-none">
        {t("{model} applies to you. Risk estimates will be shown once they have been medically reviewed.", {
          model: MODELS[result.model].name,
        })}
      </p>
    );
  if (result.kind === "group") return <p className="h-cvd-msg">{groupText(result.why)}</p>;
  return <p className="h-cat-none">{noneText(result)}</p>;
}

function labSummary(rows: readonly LabRow[]): string | null {
  const over = rows.filter((r) => r.level === "over").map((r) => tileLabel(r.tile));
  return over.length ? t("At or past the guideline line: {list}", { list: fmt.list(over) }) : null;
}

export function CvdCardView({
  view,
  go,
  dismiss,
  showRisk,
}: {
  view: CvdView;
  go: (path: string) => void;
  dismiss: () => void;
  showRisk: boolean;
}) {
  const { record, result, labs } = view;
  if (!record.panel) {
    if (record.dismissed.add !== null && !view.nudges.length) return null;
    return (
      <section className="h-cat h-cvd-add" data-cat="cardio" aria-label={t("Cardiovascular risk")}>
        <header className="h-cat-h">
          <span className="h-ico" aria-hidden="true">
            <HeartPulse />
          </span>
          <h2>{t("Cardiovascular risk")}</h2>
        </header>
        {view.nudges.length ? (
          view.nudges.map((n) => (
            <p key={n} className="h-cvd-msg">
              {nudgeText(n)}
            </p>
          ))
        ) : (
          <p className="h-cat-none">
            {t("Answer a few questions to see which guideline applies where you live and what your results mean.")}
          </p>
        )}
        <div className="h-cvd-acts">
          <Button variant="primary" onClick={() => go("health/cvd/survey")}>
            {t("Add card")}
          </Button>
          <Button variant="ghost" onClick={dismiss}>
            {t("Not now")}
          </Button>
        </div>
      </section>
    );
  }
  const summary = labSummary(labs.rows);
  return (
    <section className="h-cat h-sl-tap h-cvd" data-cat="cardio" aria-label={t("Cardiovascular risk")}>
      <header className="h-cat-h">
        <span className="h-ico" aria-hidden="true">
          <HeartPulse />
        </span>
        <h2>
          <button type="button" className="h-sl-open" onClick={() => go("health/cvd")}>
            {t("Cardiovascular risk")}
          </button>
        </h2>
        <ChevronRight className="h-sl-go" aria-hidden="true" />
      </header>
      <RiskLine result={result} showRisk={showRisk} />
      <p className="h-cvd-sub">
        {t("{n, number} of {total, number} heart-related lab tests on file", { n: labs.rows.length, total: TILE_COUNT })}
      </p>
      {summary ? <p className="h-cvd-msg">{summary}</p> : null}
    </section>
  );
}

export function CvdCard({ deps, go, stamp }: { deps: Pick<Deps, "db" | "profile">; go: (path: string) => void; stamp: number }) {
  const { view, reload } = useCvd(deps, stamp);
  if (!view) return null;
  const dismiss = () => {
    const at = Math.max(Date.now(), view.now);
    const values: Record<string, number> = { "cvd.nudge.add": at };
    for (const n of view.nudges) values[`cvd.nudge.${n}`] = at;
    void deps.db.rpc.setSettings({ values }).then(reload, reload);
  };
  return <CvdCardView view={view} go={go} dismiss={dismiss} showRisk={RELEASE.risk} />;
}
