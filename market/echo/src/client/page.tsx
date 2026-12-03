import { recordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { EchoEventReport, EchoPeriodKey, EchoSortKey } from "../model.ts";
import { echoCodeMap, WatchReportView, watchRouteOf } from "./event.tsx";
import type { EchoProps } from "./face.ts";
import { mdLabel, wall, watchSubLabel } from "./lib/ev.ts";
import { CreatorSigil, MiniTrendSvg } from "./parts.tsx";
import { NewWatchSheet, RulesSheet } from "./sheets.tsx";
import { SettingsSheet } from "./sheets-admin.tsx";
import type { EchoRailFilter } from "./store.ts";
import { EchoTable, PeriodPulseBar } from "./table.tsx";
import "@pol/ui-kit/kiln.css";
import "./echo.css";

const DAY = 86_400_000;

export function EchoPage(props: EchoProps): ReactNode {
  const { useEcho, useApps, useCity, renderFactorySlot, go, sub, t } = props;
  const city = useEcho((s) => s.city);
  const echoLoaded = useEcho((s) => s.loaded !== false);
  const steward = useEcho((s) => s.steward);
  const viewerRole = useEcho((s) => s.viewerRole);
  const closed = useCity((c) => c.closed !== undefined);
  const usage = useEcho((s) => s.service?.usage);

  const title = useApps((apps) => apps.find((a) => a.name === "echo")?.title ?? t("回声"));
  const parts = (sub || "").split("/");
  const kind = parts[0] ?? "";
  const id = parts[1] ?? "";
  const panel = parts[2] ?? "";

  const frameRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    void kind;
    void id;
    if (frameRef.current) frameRef.current.scrollTop = 0;
  }, [kind, id]);

  const isDirectReport = (kind === "e" || kind === "w") && Boolean(id);
  const subTitle = useEcho((s) => {
    if (!isDirectReport) return undefined;
    const codes = echoCodeMap(s);
    return s.watches.find((w) => w.id === id || w.eventRef === id || recordSlug(w.id, w.title, codes) === id)?.title;
  });
  const from = props.backTo(isDirectReport ? "/echo" : "/");
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={
        from === "/" ? { label: t("返回桌面"), go: () => go("/") } : { label: t("返回"), go: () => (props.up ? props.up(from) : go(from)) }
      }
    />
  );
  const bar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: { app: { icon: "p-echo", color: "ink" } },
      ...(from === "/" ? {} : { goBack: from }),
    },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  const loading = !city && !echoLoaded;
  const body = !city ? (
    echoLoaded ? (
      <p className="ec-empty">{t("请先进入一座城邦。")}</p>
    ) : isDirectReport ? (
      <SectionSkeleton variant="reader" label={subTitle ?? title} />
    ) : kind === "pulse" ? (
      <div className="ec-home">
        <SectionSkeleton variant="rows" rows={4} label={title} />
      </div>
    ) : (
      <WatchWorkspace {...props} closed={closed} loading />
    )
  ) : isDirectReport ? (
    <WatchReportView key={id} {...props} id={id} panel={panel} />
  ) : kind === "pulse" ? (
    <PulseOverview {...props} closed={closed} />
  ) : (
    <WatchWorkspace {...props} closed={closed} />
  );

  return (
    <div className="frame ec-frame" ref={frameRef}>
      {bar}
      {line}
      {(city || loading) && !isDirectReport ? (
        <header className="ec-topbar no-print">
          <nav className="ec-topnav" aria-label={t("视图切换")}>
            <a className={`ec-nav-pill${kind !== "pulse" ? " on" : ""}`} href="/echo" data-replace="">
              {t("追踪单")}
            </a>
            <a className={`ec-nav-pill${kind === "pulse" ? " on" : ""}`} href="/echo/pulse" data-replace="">
              {t("周期脉搏")}
            </a>
          </nav>
          <span className="grow" />
          {city && steward && usage?.month ? (
            <span className="ec-muted">{t("{m} 已调 {n} 次", { m: usage.month, n: fmt.number(usage.calls) })}</span>
          ) : null}
          <a className="ec-btn small" href="/echo/rules">
            {t("追踪规则")}
          </a>
          {city && !closed && viewerRole !== "visitor" ? (
            <a className="ec-btn small primary" href="/echo/new">
              {t("+ 新建追踪")}
            </a>
          ) : null}
          {city && steward && !closed ? (
            <a className="ec-btn small" href="/echo/settings">
              {t("渠道与配额")}
            </a>
          ) : null}
        </header>
      ) : null}
      <div className="ec">{body}</div>
      {kind === "new" && !closed && viewerRole !== "visitor" ? <NewWatchSheet {...props} /> : null}
      {kind === "rules" ? <RulesSheet {...props} /> : null}
      {steward && kind === "settings" && !closed ? <SettingsSheet {...props} /> : null}
    </div>
  );
}

function WatchWorkspace(props: EchoProps & { readonly closed: boolean; readonly loading?: boolean }): ReactNode {
  const { useEcho, useStore, actions, closed, loading = false, t } = props;
  const watches = useEcho((s) => s.watches);
  const untrackedEvents = useEcho((s) => s.untrackedEvents);
  const steward = useEcho((s) => s.steward);
  const codes = useEcho((s) => echoCodeMap(s));
  const reportsMap = useEcho((s) => s.reports);
  const watchReportsMap = useEcho((s) => s.watchReports);
  const viewerRole = useEcho((s) => s.viewerRole);
  const importableCount = steward ? untrackedEvents.length : untrackedEvents.filter((e) => e.canManage).length;

  const railFilter = useStore((s) => s.railFilter);
  const railQuery = useStore((s) => s.railQuery);
  const selectedWatchId = useStore((s) => s.selectedWatchId);

  const qLower = railQuery.trim().toLowerCase();
  const filteredWatches = watches.filter((w) => {
    if (railFilter !== "all" && w.kind !== railFilter) return false;
    if (qLower) {
      const hay = `${w.title} ${w.sub}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const activeWatch =
    filteredWatches.find((w) => w.id === selectedWatchId) ??
    filteredWatches[0] ??
    watches.find((w) => w.id === selectedWatchId) ??
    watches[0];

  const filterTabs: readonly { readonly key: EchoRailFilter; readonly label: string }[] = [
    { key: "all", label: t("全部") },
    { key: "event", label: t("事件") },
    { key: "creator", label: t("创作者") },
  ];

  return (
    <div className="ec-workspace">
      <aside className="ec-rail no-print" aria-label={t("追踪列表")}>
        <input
          type="search"
          className="ec-input"
          value={railQuery}
          onChange={(ev) => actions.setRailQuery(ev.target.value)}
          placeholder={t("搜事件或创作者…")}
          aria-label={t("搜事件或创作者")}
        />

        <div className="ec-seg ec-rail-seg" role="tablist" aria-label={t("追踪分类")}>
          {filterTabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={railFilter === tab.key}
              className={`ec-seg-btn${railFilter === tab.key ? " on" : ""}`}
              onClick={() => actions.setRailFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {loading ? (
          <div className="ec-empty">
            <SectionSkeleton variant="rows" rows={1} />
          </div>
        ) : filteredWatches.length === 0 ? (
          <div className="ec-empty">
            <p>{watches.length === 0 ? t("暂无已触发调研的追踪单。") : t("没有匹配的追踪单。")}</p>
            {!closed && viewerRole !== "visitor" && watches.length === 0 ? (
              <a className="ec-btn small primary" href="/echo/new">
                {t("+ 新建追踪")}
              </a>
            ) : null}
          </div>
        ) : (
          <div className="ec-watch-list">
            {filteredWatches.map((w) => {
              const selected = activeWatch?.id === w.id;
              const unsure = reportsMap.get(w.id)?.outward.unsure ?? w.unsure;
              const canManage = reportsMap.get(w.id)?.canManage ?? watchReportsMap.get(w.id)?.canManage ?? false;
              const checkHref = `${watchRouteOf(w, codes)}/check`;

              return (
                <div key={w.id} className={`ec-watch-card${selected ? " on" : ""}`}>
                  <button type="button" className="ec-watch-select" onClick={() => actions.selectWatch(w.id)}>
                    <div className="ec-watch-head">
                      <span className={`ec-kind-tag ${w.kind}`}>{w.kind === "event" ? t("事件") : t("创作者")}</span>
                      {w.kind === "creator" ? <CreatorSigil seed={w.did ?? w.id} size={18} /> : null}
                      <strong className="ec-watch-title">{w.title || t("未命名")}</strong>
                    </div>
                    <div className="ec-watch-foot">
                      <span className="ec-muted">
                        {w.sub ? `${watchSubLabel(w.sub, t)} · ` : ""}
                        {t("{n} 篇", { n: w.count })}
                      </span>
                      <MiniTrendSvg values={w.spark} kind={w.kind} />
                    </div>
                  </button>
                  {!closed && canManage && unsure > 0 ? (
                    <a className="ec-tag warn ec-watch-warn" href={checkHref}>
                      {t("待确认 {n}", { n: unsure })}
                    </a>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}

        {!closed && viewerRole !== "visitor" && importableCount > 0 ? (
          <div className="ec-rail-foot">
            <span className="ec-muted">{t("另有 {n} 场活动未开启调研", { n: importableCount })}</span>
            <a className="ec-link-subtle" href="/echo/new">
              {t("导入活动 ›")}
            </a>
          </div>
        ) : null}
      </aside>

      <main className="ec-stage">
        {loading ? (
          <SectionSkeleton variant="cards" rows={2} label={t("追踪单")} />
        ) : activeWatch ? (
          <WatchReportView key={activeWatch.id} {...props} id={activeWatch.id} panel="" embedded />
        ) : (
          <div className="ec-empty-box">
            <p>{t("从左侧选择一项事件或创作者，或新建追踪单。")}</p>
          </div>
        )}
      </main>
    </div>
  );
}

function PulseOverview(props: EchoProps & { readonly closed: boolean }): ReactNode {
  const { useEcho, usePref, useStore, actions, setPref, closed, toast, t } = props;
  const events = useEcho((s) => s.events);
  const codes = useEcho((s) => echoCodeMap(s));
  const reportsMap = useEcho((s) => s.reports);
  const periods = useEcho((s) => s.periods);
  const categories = useEcho((s) => s.categories);
  const viewerRole = useEcho((s) => s.viewerRole);
  const period = usePref((p) => p.period);
  const sort = usePref((p) => p.sort);

  const catFilter = useStore((s) => s.catFilter);
  const setCatFilter = actions.setCatFilter;

  const now = events[0]?.start ?? 0;
  const windowMs = period === "30d" ? 30 * DAY : period === "90d" ? 90 * DAY : Number.POSITIVE_INFINITY;
  const allReports = events.map((e) => reportsMap.get(e.id)).filter((r): r is EchoEventReport => r !== undefined);

  const inPeriod = allReports.filter(
    (r) =>
      (windowMs === Number.POSITIVE_INFINITY || (now > 0 && r.event.start >= Date.now() - windowMs)) &&
      (!catFilter || r.seed.cat === catFilter),
  );

  const pendingEvents = closed ? [] : allReports.filter((r) => r.canManage && r.outward.unsure > 0).slice(0, 4);

  const onSelectPeriod = (p: EchoPeriodKey): void => {
    void setPref("period", p).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };
  const onSort = (s: EchoSortKey): void => {
    void setPref("sort", s).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  return (
    <div className="ec-home">
      <PeriodPulseBar period={period} summary={periods[period]} onSelectPeriod={onSelectPeriod} t={t} />

      {pendingEvents.length > 0 ? (
        <section className="ec-todo-strip">
          {pendingEvents.map((r) => (
            <a key={r.event.id} className="ec-todo-item" href={`/echo/e/${recordSlug(r.event.id, r.event.title, codes)}/check`}>
              <div>
                <strong>{r.event.title || t("未命名")}</strong>
                <span className="ec-muted">{mdLabel(wall(r.event.start, r.event.tz))}</span>
              </div>
              <span className="ec-tag warn">{t("待确认 {n}", { n: r.outward.unsure })}</span>
            </a>
          ))}
        </section>
      ) : null}

      {categories.length > 0 ? (
        <div className="ec-cat-bar">
          <button type="button" className={`ec-chip${catFilter === "" ? " on" : ""}`} onClick={() => setCatFilter("")}>
            {t("全部类别")}
          </button>
          {categories.map((c) => (
            <button
              key={c}
              type="button"
              className={`ec-chip${catFilter === c ? " on" : ""}`}
              onClick={() => setCatFilter(catFilter === c ? "" : c)}
            >
              {c}
            </button>
          ))}
        </div>
      ) : null}

      <EchoTable reports={inPeriod} codes={codes} sort={sort} onSort={onSort} showPending={viewerRole !== "visitor"} t={t} />
    </div>
  );
}
