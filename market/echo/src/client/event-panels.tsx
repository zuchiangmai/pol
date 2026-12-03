import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useState } from "react";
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
  EchoStance,
  EchoTurnout,
  EchoVerdict,
  EchoViewpoint,
  EchoWatchView,
} from "../model.ts";
import type { T } from "./face.ts";
import { platformName, stepDateText, stepDescText, stepTitleText, viewpointText, ymdLabel } from "./lib/ev.ts";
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
            label: t("到场签到"),
            val: fmt.number(turnout.came),
            sub:
              turnout.rate !== null
                ? t("签到率 {rate} · 空降 {w}", { rate: pctText(turnout.rate), w: turnout.walk })
                : t("预报名 {n}", { n: turnout.registered }),
            def: t("口径：本场发起人通过扫码或手动签发 ev/seen 的去重人数；签到率分母为开场前已报名人数，不含现场空降。"),
          },
          {
            id: "city",
            label: t("城内沉淀"),
            val: fmt.number(city.total),
            sub: t("提问 {q} · 录音 {r} · 档案 {a} · 长文 {g}", {
              q: city.live.questions,
              r: city.tape.takes,
              a: city.archive.materials,
              g: city.garden.essays.length,
            }),
            def: t(
              "口径：城内公开签名记录反链汇总（现场未隐藏提问、居民录音、活动档案及讨论、引用本活动链接的居民花园页面与发布台动态）。",
            ),
          },
          {
            id: "mentions",
            label: t("已收录帖子"),
            val: fmt.number(confirmed.length),
            sub: t("{a} 位独立作者 · 官方 {o} 条", { a: outward.authors, o: outward.ownMentions }),
            def: t("口径：当前事件单子内全部已核验与确认收录的帖子总数（城外独立提及 {m} 条，T+7d 冻结值 {n} 条）。", {
              m: outward.mentions,
              n: outward.mentions7d,
            }),
          },
          {
            id: "eng",
            label: t("公开互动量"),
            val: fmt.number(outward.eng),
            sub:
              outward.views > 0
                ? t("已知阅读/播放 {f}{v}", { f: outward.viewsFloor ? "≥" : "", v: fmt.number(outward.views) })
                : t("覆盖 {p} 个外部渠道", { p: outward.platforms.length }),
            def: t("口径：各平台公开返回的赞、转、评、藏、投币等实测整数之和（不做跨平台加权或曝光估算；10万+ 等平台下界以 ≥ 标注）。"),
          },
        ]
      : [
          {
            id: "posts",
            label: t("已收录帖子"),
            val: fmt.number(confirmed.length),
            sub: t("覆盖 {p} 个平台", { p: platformStats.length }),
            def: t("口径：当前事件单子内全部已核验与贴入确认的帖子总数。"),
          },
          {
            id: "views",
            label: t("已知阅读与收听"),
            val: outward.views > 0 ? `${outward.viewsFloor ? "≥" : ""}${fmt.number(outward.views)}` : "—",
            sub: t("{a} 位作者参与讨论", { a: outward.authors }),
            def: t("口径：平台公开返回阅读或播放量的实测累加下界。"),
          },
          {
            id: "eng",
            label: t("公开互动量"),
            val: fmt.number(outward.eng),
            sub: t("赞 · 藏 · 评 · 转发之和"),
            def: t("口径：各平台公开互动整数直接相加，不做加权估算。"),
          },
          {
            id: "vps",
            label: t("不同观点分歧"),
            val: fmt.number(viewpoints.length),
            sub: t("已排除无关噪音 {n} 条", { n: watch.excludedCount }),
            def: t("口径：由主机扫描自动归纳并经协调者或发起人微调的立场派别数。"),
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
    return <p className="ec-muted-line">{t("暂无平台声量数据；贴入链接或运行扫描后自动汇总。")}</p>;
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
                {creatorMode ? t("外部回声 {n} 篇", { n: r.count }) : t("{n} 篇", { n: r.count })}
              </span>
              <span className="ec-muted">
                {t("互动 {e}", { e: fmt.number(r.eng) })}
                {r.views > 0 ? ` · ${t("阅读")} ${r.viewsFloor ? "≥" : ""}${fmt.number(r.views)}` : ""}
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
        : [{ id: "s1", date: t("阶段 1"), title: watch.title.slice(0, 36), desc: "" }],
    );
    setEditing(true);
  };

  const onSave = (): void => {
    setSaving(true);
    void saveEventStructure(watch.id, { steps: draftSteps })
      .then(() => {
        setEditing(false);
        toast(t("已保存事件过程阶段"));
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <div>
          <h3>{t("这个事的过程")}</h3>
          <p className="ec-muted-line">{t("按时间推进还原事件从起头、发酵到破圈的阶段脉络；点击任一阶段筛选下方帖子单子。")}</p>
        </div>
        <div className="ec-filter-row">
          {selectedStep ? (
            <button type="button" className="ec-chip on" onClick={() => onSelectStep("")}>
              {t("取消阶段筛选 ×")}
            </button>
          ) : null}
          {canEdit && !editing ? (
            <button type="button" className="ec-btn small" onClick={openEditor}>
              {t("微调过程")}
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
                placeholder={t("日期，如 11.24")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, date: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={st.title}
                placeholder={t("阶段标题")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, title: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={st.desc ?? ""}
                placeholder={t("阶段补充说明（选填）")}
                onChange={(ev) => setDraftSteps((prev) => prev.map((x, i) => (i === idx ? { ...x, desc: ev.target.value } : x)))}
              />
              {draftSteps.length > 1 ? (
                <button
                  type="button"
                  className="ec-link-btn danger"
                  onClick={() => setDraftSteps((prev) => prev.filter((_, i) => i !== idx))}
                >
                  {t("删除")}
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
              {t("+ 添加阶段")}
            </button>
            <span className="grow" />
            <button type="button" className="ec-btn small" onClick={() => setEditing(false)}>
              {t("取消")}
            </button>
            <button type="button" className="ec-btn small primary" disabled={saving} onClick={onSave}>
              {saving ? t("保存中…") : t("保存过程")}
            </button>
          </div>
        </div>
      ) : watch.steps.length === 0 ? (
        <p className="ec-muted-line">{t("收录帖子或运行扫描后，主机将自动归纳事件演进过程。")}</p>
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
                  <span className="ec-prec">{t("{n} 篇", { n: count })}</span>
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
        toast(t("已保存不同观点分类"));
      })
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <div>
          <h3>{t("不同的观点")}</h3>
          <p className="ec-muted-line">{t("拆解讨论中的共鸣支持、延伸阐释与尖锐质疑；点击任一观点筛出对应原帖。")}</p>
        </div>
        <div className="ec-filter-row">
          {selectedVp ? (
            <button type="button" className="ec-chip on" onClick={() => onSelectVp("")}>
              {t("取消观点筛选 ×")}
            </button>
          ) : null}
          {canEdit && !editing ? (
            <button type="button" className="ec-btn small" onClick={openEditor}>
              {t("微调观点")}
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
                aria-label={t("观点立场")}
                onChange={(ev) =>
                  setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, stance: ev.target.value as EchoStance } : x)))
                }
              >
                <option value="support">{t("共鸣支持")}</option>
                <option value="extend">{t("延伸讨论")}</option>
                <option value="critique">{t("质疑批评")}</option>
                <option value="question">{t("实操求证")}</option>
              </select>
              <input
                type="text"
                className="ec-input"
                value={vp.title}
                placeholder={t("观点标题")}
                onChange={(ev) => setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, title: ev.target.value } : x)))}
              />
              <input
                type="text"
                className="ec-input"
                value={vp.desc ?? ""}
                placeholder={t("核心论据说明（选填）")}
                onChange={(ev) => setDraftVps((prev) => prev.map((x, i) => (i === idx ? { ...x, desc: ev.target.value } : x)))}
              />
              {draftVps.length > 1 ? (
                <button
                  type="button"
                  className="ec-link-btn danger"
                  onClick={() => setDraftVps((prev) => prev.filter((_, i) => i !== idx))}
                >
                  {t("删除")}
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
              {t("+ 添加观点")}
            </button>
            <span className="grow" />
            <button type="button" className="ec-btn small" onClick={() => setEditing(false)}>
              {t("取消")}
            </button>
            <button type="button" className="ec-btn small primary" disabled={saving} onClick={onSave}>
              {saving ? t("保存中…") : t("保存观点")}
            </button>
          </div>
        </div>
      ) : watch.viewpoints.length === 0 ? (
        <p className="ec-muted-line">{t("收录帖子或运行扫描后，主机将自动归纳各方不同观点。")}</p>
      ) : (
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
                  <span className="ec-vp-share">{t("{pct}% · {n} 篇", { pct: share, n: vpPosts.length })}</span>
                </div>
                <strong className="ec-step-title">{viewpointText(vp.title, t)}</strong>
                {vp.desc ? <span className="ec-muted">{viewpointText(vp.desc, t)}</span> : null}
                {pfs ? <span className="ec-vp-pfs">{pfs}</span> : null}
              </button>
            );
          })}
        </div>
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
          <h3>{t("各篇原发作品激起的回响")}</h3>
          <p className="ec-muted-line">{t("归因创作者每一次公开发声引出了多少外部讨论与评测；点击任一作品筛选下方单子。")}</p>
        </div>
        {selectedWork ? (
          <button type="button" className="ec-chip on" onClick={() => onSelectWork("")}>
            {t("取消作品筛选 ×")}
          </button>
        ) : null}
      </div>

      {works.length === 0 ? (
        <p className="ec-muted-line">{t("暂未收录创作者原发动态；可在下方单子选择「作为创作者原发」贴入链接。")}</p>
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
                  <span className="ec-vp-share">{t("激起 {n} 篇回声", { n: wk.replyCount })}</span>
                </div>
                <strong className="ec-step-title">{wk.title}</strong>
                <span className="ec-muted">
                  {t("原发互动 {o} · 外部回声互动 {r}", {
                    o: fmt.number(wk.ownEng),
                    r: fmt.number(wk.replyEng),
                  })}
                </span>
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
      .then(() => toast(t("已从当前单子排除（可在审核队列还原）")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const handleArchive = (m: EchoMentionView): void => {
    void keep(watch.id, [m.key], false)
      .then(() => toast(t("已收入活动档案馆")))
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
      .then(() => toast(t("已更新帖子归属")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const roleChips: readonly (readonly [EchoLedgerRoleFilter, string])[] = isCreator
    ? [
        ["all", t("全部 ({n})", { n: watch.confirmed.length })],
        ["ext", t("外部回声 ({n})", { n: watch.externalCount })],
        ["own", t("创作者原发 ({n})", { n: watch.ownCount })],
      ]
    : [
        ["all", t("全部 ({n})", { n: watch.confirmed.length })],
        ["person", t("独立参与者")],
        ["org", t("媒体与机构")],
        ["own", t("官方发布")],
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
          <h3>{t("收录帖子单子")}</h3>
          <span className="ec-muted">
            {sorted.length === watch.confirmed.length
              ? t("共收录 {n} 篇帖子", { n: watch.confirmed.length })
              : t("当前筛选 {s} / {n} 篇", { s: sorted.length, n: watch.confirmed.length })}
          </span>
        </div>

        <div className="ec-ledger-tools">
          <input
            type="search"
            className="ec-input ec-ledger-search"
            value={postQuery}
            onChange={(ev) => onPostQueryChange(ev.target.value)}
            placeholder={t("搜标题、作者或引文…")}
            aria-label={t("检索单子内帖子")}
          />
          <div className="ec-seg">
            <button type="button" className={`ec-seg-btn${postSort === "eng" ? " on" : ""}`} onClick={() => onPostSortChange("eng")}>
              {t("按讨论度")}
            </button>
            <button type="button" className={`ec-seg-btn${postSort === "time" ? " on" : ""}`} onClick={() => onPostSortChange("time")}>
              {t("按时间")}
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
            {t("已选过程阶段")} ×
          </button>
        ) : null}
        {!isCreator && vpFilter ? (
          <button type="button" className="ec-chip on" onClick={onClearVp}>
            {t("已选观点")} ×
          </button>
        ) : null}
        {isCreator && workFilter ? (
          <button type="button" className="ec-chip on" onClick={onClearWork}>
            {t("已选原发作品")} ×
          </button>
        ) : null}
        {hasActiveFilter ? (
          <button type="button" className="ec-link-btn" onClick={onClearAllFilters}>
            {t("清除全部筛选")}
          </button>
        ) : null}
      </div>

      {sorted.length === 0 ? (
        <p className="ec-empty">
          {watch.confirmed.length === 0
            ? canAdd
              ? t("当前单子暂未收录帖子；可直接在上方输入框贴入相关文章、笔记、推文或播客链接。")
              : isCreator
                ? t("当前创作者单子暂未收录帖子（仅协调者与绑定该身份的创作者本人可贴入链接）。")
                : t("当前单子暂未收录帖子。")
            : t("当前筛选条件下没有匹配的帖子。")}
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
                  <RolePill role={m.role} creatorMode={isCreator} t={t} />
                  {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                  <span className="ec-muted">{isCreator ? (m.at ? ymdLabel(m.at) : t("长期收录")) : dayBadgeText(m.day, t)}</span>
                  {stepObj ? <span className="ec-prec">{stepTitleText(stepObj.title, t)}</span> : null}
                  {vpObj ? <StancePill stance={vpObj.stance} t={t} /> : m.stance ? <StancePill stance={m.stance} t={t} /> : null}
                  {m.via === "post" ? <span className="ec-prec">{t("发布台回执")}</span> : null}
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
                    {m.gone && m.lastSnapAt ? t("原文已不可见（快照留存于 {d}）", { d: ymdLabel(m.lastSnapAt, tz) }) : t("查看原文 ↗")}
                  </a>

                  {canManage && watch.kind === "event" && (watch.steps.length > 0 || watch.viewpoints.length > 0) ? (
                    <div className="ec-ev-assign">
                      {watch.steps.length > 0 ? (
                        <select
                          className="ec-select ec-mini-select"
                          value={m.step ?? ""}
                          aria-label={t("归属过程阶段")}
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
                          aria-label={t("归属观点")}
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
                      aria-label={t("关联原发作品")}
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
                          {t("收入档案")}
                        </button>
                      ) : (
                        <span className="ec-muted">{t("已入档案")}</span>
                      )}
                      <button type="button" className="ec-link-btn danger" onClick={() => handleExclude(m)}>
                        {t("排除")}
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
          {t("本场 {v} · 同类中位 {m}（四分位区间 {q1}–{q3}）", {
            v: fmt.number(value),
            m: fmt.number(stat.median),
            q1: fmt.number(stat.q25),
            q3: fmt.number(stat.q75),
          })}
        </span>
      </div>
      <div className="ec-band-track">
        <div className="ec-band-iqr" style={{ left: `${p25}%`, width: `${Math.max(2, p75 - p25)}%` }} />
        <div className="ec-band-med" style={{ left: `${p50}%` }} title={t("中位数")} />
        <div className="ec-band-cur" style={{ left: `${cur}%` }} title={t("本场位置")} />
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
  readonly onNoteDraftChange: (text: string) => void;
  readonly saveNote: (target: string, text: string) => Promise<void>;
  readonly publishNote: (target: string, title: string, text: string) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const draft = noteDraft ?? note;
  const [saving, setSaving] = useState(false);

  const onSaveLocal = (): void => {
    setSaving(true);
    void saveNote(targetId, draft)
      .then(() => toast(t("复盘手记已保存在本机")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  const onPublishArchive = (): void => {
    if (!draft.trim()) return;
    setSaving(true);
    void publishNote(targetId, `${targetTitle} · ${t("复盘手记")}`, draft)
      .then(() => toast(t("已公开收入本场活动档案")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  if (!band && !canManage) return null;

  return (
    <div className={band && canManage ? "ec-two-col" : "ec-single-col"}>
      {band && turnout && city ? (
        <section className="ec-panel">
          <div className="ec-panel-head">
            <h3>{band.label ? t("同类「{cat}」T+7d 区间参考", { cat: band.label }) : t("本城过往活动 T+7d 区间参考")}</h3>
            <span className="ec-muted">{t("样本 {n} 场（不设排名）", { n: band.peersCount })}</span>
          </div>

          {!band.ready ? (
            <p className="ec-muted-line">{t("已满 7 天的参照活动不足 3 场，暂不绘制分位区间。")}</p>
          ) : (
            <div className="ec-bands">
              <BandRow label={t("到场签到")} value={turnout.came} stat={band.came} t={t} />
              <BandRow label={t("城内沉淀")} value={city.total} stat={band.city} t={t} />
              <BandRow label={t("T+7d 城外提及")} value={outward.mentions7d} stat={band.mentions7d} t={t} />
            </div>
          )}
        </section>
      ) : null}

      {canManage ? (
        <section className="ec-panel no-print-controls">
          <div className="ec-panel-head">
            <h3>{t("复盘手记")}</h3>
            <span className="ec-muted">{t("默认仅存本机，可一键公开归档")}</span>
          </div>
          <textarea
            className="ec-textarea"
            rows={4}
            value={draft}
            onChange={(ev) => onNoteDraftChange(ev.target.value)}
            placeholder={t("记录关键观察、后续跟进或归档说明…")}
          />
          <div className="ec-btn-row">
            <button type="button" className="ec-btn" disabled={saving} onClick={onSaveLocal}>
              {t("保存本机草稿")}
            </button>
            {canPublish ? (
              <button type="button" className="ec-btn primary" disabled={saving || draft.trim() === ""} onClick={onPublishArchive}>
                {t("公开收入活动档案")}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}
