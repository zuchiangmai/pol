import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type CSSProperties, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import {
  type AccountFilter,
  buildAccountRows,
  buildHorizonScale,
  type CaptionLanes,
  computeAccountPeaks,
  DEFAULT_MICROS_PER_SECOND,
  DEFAULT_RESIDENT_MONTHLY_MICROS,
  estimateHours,
  hoursToGrantCents,
  MAX_GRANT_CENTS,
  MAX_GRANT_HOURS,
  MICROS_PER_CENT,
  MIN_GRANT_CENTS,
  MIN_GRANT_HOURS,
  microsToHours,
  resolveZutalkView,
  ZUTALK_RELEASE_URL,
  type ZutalkAccountRow,
  type ZutalkDesk,
  type ZutalkGrant,
  type ZutalkGrantPurse,
  type ZutalkLiveQuota,
  type ZutalkMine,
  type ZutalkModel,
  type ZutalkOverview,
  type ZutalkView,
  zutalkViewPath,
} from "../model.ts";
import { isGrantDid } from "../units.ts";
import type { ZutalkStoreProps } from "./store.ts";
import "@pol/ui-theme/tokens.css";
import "@pol/ui-kit/kiln.css";
import "./zutalk.css";

export { estimateHours };

export interface ZutalkFace {
  readonly hooks: { readonly desk: Source<ZutalkDesk> };
  readonly grant: ZutalkModel["grant"];
  readonly revoke: ZutalkModel["revoke"];
  readonly refresh?: (() => Promise<void>) | undefined;
  /** Where the address says to go back to (its `?from=`, readSafeFrom): one of the city's own pages, else `fallback`. */
  backTo(fallback: InternalRoute): InternalRoute;
}

export type ZutalkProps = MainProps<ZutalkFace, "zutalk"> & ZutalkStoreProps;
type T = ZutalkProps["t"];

const HOUR_PRESETS: readonly number[] = [10, 20, 50, 100];
const DAY_PRESETS: readonly number[] = [30, 90, 180, 365];
const LANE_OPTIONS: readonly CaptionLanes[] = [1, 3];

/** Formats converted caption hours cleanly (`20`, `6.7`, `<0.1`, `0`). */
export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0";
  if (hours < 0.1) return "<0.1";
  const rounded = Math.round(hours * 10) / 10;
  if (rounded >= 100 || Number.isInteger(rounded)) return fmt.number(Math.round(rounded));
  return rounded.toFixed(1);
}

/** Formats elapsed service seconds into localized human duration (`0 分`, `45 秒`, `18 分`, `2 小时 15 分`). */
export function formatDuration(seconds: number, t: T): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (safe === 0) return t("0 分");
  if (safe < 60) return t("{s} 秒", { s: fmt.number(safe) });
  if (safe < 3600) return t("{m} 分", { m: fmt.number(Math.max(1, Math.round(safe / 60))) });
  let hours = Math.floor(safe / 3600);
  let mins = Math.round((safe % 3600) / 60);
  if (mins === 60) {
    hours += 1;
    mins = 0;
  }
  return mins === 0 ? t("{h} 小时", { h: fmt.number(hours) }) : t("{h} 小时 {m} 分", { h: fmt.number(hours), m: fmt.number(mins) });
}

function shortDid(did: string): string {
  return did.length > 22 ? `${did.slice(0, 14)}…${did.slice(-4)}` : did;
}

function meterPercent(value: number, limit: number): number {
  if (limit <= 0 || value <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((value / limit) * 100)));
}

function hasServiceUsage(row: ZutalkAccountRow): boolean {
  return row.liveSeconds > 0 || row.asyncSeconds > 0 || row.aiCalls > 0 || row.openLanes > 0 || row.monthlyUsedMicros > 0;
}

function said(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type CssVarStyle = CSSProperties & Record<`--${string}`, string | number>;

function cssVars(vars: CssVarStyle): CSSProperties {
  return vars;
}

function canSyncZutalkAddress(): boolean {
  if (typeof location === "undefined") return true;
  const path = location.pathname;
  return path === "/" || /(?:^|\/)zutalk(?:\/|$)/.test(path);
}

export function ZutalkPage({
  sub,
  useDesk,
  useStore,
  actions,
  useCity,
  useApps,
  useName,
  renderFactorySlot,
  go,
  grant,
  revoke,
  refresh,
  backTo,
  toast,
  t,
}: ZutalkProps): ReactNode {
  const [sheetHost, setSheetHost] = useState<HTMLDivElement | null>(null);
  const city = useDesk((d) => d.city);
  const deskLoaded = useDesk((d) => d.loaded !== false);
  const ready = useCity((c) => c.loaded);
  const title = useApps((apps) => apps.find((a) => a.name === "zutalk")?.title ?? "ZuTalk");
  const back = backTo("/");
  const plain = <PageBar title={title} picture={null} back={{ label: back === "/" ? t("返回桌面") : t("返回"), go: () => go(back) }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "a-caption", color: "green" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  const prevSub = useRef(sub);
  useEffect(() => {
    if (prevSub.current !== sub) {
      prevSub.current = sub;
      actions.setView(null);
    }
  }, [sub, actions]);

  return (
    <div className="frame zt-frame">
      {bar}
      {line}
      <div className="zt">
        {!city && ready && deskLoaded ? (
          <p className="zt-empty">{t("暂无所在的城")}</p>
        ) : (
          <DeskStage
            loading={!city}
            title={title}
            sub={sub}
            sheetHost={sheetHost}
            useDesk={useDesk}
            useStore={useStore}
            actions={actions}
            useCity={useCity}
            useName={useName}
            go={go}
            grant={grant}
            revoke={revoke}
            refresh={refresh}
            toast={toast}
            t={t}
          />
        )}
      </div>
      <div ref={setSheetHost} className="zt-sheet-host" />
    </div>
  );
}

type StageProps = Pick<
  ZutalkProps,
  "sub" | "useDesk" | "useStore" | "actions" | "useCity" | "useName" | "go" | "grant" | "revoke" | "refresh" | "toast" | "t"
> & {
  readonly loading: boolean;
  readonly title: string;
  readonly sheetHost: HTMLElement | null;
};

function DeskStage({
  loading,
  title,
  sub,
  sheetHost,
  useDesk,
  useStore,
  actions,
  useCity,
  useName,
  go,
  grant,
  revoke,
  refresh,
  toast,
  t,
}: StageProps): ReactNode {
  const me = useDesk((d) => d.me);
  const cityResident = useCity((c) => c.resident);
  const deskResident = useDesk((d) => d.resident);
  const isResident = me !== "" && (deskResident || cityResident);
  const mine = useDesk((d) => d.mine);
  const liveQuota = useDesk((d) => d.liveQuota);
  const overview = useDesk((d) => d.overview);
  const served = useDesk((d) => d.served === true);
  const residents = useDesk((d) => d.residents);
  const coordinators = useDesk((d) => d.coordinators);
  const activeCents = useDesk((d) => d.activeCents);
  const activeRecipients = useDesk((d) => d.activeRecipients);
  const grants = useDesk((d) => d.grants);
  const canGrant = useDesk((d) => d.can);
  const isCoordinator = !loading && canGrant;
  const closed = useCity((c) => c.closed !== undefined);
  const canWrite = isCoordinator && !closed;

  const storeView = useStore((s) => s.view);
  const lanes = useStore((s) => s.lanes);
  const inspectorDid = useStore((s) => s.inspectorDid);
  const activeView = resolveZutalkView(sub, storeView, isCoordinator);

  const switchView = (next: ZutalkView): void => {
    actions.setView(next);
    if (canSyncZutalkAddress()) {
      go(zutalkViewPath(next), { replace: true });
    }
  };

  const openInspector = (did: string): void => {
    actions.setInspectorDid(did);
  };

  const rateMicros = liveQuota?.microsPerSecond ?? overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
  const baseMonthlyMicros = overview?.residentMonthlyMicros ?? DEFAULT_RESIDENT_MONTHLY_MICROS;
  const purseByCid = new Map<string, ZutalkGrantPurse>();
  if (liveQuota) {
    for (const p of liveQuota.grants) purseByCid.set(p.cid, p);
  }

  const accounts = isCoordinator
    ? buildAccountRows({
        residents,
        coordinators: coordinators ?? (isCoordinator && me !== "" ? [me] : []),
        grants,
        overview,
      })
    : [];
  const myGrants = loading || me === "" ? [] : grants.filter((g) => g.to === me);
  const liveOpenLanes = overview?.openLanes ?? accounts.reduce((sum, r) => sum + r.openLanes, 0);

  return (
    <main className="zt-main">
      <FloatingGlassDock
        activeView={activeView}
        isCoordinator={isCoordinator}
        accountsCount={accounts.length}
        liveOpenLanes={liveOpenLanes}
        lanes={lanes}
        onSelectView={switchView}
        onSetLanes={actions.setLanes}
        t={t}
      />

      {loading ? (
        <div className="zt-surface" data-surface="loading">
          <PersonalQuotaSurface
            loading
            title={title}
            me={me}
            isResident={isResident}
            isCoordinator={false}
            served={served}
            mine={mine}
            liveQuota={liveQuota}
            myGrants={[]}
            purseByCid={purseByCid}
            lanes={lanes}
            rateMicros={rateMicros}
            useName={useName}
            revoke={revoke}
            toast={toast}
            onRefresh={refresh}
            onSelectView={switchView}
            t={t}
          />
          <SectionSkeleton variant="rows" rows={3} label={title} />
        </div>
      ) : activeView === "client" ? (
        <div key="client" className="zt-surface" data-surface="client">
          <ClientBlueprintSurface me={me} go={go} t={t} />
        </div>
      ) : activeView === "pulse" && isCoordinator ? (
        <div key="pulse" className="zt-surface" data-surface="pulse">
          <CoordinatorPulseSurface
            residentsCount={residents.length}
            accounts={accounts}
            activeCents={activeCents}
            activeRecipients={activeRecipients}
            overview={overview}
            lanes={lanes}
            rateMicros={rateMicros}
            baseMonthlyMicros={baseMonthlyMicros}
            useName={useName}
            onOpenAccount={openInspector}
            onJumpAccounts={() => switchView("accounts")}
            t={t}
          />
        </div>
      ) : activeView === "accounts" && isCoordinator ? (
        <div key="accounts" className="zt-surface" data-surface="accounts">
          <CoordinatorAccountsSurface
            accounts={accounts}
            overviewLoaded={overview !== null}
            canWrite={canWrite}
            lanes={lanes}
            rateMicros={rateMicros}
            useStore={useStore}
            actions={actions}
            useName={useName}
            onOpenAccount={openInspector}
            t={t}
          />
        </div>
      ) : (
        <div key="quota" className="zt-surface" data-surface="quota">
          <PersonalQuotaSurface
            loading={false}
            title={title}
            me={me}
            isResident={isResident}
            isCoordinator={isCoordinator}
            served={served}
            mine={mine}
            liveQuota={liveQuota}
            myGrants={myGrants}
            purseByCid={purseByCid}
            lanes={lanes}
            rateMicros={rateMicros}
            useName={useName}
            revoke={revoke}
            toast={toast}
            onRefresh={refresh}
            onSelectView={switchView}
            t={t}
          />
        </div>
      )}

      {isCoordinator ? (
        <AccountInspectorSheet
          did={inspectorDid}
          accounts={accounts}
          overviewLoaded={overview !== null}
          canWrite={canWrite}
          lanes={lanes}
          rateMicros={rateMicros}
          purseByCid={purseByCid}
          sheetHost={sheetHost}
          useStore={useStore}
          actions={actions}
          useName={useName}
          grant={grant}
          revoke={revoke}
          toast={toast}
          t={t}
        />
      ) : null}
    </main>
  );
}

function FloatingGlassDock({
  activeView,
  isCoordinator,
  accountsCount,
  liveOpenLanes,
  lanes,
  onSelectView,
  onSetLanes,
  t,
}: {
  readonly activeView: ZutalkView;
  readonly isCoordinator: boolean;
  readonly accountsCount: number;
  readonly liveOpenLanes: number;
  readonly lanes: CaptionLanes;
  readonly onSelectView: (view: ZutalkView) => void;
  readonly onSetLanes: (lanes: CaptionLanes) => void;
  readonly t: T;
}): ReactNode {
  const items: readonly { readonly id: ZutalkView; readonly label: string; readonly badge?: string }[] = isCoordinator
    ? [
        { id: "quota", label: t("我的额度") },
        { id: "client", label: t("客户端") },
        { id: "pulse", label: t("全城用时"), ...(liveOpenLanes > 0 ? { badge: `${liveOpenLanes}` } : {}) },
        { id: "accounts", label: t("账号配额"), ...(accountsCount > 0 ? { badge: `${accountsCount}` } : {}) },
      ]
    : [
        { id: "quota", label: t("我的额度") },
        { id: "client", label: t("客户端") },
      ];

  const activeIdx = Math.max(
    0,
    items.findIndex((item) => item.id === activeView),
  );
  const laneIdx = lanes === 3 ? 1 : 0;
  const showLanes = activeView !== "client";

  return (
    <header className="zt-dock-wrap">
      <div className="zt-dock">
        <nav
          className="zt-view-nav"
          aria-label={t("功能界面")}
          style={cssVars({ "--zt-nav-count": items.length, "--zt-nav-idx": activeIdx })}
        >
          <span className="zt-glider zt-view-glider" aria-hidden />
          {items.map((item) => {
            const on = item.id === activeView;
            return (
              <button
                key={item.id}
                type="button"
                className={on ? "zt-view-btn is-on" : "zt-view-btn"}
                data-view={item.id}
                aria-current={on ? "page" : undefined}
                onClick={() => onSelectView(item.id)}
              >
                <span className="zt-view-lbl">{item.label}</span>
                {item.badge ? <span className="zt-view-badge">{item.badge}</span> : null}
              </button>
            );
          })}
        </nav>

        {showLanes ? (
          <fieldset className="zt-lanes" aria-label={t("字幕路数折算")} style={cssVars({ "--zt-lane-idx": laneIdx })}>
            <span className="zt-glider zt-lane-glider" aria-hidden />
            {LANE_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                className={lanes === option ? "zt-lane-btn is-on" : "zt-lane-btn"}
                aria-pressed={lanes === option}
                data-lanes={option}
                onClick={() => onSetLanes(option)}
              >
                <span>{option === 1 ? t("1–2 语") : t("3–4 语")}</span>
              </button>
            ))}
          </fieldset>
        ) : null}
      </div>
    </header>
  );
}

function PersonalQuotaSurface({
  loading,
  title,
  me,
  isResident,
  isCoordinator,
  served,
  mine,
  liveQuota,
  myGrants,
  purseByCid,
  lanes,
  rateMicros,
  useName,
  revoke,
  toast,
  onRefresh,
  onSelectView,
  t,
}: {
  readonly loading: boolean;
  readonly title: string;
  readonly me: string;
  readonly isResident: boolean;
  readonly isCoordinator: boolean;
  readonly served: boolean;
  readonly mine: ZutalkMine;
  readonly liveQuota: ZutalkLiveQuota | null;
  readonly myGrants: readonly ZutalkGrant[];
  readonly purseByCid: ReadonlyMap<string, ZutalkGrantPurse>;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly useName: StageProps["useName"];
  readonly revoke: StageProps["revoke"];
  readonly toast: StageProps["toast"];
  readonly onRefresh: (() => Promise<void>) | undefined;
  readonly onSelectView: (view: ZutalkView) => void;
  readonly t: T;
}): ReactNode {
  const [refreshing, setRefreshing] = useState(false);
  const effectiveResident = liveQuota?.isResident ?? isResident;
  const monthlyLimitMicros = liveQuota ? liveQuota.monthlyLimitMicros : effectiveResident ? DEFAULT_RESIDENT_MONTHLY_MICROS : 0;
  const monthlyUsedMicros = liveQuota ? liveQuota.monthlyUsedMicros : 0;
  const monthlyLeftMicros = liveQuota ? liveQuota.monthlyLeftMicros : monthlyLimitMicros;
  const grantTotalMicros = liveQuota ? liveQuota.grantTotalMicros : mine.cents * MICROS_PER_CENT;
  const grantUsedMicros = liveQuota ? liveQuota.grantUsedMicros : 0;
  const grantLeftMicros = liveQuota ? liveQuota.grantLeftMicros : grantTotalMicros;
  const totalLeftMicros = liveQuota ? liveQuota.leftMicros : monthlyLeftMicros + grantLeftMicros;
  const totalLimitMicros = liveQuota ? liveQuota.totalLimitMicros : monthlyLimitMicros + grantTotalMicros;

  const leftHours = microsToHours(totalLeftMicros, lanes, rateMicros);
  const monthlyLimitHours = microsToHours(monthlyLimitMicros, lanes, rateMicros);
  const monthlyLeftHours = microsToHours(monthlyLeftMicros, lanes, rateMicros);
  const grantLeftHours = microsToHours(grantLeftMicros, lanes, rateMicros);
  const defaultResidentHours = microsToHours(DEFAULT_RESIDENT_MONTHLY_MICROS, lanes, rateMicros);

  const horizon = buildHorizonScale({
    monthlyLeftMicros,
    grantLeftMicros,
    monthlyUsedMicros,
    grantUsedMicros,
    lanes,
    rateMicros,
  });

  const roleText =
    me === ""
      ? t("未登录")
      : isCoordinator
        ? t("协调者")
        : effectiveResident
          ? t("本城居民")
          : grantTotalMicros > 0
            ? t("专项受助")
            : t("访客");

  const handleRefresh = async (): Promise<void> => {
    if (!onRefresh || refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const keysMissing = liveQuota !== null && (!liveQuota.sttReady || !liveQuota.aiReady);

  return (
    <div className="zt-stack">
      <section className="zt-glass-card zt-hero-card">
        <div className="zt-swiss-head">
          <div className="zt-title-row">
            <h2>{t("我的字幕额度")}</h2>
            {!loading ? <span className="zt-role-pill">{roleText}</span> : null}
          </div>
          {!loading ? (
            <div className="zt-hero-meta">
              {liveQuota ? (
                served && onRefresh ? (
                  <button type="button" className="zt-ghost-btn" disabled={refreshing} onClick={() => void handleRefresh()}>
                    {refreshing ? t("同步中…") : t("刷新")}
                  </button>
                ) : null
              ) : me !== "" ? (
                <span className="zt-offline-pill">{t("本地估算")}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {loading ? (
          <SectionSkeleton variant="rows" rows={1} label={title} />
        ) : me === "" ? (
          <div className="zt-visitor-hero">
            <div className="zt-balance-main">
              <b>{t("{hours} 小时", { hours: formatHours(defaultResidentHours) })}</b>
              <span>
                {lanes === 1 ? t("每位本城居民每月默认享有的 1–2 语实时字幕时长") : t("每位本城居民每月默认享有的 3–4 语同传时长")}
              </span>
            </div>
            <SwissRuler ticks={horizon.ticks} t={t} />
            <div className="zt-visitor-actions">
              <p className="zt-muted">{t("登录本城身份后自动启用月度额度；外部访客可由协调者分配补充额度。")}</p>
              <button type="button" className="zt-action-link" onClick={() => onSelectView("client")}>
                {t("下载与连接客户端")}
              </button>
            </div>
          </div>
        ) : !effectiveResident && totalLimitMicros === 0 ? (
          <div className="zt-visitor-hero">
            <p className="zt-muted">{t("当前身份非本城居民且暂无有效补充额度，可联系本城协调者分配。")}</p>
            <button type="button" className="zt-action-link" onClick={() => onSelectView("client")}>
              {t("下载与连接客户端")}
            </button>
          </div>
        ) : (
          <>
            <div className="zt-balance-hero">
              <div className="zt-balance-main">
                <b>{t("{hours} 小时", { hours: formatHours(leftHours) })}</b>
                <span>{lanes === 1 ? t("当前按 1–2 语单路折算") : t("当前按 3–4 语三路同传折算")}</span>
              </div>
              <div className="zt-reset-stat">
                <span>{t("月度重置")}</span>
                <strong>{liveQuota ? fmt.date(liveQuota.monthResetsAt) : t("每月 1 日 UTC")}</strong>
              </div>
            </div>

            <div className="zt-horizon-block">
              <div className="zt-horizon-track" aria-hidden>
                <span className="zt-seg zt-seg-base" style={cssVars({ width: `${horizon.basePct}%` })} />
                <span className="zt-seg zt-seg-grant" style={cssVars({ width: `${horizon.grantPct}%` })} />
                <span className="zt-seg zt-seg-used" style={cssVars({ width: `${horizon.usedPct}%` })} />
              </div>
              <SwissRuler ticks={horizon.ticks} t={t} />
              <div className="zt-legend">
                <span>
                  <i className="zt-dot is-base" aria-hidden />
                  {t("月度额度")}
                </span>
                <span>
                  <i className="zt-dot is-grant" aria-hidden />
                  {t("补充额度")}
                </span>
                <span>
                  <i className="zt-dot is-used" aria-hidden />
                  {t("已用")}
                </span>
              </div>
            </div>

            <div className="zt-spec-grid">
              <div className="zt-spec-cell">
                <span className="zt-cell-label">{t("月度基础额度")}</span>
                <div className="zt-spec-val">
                  <strong>
                    {effectiveResident
                      ? t("{left} / {limit} 小时", { left: formatHours(monthlyLeftHours), limit: formatHours(monthlyLimitHours) })
                      : t("非居民无月度额度")}
                  </strong>
                  <span>{effectiveResident ? t("每月自动重置 · 优先扣减") : t("仅使用补充额度")}</span>
                </div>
                <div className="zt-hair-bar" aria-hidden>
                  <i className="is-base" style={cssVars({ width: `${meterPercent(monthlyLeftMicros, monthlyLimitMicros)}%` })} />
                </div>
              </div>

              <div className="zt-spec-cell">
                <span className="zt-cell-label">{t("补充额度")}</span>
                <div className="zt-spec-val">
                  <strong>{grantTotalMicros > 0 ? t("{hours} 小时", { hours: formatHours(grantLeftHours) }) : t("暂无补充")}</strong>
                  <span>
                    {mine.until > 0 ? t("有效至 {date} · 最早到期先扣", { date: fmt.date(mine.until) }) : t("超出月度额度后由协调者分配")}
                  </span>
                </div>
                <div className="zt-hair-bar" aria-hidden>
                  <i className="is-grant" style={cssVars({ width: `${meterPercent(grantLeftMicros, grantTotalMicros)}%` })} />
                </div>
              </div>
            </div>

            {keysMissing ? <p className="zt-warn-banner">{t("本城尚未配齐语音或 AI 密钥，请联系协调者配置。")}</p> : null}
          </>
        )}
      </section>

      {myGrants.length > 0 ? (
        <section className="zt-glass-card zt-voucher-section" aria-label={t("我的补充额度记录")}>
          <div className="zt-swiss-head">
            <h2>{t("我的补充额度记录")}</h2>
          </div>
          <div className="zt-list">
            {myGrants.map((item) => (
              <GrantRow
                key={item.id}
                item={item}
                canWrite={false}
                lanes={lanes}
                rateMicros={rateMicros}
                purse={item.cid ? purseByCid.get(item.cid) : undefined}
                useName={useName}
                revoke={revoke}
                toast={toast}
                t={t}
              />
            ))}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function SwissRuler({
  ticks,
  t,
}: {
  readonly ticks: readonly { readonly pct: number; readonly hours: number }[];
  readonly t: T;
}): ReactNode {
  return (
    <div className="zt-ruler" aria-hidden>
      {ticks.map((tick) => (
        <span key={tick.pct} className="zt-tick">
          <i />
          <em>{t("{h}h", { h: formatHours(tick.hours) })}</em>
        </span>
      ))}
    </div>
  );
}

function ClientBlueprintSurface({ me, go, t }: { readonly me: string; readonly go: StageProps["go"]; readonly t: T }): ReactNode {
  return (
    <div className="zt-stack">
      <section className="zt-glass-card zt-client-hero">
        <div className="zt-swiss-head">
          <h2>{t("ZuTalk 桌面客户端")}</h2>
          <span className="zt-offline-pill">macOS</span>
        </div>
        <p className="zt-client-lead">{t("实时多语字幕、会议录音与双语精修。用本城身份扫码登录后自动使用社区额度。")}</p>
        <div className="zt-client-cta-row">
          <a className="zt-dl" href={ZUTALK_RELEASE_URL} target="_blank" rel="noreferrer">
            {t("下载 macOS 版")}
          </a>
          {me !== "" ? (
            <button type="button" className="zt-ghost-btn" onClick={() => go("/give")}>
              {t("手机扫码连接新设备")}
            </button>
          ) : null}
        </div>
      </section>

      <section className="zt-step-grid" aria-label={t("三步接入流程")}>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">01</span>
          <h3>{t("安装并启动客户端")}</h3>
          <p>{t("下载最新 macOS 安装包拖入 Applications，未登录时也可直接作为本地录音机使用。")}</p>
        </article>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">02</span>
          <h3>{t("手机扫码绑定身份")}</h3>
          <p>{t("在客户端点击扫码登录，用已登录手机点开「连接新设备」对准二维码即可完成绑定。")}</p>
        </article>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">03</span>
          <h3>{t("选择活动字幕语言")}</h3>
          <p>{t("字幕窗选 1–2 种语言开启单路互译；选 3–4 种语言自动开启三路同传。")}</p>
        </article>
      </section>
    </div>
  );
}

function CoordinatorPulseSurface({
  residentsCount,
  accounts,
  activeCents,
  activeRecipients,
  overview,
  lanes,
  rateMicros,
  baseMonthlyMicros,
  useName,
  onOpenAccount,
  onJumpAccounts,
  t,
}: {
  readonly residentsCount: number;
  readonly accounts: readonly ZutalkAccountRow[];
  readonly activeCents: number;
  readonly activeRecipients: number;
  readonly overview: ZutalkOverview | null;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly baseMonthlyMicros: number;
  readonly useName: StageProps["useName"];
  readonly onOpenAccount: (did: string) => void;
  readonly onJumpAccounts: () => void;
  readonly t: T;
}): ReactNode {
  const baseHoursPerResident = microsToHours(baseMonthlyMicros, lanes, rateMicros);
  const liveSeconds = overview?.monthLiveSeconds ?? 0;
  const asyncSeconds = overview?.monthAsyncSeconds ?? 0;
  const totalSeconds = liveSeconds + asyncSeconds;
  const liveSharePct = totalSeconds > 0 ? Math.round((liveSeconds / totalSeconds) * 100) : 50;
  const asyncSharePct = totalSeconds > 0 ? 100 - liveSharePct : 50;

  const cityMonthlyCap = Math.max(1, residentsCount * baseMonthlyMicros);
  const cityMonthlyUsed = accounts.reduce((sum, r) => sum + r.monthlyUsedMicros, 0);
  const grantCap = Math.max(
    activeCents * MICROS_PER_CENT,
    accounts.reduce((sum, r) => sum + r.grantTotalMicros, 0),
  );
  const grantUsed = accounts.reduce((sum, r) => sum + r.grantUsedMicros, 0);

  const cityUsedHours = microsToHours(cityMonthlyUsed, lanes, rateMicros);
  const cityCapHours = microsToHours(residentsCount * baseMonthlyMicros, lanes, rateMicros);
  const grantUsedHours = microsToHours(grantUsed, lanes, rateMicros);
  const grantCapHours = microsToHours(grantCap, lanes, rateMicros);
  const activeGrantHours = microsToHours(activeCents * MICROS_PER_CENT, lanes, rateMicros);

  const ranked = accounts.filter(hasServiceUsage).slice(0, 6);
  const peaks = computeAccountPeaks(accounts);

  return (
    <div className="zt-stack">
      <section className="zt-pulse-kpis" aria-label={t("本城三项服务总览")}>
        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("每位居民月度额度")}</strong>
          <b>{t("{hours} 小时", { hours: formatHours(baseHoursPerResident) })}</b>
          <span>
            {overview
              ? t("{n} 位本城居民 · 本月 {active} 人活跃", {
                  n: fmt.number(residentsCount),
                  active: fmt.number(overview.monthActiveUsers),
                })
              : t("{n} 位本城居民", { n: fmt.number(residentsCount) })}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("实时字幕用时")}</strong>
          <b>{overview ? formatDuration(overview.monthLiveSeconds, t) : "—"}</b>
          <span>
            {overview
              ? overview.openLanes > 0
                ? t("当前 {lanes} 路实时进行中", { lanes: fmt.number(overview.openLanes) })
                : t("本月全城累计实时时长")
              : t("连接本城服务后显示实时用时")}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("录音转写与 AI")}</strong>
          <b>{overview ? formatDuration(overview.monthAsyncSeconds, t) : "—"}</b>
          <span>
            {overview ? t("AI 标题与精修 {calls} 次", { calls: fmt.number(overview.monthAiCalls) }) : t("连接本城服务后显示分项用时")}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("有效补充额度")}</strong>
          <b>{t("{hours} 小时", { hours: formatHours(activeGrantHours) })}</b>
          <span>{t("当前 {n} 位受助人", { n: fmt.number(activeRecipients) })}</span>
        </div>
      </section>

      {overview && (!overview.sttReady || !overview.aiReady) ? (
        <p className="zt-warn-banner" role="status">
          {t("本城服务密钥尚未配齐（语音转写：{stt}，AI 精修：{ai}），请前往本城服务设置配置。", {
            stt: overview.sttReady ? t("已就绪") : t("未配置"),
            ai: overview.aiReady ? t("已就绪") : t("未配置"),
          })}
        </p>
      ) : null}

      <section className="zt-chart-pair" aria-label={t("用时与水位结构")}>
        <div className="zt-glass-card zt-chart-card">
          <div className="zt-swiss-head">
            <h2>{t("服务用时构成")}</h2>
            <span className="zt-offline-pill">{formatDuration(totalSeconds, t)}</span>
          </div>
          <div className="zt-horizon-track" aria-hidden>
            <span className="zt-seg zt-seg-base" style={cssVars({ width: `${liveSharePct}%` })} />
            <span className="zt-seg zt-seg-grant" style={cssVars({ width: `${asyncSharePct}%` })} />
          </div>
          <div className="zt-split-stats">
            <div>
              <span>
                <i className="zt-dot is-base" aria-hidden />
                {t("实时字幕")} ({liveSharePct}%)
              </span>
              <strong>{formatDuration(liveSeconds, t)}</strong>
            </div>
            <div>
              <span>
                <i className="zt-dot is-grant" aria-hidden />
                {t("录音转写")} ({asyncSharePct}%)
              </span>
              <strong>{formatDuration(asyncSeconds, t)}</strong>
            </div>
          </div>
        </div>

        <div className="zt-glass-card zt-chart-card">
          <div className="zt-swiss-head">
            <h2>{t("额度池已用水位")}</h2>
          </div>
          <div className="zt-pool-bars">
            <div className="zt-pool-row">
              <div className="zt-pool-meta">
                <span>{t("全城居民月度额度")}</span>
                <code>{t("{used}h / {cap}h", { used: formatHours(cityUsedHours), cap: formatHours(cityCapHours) })}</code>
              </div>
              <div className="zt-hair-bar" aria-hidden>
                <i className="is-base" style={cssVars({ width: `${meterPercent(cityMonthlyUsed, cityMonthlyCap)}%` })} />
              </div>
            </div>

            <div className="zt-pool-row">
              <div className="zt-pool-meta">
                <span>{t("补充额度池")}</span>
                <code>{t("{used}h / {cap}h", { used: formatHours(grantUsedHours), cap: formatHours(grantCapHours) })}</code>
              </div>
              <div className="zt-hair-bar" aria-hidden>
                <i className="is-grant" style={cssVars({ width: `${meterPercent(grantUsed, grantCap)}%` })} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="zt-glass-card zt-rank-card" aria-label={t("活跃账号用时排行")}>
        <div className="zt-swiss-head">
          <h2>{t("本月活跃账号排行")}</h2>
          <button type="button" className="zt-ghost-btn" onClick={onJumpAccounts}>
            {t("查看全部账号")}
          </button>
        </div>

        {ranked.length > 0 ? (
          <div className="zt-rank-list">
            {ranked.map((row, idx) => (
              <RankedAccountBar
                key={row.did}
                rank={idx + 1}
                row={row}
                peaks={peaks}
                useName={useName}
                onOpen={() => onOpenAccount(row.did)}
                t={t}
              />
            ))}
          </div>
        ) : (
          <p className="zt-empty-inline">{t("本月暂无已结算的实时字幕或转写记录。")}</p>
        )}
      </section>
    </div>
  );
}

function RankedAccountBar({
  rank,
  row,
  peaks,
  useName,
  onOpen,
  t,
}: {
  readonly rank: number;
  readonly row: ZutalkAccountRow;
  readonly peaks: ReturnType<typeof computeAccountPeaks>;
  readonly useName: StageProps["useName"];
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const name = useName(row.did) ?? row.did;
  const livePct = meterPercent(row.liveSeconds, peaks.maxLiveSeconds);
  const asyncPct = meterPercent(row.asyncSeconds, peaks.maxAsyncSeconds);

  return (
    <div className="zt-rank-row">
      <span className="zt-idx">{String(rank).padStart(2, "0")}</span>
      <div className="zt-rank-who">
        <b dir="auto">{name}</b>
        <span>{shortDid(row.did)}</span>
      </div>
      <div className="zt-rank-bars">
        <div className="zt-rank-track" aria-hidden>
          <span className="zt-seg zt-seg-base" style={cssVars({ width: `${livePct}%` })} />
          <span className="zt-seg zt-seg-grant" style={cssVars({ width: `${Math.min(100 - livePct, asyncPct)}%` })} />
        </div>
        <span className="zt-rank-nums">
          {formatDuration(row.liveSeconds, t)} · {formatDuration(row.asyncSeconds, t)} · {t("{n} 次", { n: fmt.number(row.aiCalls) })}
        </span>
      </div>
      <button type="button" className="zt-manage-btn" onClick={onOpen}>
        {t("配额")}
      </button>
    </div>
  );
}

function CoordinatorAccountsSurface({
  accounts,
  overviewLoaded,
  canWrite,
  lanes,
  rateMicros,
  useStore,
  actions,
  useName,
  onOpenAccount,
  t,
}: {
  readonly accounts: readonly ZutalkAccountRow[];
  readonly overviewLoaded: boolean;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly useStore: StageProps["useStore"];
  readonly actions: StageProps["actions"];
  readonly useName: StageProps["useName"];
  readonly onOpenAccount: (did: string) => void;
  readonly t: T;
}): ReactNode {
  const query = useStore((s) => s.query);
  const accountFilter = useStore((s) => s.accountFilter);
  const trimmedQuery = query.trim();
  const needle = trimmedQuery.toLowerCase();

  const usedCount = accounts.filter(hasServiceUsage).length;
  const grantedCount = accounts.filter((r) => r.grantTotalMicros > 0 || r.grants.length > 0).length;
  const liveCount = accounts.filter((r) => r.openLanes > 0).length;
  const peaks = computeAccountPeaks(accounts);

  const exactExists = trimmedQuery !== "" && accounts.some((r) => r.did === trimmedQuery);
  const externalCandidateDid = canWrite && !exactExists && isGrantDid(trimmedQuery) ? trimmedQuery : null;

  const filtered = accounts.filter((row) => {
    if (accountFilter === "used" && !hasServiceUsage(row)) return false;
    if (accountFilter === "granted" && row.grantTotalMicros <= 0 && row.grants.length === 0) return false;
    if (accountFilter === "live" && row.openLanes <= 0) return false;
    return true;
  });

  const filters: readonly { readonly id: AccountFilter; readonly label: string }[] = [
    { id: "all", label: t("全部 ({n})", { n: fmt.number(accounts.length) }) },
    { id: "used", label: t("有用量 ({n})", { n: fmt.number(usedCount) }) },
    { id: "granted", label: t("含补充额度 ({n})", { n: fmt.number(grantedCount) }) },
    ...(liveCount > 0 ? [{ id: "live" as const, label: t("在线中 ({n})", { n: fmt.number(liveCount) }) }] : []),
  ];

  return (
    <section className="zt-accounts" aria-label={t("全部账号与配额")}>
      <div className="zt-glass-card zt-omnibox-card">
        <div className="zt-swiss-head">
          <h2>{t("全部账号与配额")}</h2>
          <fieldset className="zt-filters" aria-label={t("筛选账号")}>
            {filters.map((f) => (
              <button
                key={f.id}
                type="button"
                className={accountFilter === f.id ? "zt-filter-btn is-on" : "zt-filter-btn"}
                aria-pressed={accountFilter === f.id}
                onClick={() => actions.setAccountFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </fieldset>
        </div>

        <input
          type="search"
          className="zt-search"
          value={query}
          onChange={(e) => actions.setQuery(e.target.value)}
          placeholder={canWrite ? t("搜索居民昵称、DID，或直接粘贴外部访客 DID 分配额度…") : t("搜索账号昵称或 DID…")}
          aria-label={t("搜索账号或粘贴 DID")}
          dir="auto"
        />

        {externalCandidateDid ? (
          <div className="zt-external-card is-external-slot" data-did={externalCandidateDid}>
            <div className="zt-external-info">
              <span className="zt-acct-tag is-guest">{t("新外部访客")}</span>
              <code dir="ltr">{externalCandidateDid}</code>
            </div>
            <button type="button" className="zt-manage-btn is-primary" onClick={() => onOpenAccount(externalCandidateDid)}>
              {t("分配补充额度")}
            </button>
          </div>
        ) : null}
      </div>

      {filtered.length > 0 ? (
        <div className="zt-acct-list">
          {filtered.map((row) => (
            <AccountLedgerRow
              key={row.did}
              row={row}
              peaks={peaks}
              needle={needle}
              overviewLoaded={overviewLoaded}
              canWrite={canWrite}
              lanes={lanes}
              rateMicros={rateMicros}
              useName={useName}
              onOpen={() => onOpenAccount(row.did)}
              t={t}
            />
          ))}
        </div>
      ) : !externalCandidateDid ? (
        <p className="zt-empty">{t("暂无匹配的账号")}</p>
      ) : null}
    </section>
  );
}

function AccountLedgerRow({
  row,
  peaks,
  needle,
  overviewLoaded,
  canWrite,
  lanes,
  rateMicros,
  useName,
  onOpen,
  t,
}: {
  readonly row: ZutalkAccountRow;
  readonly peaks: ReturnType<typeof computeAccountPeaks>;
  readonly needle: string;
  readonly overviewLoaded: boolean;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly useName: StageProps["useName"];
  readonly onOpen: () => void;
  readonly t: T;
}): ReactNode {
  const name = useName(row.did) ?? row.did;
  if (needle !== "" && !name.toLowerCase().includes(needle) && !row.did.toLowerCase().includes(needle)) {
    return null;
  }

  const totalHours = microsToHours(row.totalLeftMicros, lanes, rateMicros);
  const baseHours = microsToHours(row.monthlyLeftMicros, lanes, rateMicros);
  const extraHours = microsToHours(row.grantLeftMicros, lanes, rateMicros);
  const extraTotalHours = microsToHours(row.grantTotalMicros, lanes, rateMicros);
  const activeGrantsCount = row.grants.filter((g) => g.active).length;

  const livePct = overviewLoaded ? meterPercent(row.liveSeconds, peaks.maxLiveSeconds) : 0;
  const asyncPct = overviewLoaded ? meterPercent(row.asyncSeconds, peaks.maxAsyncSeconds) : 0;
  const aiPct = overviewLoaded ? meterPercent(row.aiCalls, peaks.maxAiCalls) : 0;

  return (
    <article className="zt-glass-card zt-acct" data-did={row.did}>
      <div className="zt-acct-who">
        <div className="zt-acct-title">
          <b dir="auto">{name}</b>
          {row.coordinator ? (
            <span className="zt-acct-tag is-coord">{t("协调者")}</span>
          ) : row.resident ? (
            <span className="zt-acct-tag is-res">{t("居民")}</span>
          ) : (
            <span className="zt-acct-tag is-guest">{t("外部访客")}</span>
          )}
          {activeGrantsCount > 0 ? (
            <span className="zt-acct-tag is-grant">{t("补充 +{h}h", { h: formatHours(extraTotalHours) })}</span>
          ) : null}
          {row.openLanes > 0 ? <span className="zt-acct-tag is-live">{t("{n} 路实时中", { n: fmt.number(row.openLanes) })}</span> : null}
        </div>
        <span className="zt-acct-did" dir="ltr">
          {shortDid(row.did)}
        </span>
      </div>

      <div className="zt-acct-services">
        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("实时字幕")}</span>
            <b>{overviewLoaded ? formatDuration(row.liveSeconds, t) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-base" style={cssVars({ width: `${livePct}%` })} />
          </div>
        </div>

        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("录音转写")}</span>
            <b>{overviewLoaded ? formatDuration(row.asyncSeconds, t) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-grant" style={cssVars({ width: `${asyncPct}%` })} />
          </div>
        </div>

        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("AI 精修")}</span>
            <b>{overviewLoaded ? t("{n} 次", { n: fmt.number(row.aiCalls) }) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-guard" style={cssVars({ width: `${aiPct}%` })} />
          </div>
        </div>
      </div>

      <div className="zt-acct-right">
        <div className="zt-acct-rem">
          <b>{t("剩 {hours} 小时", { hours: formatHours(totalHours) })}</b>
          <span>
            {row.resident && row.grantLeftMicros > 0
              ? t("基础 {base}h + 补充 {extra}h", { base: formatHours(baseHours), extra: formatHours(extraHours) })
              : row.resident
                ? t("月度基础 {base}h", { base: formatHours(baseHours) })
                : t("补充额度 {extra}h", { extra: formatHours(extraHours) })}
          </span>
        </div>
        {canWrite || row.grants.length > 0 ? (
          <button type="button" className="zt-manage-btn" onClick={onOpen}>
            {row.grants.length > 0 ? t("配额 ({n})", { n: fmt.number(row.grants.length) }) : t("配额")}
          </button>
        ) : null}
      </div>
    </article>
  );
}

function AccountInspectorSheet({
  did,
  accounts,
  overviewLoaded,
  canWrite,
  lanes,
  rateMicros,
  purseByCid,
  sheetHost,
  useStore,
  actions,
  useName,
  grant,
  revoke,
  toast,
  t,
}: {
  readonly did: string;
  readonly accounts: readonly ZutalkAccountRow[];
  readonly overviewLoaded: boolean;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly purseByCid: ReadonlyMap<string, ZutalkGrantPurse>;
  readonly sheetHost: HTMLElement | null;
  readonly useStore: StageProps["useStore"];
  readonly actions: StageProps["actions"];
  readonly useName: StageProps["useName"];
  readonly grant: StageProps["grant"];
  readonly revoke: StageProps["revoke"];
  readonly toast: StageProps["toast"];
  readonly t: T;
}): ReactNode {
  const open = did !== "";
  const targetDid = did || "did:zu:placeholder";
  const resolvedName = useName(targetDid) ?? targetDid;
  const existing = accounts.find((r) => r.did === did);
  const row: ZutalkAccountRow = existing ?? {
    did,
    resident: false,
    coordinator: false,
    liveSeconds: 0,
    liveMicros: 0,
    asyncSeconds: 0,
    asyncMicros: 0,
    aiCalls: 0,
    openLanes: 0,
    lastUsedAt: 0,
    monthlyLimitMicros: 0,
    monthlyUsedMicros: 0,
    monthlyLeftMicros: 0,
    grantTotalMicros: 0,
    grantUsedMicros: 0,
    grantLeftMicros: 0,
    totalLeftMicros: 0,
    grants: [],
  };

  const grantHours = useStore((s) => s.grantHours);
  const days = useStore((s) => s.days);
  const [busy, setBusy] = useState(false);

  const parsedHours = Number(grantHours);
  const validHours = Number.isInteger(parsedHours) && parsedHours >= MIN_GRANT_HOURS && parsedHours <= MAX_GRANT_HOURS;
  const cents = validHours ? hoursToGrantCents(parsedHours, rateMicros) : 0;
  const validCents = validHours && cents >= MIN_GRANT_CENTS && cents <= MAX_GRANT_CENTS;
  const readyToSubmit = did !== "" && validCents && !busy;

  const oneLaneHours = microsToHours(cents * MICROS_PER_CENT, 1, rateMicros);
  const threeLaneHours = microsToHours(cents * MICROS_PER_CENT, 3, rateMicros);
  const totalLeftHours = microsToHours(row.totalLeftMicros, lanes, rateMicros);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!readyToSubmit) return;
    setBusy(true);
    try {
      await grant(did, cents, days);
    } catch (err) {
      toast(said(err), true);
    }
    setBusy(false);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) actions.setInspectorDid("");
      }}
      title={open ? resolvedName : t("账号配额")}
      {...(open ? { description: did } : {})}
      closeLabel={t("关闭")}
      container={sheetHost}
      className="zt-glass-sheet"
    >
      {open ? (
        <div className="zt-sheet-body" data-inspector-did={did}>
          <div className="zt-sheet-metrics">
            <div>
              <span>{t("实时字幕")}</span>
              <strong>{overviewLoaded ? formatDuration(row.liveSeconds, t) : "—"}</strong>
            </div>
            <div>
              <span>{t("录音转写")}</span>
              <strong>{overviewLoaded ? formatDuration(row.asyncSeconds, t) : "—"}</strong>
            </div>
            <div>
              <span>{t("AI 精修")}</span>
              <strong>{overviewLoaded ? t("{n} 次", { n: fmt.number(row.aiCalls) }) : "—"}</strong>
            </div>
            <div>
              <span>{t("当前可用")}</span>
              <strong>{t("{h} 小时", { h: formatHours(totalLeftHours) })}</strong>
            </div>
          </div>

          {canWrite ? (
            <form className="zt-compose" onSubmit={submit}>
              <div className="zt-compose-head">
                <strong>{t("追加补充额度")}</strong>
              </div>

              <div className="zt-fields">
                <div className="zt-field">
                  <span>{t("补充时长（小时）")}</span>
                  <div className="zt-chips">
                    {HOUR_PRESETS.map((preset) => {
                      const val = String(preset);
                      return (
                        <button
                          key={preset}
                          type="button"
                          className={grantHours === val ? "zt-chip is-on" : "zt-chip"}
                          onClick={() => actions.setGrantHours(val)}
                        >
                          {t("{h} 小时", { h: preset })}
                        </button>
                      );
                    })}
                    <input
                      type="number"
                      min={MIN_GRANT_HOURS}
                      max={MAX_GRANT_HOURS}
                      step={1}
                      value={grantHours}
                      onChange={(e) => actions.setGrantHours(e.target.value)}
                      aria-label={t("补充时长（小时）")}
                      className="zt-amount-input"
                    />
                  </div>
                </div>

                <div className="zt-field">
                  <span>{t("有效期")}</span>
                  <div className="zt-chips">
                    {DAY_PRESETS.map((d) => (
                      <button key={d} type="button" className={days === d ? "zt-chip is-on" : "zt-chip"} onClick={() => actions.setDays(d)}>
                        {t("{n} 天", { n: d })}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="zt-send">
                <span>
                  {validCents
                    ? t("1–2 语约 {h1} 小时 · 3–4 语同传约 {h3} 小时", {
                        h1: formatHours(oneLaneHours),
                        h3: formatHours(threeLaneHours),
                      })
                    : t("请输入 {min} 至 {max} 之间的整数小时", { min: MIN_GRANT_HOURS, max: MAX_GRANT_HOURS })}
                </span>
                <button type="submit" className="zt-submit" disabled={!readyToSubmit}>
                  {t("分配")}
                </button>
              </div>
            </form>
          ) : null}

          {row.grants.length > 0 ? (
            <div className="zt-drawer-grants">
              <span className="zt-drawer-label">{t("补充额度记录")}</span>
              <div className="zt-list">
                {row.grants.map((item) => (
                  <GrantRow
                    key={item.id}
                    item={item}
                    canWrite={canWrite}
                    lanes={lanes}
                    rateMicros={rateMicros}
                    purse={item.cid ? purseByCid.get(item.cid) : undefined}
                    useName={useName}
                    revoke={revoke}
                    toast={toast}
                    t={t}
                  />
                ))}
              </div>
            </div>
          ) : (
            <p className="zt-empty-inline">{t("该账号当前暂无补充额度记录。")}</p>
          )}
        </div>
      ) : null}
    </Sheet>
  );
}

function GrantRow({
  item,
  canWrite,
  lanes,
  rateMicros,
  purse,
  useName,
  revoke,
  toast,
  t,
}: {
  readonly item: ZutalkGrant;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly purse: ZutalkGrantPurse | undefined;
  readonly useName: StageProps["useName"];
  readonly revoke: StageProps["revoke"];
  readonly toast: StageProps["toast"];
  readonly t: T;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const byName = useName(item.by) ?? item.by;
  const leftMicros = purse ? purse.leftMicros : item.cents * MICROS_PER_CENT;
  const totalHours = microsToHours(item.cents * MICROS_PER_CENT, lanes, rateMicros);
  const leftHours = microsToHours(leftMicros, lanes, rateMicros);

  const confirmRevoke = async (): Promise<void> => {
    try {
      await revoke(item.id);
    } catch (err) {
      toast(said(err), true);
    }
    setAsking(false);
  };

  return (
    <article className={item.active ? "zt-row" : "zt-row is-expired"}>
      <div className="zt-row-main">
        <div className="zt-row-who">
          <span className="zt-badge">{t("+{h} 小时", { h: formatHours(totalHours) })}</span>
          {purse && purse.usedMicros > 0 ? (
            <span className="zt-hours">{t("剩 {hours} 小时", { hours: formatHours(leftHours) })}</span>
          ) : null}
          {!item.active ? <span className="zt-expired">{t("已到期")}</span> : null}
        </div>
        <div className="zt-row-meta">
          <span>
            {t("有效至 {date}", { date: fmt.date(item.until) })} · {byName} · {fmt.stamp(item.at)}
          </span>
          <Unsent pending={item.pending} />
          {canWrite && item.mineToRevoke && !asking ? (
            <button type="button" className="zt-off" onClick={() => setAsking(true)}>
              {t("撤回")}
            </button>
          ) : null}
        </div>
      </div>
      {asking ? (
        <div className="zt-ask" role="alertdialog" aria-label={t("撤回这笔额度？")}>
          <span>{t("撤回这笔额度？")}</span>
          <button type="button" className="zt-off" data-yes onClick={() => void confirmRevoke()}>
            {t("撤回")}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {t("取消")}
          </button>
        </div>
      ) : null}
    </article>
  );
}
