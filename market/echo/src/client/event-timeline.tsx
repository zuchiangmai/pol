import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoCityRipples, EchoCreatorDailyBin, EchoSpike, EchoTimelineBin, EchoTurnout } from "../model.ts";
import { spikeLabelText } from "./lib/ev.ts";
import type { T } from "./page.tsx";
import { pctText } from "./parts.tsx";

export function TurnoutAndCitySection({
  eventSlug,
  turnout,
  city,
  t,
}: {
  readonly eventSlug: string;
  readonly turnout: EchoTurnout;
  readonly city: EchoCityRipples;
  readonly t: T;
}): ReactNode {
  const maxReg = Math.max(1, turnout.registered);
  const showTurnout = turnout.came > 0 || turnout.registered > 0;
  const showCity = city.total > 0;
  if (!showTurnout && !showCity) return null;

  return (
    <div className={showTurnout && showCity ? "ec-two-col" : "ec-single-col"}>
      {showTurnout ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Sign-up pace and turnout")}</h3>
            <span className="ec-muted">
              {turnout.rate !== null ? t("Check-in rate {rate}", { rate: pctText(turnout.rate) }) : t("No sign-ups before the event")}
            </span>
          </div>

          <div className="ec-turnout-stats">
            <div>
              <span>{t("Signed up")}</span>
              <b>{fmt.number(turnout.registered)}</b>
            </div>
            <div>
              <span>{t("Actual check-ins")}</span>
              <b>{fmt.number(turnout.came)}</b>
            </div>
            <div>
              <span>{t("Walk-ins")}</span>
              <b>{fmt.number(turnout.walk)}</b>
            </div>
            <div>
              <span>{t("Scanned or by hand")}</span>
              <b>
                {fmt.number(turnout.scan)} / {fmt.number(turnout.manual)}
              </b>
            </div>
          </div>

          {turnout.registered > 0 ? (
            <div className="ec-reg-curve">
              {turnout.regBins.map((b) => {
                const hPct = Math.max(6, Math.round((b.total / maxReg) * 100));
                return (
                  <div key={`reg-${b.day}`} className="ec-reg-col" title={`${b.day === 0 ? "D0" : `${b.day}d`}: ${b.total}`}>
                    <div className="ec-reg-bar-wrap">
                      <div className="ec-reg-bar" style={{ height: `${hPct}%` }} />
                    </div>
                    {b.day === -14 || b.day === -7 || b.day === 0 ? (
                      <span className="ec-reg-lbl">{b.day === 0 ? "D0" : `${b.day}d`}</span>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ) : null}
        </section>
      ) : null}

      {showCity ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Links and records in the city")}</h3>
            <span className="ec-muted">{t("{n} linked records", { n: fmt.number(city.total) })}</span>
          </div>

          <div className="ec-backlinks">
            <a className="ec-backlink-card" href={`/live/${eventSlug}`}>
              <div className="ec-backlink-top">
                <strong>{t("Live interaction")}</strong>
                <span>
                  {t("{q} questions · {l} upvotes", {
                    q: fmt.number(city.live.questions),
                    l: fmt.number(city.live.leans),
                  })}
                </span>
              </div>
              {city.live.topQuestion ? (
                <p className="ec-backlink-sub">“{city.live.topQuestion.text}”</p>
              ) : (
                <p className="ec-backlink-empty">{t("No live questions yet")}</p>
              )}
            </a>

            <a className="ec-backlink-card" href={`/events/${eventSlug}`}>
              <div className="ec-backlink-top">
                <strong>{t("Recordings and Transcripts")}</strong>
                <span>
                  {t("{n} recordings · {m} min", {
                    n: fmt.number(city.tape.takes),
                    m: fmt.number(city.tape.minutes),
                  })}
                </span>
              </div>
              <p className="ec-backlink-sub">
                {city.tape.takes > 0
                  ? t("{tr} transcribed · {tl} translated", {
                      tr: city.tape.transcribed,
                      tl: city.tape.translated,
                    })
                  : t("No recordings uploaded yet")}
              </p>
            </a>

            <a className="ec-backlink-card" href="/archive">
              <div className="ec-backlink-top">
                <strong>{t("Archive items and discussion")}</strong>
                <span>
                  {t("{m} items · {c} comments", {
                    m: fmt.number(city.archive.materials),
                    c: fmt.number(city.archive.comments),
                  })}
                </span>
              </div>
              <p className="ec-backlink-sub">
                {t("{n1} text · {n2} links · {n3} files · {n4} connections across collections", {
                  n1: city.archive.notes,
                  n2: city.archive.links,
                  n3: city.archive.files,
                  n4: city.archive.connects,
                })}
              </p>
            </a>

            {city.garden.essays.length > 0 ? (
              <div className="ec-backlink-card">
                <div className="ec-backlink-top">
                  <strong>{t("Residents’ Garden articles")}</strong>
                  <span>{t("{n} articles", { n: city.garden.essays.length })}</span>
                </div>
                <div className="ec-essay-links">
                  {city.garden.essays.slice(0, 3).map((es) => (
                    <a key={es.ref} href={es.handle ? `/@${es.handle}/${es.slug}` : `/events/${eventSlug}`} className="ec-essay-link">
                      {es.title || es.slug}
                    </a>
                  ))}
                </div>
              </div>
            ) : null}

            {city.post.notes.length > 0 ? (
              <a className="ec-backlink-card" href="/post">
                <div className="ec-backlink-top">
                  <strong>{t("Shared through Post")}</strong>
                  <span>{t("{n} posts across platforms", { n: city.post.notes.length })}</span>
                </div>
                <p className="ec-backlink-sub">“{city.post.notes[0]?.text ?? ""}”</p>
              </a>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function UnifiedTimelineChart({
  timeline,
  spikes,
  selectedDay,
  onSelectDay,
  t,
}: {
  readonly timeline: readonly EchoTimelineBin[];
  readonly spikes: readonly EchoSpike[];
  readonly selectedDay: number | null;
  readonly onSelectDay: (day: number | null) => void;
  readonly t: T;
}): ReactNode {
  const maxTotal = Math.max(2, ...timeline.map((b) => b.total));

  return (
    <div className="ec-heat-col">
      <div className="ec-legend">
        <span className="ec-leg person">{t("Unique participants")}</span>
        <span className="ec-leg org">{t("Media and organizations")}</span>
        <span className="ec-leg own">{t("Official")}</span>
        <span className="ec-leg city">{t("Kept in the city")}</span>
        {selectedDay !== null ? (
          <button type="button" className="ec-chip on" onClick={() => onSelectDay(null)}>
            {t("Clear day filter (day {d})", { d: selectedDay >= 0 ? `+${selectedDay}` : String(selectedDay) })}
          </button>
        ) : null}
      </div>

      {spikes.length > 0 ? (
        <div className="ec-spikes">
          <span className="ec-muted">{t("Peaks:")}</span>
          {spikes.map((sp) => (
            <button
              key={`spike-${sp.day}`}
              type="button"
              className={`ec-spike-pill${selectedDay === sp.day ? " on" : ""}`}
              onClick={() => onSelectDay(selectedDay === sp.day ? null : sp.day)}
            >
              <b>{sp.day === 0 ? "D0" : sp.day > 0 ? `+${sp.day}d` : `${sp.day}d`}</b>
              <span>{spikeLabelText(sp.label, t)}</span>
              <em>({sp.count})</em>
            </button>
          ))}
        </div>
      ) : null}

      <div className="ec-timeline-chart">
        {timeline.map((bin) => {
          const active = selectedDay === bin.day;
          const totalPct = bin.total > 0 ? Math.max(8, Math.round((bin.total / maxTotal) * 100)) : 0;
          const dayLbl = bin.day === 0 ? "D0" : bin.day > 0 ? `+${bin.day}` : String(bin.day);
          const showTick =
            bin.day === -7 ||
            bin.day === -3 ||
            bin.day === 0 ||
            bin.day === 3 ||
            bin.day === 7 ||
            bin.day === 14 ||
            bin.day === 21 ||
            bin.day === 30;
          return (
            <button
              key={`day-${bin.day}`}
              type="button"
              className={`ec-tl-col${bin.day === 0 ? " d0" : ""}${active ? " active" : ""}${bin.incomplete ? " incomplete" : ""}`}
              onClick={() => onSelectDay(active ? null : bin.day)}
              title={`${dayLbl}: ${bin.total}`}
            >
              <span className="ec-tl-bars">
                {totalPct > 0 ? (
                  <span className="ec-tl-stack" style={{ height: `${totalPct}%` }}>
                    {bin.ownCount > 0 ? <span className="seg own" style={{ flexGrow: bin.ownCount }} /> : null}
                    {bin.orgCount > 0 ? <span className="seg org" style={{ flexGrow: bin.orgCount }} /> : null}
                    {bin.personCount > 0 ? <span className="seg person" style={{ flexGrow: bin.personCount }} /> : null}
                    {bin.cityCount > 0 ? <span className="seg city" style={{ flexGrow: bin.cityCount }} /> : null}
                  </span>
                ) : null}
              </span>
              <span className="ec-tl-tick">{showTick ? dayLbl : ""}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function CreatorDualTrackChart({ dailyDual, t }: { readonly dailyDual: readonly EchoCreatorDailyBin[]; readonly t: T }): ReactNode {
  if (dailyDual.length === 0) {
    return <p className="ec-muted-line">{t("Paste or fetch original posts and outside echoes to plot them here.")}</p>;
  }
  const W = 500;
  const H = 172;
  const padL = 58;
  const padR = 14;
  const midY = 66;
  const topH = 42;
  const botH = 74;
  const plotW = W - padL - padR;
  const maxOwn = Math.max(2, ...dailyDual.map((d) => d.ownCount));
  const maxExt = Math.max(2, ...dailyDual.map((d) => d.externalCount)) * 1.15;

  const xOf = (idx: number): number => (dailyDual.length === 1 ? padL + plotW / 2 : padL + (idx / (dailyDual.length - 1)) * plotW);
  const yExt = (v: number): number => midY + 12 + (v / maxExt) * (botH - 18);

  const wavePts = dailyDual.map((b, idx) => `${xOf(idx).toFixed(1)},${yExt(b.externalCount).toFixed(1)}`).join(" ");

  return (
    <div className="ec-dual-chart-wrap">
      <svg viewBox={`0 0 ${W} ${H}`} className="ec-dual-svg" aria-label={t("Creator’s posts and outside echoes over time")}>
        <text x={0} y={midY - 16} fontSize={11} fontWeight={600} fill="var(--ui-clay)">
          {t("Creator’s posts")}
        </text>
        <text x={0} y={midY + 42} fontSize={11} fontWeight={600} fill="var(--ui-soft-ink)">
          {t("Outside echoes")}
        </text>
        <line x1={padL} y1={midY} x2={W - padR} y2={midY} stroke="var(--ui-line)" strokeWidth={1.2} />
        {dailyDual.length > 1 ? (
          <polyline fill="none" stroke="var(--ui-accent)" strokeWidth={2.3} strokeLinejoin="round" points={wavePts} />
        ) : null}
        {dailyDual.map((b, idx) => {
          const cx = xOf(idx);
          const stemH = b.ownCount > 0 ? 14 + (b.ownCount / maxOwn) * (topH - 16) : 0;
          const ey = yExt(b.externalCount);
          return (
            <g key={b.date}>
              {b.ownCount > 0 ? (
                <>
                  <line x1={cx} y1={midY} x2={cx} y2={midY - stemH} stroke="var(--ui-clay)" strokeWidth={2.3} strokeLinecap="round" />
                  <circle cx={cx} cy={midY - stemH} r={4} fill="var(--ui-clay)" />
                </>
              ) : (
                <circle cx={cx} cy={midY} r={2} fill="var(--ui-line)" />
              )}
              <circle cx={cx} cy={ey} r={3.6} fill="var(--ui-raised)" stroke="var(--ui-accent)" strokeWidth={2} />
              <text x={cx} y={H - 4} textAnchor="middle" fontSize={10} fill="var(--ui-muted)">
                {b.date}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
