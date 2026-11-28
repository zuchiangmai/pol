// Single-event inverted-pyramid report (`/echo/e/<ref>` and its `/seed`, `/listen`, `/check`, `/share` sheets).
// Readable by everyone; event hosts and city coordinators additionally see seed, triage, revisit, and share controls.
// In a closed city (zumind 0184) each of those that writes to the city is not there, nor is adding a link, and one
// line says why; the share card, print and the private note kept on this device stay.

import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useState } from "react";
import { BenchmarkAndNoteSection, EvidenceStreamSection, ExpandableKpiGrid } from "./event-panels.tsx";
import { TurnoutAndCitySection, UnifiedTimelineSection } from "./event-timeline.tsx";
import type { EchoProps } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { CheckSheet, SeedAndListenSheet } from "./sheets.tsx";
import { ShareSheet } from "./sheets-admin.tsx";

export function EventReportView(props: EchoProps & { readonly id: string; readonly panel: string }): ReactNode {
  const { useEcho, useCity, useStore, actions, revisit, stop, print, toast, t, id, panel } = props;
  const decodedId = decodeURIComponent(id);
  const report = useEcho((s) => s.reports.get(decodedId) ?? s.reports.get(id));
  const steward = useEcho((s) => s.steward);
  const viewerRole = useEcho((s) => s.viewerRole);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const job = useEcho((s) => s.jobs.get(decodedId) ?? s.jobs.get(id));
  const closed = useCity((c) => c.closed !== undefined);
  const roleFilter = useStore((s) => s.roleFilter);
  const eventKey = report?.event.id ?? decodedId;
  const linkDraft = useStore((s) => s.linkDrafts[eventKey] ?? "");
  const noteDraft = useStore((s) => s.noteDrafts[eventKey]);

  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  if (!report) {
    return (
      <div className="ec-empty-box">
        <p>{t("未找到该活动的回声记录。")}</p>
        <a className="ec-btn" href="/echo">
          {t("返回回声首页")}
        </a>
      </div>
    );
  }

  const { event, seed, outward } = report;
  // Seeds, verdicts, snapshots, archive items and links are records signed to the city: none in a closed one.
  const canManage = report.canManage && !closed;
  const canAdd = viewerRole !== "visitor" && !closed;
  const encodedId = encodeURIComponent(event.id);
  const isJobRunning = job?.state === "running" || job?.state === "judging";

  const onRevisit = (): void => {
    setRefreshing(true);
    void revisit(event.id)
      .then((n) => toast(t("已刷新 {n} 条提及的最新互动快照", { n })))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setRefreshing(false));
  };

  const onStop = (): void => {
    void stop(event.id).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  return (
    <div className="ec-report">
      <nav className="ec-crumb no-print">
        <a href="/echo">{t("← 回声总览")}</a>
        <span>·</span>
        <a href={`/events/${encodedId}`}>{t("打开活动页 ↗")}</a>
      </nav>

      <header className="ec-report-head">
        <div className="ec-report-title-block">
          <div className="ec-report-kicker">
            <span>{mdLabel(wall(event.start, event.tz))}</span>
            {event.place ? <span>· {event.place}</span> : null}
            {seed.cat ? <span className="ec-cat-pill">{seed.cat}</span> : null}
            {event.selfHosted ? <span className="ec-self-pill">{t("居民自发主办")}</span> : null}
            {report.ageDays >= 0 && report.ageDays < 30 ? (
              <span className="ec-muted">{t("截至第 +{n} 天", { n: report.ageDays })}</span>
            ) : null}
          </div>
          <h1 className="ec-report-title">{event.title || t("未命名")}</h1>
          <p className="ec-headline">{report.headline}</p>
        </div>

        <div className="ec-report-actions no-print">
          {closed && (report.canManage || viewerRole !== "visitor") ? (
            <span className="ec-muted">{t("这座城已关闭，不能再更改这场活动的回声。")}</span>
          ) : null}
          {canManage && outward.unsure > 0 ? (
            <a className="ec-btn warn" href={`/echo/e/${encodedId}/check`}>
              {t("待确认 {n}", { n: outward.unsure })}
            </a>
          ) : null}
          {canManage ? (
            <a className="ec-btn" href={`/echo/e/${encodedId}/seed`}>
              {steward ? t("种子与检索") : t("传播种子")}
            </a>
          ) : null}
          {canManage && svcAvailable && report.confirmed.length > 0 ? (
            <button type="button" className="ec-btn" disabled={refreshing} onClick={onRevisit}>
              {refreshing ? t("刷新中…") : t("刷新快照")}
            </button>
          ) : null}
          <a className="ec-btn" href={`/echo/e/${encodedId}/share`}>
            {t("分享卡")}
          </a>
          <button type="button" className="ec-btn" onClick={print}>
            {t("打印 / PDF")}
          </button>
        </div>
      </header>

      {job && (isJobRunning || job.state === "done" || job.state === "failed") ? (
        <div className={`ec-job-banner ${job.state} no-print`}>
          <div className="ec-job-main">
            <strong>
              {job.state === "running"
                ? t("正在多渠道检索外部回声…")
                : job.state === "judging"
                  ? t("正在核验原文引证…")
                  : job.state === "failed"
                    ? t("检索中断：{err}", { err: job.error ?? "" })
                    : t("最近一次检索已完成")}
            </strong>
            <span>
              {t("调用 {c}/{m} 次 · 发现 {f} 条 · 直通收录 {k} 条 · 待确认 {u} 条", {
                c: fmt.number(job.calls),
                m: fmt.number(job.max),
                f: fmt.number(job.found),
                k: fmt.number(job.kept),
                u: fmt.number(job.unsure),
              })}
            </span>
          </div>
          <div className="ec-job-channels">
            {job.channels.map((ch) => (
              <span key={ch.id} className={`ec-job-ch ${ch.status}`} title={ch.why ?? ""}>
                {ch.id} {ch.found > 0 ? `(${ch.found})` : ""}
              </span>
            ))}
          </div>
          {isJobRunning && steward && !closed ? (
            <button type="button" className="ec-btn" onClick={onStop}>
              {t("停止")}
            </button>
          ) : null}
        </div>
      ) : null}

      <ExpandableKpiGrid report={report} t={t} />

      <TurnoutAndCitySection report={report} t={t} />

      <UnifiedTimelineSection report={report} selectedDay={selectedDay} onSelectDay={setSelectedDay} t={t} />

      <EvidenceStreamSection
        report={report}
        canAdd={canAdd}
        canManage={canManage}
        selectedDay={selectedDay}
        onClearDay={() => setSelectedDay(null)}
        roleFilter={roleFilter}
        onSelectRole={actions.setRoleFilter}
        linkDraft={linkDraft}
        onLinkDraftChange={(url) => actions.setLinkDraft(report.event.id, url)}
        addLink={props.addLink}
        judge={props.judge}
        keep={props.keep}
        toast={toast}
        t={t}
      />

      <BenchmarkAndNoteSection
        report={report}
        canPublish={!closed}
        noteDraft={noteDraft}
        onNoteDraftChange={(text) => actions.setNoteDraft(report.event.id, text)}
        saveNote={props.saveNote}
        publishNote={props.publishNote}
        toast={toast}
        t={t}
      />

      {canManage && (panel === "seed" || panel === "listen") ? <SeedAndListenSheet {...props} report={report} /> : null}
      {canManage && panel === "check" ? <CheckSheet {...props} report={report} /> : null}
      {panel === "share" ? <ShareSheet {...props} report={report} /> : null}
    </div>
  );
}
