import { domain, fmt } from "@pol/locale/words";
import type { Assessment } from "../lib/health/score/cvd/assess.ts";
import { bandLabel, bandTone, groupText, modelName, noneText } from "./cvd-words.ts";

const t = domain("health");

export function pctText(pct: number): string {
  return pct < 0.05 ? "<0.1" : fmt.number(pct, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function RiskLine({ result }: { result: Assessment }) {
  if (result.kind === "risk")
    return (
      <div className="h-cvd-risk">
        <p className="h-cvd-num">
          <b>
            {pctText(result.pct)}
            <small>%</small>
          </b>
          {result.band ? (
            <span className="h-cvd-band" data-tone={bandTone(result.model, result.band)}>
              {bandLabel(result.band)}
            </span>
          ) : null}
        </p>
        <p className="h-cvd-sub">{t("10-year estimate · {model}", { model: modelName(result.model) })}</p>
      </div>
    );
  if (result.kind === "group") return <p className="h-cvd-msg">{groupText(result.why)}</p>;
  return <p className="h-cat-none">{noneText(result)}</p>;
}
