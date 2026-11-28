// Expandable KPI definition cards, filterable outward Evidence Card Stream,
// non-ranking `T+7d` category interval benchmark, and private/public recap note editor.

import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useState } from "react";
import type { EchoEventReport, EchoIntervalStat, EchoMentionRole, EchoMentionView, EchoVerdict } from "../model.ts";
import type { T } from "./face.ts";
import { ymdLabel } from "./lib/ev.ts";
import { dayBadgeText, InlineLinkAdder, MetricChips, PlatformPill, pctText, QuoteHighlight, RolePill } from "./parts.tsx";

export function ExpandableKpiGrid({ report, t }: { readonly report: EchoEventReport; readonly t: T }): ReactNode {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const { turnout, city, outward } = report;

  const cards = [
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
      def: t("口径：城内公开签名记录反链汇总（现场未隐藏提问、居民录音、活动档案及讨论、引用本活动链接的居民花园页面与发布台动态）。"),
    },
    {
      id: "mentions",
      label: t("城外独立提及"),
      val: fmt.number(outward.mentions),
      sub: t("{a} 位独立作者 · 官方另发 {o} 条", { a: outward.authors, o: outward.ownMentions }),
      def: t(
        "口径：经发起人或协调者确认（含检索直通核验与发布台回执）且排除发起人/讲者官方账号自发帖后的外部提及数；T+7d 冻结值为 {n} 条。",
        {
          n: outward.mentions7d,
        },
      ),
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

export function EvidenceStreamSection({
  report,
  canAdd,
  canManage,
  selectedDay,
  onClearDay,
  roleFilter,
  onSelectRole,
  linkDraft,
  onLinkDraftChange,
  addLink,
  judge,
  keep,
  toast,
  t,
}: {
  readonly report: EchoEventReport;
  readonly canAdd: boolean;
  /** Whether the viewer may archive and exclude mentions here: the report's canManage, and the city still open. */
  readonly canManage: boolean;
  readonly selectedDay: number | null;
  readonly onClearDay: () => void;
  readonly roleFilter: "all" | EchoMentionRole;
  readonly onSelectRole: (role: "all" | EchoMentionRole) => void;
  readonly linkDraft: string;
  readonly onLinkDraftChange: (url: string) => void;
  readonly addLink: (event: string, url: string) => Promise<void>;
  readonly judge: (event: string, keys: readonly string[], v: EchoVerdict, role?: EchoMentionRole) => Promise<void>;
  readonly keep: (event: string, keys: readonly string[], hide: boolean) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const filtered = report.confirmed.filter((m) => {
    if (selectedDay !== null && m.day !== selectedDay) return false;
    if (roleFilter !== "all" && m.role !== roleFilter) return false;
    return true;
  });

  const handleExclude = (m: EchoMentionView): void => {
    void judge(report.event.id, [m.key], "n")
      .then(() => toast(t("已从本场回声排除")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  const handleArchive = (m: EchoMentionView): void => {
    void keep(report.event.id, [m.key], false)
      .then(() => toast(t("已收入活动档案馆")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  return (
    <section className="ec-panel">
      <div className="ec-panel-head">
        <h3>{t("城外提及证据流")}</h3>
        <div className="ec-filter-row">
          {(
            [
              ["all", t("全部 ({n})", { n: report.confirmed.length })],
              ["person", t("独立参与者")],
              ["org", t("媒体与机构")],
              ["own", t("官方发布")],
            ] as const
          ).map(([rk, lbl]) => (
            <button key={rk} type="button" className={`ec-chip${roleFilter === rk ? " on" : ""}`} onClick={() => onSelectRole(rk)}>
              {lbl}
            </button>
          ))}
          {selectedDay !== null ? (
            <button type="button" className="ec-chip on" onClick={onClearDay}>
              {dayBadgeText(selectedDay, t)} ×
            </button>
          ) : null}
        </div>
      </div>

      {canAdd ? (
        <InlineLinkAdder
          eventId={report.event.id}
          canConfirmImmediately={report.canManage}
          value={linkDraft}
          onValueChange={onLinkDraftChange}
          addLink={addLink}
          toast={toast}
          t={t}
        />
      ) : null}

      {filtered.length === 0 ? (
        <p className="ec-empty">
          {report.confirmed.length === 0
            ? t("暂未收录城外提及；你可以直接粘贴相关文章、帖子或视频链接。")
            : t("当前筛选条件下没有匹配的提及。")}
        </p>
      ) : (
        <div className="ec-evidence-list">
          {filtered.map((m) => (
            <article key={m.key} className={`ec-ev-card${m.gone ? " gone" : ""}`}>
              <div className="ec-ev-top">
                <PlatformPill pf={m.pf} />
                <RolePill role={m.role} t={t} />
                {m.author ? <span className="ec-ev-author">@{m.author}</span> : null}
                <span className="ec-muted">{dayBadgeText(m.day, t)}</span>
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
                  {m.gone && m.lastSnapAt
                    ? t("原文已不可见（快照留存于 {d}）", { d: ymdLabel(m.lastSnapAt, report.event.tz) })
                    : t("查看原文 ↗")}
                </a>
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
          ))}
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
  report,
  canPublish,
  noteDraft,
  onNoteDraftChange,
  saveNote,
  publishNote,
  toast,
  t,
}: {
  readonly report: EchoEventReport;
  /** False in a closed city: the note is still kept on this device, and not put into the city's archive. */
  readonly canPublish: boolean;
  readonly noteDraft: string | undefined;
  readonly onNoteDraftChange: (text: string) => void;
  readonly saveNote: (event: string, text: string) => Promise<void>;
  readonly publishNote: (event: string, title: string, text: string) => Promise<void>;
  readonly toast: (msg: string, err?: boolean) => void;
  readonly t: T;
}): ReactNode {
  const draft = noteDraft ?? report.note;
  const setDraft = onNoteDraftChange;
  const [saving, setSaving] = useState(false);
  const { band, turnout, city, outward, canManage } = report;

  const onSaveLocal = (): void => {
    setSaving(true);
    void saveNote(report.event.id, draft)
      .then(() => toast(t("复盘手记已保存在本机")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  const onPublishArchive = (): void => {
    if (!draft.trim()) return;
    setSaving(true);
    void publishNote(report.event.id, `${report.event.title} · ${t("复盘手记")}`, draft)
      .then(() => toast(t("已公开收入本场活动档案")))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setSaving(false));
  };

  return (
    <div className="ec-two-col">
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

      {canManage ? (
        <section className="ec-panel no-print-controls">
          <div className="ec-panel-head">
            <h3>{t("发起人复盘手记")}</h3>
            <span className="ec-muted">{t("默认仅存本机，可一键公开归档")}</span>
          </div>
          <textarea
            className="ec-textarea"
            rows={5}
            value={draft}
            onChange={(ev) => setDraft(ev.target.value)}
            placeholder={t("记录本场做得好的细节、参与者反馈或下次改进想法…")}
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
