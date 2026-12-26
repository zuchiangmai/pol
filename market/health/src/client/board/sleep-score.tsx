import { domain, fmt } from "@pol/locale/words";
import { CircleHelp } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { NightScore, ScorePart } from "../lib/health/score/sleep/score.ts";
import { Duration } from "../value.tsx";

const t = domain("health");

const R = 40;
const GAP = 18;
const FIT = 58;
const BASE = 30;
const MIN = 16;

function arc(from: number, to: number): string {
  const p = (deg: number) => {
    const a = ((deg - 90) * Math.PI) / 180;
    return `${50 + R * Math.cos(a)} ${50 + R * Math.sin(a)}`;
  };
  return `M ${p(from)} A ${R} ${R} 0 ${to - from > 180 ? 1 : 0} 1 ${p(to)}`;
}

const bands = (): string[] => [t("Good", { $ctx: "sleep score" }), t("Fair", { $ctx: "sleep score" }), t("Poor", { $ctx: "sleep score" })];

export function scoreBand(total: number): string {
  const [good, fair, poor] = bands();
  return (total >= 80 ? good : total >= 60 ? fair : poor) ?? "";
}

interface Fit {
  base: number;
  fit: number;
  min: number;
}

function fitWord(word: SVGTextElement, probe: SVGTextElement, { base: BASE, fit: FIT, min: MIN }: Fit): void {
  probe.style.fontSize = `${BASE}px`;
  let widest = 0;
  for (const w of bands()) {
    probe.textContent = w;
    widest = Math.max(widest, probe.getBBox().width);
  }
  probe.textContent = "";
  if (widest === 0) return;
  word.removeAttribute("textLength");
  word.removeAttribute("lengthAdjust");
  word.style.fontSize = `${Math.max(MIN, Math.min(BASE, (BASE * FIT) / widest))}px`;
  if (word.getBBox().width > FIT + 0.5) {
    word.setAttribute("textLength", String(FIT));
    word.setAttribute("lengthAdjust", "spacingAndGlyphs");
  }
}

const DIAL: Fit = { base: BASE, fit: FIT, min: MIN };

export function useFittedWord(band: string, size: Fit) {
  const word = useRef<SVGTextElement>(null);
  const probe = useRef<SVGTextElement>(null);
  const { base, fit: room, min } = size;
  useLayoutEffect(() => {
    void band;
    const el = word.current;
    const pr = probe.current;
    if (!el || !pr || typeof el.getBBox !== "function") return;
    const fit = () => fitWord(el, pr, { base, fit: room, min });
    fit();
    const sizes = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    const ring = el.ownerSVGElement;
    if (sizes && ring) sizes.observe(ring);
    let live = true;
    void document.fonts?.ready.then(() => live && fit());
    return () => {
      live = false;
      sizes?.disconnect();
    };
  }, [band, base, room, min]);
  return { word, probe };
}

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
  const band = scoreBand(score.total);
  const { word, probe } = useFittedWord(band, DIAL);
  return (
    <div className="h-ss">
      <div className="h-ss-main">
        <div className="h-ss-dial">
          <svg className="h-ss-ring" viewBox="0 0 100 100" role="img" aria-label={t("Sleep score: {band}", { band })}>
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
            <text ref={word} x="50" y="50" className="h-ss-n">
              {band}
            </text>
            <text ref={probe} x="50" y="50" className="h-ss-n h-ss-probe" />
          </svg>
          <span className="h-ss-cap">
            <span aria-hidden="true">{t("Sleep score")}</span>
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
          </span>
        </div>
        <SleepRows score={score} shift={shift} durationNote={durationNote} efficiencyNote={efficiencyNote} />
      </div>
      <p id={id} className="h-slp-about h-ss-about" hidden={!open}>
        {t(
          "The score covers the latest night, out of 100 points. Time asleep (50 points): against your sleep goal, or 7–9 hours if your age isn’t set. Sleep efficiency (25 points): full at 85% or more. Bedtime (25 points): full within 30 minutes of your usual time over the last 4 weeks. 80 or more is Good, 60 to 79 is Fair, below 60 is Poor. Parts without data are left out.",
        )}
      </p>
    </div>
  );
}

function SleepRows({
  score,
  shift,
  durationNote,
  efficiencyNote,
}: {
  score: NightScore;
  shift: number | null;
  durationNote: string | null | undefined;
  efficiencyNote: string | null | undefined;
}) {
  return (
    <ul className="h-ss-rows">
      <li data-part="duration">
        <span>{t("Asleep")}</span>
        <b>
          <Duration ms={score.asleep * 60_000} />
        </b>
        {durationNote ? <em>{durationNote}</em> : null}
      </li>
      {score.efficiency ? (
        <li data-part="efficiency">
          <span>{t("Efficiency")}</span>
          <b>
            {fmt.number(Math.round(score.efficiency.value))}
            <small>%</small>
          </b>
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
          <em>{t("Against your usual bedtime")}</em>
        </li>
      ) : null}
    </ul>
  );
}
