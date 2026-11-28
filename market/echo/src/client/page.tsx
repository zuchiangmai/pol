// Top-level page router and overview for `@pol-market/echo` (`/echo`):
// - Coordinators see the full-city Period Pulse (`30天 / 90天 / 全部`), pending triage inbox,
//   category filters, and sortable `T+7d` sparkline comparison table.
// - Event hosts & residents see their own hosted/joined events plus public city event echoes.
// - In a closed city (zumind 0184) the echoes stay and nothing changes them: no 渠道与配额, no
//   待确认 inbox, and the event report shows no seed, triage, revisit or link entries.

import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { EchoEventReport, EchoPeriodKey, EchoSortKey } from "../model.ts";
import { EventReportView } from "./event.tsx";
import type { EchoProps } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { SettingsSheet } from "./sheets-admin.tsx";
import { EchoTable, PeriodPulseBar } from "./table.tsx";
import "@pol/ui-kit/kiln.css";
import "./echo.css";

const DAY = 86_400_000;

export function EchoPage(props: EchoProps): ReactNode {
  const { useEcho, useApps, useCity, renderFactorySlot, go, sub, t } = props;
  const city = useEcho((s) => s.city);
  const echoLoaded = useEcho((s) => s.loaded !== false);
  const steward = useEcho((s) => s.steward);
  const closed = useCity((c) => c.closed !== undefined);
  const usage = useEcho((s) => s.service?.usage);

  const title = useApps((apps) => apps.find((a) => a.name === "echo")?.title ?? t("回声"));
  const plain = <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-echo", color: "ink" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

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

  const body = !city ? (
    echoLoaded ? (
      <p className="ec-empty">{t("请先进入一座城邦。")}</p>
    ) : null
  ) : kind === "e" && id ? (
    <EventReportView key={id} {...props} id={id} panel={panel} />
  ) : steward ? (
    <CoordinatorHome {...props} closed={closed} />
  ) : (
    <ResidentHome {...props} closed={closed} />
  );

  return (
    <div className="frame ec-frame" ref={frameRef}>
      {bar}
      {line}
      {steward && kind !== "e" ? (
        <header className="ec-topbar no-print">
          <span className="ec-muted">{t("全城活动回声与周期脉搏")}</span>
          <span className="grow" />
          {usage?.month ? <span className="ec-muted">{t("{m} 已调 {n} 次", { m: usage.month, n: fmt.number(usage.calls) })}</span> : null}
          {closed ? null : (
            <a className="ec-btn small" href="/echo/settings">
              {t("渠道与配额")}
            </a>
          )}
        </header>
      ) : null}
      <div className="ec">{body}</div>
      {steward && kind === "settings" && !closed ? <SettingsSheet {...props} /> : null}
    </div>
  );
}

/** Whether the city has closed: the 待确认 inbox leads to judging, which a closed city takes no more. */
type Home = EchoProps & { readonly closed: boolean };

function CoordinatorHome({ useEcho, usePref, useStore, actions, setPref, closed, toast, t }: Home): ReactNode {
  const events = useEcho((s) => s.events);
  const reportsMap = useEcho((s) => s.reports);
  const periods = useEcho((s) => s.periods);
  const categories = useEcho((s) => s.categories);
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

  const pendingEvents = closed ? [] : allReports.filter((r) => r.outward.unsure > 0).slice(0, 4);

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
            <a key={r.event.id} className="ec-todo-item" href={`/echo/e/${encodeURIComponent(r.event.id)}/check`}>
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

      <EchoTable reports={inPeriod} sort={sort} onSort={onSort} showPending t={t} />
    </div>
  );
}

function ResidentHome({ useEcho, usePref, useStore, actions, setPref, closed, toast, t }: Home): ReactNode {
  const myEvents = useEcho((s) => s.myEvents);
  const events = useEcho((s) => s.events);
  const reportsMap = useEcho((s) => s.reports);
  const viewerRole = useEcho((s) => s.viewerRole);
  const sort = usePref((p) => p.sort);

  const residentTab = useStore((s) => s.residentTab);
  const tab = residentTab === "auto" ? (myEvents.length > 0 ? "mine" : "city") : residentTab;
  const setTab = actions.setResidentTab;

  const sourceList = tab === "mine" && myEvents.length > 0 ? myEvents : events;
  const reports = sourceList.map((e) => reportsMap.get(e.id)).filter((r): r is EchoEventReport => r !== undefined);

  const myHostedPending = myEvents
    .map((e) => reportsMap.get(e.id))
    .filter((r): r is EchoEventReport => Boolean(!closed && r?.canManage && r.outward.unsure > 0));

  const onSort = (s: EchoSortKey): void => {
    void setPref("sort", s).catch((e: unknown) => toast(e instanceof Error ? e.message : String(e), true));
  };

  return (
    <div className="ec-home">
      <div className="ec-resident-head">
        <div>
          <h2>{t("活动回声与余波")}</h2>
          <p className="ec-muted-line">
            {viewerRole === "visitor"
              ? t("浏览本城活动的现场沉淀与外部讨论；登录居民身份后可随手补充链接。")
              : t("你发起的活动可在此配置传播种子、审核待确认链接并导出复盘卡。")}
          </p>
        </div>
        {myEvents.length > 0 ? (
          <div className="ec-seg">
            <button type="button" className={`ec-seg-btn${tab === "mine" ? " on" : ""}`} onClick={() => setTab("mine")}>
              {t("我发起与参与 ({n})", { n: myEvents.length })}
            </button>
            <button type="button" className={`ec-seg-btn${tab === "city" ? " on" : ""}`} onClick={() => setTab("city")}>
              {t("全城近期 ({n})", { n: events.length })}
            </button>
          </div>
        ) : null}
      </div>

      {myHostedPending.length > 0 ? (
        <section className="ec-todo-strip">
          {myHostedPending.map((r) => (
            <a key={r.event.id} className="ec-todo-item" href={`/echo/e/${encodeURIComponent(r.event.id)}/check`}>
              <div>
                <strong>{r.event.title || t("未命名")}</strong>
                <span className="ec-muted">{t("你是本场发起人 · 有居民或检索新链接待确认")}</span>
              </div>
              <span className="ec-tag warn">{t("待确认 {n}", { n: r.outward.unsure })}</span>
            </a>
          ))}
        </section>
      ) : null}

      <EchoTable reports={reports} sort={sort} onSort={onSort} showPending={viewerRole !== "visitor"} t={t} />
    </div>
  );
}
