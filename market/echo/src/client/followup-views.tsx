import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { EchoLiveSummary, EchoLiveViewpoint, EchoSentiment, EchoSentimentSummary } from "../model.ts";
import { platformName, viewpointText } from "./lib/ev.ts";
import type { T } from "./page.tsx";

export function SentimentBadge({ sentiment, t }: { readonly sentiment: EchoSentiment; readonly t: T }): ReactNode {
  const label = sentiment === "positive" ? t("Positive") : sentiment === "negative" ? t("Negative") : t("Neutral");
  return <span className={`ec-sent-pill ec-sent-${sentiment}`}>{label}</span>;
}

export function SentimentBar({
  sentiment,
  showLegend = false,
  t,
}: {
  readonly sentiment: EchoSentimentSummary;
  readonly showLegend?: boolean;
  readonly t: T;
}): ReactNode {
  if (sentiment.total === 0) return null;
  return (
    <div className="ec-sent-wrap">
      <div
        className="ec-sent-bar"
        role="img"
        aria-label={t("Positive {pos}%, neutral {neu}%, negative {neg}%", {
          pos: sentiment.positivePct,
          neu: sentiment.neutralPct,
          neg: sentiment.negativePct,
        })}
      >
        {sentiment.positivePct > 0 ? <div className="ec-sent-seg pos" style={{ width: `${sentiment.positivePct}%` }} /> : null}
        {sentiment.neutralPct > 0 ? <div className="ec-sent-seg neu" style={{ width: `${sentiment.neutralPct}%` }} /> : null}
        {sentiment.negativePct > 0 ? <div className="ec-sent-seg neg" style={{ width: `${sentiment.negativePct}%` }} /> : null}
      </div>
      {showLegend ? (
        <div className="ec-sent-legend">
          <span>
            <i className="ec-dot pos" aria-hidden="true" />
            {t("Positive {pct}% ({n})", { pct: sentiment.positivePct, n: sentiment.positive })}
          </span>
          <span>
            <i className="ec-dot neu" aria-hidden="true" />
            {t("Neutral {pct}% ({n})", { pct: sentiment.neutralPct, n: sentiment.neutral })}
          </span>
          <span>
            <i className="ec-dot neg" aria-hidden="true" />
            {t("Negative {pct}% ({n})", { pct: sentiment.negativePct, n: sentiment.negative })}
          </span>
        </div>
      ) : null}
    </div>
  );
}

function defaultClusterTitle(vp: EchoLiveViewpoint, t: T): string {
  if (vp.title === "Positive endorsement") return t("Positive endorsement");
  if (vp.title === "Follow-up & extensions") return t("Follow-up & extensions");
  if (vp.title === "Critiques & friction points") return t("Critiques & friction points");
  return viewpointText(vp.title, t);
}

function defaultClusterThesis(vp: EchoLiveViewpoint, t: T): string {
  if (vp.thesis === "Readers highlight concrete takeaways and endorse the core direction.") {
    return t("Readers highlight concrete takeaways and endorse the core direction.");
  }
  if (vp.thesis === "Readers ask practical questions or connect the topic with adjacent ideas.") {
    return t("Readers ask practical questions or connect the topic with adjacent ideas.");
  }
  if (vp.thesis === "Readers point out adoption barriers, trade-offs, or areas to simplify.") {
    return t("Readers point out adoption barriers, trade-offs, or areas to simplify.");
  }
  return viewpointText(vp.thesis, t);
}

export function LiveViewpointsBar({ summary, t }: { readonly summary: EchoLiveSummary; readonly t: T }): ReactNode {
  if (summary.totalPosts === 0 || summary.viewpoints.length === 0) return null;
  const emergingPct = summary.emergingCount > 0 ? Math.max(5, Math.round((summary.emergingCount / summary.totalPosts) * 100)) : 0;

  return (
    <div className="ec-live-prop">
      <div className="ec-live-prop-top">
        <strong>
          {t("Feedback viewpoints ({a} authors · {n} posts)", {
            a: fmt.number(summary.totalAuthors),
            n: fmt.number(summary.totalPosts),
          })}
        </strong>
        <div className="ec-sent-legend">
          <span>
            <i className="ec-dot pos" aria-hidden="true" />
            {t("Positive {pct}%", { pct: summary.sentiment.positivePct })}
          </span>
          <span>
            <i className="ec-dot neu" aria-hidden="true" />
            {t("Neutral {pct}%", { pct: summary.sentiment.neutralPct })}
          </span>
          <span>
            <i className="ec-dot neg" aria-hidden="true" />
            {t("Negative {pct}%", { pct: summary.sentiment.negativePct })}
          </span>
        </div>
      </div>

      <div className="ec-live-prop-bar">
        {summary.viewpoints.map((vp) => (
          <div
            key={vp.id}
            className={`ec-lp-seg s${vp.slot}`}
            style={{ width: `${Math.max(6, vp.sharePct)}%` }}
            title={`${defaultClusterTitle(vp, t)} (${vp.sharePct}%)`}
          />
        ))}
        {emergingPct > 0 ? <div className="ec-lp-seg emerging" style={{ width: `${emergingPct}%` }} /> : null}
      </div>

      <div className="ec-live-prop-legend">
        {summary.viewpoints.map((vp) => (
          <span key={vp.id}>
            <i className={`ec-dot s${vp.slot}`} aria-hidden="true" />
            <strong>{defaultClusterTitle(vp, t)}</strong> {vp.count} ({vp.sharePct}%)
          </span>
        ))}
        {summary.emergingCount > 0 ? <span className="ec-muted">{t("Emerging {n}", { n: summary.emergingCount })}</span> : null}
      </div>

      {summary.consensus ? (
        <div className="ec-agree-band">
          <span className="ec-agree-mark">{t("Shared Consensus")}</span>
          <p className="ec-agree-text">{summary.consensus}</p>
        </div>
      ) : null}
    </div>
  );
}

export function LiveViewpointsSection({
  summary,
  heading,
  selectedVpId,
  onSelectVp,
  t,
}: {
  readonly summary: EchoLiveSummary;
  readonly heading?: string;
  readonly selectedVpId?: string;
  readonly onSelectVp?: (vpId: string) => void;
  readonly t: T;
}): ReactNode {
  if (summary.totalPosts === 0) return null;
  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <h3>{heading ?? t("Reader Tendency & Viewpoints")}</h3>
        <span className="ec-muted">
          {t("Summarized from {n} echoes across {a} authors", {
            n: fmt.number(summary.totalPosts),
            a: fmt.number(summary.totalAuthors),
          })}
        </span>
      </div>

      <LiveViewpointsBar summary={summary} t={t} />

      {summary.viewpoints.length > 0 ? (
        <div className="ec-live-vp-grid">
          {summary.viewpoints.map((vp) => {
            const active = selectedVpId === vp.id;
            const pfs = vp.platforms.map((pf) => platformName(pf, t)).join(" · ");
            return onSelectVp ? (
              <button
                key={vp.id}
                type="button"
                className={`ec-live-vp-card s${vp.slot}${active ? " on" : ""} interactive`}
                onClick={() => onSelectVp(active ? "" : vp.id)}
              >
                <div className="ec-live-vp-top">
                  <span className="ec-live-vp-count">{t("{n} posts · {pct}%", { n: vp.count, pct: vp.sharePct })}</span>
                  <SentimentBadge sentiment={vp.sentiment} t={t} />
                </div>
                <h4 className="ec-live-vp-title">{defaultClusterTitle(vp, t)}</h4>
                <p className="ec-live-vp-thesis">{defaultClusterThesis(vp, t)}</p>
                {vp.quote ? (
                  <blockquote className="ec-live-vp-quote">
                    “{vp.quote}”{vp.quoteAuthor ? ` — ${vp.quoteAuthor}` : ""}
                  </blockquote>
                ) : null}
                {pfs ? <span className="ec-vp-pfs">{pfs}</span> : null}
              </button>
            ) : (
              <article key={vp.id} className={`ec-live-vp-card s${vp.slot}${active ? " on" : ""}`}>
                <div className="ec-live-vp-top">
                  <span className="ec-live-vp-count">{t("{n} posts · {pct}%", { n: vp.count, pct: vp.sharePct })}</span>
                  <SentimentBadge sentiment={vp.sentiment} t={t} />
                </div>
                <h4 className="ec-live-vp-title">{defaultClusterTitle(vp, t)}</h4>
                <p className="ec-live-vp-thesis">{defaultClusterThesis(vp, t)}</p>
                {vp.quote ? (
                  <blockquote className="ec-live-vp-quote">
                    “{vp.quote}”{vp.quoteAuthor ? ` — ${vp.quoteAuthor}` : ""}
                  </blockquote>
                ) : null}
                {pfs ? <span className="ec-vp-pfs">{pfs}</span> : null}
              </article>
            );
          })}

          {summary.emergingCount > 0 ? (
            <article className="ec-live-vp-card emerging">
              <div className="ec-live-vp-top">
                <span className="ec-live-vp-count">{t("{n} posts", { n: summary.emergingCount })}</span>
                <span className="ec-prec">{t("Emerging")}</span>
              </div>
              <h4 className="ec-live-vp-title">{t("New angles")}</h4>
              <p className="ec-live-vp-thesis">{t("Early feedback from single authors before enough voices form a distinct group.")}</p>
              {summary.emergingSample ? <blockquote className="ec-live-vp-quote">“{summary.emergingSample}”</blockquote> : null}
            </article>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
