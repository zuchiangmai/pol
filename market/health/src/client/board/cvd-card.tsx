import { domain, fmt } from "@pol/locale/words";
import { ClipboardList, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import type { Assessment } from "../lib/health/score/cvd/assess.ts";
import type { CvdView } from "./cvd-data.ts";
import { bandLabel, bandTone, groupShort, groupText, modelName, noneText, nudgeShort, type Tone } from "./cvd-words.ts";

const t = domain("health");

function pctText(pct: number): string {
  return pct < 0.05 ? "<0.1" : fmt.number(pct, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function riskText({ result, nudges }: CvdView): string | null {
  if (result.kind === "risk") {
    const pct = t("{pct}%", { pct: pctText(result.pct) });
    return result.band ? `${pct} · ${bandLabel(result.band)}` : pct;
  }
  if (result.kind === "group" && result.why !== "pregnant") return t("Higher risk");
  return nudges[0] ? nudgeShort(nudges[0]) : null;
}

export const RiskNumber = ({ risk }: { risk: Extract<Assessment, { kind: "risk" }> }) => (
  <p className="h-cvd-num">
    <b>
      {pctText(risk.pct)}
      <small>%</small>
    </b>
    {risk.band ? (
      <span className="h-cvd-band" data-tone={bandTone(risk.model, risk.band)}>
        {bandLabel(risk.band)}
      </span>
    ) : null}
  </p>
);

export function RiskLine({ result }: { result: Assessment }) {
  if (result.kind === "risk")
    return (
      <div className="h-cvd-risk">
        <RiskNumber risk={result} />
        <p className="h-cvd-sub">{t("10-year estimate · {model}", { model: modelName(result.model) })}</p>
      </div>
    );
  if (result.kind === "group") return <p className="h-cvd-msg">{groupText(result.why)}</p>;
  return <p className="h-cat-none">{noneText(result)}</p>;
}

export interface TileModel {
  key: string;
  name: string;
  to: string;
  main: ReactNode;
  sub: ReactNode;
  cta: string | null;
  dot: boolean;
  dim: boolean;
}

function Dots({ have, total }: { have: number; total: number }) {
  return (
    <span className="h-tile-dots" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => ({ id: `d${i}`, on: i < have })).map((d) => (
        <i key={d.id} data-on={d.on ? "" : undefined} />
      ))}
    </span>
  );
}

function Word({ tone, children }: { tone?: Tone | "mute"; children: ReactNode }) {
  return (
    <span className="h-tile-word" data-tone={tone}>
      {children}
    </span>
  );
}

export function cvdTile(view: CvdView): TileModel {
  const { record, result, nudges } = view;
  const base = { key: "cvd", name: t("Cardiovascular", { $ctx: "health tracking" }), to: "health/cvd", dot: nudges.length > 0, dim: false };
  const note = nudges[0] ? nudgeShort(nudges[0]) : null;
  const icon = (
    <span className="h-tile-ico" aria-hidden="true">
      <ClipboardList />
    </span>
  );
  if (!record.panel) return { ...base, main: icon, sub: note ?? t("Answer a few questions"), cta: t("Start") };
  if (result.kind === "risk") {
    const stale = result.used.some((u) => u.stale);
    return {
      ...base,
      dim: stale,
      main: (
        <span className="h-tile-risk">
          <span className="h-tile-pct">
            {pctText(result.pct)}
            <small>%</small>
          </span>
          {result.band ? (
            <span className="h-cvd-band" data-tone={bandTone(result.model, result.band)}>
              {bandLabel(result.band)}
            </span>
          ) : null}
        </span>
      ),
      sub: stale ? t("Over a year old") : (note ?? t("10-year estimate")),
      cta: stale ? t("Update") : null,
    };
  }
  if (result.kind === "group") {
    if (result.why === "pregnant")
      return { ...base, main: <Word tone="mute">{t("Doesn't apply")}</Word>, sub: groupShort(result.why), cta: null };
    return {
      ...base,
      main: (
        <span className="h-tile-alert">
          <TriangleAlert aria-hidden="true" />
          {t("Higher risk")}
        </span>
      ),
      sub: groupShort(result.why),
      cta: t("See a doctor"),
    };
  }
  switch (result.why) {
    case "unanswered":
      return {
        ...base,
        main: icon,
        sub: note ?? t("{n, plural, one {# more question} other {# more questions}}", { n: result.questions.length }),
        cta: t("Continue"),
      };
    case "missing": {
      const total = 4 + (result.model === "chinaPar" || result.model === "prevent" ? 1 : 0);
      const have = total - result.inputs.length;
      return {
        ...base,
        main: <Dots have={have} total={total} />,
        sub: note ?? t("{n, number} of {total, number} collected", { n: have, total }),
        cta: t("Add data"),
      };
    }
    case "unsure":
      return {
        ...base,
        main: <Word tone="mute">{t("No estimate")}</Word>,
        sub: t("Some answers are “Not sure”"),
        cta: t("Edit answers"),
      };
    case "profile":
      return { ...base, main: <Word tone="mute">{t("No estimate")}</Word>, sub: t("Needs sex and birth month"), cta: t("Continue") };
    case "age":
      return {
        ...base,
        main: <Word tone="mute">{t("Doesn't apply")}</Word>,
        sub: t("For ages {min}–{max}", { min: result.min, max: result.max }),
        cta: null,
      };
    case "scoreDiabetes":
      return { ...base, main: <Word tone="mute">{t("Doesn't apply")}</Word>, sub: t("Not for people with diabetes"), cta: null };
    default:
      return { ...base, main: <Word tone="mute">{t("Doesn't apply")}</Word>, sub: t("A result is out of range"), cta: null };
  }
}
