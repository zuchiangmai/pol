import { domain, fmt } from "@pol/locale/words";
import { CircleHelp } from "lucide-react";
import { useId, useState } from "react";
import { Duration } from "../home.tsx";
import type { NightScore, ScorePart } from "../lib/health/score/sleep/score.ts";

const t = domain("health");

const R = 40;
const GAP = 18;

function arc(from: number, to: number): string {
  const p = (deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${50 + R * Math.cos(a)} ${50 + R * Math.sin(a)}`;
  };
  return `M ${p(from)} A ${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${p(to)}`;
}

function scoreBand(total: number): string {
  return total >= 80 ? t("High score") : total >= 60 ? t("Medium score") : t("Low score");
}

const pts = (p: ScorePart) => t("{n, number}/{max, number}", { n: Math.round(p.points), max: p.max });

export function SleepScore({
  score,
  durationNote,
  efficiencyNote,
}: {
  score: NightScore;
  durationNote?: string | null;
  efficiencyNote?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const parts = [
    { k: "duration", p: score.duration },
    { k: "efficiency", p: score.efficiency },
    { k: "bedtime", p: score.bedtime },
  ].filter((x): x is { k: string; p: ScorePart } => x.p !== null);
  const total = parts.reduce((a, x) => a + x.p.max, 0);
  const sweep = 360 - GAP * parts.length;
  let at = GAP / 2;
  const shift = score.bedtime ? Math.round(score.bedtime.shift) : null;
  return (
    <div className="h-ss">
      <div className="h-ss-top">
        <svg
          className="h-ss-ring"
          viewBox="0 0 100 100"
          role="img"
          aria-label={t("Sleep score {n, number} out of 100", { n: score.total })}
        >
          {parts.map((x) => {
            const len = (x.p.max / total) * sweep;
            const from = at;
            at += len + GAP;
            const fill = (x.p.points / x.p.max) * len;
            return (
              <g key={x.k} data-part={x.k}>
                <path className="h-ss-track" d={arc(from, from + len)} />
                {fill > 0.5 ? <path className="h-ss-fill" d={arc(from, from + fill)} /> : null}
              </g>
            );
          })}
          <text x="50" y="50" className="h-ss-n">
            {fmt.number(score.total)}
          </text>
        </svg>
        <div className="h-ss-head">
          <b>
            {scoreBand(score.total)}
            <button
              type="button"
              className="h-slp-why"
              aria-label={t("How is the sleep score worked out?")}
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              <CircleHelp aria-hidden="true" />
            </button>
          </b>
          <span>{t("Sleep score")}</span>
        </div>
      </div>
      <p id={id} className="h-slp-about h-ss-about" hidden={!open}>
        {t(
          "The score covers the latest night: time asleep against your sleep goal, or 7–9 hours if your age isn’t set (50 points); sleep efficiency as recorded by the source (25 points, full at 85% or more); and how close bedtime was to your usual time over the last 4 weeks (25 points, full within 30 minutes). Parts without data are left out. It isn’t a medical assessment.",
        )}
      </p>
      <ul className="h-ss-rows">
        <li data-part="duration">
          <span>{t("Asleep")}</span>
          <b>
            <Duration ms={score.asleep * 60_000} />
          </b>
          <small>{pts(score.duration)}</small>
          {durationNote ? <em>{durationNote}</em> : null}
        </li>
        {score.efficiency ? (
          <li data-part="efficiency">
            <span>{t("Efficiency")}</span>
            <b>
              {fmt.number(Math.round(score.efficiency.value))}
              <small>%</small>
            </b>
            <small>{pts(score.efficiency)}</small>
            {efficiencyNote ? <em>{efficiencyNote}</em> : null}
          </li>
        ) : null}
        {score.bedtime && shift !== null ? (
          <li data-part="bedtime">
            <span>{t("Bedtime")}</span>
            <b>
              {Math.abs(shift) < 5
                ? t("On time")
                : shift > 0
                  ? t("{n, number} min late", { n: shift })
                  : t("{n, number} min early", { n: -shift })}
            </b>
            <small>{pts(score.bedtime)}</small>
            <em>{t("Against your usual bedtime")}</em>
          </li>
        ) : null}
      </ul>
    </div>
  );
}
