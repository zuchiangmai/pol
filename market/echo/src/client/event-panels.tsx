import { fmt } from "@pol/ui/helpers";
import { CreatorEditor, type CreatorEditorProps } from "@pol/ui-kit/creator-editor";
import { type ReactNode, useState } from "react";
import { liveSummaryOf, sentimentOfMention } from "../followup.ts";
import type {
  EchoAddLinkOptions,
  EchoCategoryBand,
  EchoCityRipples,
  EchoCreatorWorkView,
  EchoEventWatchView,
  EchoIntervalStat,
  EchoJudgeMeta,
  EchoMentionRole,
  EchoMentionView,
  EchoOutwardSummary,
  EchoPlatformStat,
  EchoProcessStep,
  EchoRecapCredits,
  EchoStance,
  EchoTurnout,
  EchoVerdict,
  EchoViewpoint,
  EchoWatchView,
} from "../model.ts";
import { LiveViewpointsBar, SentimentBadge, SentimentBar } from "./followup-views.tsx";
import { platformName, stepDateText, stepDescText, stepTitleText, viewpointText, ymdLabel } from "./lib/ev.ts";
import type { T } from "./page.tsx";
import { dayBadgeText, InlineLinkAdder, MetricChips, PlatformPill, pctText, QuoteHighlight, RolePill, StancePill } from "./parts.tsx";
import type { EchoLedgerRoleFilter, EchoLedgerSort } from "./store.ts";

export function ExpandableKpiGrid({ watch, t }: { readonly watch: EchoEventWatchView; readonly t: T }): ReactNode {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { turnout, city, outward, confirmed, viewpoints, platformStats } = watch;

  const hasCityActivity = Boolean(turnout && city && (turnout.came > 0 || city.total > 0));
  const cards =
    turnout && city && hasCityActivity
      ? [
          {
            id: "turnout",
            label: t("On-site check-ins"),
            val: fmt.number(turnout.came),
            sub:
              turnout.rate !== null
                ? t("Check-in rate {rate} · {w} walk-ins", { rate: pctText(turnout.rate), w: turnout.walk })
                : t("{n} pre-registered", { n: turnout.registered }),
            def: t(
              "How it’s counted: unique people the host checked in by scanning or by hand. The check-in rate is out of sign-ups before the event started and doesn’t include walk-ins.",
            ),
          },
          {
            id: "city",
            label: t("Kept in the city"),
            val: fmt.number(city.total),
            sub: t("{q} questions · {r} recordings · {a} archive items · {g} essays", {
              q: city.live.questions,
              r: city.tape.takes,
              a: city.archive.materials,
              g: city.garden.essays.length,
            }),
            def: t(
              "How it’s counted: public signed records in the city that link to this event: Live questions that aren’t hidden, residents’ recordings, Archive items and comments, and residents’ Garden pages and Post posts.",
            ),
          },
          {
            id: "mentions",
            label: t("Collected posts"),
            val: fmt.number(confirmed.length),
            sub: t("{a} independent authors · {o} official posts", { a: outward.authors, o: outward.ownMentions }),
            def: t(
              "How it’s counted: all verified and confirmed posts collected in this event watch ({m} independent outside mentions; day 7 fixed at {n}).",
              {
                m: outward.mentions,
                n: outward.mentions7d,
              },
            ),
          },
          {
            id: "eng",
            label: t("Public engagement count"),
            val: fmt.number(outward.eng),
            sub:
              outward.views > 0
                ? t("{f}{v} known reads and plays", { f: outward.viewsFloor ? "≥" : "", v: fmt.number(outward.views) })
                : t("Across {p} outside channels", { p: outward.platforms.length }),
            def: t(
              "How it’s counted: the sum of exact public likes, reposts, comments, saves, coins and similar counts from each platform. No weighting across platforms and no reach estimates. Lower bounds like 100k+ are marked ≥.",
            ),
          },
        ]
      : [
          {
            id: "posts",
            label: t("Collected posts"),
            val: fmt.number(confirmed.length),
            sub: t("Across {p} platforms", { p: platformStats.length }),
            def: t("How it’s counted: all verified and confirmed posts collected in this event watch."),
          },
          {
            id: "views",
            label: t("Known reads and listens"),
            val: outward.views > 0 ? `${outward.viewsFloor ? "≥" : ""}${fmt.number(outward.views)}` : "—",
            sub: t("{a} authors in the discussion", { a: outward.authors }),
            def: t("How it’s counted: the lower bound of public read and play counts returned by platforms."),
          },
          {
            id: "eng",
            label: t("Public engagement count"),
            val: fmt.number(outward.eng),
            sub: t("Likes, saves, comments and reposts"),
            def: t("How it’s counted: the sum of public likes, saves, comments and reposts returned by each platform, with no weighting."),
          },
          {
            id: "vps",
            label: t("Viewpoint groups"),
            val: fmt.number(viewpoints.length),
            sub: t("{n} unrelated items excluded", { n: watch.excludedCount }),
            def: t("How it’s counted: viewpoint groups drafted during search and refined by coordinators or hosts."),
          },
        ];

  return (
    <div className="ec-kpi-section">
      <div className="ec-kpi-grid">
        {cards.map((c) => {
          const expanded = openKey === c.id;
          return (
            <button
              key={c.id}
              type="button"
              className={`ec-kpi-card interactive${expanded ? " on" : ""}`}
              onClick={() => setOpenKey(expanded ? null : c.id)}
              aria-expanded={expanded}
            >
              <span className="ec-kpi-label">{c.label}</span>
              <strong className="ec-kpi-val">{c.val}</strong>
              <span className="ec-kpi-sub">{c.sub}</span>
              {expanded ? <span className="ec-kpi-def">{c.def}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function PlatformHeatList({
  stats,
  selectedPf,
  onSelectPf,
  creatorMode,
  t,
}: {
  readonly stats: readonly EchoPlatformStat[];
  readonly selectedPf: string;
  readonly onSelectPf: (pf: string) => void;
  readonly creatorMode?: boolean;
  readonly t: T;
}): ReactNode {
  if (stats.length === 0) {
    return <p className="ec-muted-line">{t("No platform breakdown yet. Paste links or run a search to populate this.")}</p>;
  }
  const maxCount = Math.max(1, ...stats.map((r) => r.count));
  return (
    <div className="ec-pf-heat-list">
      {stats.map((r) => {
        const active = selectedPf === r.pf;
        const pct = Math.max(10, Math.round((r.count / maxCount) * 100));
        return (
          <button
            key={r.pf}
            type="button"
            className={`ec-pf-heat-row${active ? " on" : ""}`}
            onClick={() => onSelectPf(active ? "all" : r.pf)}
          >
            <div className="ec-pf-heat-top">
              <span>
                <strong>{platformName(r.pf, t)}</strong> ·{" "}
                {creatorMode ? t("{n} outside echoes", { n: r.count }) : t("{n} essays", { n: r.count })}
              </span>
              <span className="ec-muted">
                {t("{e} interactions", { e: fmt.number(r.eng) })}
                {r.views > 0 ? ` · ${t("Reads")} ${r.viewsFloor ? "≥" : ""}${fmt.number(r.views)}` : ""}
              </span>
            </div>
            <div className="ec-pf-bar-bg">
              <div className="ec-pf-bar-fill" style={{ width: `${pct}%` }} />
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function EventProcessSection({
  watch,
  canEdit,
  selectedStep,
  onSelectStep,
  saveEventStructure,
  toast,
  t,
}: {
  readonly watch: EchoEventWatchView;
  readonly canEdit: boolean;
  readonly selectedStep: string;
  readonly onSelectStep: (stepId: string) => void;
  readonly saveEventStructure: (
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  const [draftSteps, setDraftSteps] = useState<EchoProcessStep[]>([]);
  const [saving, setSaving] = useState(false);

  const openEditor = (): void => {
    setDraftSteps(
      watch.steps.length > 0
        ? watch.steps.map((s) => ({ ...s }))
        : [{ id: "s1", date: t("Stage 1"), title: watch.title.slice(0, 36), desc: "" }],
    );
    setEditing(true);
  };

  const onSave = (): void => {
    setSaving(true);
    void saveEventStructure(watch.id, { steps: draftSteps })
      .then(() => {
        setEditing(false);
        toast(t("Saved event stages."));
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <div>
          <h3>{t("How It Unfolded")}</h3>
          <p className="ec-muted-line">{t("Follows how the event unfolded step by step. Select a stage to filter the posts below.")}</p>
        </div>
        <div className="ec-filter-row">
          {selectedStep ? (
            <button type="button" className="ec-chip on" onClick={() => onSelectStep("")}>
              {t("Clear stage filter ×")}
            </button>
          ) : null}
          {canEdit && !editing ? (
            <button type="button" className="ec-btn small" onClick={openEditor}>
              {t("Edit Stages")}
            </button>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="ec-inline-editor">
          {draftSteps.map((st, idx) => (
            <div key={st.id} className="ec-edit-row">
              <input
                type="text"
                className="ec-input short"
                value={st.date}
                placeholder={t("Date, such as Nov 24")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, date: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={st.title}
                placeholder={t("Stage title")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, title: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={st.desc ?? ""}
                placeholder={t("Stage notes (optional)")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, desc: ev.target.value } : x)))}
              />
              {draftSteps.length > 1 ? (
                <button
                  type="button"
                  className="ec-link-btn danger"
                  onClick={() => setDraftSteps((prev) => prev.filter((_, i) => i !== idx))}
                >
                  {t("Delete")}
                </button>
              ) : null}
            </div>
          ))}
          <div className="ec-btn-row">
            <button
              type="button"
              className="ec-btn small"
              onClick={() => setDraftSteps((prev) => [...prev, { id: `s${Date.now().toString(36)}`, date: "", title: "", desc: "" }])}
            >
              {t("Add Stage")}
            </button>
            <span className="grow" />
            <button type="button" className="ec-btn small" onClick={() => setEditing(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="ec-btn small primary" disabled={saving} onClick={onSave}>
              {saving ? t("Saving…") : t("Save Stages")}
            </button>
          </div>
        </div>
      ) : watch.steps.length === 0 ? (
        <p className="ec-muted-line">{t("Stages are drafted automatically once posts are added or a search finishes.")}</p>
      ) : (
        <div className="ec-process-grid">
          {watch.steps.map((st, idx) => {
            const count = watch.confirmed.filter((m) => m.step === st.id).length;
            const active = selectedStep === st.id;
            return (
              <button
                key={st.id}
                type="button"
                className={`ec-step-card${active ? " on" : ""}`}
                onClick={() => onSelectStep(active ? "" : st.id)}
              >
                <div className="ec-step-top">
                  <span className="ec-step-idx">
                    {String(idx + 1).padStart(2, "0")} · {stepDateText(st.date, t)}
                  </span>
                  <span className="ec-prec">{t("{n} essays", { n: count })}</span>
                </div>
                <strong className="ec-step-title">{stepTitleText(st.title, t)}</strong>
                {st.desc ? <span className="ec-muted">{stepDescText(st.desc, t)}</span> : null}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function EventViewpointsSection({
  watch,
  canEdit,
  selectedVp,
  onSelectVp,
  saveEventStructure,
  toast,
  t,
}: {
  readonly watch: EchoEventWatchView;
  readonly canEdit: boolean;
  readonly selectedVp: string;
  readonly onSelectVp: (vpId: string) => void;
  readonly saveEventStructure: (
    targetId: string,
    patch: { readonly steps?: readonly EchoProcessStep[]; readonly viewpoints?: readonly EchoViewpoint[] },
  ) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const [editing, setEditing] = useState(false);
  const [draftVps, setDraftVps] = useState<EchoViewpoint[]>([]);
  const [saving, setSaving] = useState(false);

  const openEditor = (): void => {
    setDraftVps(
      watch.viewpoints.length > 0 ? watch.viewpoints.map((v) => ({ ...v })) : [{ id: "vp1", stance: "support", title: "", desc: "" }],
    );
    setEditing(true);
  };

  const onSave = (): void => {
    setSaving(true);
    void saveEventStructure(watch.id, { viewpoints: draftVps })
      .then(() => {
        setEditing(false);
        toast(t("Saved viewpoints."));
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <div>
          <h3>{t("Different Viewpoints")}</h3>
          <p className="ec-muted-line">
            {t("Groups agreement, follow-on ideas and critiques across the discussion. Select a viewpoint to filter the posts below.")}
          </p>
        </div>
        <div className="ec-filter-row">
          {selectedVp ? (
            <button type="button" className="ec-chip on" onClick={() => onSelectVp("")}>
              {t("Clear viewpoint filter ×")}
            </button>
          ) : null}
          {canEdit && !editing ? (
            <button type="button" className="ec-btn small" onClick={openEditor}>
              {t("Edit Viewpoints")}
            </button>
          ) : null}
        </div>
      </div>

      {editing ? (
        <div className="ec-inline-editor">
          {draftVps.map((vp, idx) => (
            <div key={vp.id} className="ec-edit-row">
              <select
                className="ec-select ec-role-select"
                value={vp.stance}
                aria-label={t("Stance")}
                onChange={(ev) =>
                  setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, stance: ev.target.value as EchoStance } : x)))
                }
              >
                <option value="support">{t("Support")}</option>
                <option value="extend">{t("Further discussion")}</option>
                <option value="critique">{t("Critique")}</option>
                <option value="question">{t("Practical questions")}</option>
              </select>
              <input
                type="text"
                className="ec-input"
                value={vp.title}
                placeholder={t("Viewpoint title")}
                onChange={(ev) => setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, title: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={vp.desc ?? ""}
                placeholder={t("Summary of argument (optional)")}
                onChange={(ev) => setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, desc: ev.target.value } : x)))}
              />
              {draftVps.length > 1 ? (
                <button
                  type="button"
                  className="ec-link-btn danger"
                  onClick={() => setDraftVps((prev) => prev.filter((_, i) => i !== idx))}
                >
                  {t("Delete")}
                </button>
              ) : null}
            </div>
          ))}
          <div className="ec-btn-row">
            <button
              type="button"
              className="ec-btn small"
              onClick={() =>
                setDraftVps((prev) => [...prev, { id: `vp${Date.now().toString(36)}`, stance: "support", title: "", desc: "" }])
              }
            >
              {t("Add Viewpoint")}
            </button>
            <span className="grow" />
            <button type="button" className="ec-btn small" onClick={() => setEditing(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="ec-btn small primary" disabled={saving} onClick={onSave}>
              {saving ? t("Saving…") : t("Save Viewpoints")}
            </button>
          </div>
        </div>
      ) : watch.viewpoints.length === 0 ? (
        <p className="ec-muted-line">{t("Viewpoints are drafted automatically once posts are added or a search finishes.")}</p>
      ) : (
        <>
          <LiveViewpointsBar summary={watch.liveSummary ?? liveSummaryOf(watch.confirmed, watch.viewpoints)} t={t} />
          <div className="ec-vp-grid">
            {watch.viewpoints.map((vp) => {
              const vpPosts = watch.confirmed.filter((m) => m.topic === vp.id);
              const share = watch.confirmed.length > 0 ? Math.round((vpPosts.length / watch.confirmed.length) * 100) : 0;
              const pfs = [...new Set(vpPosts.map((m) => platformName(m.pf, t)))].slice(0, 3).join(" · ");
              const active = selectedVp === vp.id;
              return (
                <button
                  key={vp.id}
                  type="button"
                  className={`ec-vp-card${active ? " on" : ""}`}
                  onClick={() => onSelectVp(active ? "" : vp.id)}
                >
                  <div className="ec-step-top">
                    <StancePill stance={vp.stance} t={t} />
                    <span className="ec-vp-share">{t("{pct}% · {n} posts", { pct: share, n: vpPosts.length })}</span>
                  </div>
                  <strong className="ec-step-title">{viewpointText(vp.title, t)}</strong>
                  {vp.desc ? <span className="ec-muted">{viewpointText(vp.desc, t)}</span> : null}
                  {pfs ? <span className="ec-vp-pfs">{pfs}</span> : null}
                </button>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}

export function CreatorWorksSection({
  works,
  selectedWork,
  onSelectWork,
  t,
}: {
  readonly works: readonly EchoCreatorWorkView[];
  readonly selectedWork: string;
  readonly onSelectWork: (workKey: string) => void;
  readonly t: T;
}): ReactNode {
  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <div>
          <h3>{t("Echoes Sparked by Each Post")}</h3>
          <p className="ec-muted-line">
            {t("Shows how much outside discussion each post by the creator sparked. Select a post to filter the list below.")}
          </p>
        </div>
        {selectedWork ? (
          <button type="button" className="ec-chip on" onClick={() => onSelectWork("")}>
            {t("Clear post filter ×")}
          </button>
        ) : null}
      </div>

      {works.length === 0 ? (
        <p className="ec-muted-line">{t("No original posts from this creator yet. Choose “As creator’s own post” below to paste one.")}</p>
      ) : (
        <div className="ec-vp-grid">
          {works.map((wk) => {
            const active = selectedWork === wk.key;
            return (
              <button
                key={wk.key}
                type="button"
                className={`ec-vp-card${active ? " on" : ""}`}
                onClick={() => onSelectWork(active ? "" : wk.key)}
              >
                <div className="ec-step-top">
                  <PlatformPill pf={wk.pf} />
                  {wk.baselineMultiple !== undefined && wk.baselineMultiple !== null ? (
                    <span className="ec-sent-pill ec-sent-positive">{t("{m}× usual", { m: wk.baselineMultiple })}</span>
                  ) : null}
                  <span className="ec-vp-share">{t("{n} echoes", { n: wk.replyCount })}</span>
                </div>
                <strong className="ec-step-title">{wk.title}</strong>
                <span className="ec-muted">
                  {t("{o} on original · {r} on echoes", {
                    o: fmt.number(wk.ownEng),
                    r: fmt.number(wk.replyEng),
                  })}
                  {wk.deltaEng && wk.deltaEng > 0 ? ` (+${fmt.number(wk.deltaEng)})` : ""}
                </span>
                {wk.sentiment && wk.sentiment.total > 0 ? <SentimentBar sentiment={wk.sentiment} t={t} /> : null}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

export function WatchPostLedgerSection({
  watch,
  canAdd,
  canManage,
  selectedDay,
  onClearDay,
  roleFilter,
  onSelectRole,
  pfFilter,
  onSelectPf,
  stepFilter,
  onClearStep,
  vpFilter,
  onClearVp,
  workFilter,
  onClearWork,
  postQuery,
  onPostQueryChange,
  postSort,
  onPostSortChange,
  onClearAllFilters,
  linkDraft,
  onLinkDraftChange,
  linkRoleDraft,
  onLinkRoleDraftChange,
  addLink,
  judge,
  keep,
  toast,
  t,
}: {
  readonly watch: EchoWatchView;
  readonly canAdd: boolean;
  readonly canManage: boolean;
  readonly selectedDay: number | null;
  readonly onClearDay: () => void;
  readonly roleFilter: EchoLedgerRoleFilter;
  readonly onSelectRole: (role: EchoLedgerRoleFilter) => void;
  readonly pfFilter: string;
  readonly onSelectPf: (pf: string) => void;
  readonly stepFilter: string;
  readonly onClearStep: () => void;
  readonly vpFilter: string;
  readonly onClearVp: () => void;
  readonly workFilter: string;
  readonly onClearWork: () => void;
  readonly postQuery: string;
  readonly onPostQueryChange: (q: string) => void;
  readonly postSort: EchoLedgerSort;
  readonly onPostSortChange: (sort: EchoLedgerSort) => void;
  readonly onClearAllFilters: () => void;
  readonly linkDraft: string;
  readonly onLinkDraftChange: (url: string) => void;
  readonly linkRoleDraft: EchoMentionRole;
  readonly onLinkRoleDraftChange: (role: EchoMentionRole) => void;
  readonly addLink: (target: string, url: string, opts?: EchoAddLinkOptions) => Promise<void>;
  readonly judge: (target: string, keys: readonly string[], v: EchoVerdict, role?: EchoMentionRole, meta?: EchoJudgeMeta) => Promise<void>;
  readonly keep: (target: string, keys: readonly string[], hide: boolean) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const isCreator = watch.kind === "creator";
  const allPlatforms = [...new Set(watch.confirmed.map((m) => m.pf))];
  const qLower = postQuery.trim().toLowerCase();

  const filtered = watch.confirmed.filter((m) => {
    if (!isCreator && selectedDay !== null && m.day !== selectedDay) return false;
    if (!isCreator && stepFilter && m.step !== stepFilter) return false;
    if (!isCreator && vpFilter && m.topic !== vpFilter) return false;
    if (isCreator && workFilter && m.key !== workFilter && m.replyTo !== workFilter) return false;
    if (pfFilter !== "all" && m.pf !== pfFilter) return false;
    if (roleFilter !== "all") {
      if (roleFilter === "own" && m.post?.credited === false) return false;
      if (roleFilter === "ext") {
        if (m.role === "own") return false;
      } else if (m.role !== roleFilter) {
        return false;
      }
    }
    if (qLower) {
      const hay = `${m.title} ${m.quote} ${m.author} ${m.pf}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    if (postSort === "time") return (b.at ?? 0) - (a.at ?? 0) || b.eng - a.eng;
    return b.eng - a.eng || (b.at ?? 0) - (a.at ?? 0);
  });

  const handleExclude = (m: EchoMentionView): void => {
    void judge(watch.id, [m.key], "n", m.role)
      .then(() => toast(t("Excluded from this watch. You can restore it in Review.")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const handleArchive = (m: EchoMentionView): void => {
    void keep(watch.id, [m.key], false)
      .then(() => toast(t("Saved to Archive")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const handleReassign = (m: EchoMentionView, meta: EchoJudgeMeta): void => {
    const merged: EchoJudgeMeta = {
      ...(m.stance ? { stance: m.stance } : {}),
      ...(m.step ? { step: m.step } : {}),
      ...(m.topic ? { topic: m.topic } : {}),
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      ...meta,
    };
    void judge(watch.id, [m.key], "y", m.role, merged)
      .then(() => toast(t("Updated post assignment.")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const roleChips: readonly (readonly [EchoLedgerRoleFilter, string])[] = isCreator
    ? [
        ["all", t("All ({n})", { n: watch.confirmed.length })],
        ["ext", t("Outside echoes ({n})", { n: watch.externalCount })],
        ["own", t("Creator’s posts ({n})", { n: watch.ownCount })],
      ]
    : [
        ["all", t("All ({n})", { n: watch.confirmed.length })],
        ["person", t("Unique participants")],
        ["org", t("Media and organizations")],
        ["own", t("Official")],
      ];

  const hasActiveFilter =
    selectedDay !== null ||
    stepFilter !== "" ||
    vpFilter !== "" ||
    workFilter !== "" ||
    pfFilter !== "all" ||
    roleFilter !== "all" ||
    qLower !== "";

  return (
    <section className="ec-panel" id="post-ledger">
      <div className="ec-panel-head">
        <div>
          <h3>{t("Collected Posts")}</h3>
          <span className="ec-muted">
            {sorted.length === watch.confirmed.length
              ? t("{n} collected posts", { n: watch.confirmed.length })
              : t("Showing {s} of {n} posts", { s: sorted.length, n: watch.confirmed.length })}
          </span>
        </div>

        <div className="ec-ledger-tools">
          <input
            type="search"
            className="ec-input ec-ledger-search"
            value={postQuery}
            onChange={(ev) => onPostQueryChange(ev.target.value)}
            placeholder={t("Search titles, authors or quotes")}
            aria-label={t("Search collected posts")}
          />
          <div className="ec-seg">
            <button type="button" className={`ec-seg-btn${postSort === "eng" ? " on" : ""}`} onClick={() => onPostSortChange("eng")}>
              {t("Top engagement")}
            </button>
            <button type="button" className={`ec-seg-btn${postSort === "time" ? " on" : ""}`} onClick={() => onPostSortChange("time")}>
              {t("Recent")}
            </button>
          </div>
        </div>
      </div>

      {canAdd ? (
        <InlineLinkAdder
          targetId={watch.id}
          creatorMode={isCreator}
          canConfirmImmediately={watch.canManage}
          value={linkDraft}
          onValueChange={onLinkDraftChange}
          roleDraft={linkRoleDraft}
          onRoleDraftChange={onLinkRoleDraftChange}
          addLink={addLink}
          toast={toast}
          t={t}
        />
      ) : null}

      <div className="ec-filter-row">
        {roleChips.map(([rk, lbl]) => (
          <button key={rk} type="button" className={`ec-chip${roleFilter === rk ? " on" : ""}`} onClick={() => onSelectRole(rk)}>
            {lbl}
          </button>
        ))}
        {allPlatforms.map((pf) => (
          <button
            key={pf}
            type="button"
            className={`ec-chip${pfFilter === pf ? " on" : ""}`}
            onClick={() => onSelectPf(pfFilter === pf ? "all" : pf)}
          >
            {platformName(pf, t)}
          </button>
        ))}
        {selectedDay !== null ? (
          <button type="button" className="ec-chip on" onClick={onClearDay}>
            {dayBadgeText(selectedDay, t)} ×
          </button>
        ) : null}
        {!isCreator && stepFilter ? (
          <button type="button" className="ec-chip on" onClick={onClearStep}>
            {t("Selected stage")} ×
          </button>
        ) : null}
        {!isCreator && vpFilter ? (
          <button type="button" className="ec-chip on" onClick={onClearVp}>
            {t("Selected viewpoint")} ×
          </button>
        ) : null}
        {isCreator && workFilter ? (
          <button type="button" className="ec-chip on" onClick={onClearWork}>
            {t("Selected post")} ×
          </button>
        ) : null}
        {hasActiveFilter ? (
          <button type="button" className="ec-link-btn" onClick={onClearAllFilters}>
            {t("Clear Filters")}
          </button>
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <p className="ec-empty">
          {watch.confirmed.length === 0
            ? canAdd
              ? t("No posts collected yet. Paste an article, note, post or podcast link above to add it.")
              : isCreator
                ? t("No posts collected yet. Only this city’s coordinators and the linked creator can paste links here.")
                : t("No posts collected in this watch yet.")
            : t("No posts match the current filters.")}
        </p>
      ) : (
        <div className="ec-evidence-list">
          {sorted.map((m) => {
            const tz = watch.kind === "event" ? watch.tz : undefined;
            const stepObj = watch.kind === "event" && m.step ? watch.steps.find((s) => s.id === m.step) : undefined;
            const vpObj = watch.kind === "event" && m.topic ? watch.viewpoints.find((v) => v.id === m.topic) : undefined;

            return (
              <article key={m.key} className={`ec-ev-card${m.gone ? " gone" : ""}`}>
                <div className="ec-ev-top">
                  <PlatformPill pf={m.pf} />
                  {isCreator && m.role === "own" && m.post?.credited === false ? (
                    <span className="ec-role">{t("Account post")}</span>
                  ) : (
                    <RolePill role={m.role} creatorMode={isCreator} t={t} />
                  )}
                  {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                  <span className="ec-muted">{isCreator ? (m.at ? ymdLabel(m.at) : t("Ongoing")) : dayBadgeText(m.day, t)}</span>
                  {stepObj ? <span className="ec-prec">{stepTitleText(stepObj.title, t)}</span> : null}
                  {vpObj ? <StancePill stance={vpObj.stance} t={t} /> : m.stance ? <StancePill stance={m.stance} t={t} /> : null}
                  {m.role !== "own" ? <SentimentBadge sentiment={sentimentOfMention(m)} t={t} /> : null}
                  {m.via === "post" ? <span className="ec-prec">{t("Confirmed by Post")}</span> : null}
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

                <div className="ec-ev-foot">
                  <a className="ec-link-subtle" href={m.url} target="_blank" rel="noreferrer">
                    {m.gone && m.lastSnapAt
                      ? t("Original no longer available (snapshot kept {d})", { d: ymdLabel(m.lastSnapAt, tz) })
                      : t("View Original ↗")}
                  </a>

                  {canManage && watch.kind === "event" && (watch.steps.length > 0 || watch.viewpoints.length > 0) ? (
                    <div className="ec-ev-assign">
                      {watch.steps.length > 0 ? (
                        <select
                          className="ec-select ec-mini-select"
                          value={m.step ?? ""}
                          aria-label={t("Process stage")}
                          onChange={(ev) => handleReassign(m, { step: ev.target.value })}
                        >
                          {watch.steps.map((s) => (
                            <option key={s.id} value={s.id}>
                              {stepDateText(s.date, t)} · {stepTitleText(s.title, t).slice(0, 14)}
                            </option>
                          ))}
                        </select>
                      ) : null}
                      {watch.viewpoints.length > 0 ? (
                        <select
                          className="ec-select ec-mini-select"
                          value={m.topic ?? ""}
                          aria-label={t("Viewpoint")}
                          onChange={(ev) => {
                            const nextVp = watch.viewpoints.find((v) => v.id === ev.target.value);
                            handleReassign(m, {
                              topic: ev.target.value,
                              ...(nextVp ? { stance: nextVp.stance } : {}),
                            });
                          }}
                        >
                          {watch.viewpoints.map((v) => (
                            <option key={v.id} value={v.id}>
                              {viewpointText(v.title, t).slice(0, 16)}
                            </option>
                          ))}
                        </select>
                      ) : null}
                    </div>
                  ) : null}

                  {canManage && watch.kind === "creator" && m.role !== "own" && watch.works.length > 0 ? (
                    <select
                      className="ec-select ec-mini-select"
                      value={m.replyTo ?? ""}
                      aria-label={t("Linked original post")}
                      onChange={(ev) => handleReassign(m, { replyTo: ev.target.value })}
                    >
                      {watch.works.map((wk) => (
                        <option key={wk.key} value={wk.key}>
                          {wk.title.slice(0, 18)}
                        </option>
                      ))}
                    </select>
                  ) : null}

                  <span className="grow" />

                  {canManage ? (
                    <div className="ec-ev-ops">
                      {!m.archived ? (
                        <button type="button" className="ec-link-btn" onClick={() => handleArchive(m)}>
                          {t("Save to Archive")}
                        </button>
                      ) : (
                        <span className="ec-muted">{t("Archived")}</span>
                      )}
                      <button type="button" className="ec-link-btn danger" onClick={() => handleExclude(m)}>
                        {t("Exclude")}
                      </button>
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}

function BandRow({
  label,
  value,
  stat,
  t,
}: {
  readonly label: string;
  readonly value: number;
  readonly stat: EchoIntervalStat | undefined;
  readonly t: T;
}): ReactNode {
  if (!stat) return null;
  const maxVal = Math.max(1, stat.q75 * 1.4, value * 1.15);
  const p25 = Math.round((stat.q25 / maxVal) * 100);
  const p50 = Math.round((stat.median / maxVal) * 100);
  const p75 = Math.round((stat.q75 / maxVal) * 100);
  const cur = Math.min(100, Math.round((value / maxVal) * 100));

  return (
    <div className="ec-band-row">
      <div className="ec-band-meta">
        <strong>{label}</strong>
        <span>
          {t("This event {v} · similar events’ median {m} (middle half {q1}–{q3})", {
            v: fmt.number(value),
            m: fmt.number(stat.median),
            q1: fmt.number(stat.q25),
            q3: fmt.number(stat.q75),
          })}
        </span>
      </div>
      <div className="ec-band-track">
        <div className="ec-band-iqr" style={{ left: `${p25}%`, width: `${Math.max(2, p75 - p25)}%` }} />
        <div className="ec-band-med" style={{ left: `${p50}%` }} title={t("Median")} />
        <div className="ec-band-cur" style={{ left: `${cur}%` }} title={t("This event’s position")} />
      </div>
    </div>
  );
}

export function BenchmarkAndNoteSection({
  targetId,
  targetTitle,
  note,
  canManage,
  canPublish,
  band,
  turnout,
  city,
  outward,
  noteDraft,
  credits,
  people,
  mentions,
  onCreditsChange,
  onNoteDraftChange,
  saveNote,
  publishNote,
  toast,
  t,
}: {
  readonly targetId: string;
  readonly targetTitle: string;
  readonly note: string;
  readonly canManage: boolean;
  readonly canPublish: boolean;
  readonly band?: EchoCategoryBand;
  readonly turnout?: EchoTurnout;
  readonly city?: EchoCityRipples;
  readonly outward: EchoOutwardSummary;
  readonly noteDraft: string | undefined;
  readonly credits: EchoRecapCredits;
  readonly people: CreatorEditorProps["people"];
  readonly mentions: readonly EchoMentionView[];
  readonly onCreditsChange: (value: EchoRecapCredits) => void;
  readonly onNoteDraftChange: (text: string) => void;
  readonly saveNote: (target: string, text: string, credits: EchoRecapCredits) => Promise<void>;
  readonly publishNote: (target: string, title: string, text: string, credits: EchoRecapCredits) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const draft = noteDraft ?? note;
  const sources = new Map<string, string>();
  for (const mention of mentions) {
    if (mention.post) sources.set(mention.post.ref, mention.title || mention.quote || mention.url);
  }
  const selected = new Set(credits.from);
  for (const from of selected) if (!sources.has(from)) sources.set(from, from);
  const [saving, setSaving] = useState(false);

  const onSaveLocal = (): void => {
    setSaving(true);
    void saveNote(targetId, draft, credits)
      .then(() => toast(t("Recap note saved on this device")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  const onPublishArchive = (): void => {
    if (!draft.trim()) return;
    setSaving(true);
    void publishNote(targetId, `${targetTitle} · ${t("Recap note")}`, draft, credits)
      .then(() => toast(t("Published to the event archive")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  if (!band && !canManage) return null;

  return (
    <div className={band && canManage ? "ec-two-col" : "ec-single-col"}>
      {band && turnout && city ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>
              {band.label ? t("Day 7 range for similar “{cat}” events", { cat: band.label }) : t("Day 7 range for this city’s past events")}
            </h3>
            <span className="ec-muted">{t("{n} similar events (no rankings)", { n: band.peersCount })}</span>
          </div>

          {!band.ready ? (
            <p className="ec-muted-line">{t("Fewer than 3 similar events have reached day 7, so the range isn’t shown.")}</p>
          ) : (
            <div className="ec-bands">
              <BandRow label={t("On-site check-ins")} value={turnout.came} stat={band.came} t={t} />
              <BandRow label={t("Kept in the city")} value={city.total} stat={band.city} t={t} />
              <BandRow label={t("Mentions outside the city · day 7")} value={outward.mentions7d} stat={band.mentions7d} t={t} />
            </div>
          )}
        </section>
      ) : null}

      {canManage ? (
        <section className="ec-panel no-print-controls">
          <div className="ec-panel-head">
            <h3>{t("Recap note")}</h3>
            <span className="ec-muted">{t("Saved only on this device. You can publish it to Archive.")}</span>
          </div>
          <CreatorEditor
            value={credits}
            people={people}
            disabled={saving}
            onChange={(value) => onCreditsChange({ ...value, ...(credits.from ? { from: credits.from } : {}) })}
          />
          <textarea
            className="ec-textarea"
            rows={4}
            value={draft}
            onChange={(ev) => onNoteDraftChange(ev.target.value)}
            placeholder={t("Note key takeaways, follow-ups or archive context")}
          />
          {sources.size > 0 ? (
            <details>
              <summary>
                {t("Source posts")} · {selected.size}
              </summary>
              {[...sources].map(([from, label]) => (
                <label key={from} className="ec-btn-row">
                  <input
                    type="checkbox"
                    checked={selected.has(from)}
                    disabled={saving || (!selected.has(from) && selected.size >= 60)}
                    onChange={(ev) => {
                      const next = new Set(selected);
                      if (ev.target.checked) next.add(from);
                      else next.delete(from);
                      onCreditsChange({ ...credits, from: [...next] });
                    }}
                  />
                  {label.slice(0, 120)}
                </label>
              ))}
            </details>
          ) : null}
          <div className="ec-btn-row">
            <button type="button" className="ec-btn" disabled={saving} onClick={onSaveLocal}>
              {t("Save Draft on This Device")}
            </button>
            {canPublish ? (
              <button type="button" className="ec-btn primary" disabled={saving || draft.trim() === ""} onClick={onPublishArchive}>
                {t("Publish to Event Archive")}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
