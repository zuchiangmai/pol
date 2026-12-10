import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import { deriveEchoFollowup, EMPTY_LIVE_SUMMARY, sentimentOfMention } from "../followup.ts";
import type {
  Echo,
  EchoAccountSummary,
  EchoContentItem,
  EchoLiveSummary,
  EchoLiveViewpoint,
  EchoMentionView,
  EchoSentiment,
  EchoSentimentSummary,
  EchoSnapPoint,
  EchoTopicSummary,
} from "../model.ts";
import { metricName, platformName, viewpointText, ymdLabel } from "./lib/ev.ts";
import type { EchoProps, T } from "./page.tsx";
import { MetricChips, PlatformPill, QuoteHighlight } from "./parts.tsx";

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

function SnapshotCurveSvg({ snaps, t }: { readonly snaps: readonly EchoSnapPoint[]; readonly t: T }): ReactNode {
  if (snaps.length === 0) return null;
  const pts = snaps.length >= 2 ? snaps : [snaps[0] as EchoSnapPoint, snaps[0] as EchoSnapPoint];
  const values = pts.map((p) => (p.eng > 0 ? p.eng : (p.views ?? 0)));
  const maxV = Math.max(1, ...values);
  const minV = Math.min(...values);
  const span = Math.max(1, maxV - minV);
  const markers = pts.map((p, idx) => {
    const val = p.eng > 0 ? p.eng : (p.views ?? 0);
    const x = 18 + (idx / Math.max(1, pts.length - 1)) * 404;
    const y = 84 - ((val - minV) / span) * 66;
    return {
      id: `${p.at}-${x.toFixed(1)}`,
      x,
      y,
      r: idx === pts.length - 1 ? 5 : 3.8,
    };
  });
  const poly = markers.map((m) => `${m.x.toFixed(1)},${m.y.toFixed(1)}`).join(" ");

  const first = snaps[0] as EchoSnapPoint;
  const last = snaps.at(-1) as EchoSnapPoint;

  return (
    <div className="ec-snap-box">
      <div className="ec-snap-head">
        <strong>{t("Follow-up Snapshot Curve")}</strong>
        <span className="ec-muted">{t("{n} snapshots sampled", { n: snaps.length })}</span>
      </div>
      <svg className="ec-snap-svg" viewBox="0 0 440 112" role="img" aria-label={t("Follow-up Snapshot Curve")}>
        <line x1="0" y1="90" x2="440" y2="90" stroke="var(--ui-line)" strokeWidth="1" />
        <polyline fill="none" stroke="var(--ui-accent)" strokeWidth="2.4" points={poly} />
        {markers.map((m) => (
          <circle key={m.id} cx={m.x} cy={m.y} r={m.r} fill="var(--ui-accent)" />
        ))}
        <text x="14" y="106" fontSize="11" fill="var(--ui-muted)">
          {ymdLabel(first.at)} ({fmt.number(first.eng > 0 ? first.eng : (first.views ?? 0))})
        </text>
        <text x="428" y="106" textAnchor="end" fontSize="11" fill="var(--ui-ink)" fontWeight="700">
          {ymdLabel(last.at)} ({fmt.number(last.eng > 0 ? last.eng : (last.views ?? 0))})
        </text>
      </svg>
    </div>
  );
}

function ContentFollowupSheet({
  item,
  onClose,
  t,
}: {
  readonly item: EchoContentItem;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={item.title}
      description={`${platformName(item.pf, t)} · @${item.account}${item.at ? ` · ${ymdLabel(item.at)}` : ""}`}
      closeLabel={t("Close")}
      className="ec-sheet-wide"
    >
      <div className="ec-followup-sheet">
        <div className="ec-kpi-grid">
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Known reads and plays")}</span>
            <strong className="ec-kpi-val">{item.views > 0 ? `${item.viewsFloor ? "≥" : ""}${fmt.number(item.views)}` : "—"}</strong>
            <span className="ec-kpi-sub">{item.topicLabel}</span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Public engagement count")}</span>
            <strong className="ec-kpi-val">{fmt.number(item.eng)}</strong>
            <span className="ec-kpi-sub">
              {item.deltaEng > 0
                ? t("+{n} since first snapshot", { n: fmt.number(item.deltaEng) })
                : t("{n} snapshots sampled", { n: item.snapCount })}
            </span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Pace vs usual")}</span>
            <strong className="ec-kpi-val">{item.baselineMultiple !== null ? `${item.baselineMultiple}×` : "—"}</strong>
            <span className="ec-kpi-sub">{t("Compared with account median")}</span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Outside echoes")}</span>
            <strong className="ec-kpi-val">{fmt.number(item.replyCount)}</strong>
            <span className="ec-kpi-sub">
              {item.sentiment.total > 0
                ? t("{pct}% positive", { pct: item.sentiment.positivePct })
                : t("{a} authors", { a: item.replyAuthors })}
            </span>
          </div>
        </div>

        <SnapshotCurveSvg snaps={item.snaps} t={t} />

        {item.sentiment.total > 0 ? (
          <div className="ec-panel">
            <div className="ec-panel-head">
              <h3>{t("Reader Tendency & Viewpoints")}</h3>
              <a className="ec-link-subtle" href={item.url} target="_blank" rel="noreferrer">
                {t("View Original ↗")}
              </a>
            </div>
            <SentimentBar sentiment={item.sentiment} showLegend t={t} />
            <LiveViewpointsBar summary={item.liveSummary} t={t} />
          </div>
        ) : (
          <div className="ec-btn-row">
            <a className="ec-link-subtle" href={item.url} target="_blank" rel="noreferrer">
              {t("View Original ↗")}
            </a>
          </div>
        )}

        {item.replies.length > 0 ? (
          <div className="ec-panel">
            <div className="ec-panel-head">
              <h3>{t("Related Outside Echoes ({n})", { n: item.replies.length })}</h3>
            </div>
            <div className="ec-evidence-list">
              {item.replies.slice(0, 8).map((r) => (
                <article key={r.key} className="ec-ev-card">
                  <div className="ec-ev-top">
                    <PlatformPill pf={r.pf} />
                    <SentimentBadge sentiment={sentimentOfMention(r)} t={t} />
                    {r.author ? <span className="ec-ev-author">@{r.author}</span> : null}
                    {r.at ? <span className="ec-muted">{ymdLabel(r.at)}</span> : null}
                    <span className="grow" />
                    <MetricChips m={r} t={t} />
                  </div>
                  {r.title ? (
                    <a className="ec-ev-title" href={r.url} target="_blank" rel="noreferrer">
                      {r.title}
                    </a>
                  ) : null}
                  {r.quote ? (
                    <p className="ec-ev-quote">
                      <QuoteHighlight text={r.quote} quote={r.quote} />
                    </p>
                  ) : null}
                </article>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </Sheet>
  );
}

function useFollowupData(useEcho: EchoProps["useEcho"]): {
  readonly accounts: readonly EchoAccountSummary[];
  readonly contents: readonly EchoContentItem[];
  readonly topics: readonly EchoTopicSummary[];
  readonly sentiment: EchoSentimentSummary;
} {
  return useEcho((s: Echo) => {
    if (s.accounts && s.contents && s.topics && s.sentiment) {
      return {
        accounts: s.accounts,
        contents: s.contents,
        topics: s.topics,
        sentiment: s.sentiment,
      };
    }
    return deriveEchoFollowup(s.watchReports, s.reports);
  });
}

export function ContentFollowupPage(props: EchoProps): ReactNode {
  const { useEcho, t } = props;
  const { accounts, contents, topics, sentiment } = useFollowupData(useEcho);
  const [selectedTopic, setSelectedTopic] = useState("all");
  const [selectedPf, setSelectedPf] = useState("all");
  const [activeKey, setActiveKey] = useState<string | null>(null);

  const platforms = [...new Set(contents.map((c) => c.pf))];
  const filtered = contents.filter((c) => {
    if (selectedTopic !== "all" && c.topicKey !== selectedTopic) return false;
    if (selectedPf !== "all" && c.pf !== selectedPf) return false;
    return true;
  });

  const totalViews = contents.reduce((s, c) => s + c.views, 0);
  const totalEng = contents.reduce((s, c) => s + c.eng, 0);
  const activeItem = contents.find((c) => c.key === activeKey) ?? null;

  return (
    <div className="ec-home">
      <div className="ec-kpi-grid">
        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Published posts")}</span>
          <strong className="ec-kpi-val">{fmt.number(contents.length)}</strong>
          <span className="ec-kpi-sub">{t("Across {n} independent accounts", { n: accounts.length })}</span>
        </div>
        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Known reads and plays")}</span>
          <strong className="ec-kpi-val">{totalViews > 0 ? fmt.number(totalViews) : "—"}</strong>
          <span className="ec-kpi-sub">{t("{e} native interactions", { e: fmt.number(totalEng) })}</span>
        </div>
        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Hot topics")}</span>
          <strong className="ec-kpi-val">{fmt.number(topics.length)}</strong>
          <span className="ec-kpi-sub">{t("Grouped across platforms")}</span>
        </div>
        <div className="ec-kpi-card">
          <span className="ec-kpi-label">{t("Feedback tendency")}</span>
          <strong className="ec-kpi-val">{sentiment.total > 0 ? t("{pct}% positive", { pct: sentiment.positivePct }) : "—"}</strong>
          <SentimentBar sentiment={sentiment} t={t} />
        </div>
      </div>

      {topics.length > 0 || platforms.length > 1 ? (
        <div className="ec-filter-row">
          <button type="button" className={`ec-chip${selectedTopic === "all" ? " on" : ""}`} onClick={() => setSelectedTopic("all")}>
            {t("All topics")}
          </button>
          {topics.map((tp) => (
            <button
              key={tp.key}
              type="button"
              className={`ec-chip${selectedTopic === tp.key ? " on" : ""}`}
              onClick={() => setSelectedTopic(selectedTopic === tp.key ? "all" : tp.key)}
            >
              {tp.title} ({tp.ownPostCount})
            </button>
          ))}
          {platforms.map((pf) => (
            <button
              key={pf}
              type="button"
              className={`ec-chip${selectedPf === pf ? " on" : ""}`}
              onClick={() => setSelectedPf(selectedPf === pf ? "all" : pf)}
            >
              {platformName(pf, t)}
            </button>
          ))}
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="ec-empty-box">
          <p>{t("No published posts tracked yet.")}</p>
        </div>
      ) : (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Published Posts & Follow-up ({n})", { n: filtered.length })}</h3>
          </div>
          <div className="ec-evidence-list">
            {filtered.map((item) => (
              <button key={item.key} type="button" className="ec-ev-card ec-followup-row" onClick={() => setActiveKey(item.key)}>
                <div className="ec-ev-top">
                  <PlatformPill pf={item.pf} />
                  <span className="ec-ev-author">@{item.account}</span>
                  <span className="ec-cat-pill">{item.topicLabel}</span>
                  {item.at ? <span className="ec-muted">{ymdLabel(item.at)}</span> : null}
                  {item.baselineMultiple !== null ? (
                    <span className="ec-sent-pill ec-sent-positive">{t("{m}× usual", { m: item.baselineMultiple })}</span>
                  ) : null}
                  <span className="grow" />
                  {item.sentiment.total > 0 ? (
                    <span className="ec-sent-pill ec-sent-positive">{t("{pct}% positive", { pct: item.sentiment.positivePct })}</span>
                  ) : null}
                </div>
                <strong className="ec-ev-title">{item.title}</strong>
                <div className="ec-ev-foot">
                  <span className="ec-muted">
                    {item.views > 0 ? `${t("Reads")} ${item.viewsFloor ? "≥" : ""}${fmt.number(item.views)} · ` : ""}
                    {t("{e} interactions", { e: fmt.number(item.eng) })}
                    {item.deltaEng > 0 ? ` (+${fmt.number(item.deltaEng)})` : ""}
                    {` · ${t("{n} outside echoes", { n: item.replyCount })}`}
                  </span>
                  <span className="ec-link-subtle">{t("Follow-up Curve →")}</span>
                </div>
                {item.sentiment.total > 0 ? <SentimentBar sentiment={item.sentiment} t={t} /> : null}
              </button>
            ))}
          </div>
        </section>
      )}

      {activeItem ? <ContentFollowupSheet item={activeItem} onClose={() => setActiveKey(null)} t={t} /> : null}
    </div>
  );
}

export function AccountsFollowupPage(props: EchoProps & { readonly accountKey?: string }): ReactNode {
  const { useEcho, go, t, accountKey } = props;
  const { accounts, contents } = useFollowupData(useEcho);
  const [selectedPf, setSelectedPf] = useState("all");
  const [activePostKey, setActivePostKey] = useState<string | null>(null);

  const decodedKey = accountKey ? decodeURIComponent(accountKey) : "";
  const activeAccount = decodedKey ? accounts.find((a) => a.key === decodedKey) : undefined;
  const activePost = contents.find((c) => c.key === activePostKey) ?? null;

  if (activeAccount) {
    const accountPosts = contents.filter(
      (c) => c.pf.toLowerCase() === activeAccount.pf && c.account.toLowerCase() === activeAccount.handle.toLowerCase(),
    );
    return (
      <div className="ec-home">
        <div className="ec-btn-row">
          <button type="button" className="ec-btn small" onClick={() => go("/echo/accounts")}>
            ← {t("Accounts")}
          </button>
          <PlatformPill pf={activeAccount.pf} />
          <strong>@{activeAccount.handle}</strong>
          <span className="ec-muted">{activeAccount.ownerTitle}</span>
        </div>

        <div className="ec-kpi-grid">
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Published posts")}</span>
            <strong className="ec-kpi-val">{fmt.number(activeAccount.postCount)}</strong>
            <span className="ec-kpi-sub">{platformName(activeAccount.pf, t)}</span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Known reads and plays")}</span>
            <strong className="ec-kpi-val">
              {activeAccount.views > 0 ? `${activeAccount.viewsFloor ? "≥" : ""}${fmt.number(activeAccount.views)}` : "—"}
            </strong>
            <span className="ec-kpi-sub">{t("{e} native interactions", { e: fmt.number(activeAccount.eng) })}</span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Outside echoes")}</span>
            <strong className="ec-kpi-val">{fmt.number(activeAccount.replyCount)}</strong>
            <span className="ec-kpi-sub">
              {activeAccount.baselineMultiple !== null
                ? t("Peak {m}× usual", { m: activeAccount.baselineMultiple })
                : t("Independent platform account")}
            </span>
          </div>
          <div className="ec-kpi-card">
            <span className="ec-kpi-label">{t("Feedback tendency")}</span>
            <strong className="ec-kpi-val">
              {activeAccount.sentiment.total > 0 ? t("{pct}% positive", { pct: activeAccount.sentiment.positivePct }) : "—"}
            </strong>
            <SentimentBar sentiment={activeAccount.sentiment} t={t} />
          </div>
        </div>

        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Published Posts & Follow-up ({n})", { n: accountPosts.length })}</h3>
          </div>
          {accountPosts.length === 0 ? (
            <p className="ec-empty">{t("No published posts tracked yet.")}</p>
          ) : (
            <div className="ec-evidence-list">
              {accountPosts.map((item) => (
                <button key={item.key} type="button" className="ec-ev-card ec-followup-row" onClick={() => setActivePostKey(item.key)}>
                  <div className="ec-ev-top">
                    <span className="ec-cat-pill">{item.topicLabel}</span>
                    {item.at ? <span className="ec-muted">{ymdLabel(item.at)}</span> : null}
                    {item.baselineMultiple !== null ? (
                      <span className="ec-sent-pill ec-sent-positive">{t("{m}× usual", { m: item.baselineMultiple })}</span>
                    ) : null}
                    <span className="grow" />
                    <span className="ec-muted">{t("{e} interactions", { e: fmt.number(item.eng) })}</span>
                  </div>
                  <strong className="ec-ev-title">{item.title}</strong>
                </button>
              ))}
            </div>
          )}
        </section>

        {activePost ? <ContentFollowupSheet item={activePost} onClose={() => setActivePostKey(null)} t={t} /> : null}
      </div>
    );
  }

  const platforms = [...new Set(accounts.map((a) => a.pf))];
  const filtered = accounts.filter((a) => selectedPf === "all" || a.pf === selectedPf);

  return (
    <div className="ec-home">
      {platforms.length > 0 ? (
        <div className="ec-filter-row">
          <button type="button" className={`ec-chip${selectedPf === "all" ? " on" : ""}`} onClick={() => setSelectedPf("all")}>
            {t("All platforms ({n})", { n: accounts.length })}
          </button>
          {platforms.map((pf) => (
            <button
              key={pf}
              type="button"
              className={`ec-chip${selectedPf === pf ? " on" : ""}`}
              onClick={() => setSelectedPf(selectedPf === pf ? "all" : pf)}
            >
              {platformName(pf, t)} ({accounts.filter((a) => a.pf === pf).length})
            </button>
          ))}
        </div>
      ) : null}

      {filtered.length === 0 ? (
        <div className="ec-empty-box">
          <p>{t("No independent accounts tracked yet.")}</p>
        </div>
      ) : (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Independent Platform Accounts ({n})", { n: filtered.length })}</h3>
          </div>
          <div className="ec-acc-table-wrap">
            <table className="ec-acc-table">
              <thead>
                <tr>
                  <th>{t("Account")}</th>
                  <th>{t("Platform")}</th>
                  <th>{t("Owner")}</th>
                  <th className="num">{t("Published posts")}</th>
                  <th className="num">{t("Known reads and plays")}</th>
                  <th className="num">{t("Platform interactions")}</th>
                  <th className="num">{t("Feedback tendency")}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((acc) => {
                  const nativeStr =
                    acc.topMetrics.length > 0
                      ? acc.topMetrics.map(([k, v]) => `${metricName(k, t)} ${fmt.number(v)}`).join(" · ")
                      : fmt.number(acc.eng);
                  return (
                    <tr
                      key={acc.key}
                      className="ec-acc-row"
                      tabIndex={0}
                      onClick={() => go(`/echo/accounts/${encodeURIComponent(acc.key)}`)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          go(`/echo/accounts/${encodeURIComponent(acc.key)}`);
                        }
                      }}
                    >
                      <td>
                        <strong>@{acc.handle}</strong>
                      </td>
                      <td>
                        <PlatformPill pf={acc.pf} />
                      </td>
                      <td>{acc.ownerTitle}</td>
                      <td className="num">{fmt.number(acc.postCount)}</td>
                      <td className="num">{acc.views > 0 ? `${acc.viewsFloor ? "≥" : ""}${fmt.number(acc.views)}` : "—"}</td>
                      <td className="num">{nativeStr}</td>
                      <td className="num">
                        {acc.sentiment.total > 0 ? (
                          <span className="ec-sent-pill ec-sent-positive">{t("{pct}% positive", { pct: acc.sentiment.positivePct })}</span>
                        ) : acc.baselineMultiple !== null ? (
                          <span className="ec-sent-pill ec-sent-positive">{t("{m}× usual", { m: acc.baselineMultiple })}</span>
                        ) : (
                          "—"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function HotTopicsPage(props: EchoProps): ReactNode {
  const { useEcho, t } = props;
  const { topics, contents } = useFollowupData(useEcho);
  const [selectedKey, setSelectedKey] = useState<string>("");
  const [sentFilter, setSentFilter] = useState<"all" | EchoSentiment>("all");
  const [activePostKey, setActivePostKey] = useState<string | null>(null);

  const activeTopic = topics.find((tp) => tp.key === selectedKey) ?? topics[0];
  const activePost = contents.find((c) => c.key === activePostKey) ?? null;

  if (!activeTopic) {
    return (
      <div className="ec-home">
        <div className="ec-empty-box">
          <p>{t("Topics appear automatically once posts and outside echoes are collected.")}</p>
        </div>
      </div>
    );
  }

  const topicContents = contents.filter((c) => activeTopic.contentKeys.includes(c.key));
  const filteredMentions = activeTopic.mentions.filter((m: EchoMentionView) =>
    sentFilter === "all" ? true : sentimentOfMention(m) === sentFilter,
  );

  return (
    <div className="ec-home">
      <div className="ec-filter-row">
        {topics.map((tp) => (
          <button
            key={tp.key}
            type="button"
            className={`ec-chip${activeTopic.key === tp.key ? " on" : ""}`}
            onClick={() => {
              setSelectedKey(tp.key);
              setSentFilter("all");
            }}
          >
            {tp.title} ({tp.ownPostCount + tp.externalCount})
          </button>
        ))}
      </div>

      {topicContents.length > 0 ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Published Posts in This Topic ({n})", { n: topicContents.length })}</h3>
            {activeTopic.baselineMultiple !== null ? (
              <span className="ec-sent-pill ec-sent-positive">{t("{m}× usual", { m: activeTopic.baselineMultiple })}</span>
            ) : null}
          </div>
          <div className="ec-evidence-list">
            {topicContents.map((c) => (
              <button key={c.key} type="button" className="ec-ev-card ec-followup-row" onClick={() => setActivePostKey(c.key)}>
                <div className="ec-ev-top">
                  <PlatformPill pf={c.pf} />
                  <span className="ec-ev-author">@{c.account}</span>
                  {c.at ? <span className="ec-muted">{ymdLabel(c.at)}</span> : null}
                  <span className="grow" />
                  <span className="ec-link-subtle">{t("Follow-up Curve →")}</span>
                </div>
                <strong className="ec-ev-title">{c.title}</strong>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <LiveViewpointsSection summary={activeTopic.liveSummary ?? EMPTY_LIVE_SUMMARY} heading={t("Reader Tendency & Viewpoints")} t={t} />

      {activeTopic.mentions.length > 0 ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{t("Related Outside Echoes ({n})", { n: filteredMentions.length })}</h3>
            <div className="ec-seg">
              <button type="button" className={`ec-seg-btn${sentFilter === "all" ? " on" : ""}`} onClick={() => setSentFilter("all")}>
                {t("All")}
              </button>
              <button
                type="button"
                className={`ec-seg-btn${sentFilter === "positive" ? " on" : ""}`}
                onClick={() => setSentFilter("positive")}
              >
                {t("Positive")} ({activeTopic.sentiment.positive})
              </button>
              <button
                type="button"
                className={`ec-seg-btn${sentFilter === "neutral" ? " on" : ""}`}
                onClick={() => setSentFilter("neutral")}
              >
                {t("Neutral")} ({activeTopic.sentiment.neutral})
              </button>
              <button
                type="button"
                className={`ec-seg-btn${sentFilter === "negative" ? " on" : ""}`}
                onClick={() => setSentFilter("negative")}
              >
                {t("Negative")} ({activeTopic.sentiment.negative})
              </button>
            </div>
          </div>
          <div className="ec-evidence-list">
            {filteredMentions.map((m) => (
              <article key={m.key} className="ec-ev-card">
                <div className="ec-ev-top">
                  <PlatformPill pf={m.pf} />
                  <SentimentBadge sentiment={sentimentOfMention(m)} t={t} />
                  {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                  {m.at ? <span className="ec-muted">{ymdLabel(m.at)}</span> : null}
                  <span className="grow" />
                  <MetricChips m={m} t={t} />
                </div>
                {m.title ? (
                  <a className="ec-ev-title" href={m.url} target="_blank" rel="noreferrer">
                    {m.title}
                  </a>
                ) : null}
                {m.quote ? (
                  <p className="ec-ev-quote">
                    <QuoteHighlight text={m.quote} quote={m.quote} />
                  </p>
                ) : null}
              </article>
            ))}
          </div>
        </section>
      ) : null}

      {activePost ? <ContentFollowupSheet item={activePost} onClose={() => setActivePostKey(null)} t={t} /> : null}
    </div>
  );
}
