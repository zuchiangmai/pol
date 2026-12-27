import { domain, fmt } from "@pol/locale/words";
import { type CSSProperties, type ReactNode, useId, useState } from "react";
import type { RoomNight, RoomStage } from "../lib/health/score/room/report.ts";
import { HOUR_MS } from "../lib/health/time.ts";
import { skyTime } from "../loading/dots.tsx";
import { LEVELS, nightLevel, TRACK } from "../loading/motion.ts";
import { Duration } from "../value.tsx";
import { leadOf, type Told } from "./night-heading.ts";
import { airName, dayText, spanClock, stageName, zoneOfNight } from "./room-words.ts";

const t = domain("health");

const ROWS: readonly RoomStage[] = ["awake", "rem", "light", "deep"];
const EDGE = 16;
const STEPS_H = [1, 2, 3, 4, 6, 12];
const ROW_PX = TRACK / LEVELS;

function hoursIn({ start, end, tz }: RoomNight["window"]): number[] {
  const step = (STEPS_H.find((h) => (end - start) / (h * HOUR_MS) <= 4) ?? 24) * HOUR_MS;
  const off = tz * 60_000;
  const out: number[] = [];
  for (let at = Math.ceil((start + off) / step) * step - off; at < end; at += step) out.push(at);
  return out;
}

function settling(row: number, along: number, since: number | null): CSSProperties {
  if (since === null) return {};
  return {
    "--from": `${Math.round((nightLevel(along, since) - row) * ROW_PX)}px`,
    "--late": `${Math.round(along * 300)}ms`,
  } as CSSProperties;
}

const shareOf = ({ start, end }: RoomNight["window"], at: number): number =>
  ((Math.min(Math.max(at, start), end) - start) / (end - start)) * 100;
const boxIn = (w: RoomNight["window"], from: number, to: number) => ({
  insetInlineStart: `${shareOf(w, from)}%`,
  inlineSize: `${shareOf(w, to) - shareOf(w, from)}%`,
});

const isStaged = (n: RoomNight): boolean => n.stages.some((s) => s.stage !== "awake");

export function StageBars({ n, since = null }: { n: RoomNight; since?: number | null }) {
  if (isStaged(n) || (n.stages.length && !n.sleep))
    return (
      <div className="h-sky-s" data-settle={since === null ? undefined : ""} aria-hidden="true">
        {n.stages.map((s) => (
          <span
            key={s.start}
            data-stage={s.stage}
            style={{
              ...boxIn(n.window, s.start, s.end),
              insetBlockStart: `${ROWS.indexOf(s.stage) * 25}%`,
              ...settling(ROWS.indexOf(s.stage), shareOf(n.window, s.start) / 100, since),
            }}
          />
        ))}
      </div>
    );
  return n.sleep ? (
    <div className="h-sky-s" data-bed="" aria-hidden="true">
      <span style={boxIn(n.window, n.sleep.start, n.sleep.end)} />
      {n.stages.map((s) => (
        <span key={s.start} data-stage={s.stage} style={boxIn(n.window, s.start, s.end)} />
      ))}
    </div>
  ) : null;
}

const stagesIn = (n: RoomNight): RoomStage[] => ROWS.filter((s) => n.stages.some((x) => x.stage === s));
const StageTime = ({ n, stage }: { n: RoomNight; stage: RoomStage }) => (
  <Duration ms={n.stages.filter((x) => x.stage === stage).reduce((a, x) => a + x.end - x.start, 0)} />
);

export function StageTotals({ n }: { n: RoomNight }) {
  const used = stagesIn(n);
  return used.length ? (
    <ul className="h-sky-k h-hero-g">
      {!isStaged(n) && n.sleep?.asleepMs != null ? (
        <li data-stage="bed">
          {t("Asleep")}{" "}
          <b>
            <Duration ms={n.sleep.asleepMs} />
          </b>
        </li>
      ) : null}
      {[...used].reverse().map((s) => (
        <li key={s} data-stage={s}>
          {stageName(s)}{" "}
          <b>
            <StageTime n={n} stage={s} />
          </b>
        </li>
      ))}
    </ul>
  ) : null;
}

function Track({ n, zone }: { n: RoomNight; zone: string }) {
  const [since] = useState(skyTime);
  const { start, end } = n.window;
  const pct = (at: number) => shareOf(n.window, at);
  const box = (from: number, to: number) => boxIn(n.window, from, to);
  const off = n.findings.flatMap((f) => ("code" in f ? [f] : []));
  const used = stagesIn(n);
  if (!used.length && !n.sleep && !off.length) return null;
  return (
    <>
      <div className="h-sky-c">
        <StageBars n={n} since={since} />
        {off.map((f) => {
          const vals = { name: airName(f.code), span: spanClock(f.from, f.to, zone) };
          return (
            <div key={f.id} className="h-sky-a">
              <p>{f.way === "over" ? t("{name} high, {span}", vals) : t("{name} low, {span}", vals)}</p>
              <div aria-hidden="true">
                <span style={box(f.from, f.to)} />
              </div>
            </div>
          );
        })}
        <div className="h-sky-x" aria-hidden="true">
          <span data-at="start">{fmt.clock(start, zone)}</span>
          {hoursIn(n.window)
            .filter((at) => pct(at) > EDGE && pct(at) < 100 - EDGE)
            .map((at) => (
              <span key={at} style={{ insetInlineStart: `${pct(at)}%` }}>
                {fmt.clock(at, zone)}
              </span>
            ))}
          <span data-at="end">{fmt.clock(end, zone)}</span>
        </div>
      </div>
      <ul className="h-sky-k">
        {used.map((s) => (
          <li key={s} data-stage={s}>
            {stageName(s)}
            <span className="visually-hidden">
              {" "}
              <StageTime n={n} stage={s} />
            </span>
          </li>
        ))}
        {!isStaged(n) && n.sleep ? <li data-stage="bed">{used.length && n.sleep.asleepMs !== null ? t("Asleep") : t("In bed")}</li> : null}
        {off.length ? <li data-stage="air">{t("Longest time out of range")}</li> : null}
      </ul>
    </>
  );
}

export function NightSky({
  n,
  told,
  asking,
  children,
}: {
  n: RoomNight;
  told: Told & { morning: boolean };
  asking: boolean;
  children?: ReactNode;
}) {
  const id = useId();
  const zone = zoneOfNight(n.window);
  const day = dayText(n.day);
  const lead = asking && n.kind === "night" && !n.sleep ? { text: day, dated: true } : leadOf(n, told);
  const span = spanClock(n.window.start, n.window.end, zone);
  return (
    <section className="h-sky" aria-labelledby={id}>
      <header>
        <h2 id={id}>{lead.text}</h2>
        {n.sleep ? (
          <p className="h-sky-v">
            <Duration ms={n.sleep.asleepMs ?? n.sleep.bedMs} />
          </p>
        ) : null}
        <p className="h-sky-d">
          {lead.dated ? span : `${day} · ${span}`}
          {n.early ? <span className="h-sky-e">{t("Early result")}</span> : null}
        </p>
        {children}
      </header>
      <Track n={n} zone={zone} />
    </section>
  );
}
