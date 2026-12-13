import { personSlug, recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useState } from "react";
import { liveSummaryOf } from "../followup.ts";
import type { Echo, EchoEventWatchView, EchoWatchView } from "../model.ts";
import {
  BenchmarkAndNoteSection,
  CreatorWorksSection,
  EventProcessSection,
  EventViewpointsSection,
  ExpandableKpiGrid,
  PlatformHeatList,
  WatchPostLedgerSection,
} from "./event-panels.tsx";
import { CreatorDualTrackChart, TurnoutAndCitySection, UnifiedTimelineChart } from "./event-timeline.tsx";
import { LiveViewpointsSection } from "./followup-views.tsx";
import { creatorRoleText, eventHeadlineText, mdLabel, platformName, wall, watchHeadlineLabel } from "./lib/ev.ts";
import type { EchoProps } from "./page.tsx";
import { CreatorSigil } from "./parts.tsx";
import { CheckSheet, WatchSeedSheet } from "./sheets.tsx";
import { ShareSheet } from "./sheets-admin.tsx";

export function echoCodeMap(s: Pick<Echo, "watches" | "reports" | "watchReports">): ReadonlyMap<string, string> {
  return recordCodeMap([...s.watches.map((w) => w.id), ...s.reports.keys(), ...s.watchReports.keys()]);
}

function watchRouteOf(
  watch: { readonly id: string; readonly kind: "event" | "creator"; readonly eventRef?: string; readonly title?: string },
  codes?: ReadonlyMap<string, string>,
): string {
  const prefix = watch.kind === "event" && watch.eventRef ? "e" : "w";
  return `/echo/${prefix}/${recordSlug(watch.id, watch.title ?? "", codes)}`;
}

function resolveWatchId(s: Echo, rawId: string): string {
  const decodedId = decodeURIComponent(rawId);
  if (s.watchReports.has(decodedId) || s.reports.has(decodedId)) return decodedId;
  if (s.watchReports.has(rawId) || s.reports.has(rawId)) return rawId;
  const byId = new Map<string, { readonly id: string; readonly title: string }>();
  for (const w of s.watches) byId.set(w.id, { id: w.id, title: w.title });
  for (const w of s.watchReports.values()) if (!byId.has(w.id)) byId.set(w.id, { id: w.id, title: w.title });
  for (const r of s.reports.values()) if (!byId.has(r.event.id)) byId.set(r.event.id, { id: r.event.id, title: r.event.title });
  const codes = recordCodeMap(byId.keys());
  return (
    resolveRecordSlug(
      decodedId,
      byId.values(),
      (x) => x.id,
      (x) => x.title,
      codes,
    )?.id ?? decodedId
  );
}

function resolveWatchView(s: Echo, rawId: string): EchoWatchView | undefined {
  const canonicalId = resolveWatchId(s, rawId);
  const w = s.watchReports.get(canonicalId);
  const r = s.reports.get(canonicalId);

  if (w && w.kind === "creator") return w;

  if (w && w.kind === "event") {
    if (!r) return w;
    const excluded = r.excluded ?? r.mentions.filter((m) => m.verdict === "n");
    const confirmed = r.confirmed.length !== w.confirmed.length ? r.confirmed : w.confirmed;
    const allMentions = r.mentions.length > 0 ? r.mentions : w.mentions.length > 0 ? w.mentions : [...confirmed, ...r.pending, ...excluded];
    return {
      ...w,
      canManage: r.canManage,
      canAddLink: s.viewerRole !== "visitor",
      mentions: allMentions,
      confirmed,
      pending: r.pending,
      excluded,
      excludedCount: r.excludedCount,
      outward: r.outward,
      turnout: r.turnout,
      city: r.city,
      band: r.band,
      headline: r.headline,
      note: r.note,
      ...(r.noteCredits ? { noteCredits: r.noteCredits } : {}),
    };
  }

  if (r) {
    const excluded = r.excluded ?? r.mentions.filter((m) => m.verdict === "n");
    const allMentions = r.mentions.length > 0 ? r.mentions : [...r.confirmed, ...r.pending, ...excluded];
    const fallback: EchoEventWatchView = {
      kind: "event",
      id: r.event.id,
      polis: r.event.polis,
      title: r.event.title,
      about: r.event.about,
      start: r.event.start,
      end: r.event.end,
      tz: r.event.tz,
      place: r.event.place,
      speakers: r.event.speakers,
      cat: r.seed.cat,
      eventRef: r.event.id,
      canManage: r.canManage,
      canAddLink: s.viewerRole !== "visitor",
      terms: r.seed.tags,
      exclude: r.seed.exclude ?? [],
      accounts: r.seed.accounts,
      links: r.seed.links,
      queries: r.seed.queries,
      sources: r.seed.sources,
      steps: r.steps ?? [],
      viewpoints: r.viewpoints ?? [],
      platformStats: r.platformStats ?? [],
      mentions: allMentions,
      confirmed: r.confirmed,
      pending: r.pending,
      excluded,
      excludedCount: r.excludedCount,
      outward: r.outward,
      timeline: r.timeline,
      spikes: r.spikes,
      turnout: r.turnout,
      city: r.city,
      band: r.band,
      headline: r.headline,
      note: r.note,
      ...(r.noteCredits ? { noteCredits: r.noteCredits } : {}),
      ageDays: r.ageDays,
    };
    return fallback;
  }

  return undefined;
}

export function WatchReportView(
  props: EchoProps & { readonly id: string; readonly panel: string; readonly embedded?: boolean },
): ReactNode {
  const { useEcho, useCity, useStore, actions, revisit, stop, print, toast, t, id, panel, embedded } = props;
  const canonicalId = useEcho((s) => resolveWatchId(s, id));
  const codes = useEcho((s) => echoCodeMap(s));
  const watch = useEcho((s) => resolveWatchView(s, id));
  const linkedReport = useEcho((s) => s.reports.get(canonicalId));
  const steward = useEcho((s) => s.steward);
  const viewerRole = useEcho((s) => s.viewerRole);
  const svcAvailable = useEcho((s) => s.echoServiceAvailable);
  const job = useEcho((s) => s.jobs.get(canonicalId));
  const closed = useCity((c) => c.closed !== undefined);

  const roleFilter = useStore((s) => s.roleFilter);
  const pfFilter = useStore((s) => s.pfFilter);
  const stepFilter = useStore((s) => s.stepFilter);
  const vpFilter = useStore((s) => s.vpFilter);
  const workFilter = useStore((s) => s.workFilter);
  const postQuery = useStore((s) => s.postQuery);
  const postSort = useStore((s) => s.postSort);
  const linkRoleDraft = useStore((s) => s.linkRoleDraft);
  const targetKey = watch?.id ?? canonicalId;
  const linkDraft = useStore((s) => s.linkDrafts[targetKey] ?? "");
  const noteDraft = useStore((s) => s.noteDrafts[targetKey]);
  const noteCredits = useStore((s) => s.noteCredits[targetKey]);
  const residents = useEcho((s) => s.residents);
  const person = watch?.kind === "creator" ? residents.find((p) => p.did === watch.did) : undefined;

  const [selectedDay, setSelectedDay] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  if (!watch) {
    return (
      <div className="ec-empty-box">
        <p>{t("Couldn’t find this watch.")}</p>
        {!embedded ? (
          <a className="ec-btn" href="/echo">
            {t("Back to Echo")}
          </a>
        ) : null}
      </div>
    );
  }

  const canManage = watch.canManage && !closed;
  const creatorRole = watch.kind === "creator" ? creatorRoleText(watch.roleLabel, t) : "";
  const canAdd = watch.canAddLink && !closed;
  const baseRoute = watchRouteOf(watch, codes);
  const eventSlug = watch.kind === "event" && watch.eventRef ? recordSlug(watch.eventRef, watch.title, codes) : "";
  const isJobRunning = job?.state === "running" || job?.state === "judging";

  const onRevisit = (): void => {
    setRefreshing(true);
    void revisit(watch.id)
      .then((n) => toast(t("Refreshed engagement snapshots for {n} mentions", { n })))
      .catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true))
      .finally(() => setRefreshing(false));
  };

  const onStop = (): void => {
    void stop(watch.id).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  return (
    <div className="ec-report">
      {!embedded && watch.kind === "event" && watch.eventRef ? (
        <nav className="ec-crumb no-print">
          <a href={`/events/${eventSlug}`}>{t("Event Page ↗")}</a>
        </nav>
      ) : null}

      <header className="ec-report-head">
        {watch.kind === "creator" ? (
          <div className="ec-creator-head-row">
            <CreatorSigil seed={watch.did ?? watch.id} size={44} />
            <div className="ec-report-title-block">
              <div className="ec-report-kicker">
                <span className="ec-kind-tag creator">{t("Creator")}</span>
                {creatorRole && creatorRole !== t("Creator") ? <span>{creatorRole}</span> : null}
                {watch.did && (person || watch.ownPosts.some((m) => m.post?.credited)) ? (
                  <a
                    className="ec-cat-pill"
                    href={
                      "/@" +
                      personSlug(
                        watch.did,
                        person?.handle,
                        residents.map((p) => p.did),
                      ).replace(/^@/, "")
                    }
                  >
                    {t("Garden")}
                  </a>
                ) : null}
              </div>
              <h2 className="ec-report-title">{watch.title || t("No name")}</h2>
              {watch.about ? <p className="ec-headline">{watch.about}</p> : null}
              {watch.handles.length > 0 ? (
                <div className="ec-handle-row">
                  {watch.handles.map((h) => (
                    <span key={`${h.pf}:${h.handle}`} className="ec-cat-pill">
                      {platformName(h.pf, t)} @{h.handle}
                    </span>
                  ))}
                </div>
              ) : null}
            </div>
          </div>
        ) : (
          <div className="ec-report-title-block">
            <div className="ec-report-kicker">
              <span className="ec-kind-tag event">{t("Event")}</span>
              <span>{mdLabel(wall(watch.start, watch.tz))}</span>
              {watch.place ? <span>· {watch.place}</span> : null}
              {watch.cat ? <span className="ec-cat-pill">{watch.cat}</span> : null}
              {linkedReport?.event.selfHosted ? <span className="ec-self-pill">{t("Resident-hosted")}</span> : null}
              {watch.ageDays >= 0 && watch.ageDays < 30 ? (
                <span className="ec-muted">{t("As of day +{n}", { n: watch.ageDays })}</span>
              ) : null}
              {embedded && watch.eventRef ? (
                <a className="ec-link-subtle no-print" href={`/events/${eventSlug}`}>
                  {t("Event Page ↗")}
                </a>
              ) : null}
            </div>
            <h2 className="ec-report-title">{watch.title || t("No name")}</h2>
            <p className="ec-headline">
              {watch.turnout && watch.city
                ? eventHeadlineText(
                    linkedReport ? linkedReport.event.started : watch.ageDays >= 0,
                    watch.turnout,
                    watch.city,
                    watch.outward,
                    t,
                  )
                : watchHeadlineLabel(watch.headline, t)}
            </p>
            {watch.about && watch.about !== watch.headline ? <p className="ec-muted-line">{watch.about}</p> : null}
          </div>
        )}

        <div className="ec-report-actions no-print">
          {closed && (watch.canManage || (watch.kind === "event" && viewerRole !== "visitor")) ? (
            <span className="ec-muted">
              {watch.kind === "creator"
                ? t("This city has closed. You can no longer change this creator’s echo.")
                : t("This city has closed. You can no longer change this event’s echo.")}
            </span>
          ) : null}
          {canManage && watch.outward.unsure > 0 ? (
            <a className="ec-btn warn" href={`${baseRoute}/check`}>
              {t("{n} to confirm", { n: watch.outward.unsure })}
            </a>
          ) : canManage && watch.excludedCount > 0 ? (
            <a className="ec-btn" href={`${baseRoute}/check`}>
              {t("Excluded {n}", { n: watch.excludedCount })}
            </a>
          ) : null}
          {canManage ? (
            <a className="ec-btn" href={`${baseRoute}/seed`}>
              {watch.kind === "creator" ? t("Accounts & Search") : steward ? t("Seeds and Search") : t("Seeds")}
            </a>
          ) : null}
          {canManage && svcAvailable && watch.confirmed.length > 0 ? (
            <button type="button" className="ec-btn" disabled={refreshing} onClick={onRevisit}>
              {refreshing ? t("Refreshing…") : t("Refresh Snapshots")}
            </button>
          ) : null}
          {linkedReport ? (
            <a className="ec-btn" href={`/echo/e/${recordSlug(linkedReport.event.id, linkedReport.event.title, codes)}/share`}>
              {t("Share Card")}
            </a>
          ) : null}
          <button type="button" className="ec-btn" onClick={print}>
            {t("Print or Save as PDF")}
          </button>
        </div>
      </header>

      {job && (isJobRunning || job.state === "done" || job.state === "failed") ? (
        <div className={`ec-job-banner ${job.state} no-print`}>
          <div className="ec-job-main">
            <strong>
              {job.state === "running"
                ? t("Searching channels for mentions…")
                : job.state === "judging"
                  ? t("Checking quotes against the source…")
                  : job.state === "failed"
                    ? t("Search stopped: {err}", { err: job.error ?? "" })
                    : t("Latest search finished")}
            </strong>
            <span>
              {t("{c} of {m} calls · {f} found · {k} added directly · {u} to confirm", {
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
              {t("Stop")}
            </button>
          ) : null}
        </div>
      ) : null}

      {watch.kind === "event" ? (
        <>
          <ExpandableKpiGrid watch={watch} t={t} />

          {watch.turnout && watch.city && (watch.turnout.came > 0 || watch.turnout.registered > 0 || watch.city.total > 0) ? (
            <TurnoutAndCitySection
              eventSlug={eventSlug || recordSlug(watch.id, watch.title, codes)}
              turnout={watch.turnout}
              city={watch.city}
              t={t}
            />
          ) : null}

          <EventProcessSection
            watch={watch}
            canEdit={canManage}
            selectedStep={stepFilter}
            onSelectStep={actions.setStepFilter}
            saveEventStructure={props.saveEventStructure}
            toast={toast}
            t={t}
          />

          <section className="ec-panel">
            <div className="ec-panel-head">
              <div>
                <h3>{t("Discussion Volume")}</h3>
                <p className="ec-muted-line">
                  {t("Daily pace and volume by platform. Select a day or platform to filter the posts below.")}
                </p>
              </div>
              {pfFilter !== "all" ? (
                <button type="button" className="ec-chip on" onClick={() => actions.setPfFilter("all")}>
                  {platformName(pfFilter, t)} ×
                </button>
              ) : null}
            </div>
            <div className="ec-two-col">
              <UnifiedTimelineChart
                timeline={watch.timeline}
                spikes={watch.spikes}
                selectedDay={selectedDay}
                onSelectDay={setSelectedDay}
                t={t}
              />
              <PlatformHeatList stats={watch.platformStats} selectedPf={pfFilter} onSelectPf={actions.setPfFilter} t={t} />
            </div>
          </section>

          <EventViewpointsSection
            watch={watch}
            canEdit={canManage}
            selectedVp={vpFilter}
            onSelectVp={actions.setVpFilter}
            saveEventStructure={props.saveEventStructure}
            toast={toast}
            t={t}
          />
        </>
      ) : (
        <>
          <div className="ec-kpi-grid">
            <div className="ec-kpi-card">
              <span className="ec-kpi-label">{t("Creator’s posts")}</span>
              <strong className="ec-kpi-val">{fmt.number(watch.ownCount)}</strong>
              <span className="ec-kpi-sub">{t("Public posts collected")}</span>
            </div>
            <div className="ec-kpi-card">
              <span className="ec-kpi-label">{t("Independent outside echoes")}</span>
              <strong className="ec-kpi-val">{fmt.number(watch.externalCount)}</strong>
              <span className="ec-kpi-sub">{t("{a} independent authors in the discussion", { a: fmt.number(watch.outward.authors) })}</span>
            </div>
            <div className="ec-kpi-card">
              <span className="ec-kpi-label">{t("Echo ratio")}</span>
              <strong className="ec-kpi-val">{watch.ampRatio !== null ? `${watch.ampRatio}×` : "—"}</strong>
              <span className="ec-kpi-sub">{t("Outside mentions per original post")}</span>
            </div>
            <div className="ec-kpi-card">
              <span className="ec-kpi-label">{t("Public engagement count")}</span>
              <strong className="ec-kpi-val">{fmt.number(watch.outward.eng)}</strong>
              <span className="ec-kpi-sub">{t("Across {p} platforms", { p: watch.platformStats.length })}</span>
            </div>
          </div>

          <section className="ec-panel">
            <div className="ec-panel-head">
              <div>
                <h3>{t("Posts & Discussion Volume")}</h3>
                <p className="ec-muted-line">
                  {t("Top stems show the creator’s own posts. The curve below and bars on the right show outside discussion.")}
                </p>
              </div>
              {pfFilter !== "all" ? (
                <button type="button" className="ec-chip on" onClick={() => actions.setPfFilter("all")}>
                  {platformName(pfFilter, t)} ×
                </button>
              ) : null}
            </div>
            <div className="ec-two-col">
              <CreatorDualTrackChart dailyDual={watch.dailyDual} t={t} />
              <PlatformHeatList stats={watch.platformStats} selectedPf={pfFilter} onSelectPf={actions.setPfFilter} creatorMode t={t} />
            </div>
          </section>

          <CreatorWorksSection works={watch.works} selectedWork={workFilter} onSelectWork={actions.setWorkFilter} t={t} />

          {watch.externalCount > 0 ? (
            <LiveViewpointsSection summary={watch.liveSummary ?? liveSummaryOf(watch.externalPosts)} t={t} />
          ) : null}
        </>
      )}

      <WatchPostLedgerSection
        watch={watch}
        canAdd={canAdd}
        canManage={canManage}
        selectedDay={selectedDay}
        onClearDay={() => setSelectedDay(null)}
        roleFilter={roleFilter}
        onSelectRole={actions.setRoleFilter}
        pfFilter={pfFilter}
        onSelectPf={actions.setPfFilter}
        stepFilter={stepFilter}
        onClearStep={() => actions.setStepFilter("")}
        vpFilter={vpFilter}
        onClearVp={() => actions.setVpFilter("")}
        workFilter={workFilter}
        onClearWork={() => actions.setWorkFilter("")}
        postQuery={postQuery}
        onPostQueryChange={actions.setPostQuery}
        postSort={postSort}
        onPostSortChange={actions.setPostSort}
        onClearAllFilters={() => {
          setSelectedDay(null);
          actions.clearLedgerFilters();
        }}
        linkDraft={linkDraft}
        onLinkDraftChange={(url) => actions.setLinkDraft(watch.id, url)}
        linkRoleDraft={linkRoleDraft}
        onLinkRoleDraftChange={actions.setLinkRoleDraft}
        addLink={props.addLink}
        judge={props.judge}
        keep={props.keep}
        toast={toast}
        t={t}
      />

      <BenchmarkAndNoteSection
        targetId={watch.id}
        targetTitle={watch.title}
        note={watch.note}
        people={residents.map((p) => ({ ...p, name: p.name ?? p.handle ?? p.did }))}
        credits={noteCredits ?? watch.noteCredits ?? {}}
        mentions={watch.confirmed}
        onCreditsChange={(value) => actions.setNoteCredits(watch.id, value)}
        canManage={watch.canManage}
        canPublish={!closed}
        {...(watch.kind === "event" && watch.band ? { band: watch.band } : {})}
        {...(watch.kind === "event" && watch.turnout ? { turnout: watch.turnout } : {})}
        {...(watch.kind === "event" && watch.city ? { city: watch.city } : {})}
        outward={watch.outward}
        noteDraft={noteDraft}
        onNoteDraftChange={(text) => actions.setNoteDraft(watch.id, text)}
        saveNote={props.saveNote}
        publishNote={props.publishNote}
        toast={toast}
        t={t}
      />

      {canManage && (panel === "seed" || panel === "listen") ? <WatchSeedSheet {...props} watch={watch} closeHref={baseRoute} /> : null}
      {canManage && panel === "check" ? <CheckSheet {...props} watch={watch} closeHref={baseRoute} /> : null}
      {linkedReport && panel === "share" ? <ShareSheet {...props} report={linkedReport} /> : null}
    </div>
  );
}
