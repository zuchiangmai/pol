import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoAccountAudience } from "../model.ts";
import type { T } from "./page.tsx";

interface AudienceProps {
  readonly pf: string;
  readonly available: boolean;
  readonly audience: EchoAccountAudience | undefined;
  readonly t: T;
}

function unavailable(pf: string, available: boolean, t: T): string {
  if (pf !== "x" && pf !== "ins") return t("Not supported");
  return available ? t("Not collected yet") : t("Unavailable");
}

function observed(at: number, full = false): ReactNode {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {fmt.dateTime(at, {
        ...(full ? { year: "numeric" as const } : {}),
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })}
    </time>
  );
}

function changeLabel(n: number): ReactNode {
  return (
    <strong className={n > 0 ? "ec-follower-rise" : n < 0 ? "ec-follower-fall" : undefined}>
      {n > 0 ? "+" : n < 0 ? "−" : "±"}
      {fmt.number(Math.abs(n))}
    </strong>
  );
}

export function Audience({ pf, available, audience, t }: AudienceProps): ReactNode {
  return (
    <span className="ec-audience">
      {audience ? (
        <>
          <span>
            <strong>{fmt.number(audience.followers)}</strong>{" "}
            {audience.change === undefined ? <span className="ec-muted">{t("First count")}</span> : changeLabel(audience.change)}
          </span>
          <span className="ec-muted">{observed(audience.at)}</span>
        </>
      ) : (
        <span className="ec-muted">{unavailable(pf, available, t)}</span>
      )}
    </span>
  );
}

const DAY_MS = 86_400_000;

function FollowerTrend({ row, t }: { readonly row: EchoAccountAudience; readonly t: T }): ReactNode {
  const { history, at } = row;
  const first = history[0];
  if (!first || first.at === at) return null;
  const counts = history.map((p) => p.count);
  const min = Math.min(...counts);
  const max = Math.max(...counts);
  const points = history.map((p) => {
    const x = 4 + (392 * (p.at - first.at)) / (at - first.at);
    const y = max === min ? 27 : 50 - (46 * (p.count - min)) / (max - min);
    return `${x.toFixed(2)},${y.toFixed(2)}`;
  });
  return (
    <div className="ec-follower-trend">
      <svg viewBox="0 0 400 54" preserveAspectRatio="none" role="img" aria-label={t("Follower history (90 days)")}>
        <polyline fill="none" stroke="currentColor" strokeWidth="2" vectorEffect="non-scaling-stroke" points={points.join(" ")} />
      </svg>
      <div>
        <span>
          {observed(first.at)} · {fmt.number(first.count)}
        </span>
        <span>
          {observed(at)} · {fmt.number(row.followers)}
        </span>
      </div>
    </div>
  );
}

function comparison(row: EchoAccountAudience, days: number) {
  const cutoff = row.at - days * DAY_MS;
  return row.history.findLast((p) => p.at <= cutoff && p.at > cutoff - DAY_MS);
}

export function AudienceHistory({ pf, available, audience, t }: AudienceProps): ReactNode {
  if (!audience)
    return (
      <div className="ec-audience-history">
        <span>{t("Followers")}</span> <span className="ec-muted">{unavailable(pf, available, t)}</span>
      </div>
    );
  const previous = audience.history.at(-2);
  return (
    <section className="ec-audience-history">
      <dl>
        <div>
          <dt>{t("Followers")}</dt>
          <dd>{fmt.number(audience.followers)}</dd>
          <dd>{observed(audience.at, true)}</dd>
        </div>
        <div>
          <dt>{t("Since last count")}</dt>
          <dd>{audience.change === undefined ? t("First count") : changeLabel(audience.change)}</dd>
          {previous ? <dd>{observed(previous.at)}</dd> : null}
        </div>
        {([7, 30] as const).map((days) => {
          const from = comparison(audience, days);
          return (
            <div key={days}>
              <dt>{days === 7 ? t("7 Days") : t("30 Days")}</dt>
              <dd>{from ? changeLabel(audience.followers - from.count) : <span className="ec-muted">{t("Not enough history")}</span>}</dd>
              {from ? <dd>{observed(from.at)}</dd> : null}
            </div>
          );
        })}
      </dl>
      <FollowerTrend row={audience} t={t} />
      {previous ? (
        <details>
          <summary>{t("Follower history (90 days)")}</summary>
          <div>
            <table className="ec-wb-table">
              <thead>
                <tr>
                  <th>{t("Date")}</th>
                  <th className="num">{t("Followers")}</th>
                  <th className="num">{t("Since last count")}</th>
                </tr>
              </thead>
              <tbody>
                {audience.history
                  .map((point, i) => {
                    const prev = audience.history[i - 1];
                    return (
                      <tr key={point.at}>
                        <td>{observed(point.at, true)}</td>
                        <td className="num">{fmt.number(point.count)}</td>
                        <td className="num">{prev ? changeLabel(point.count - prev.count) : "—"}</td>
                      </tr>
                    );
                  })
                  .reverse()}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </section>
  );
}
