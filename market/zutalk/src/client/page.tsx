import type { ActionOutcome } from "@pol/app-kit";
import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type CSSProperties, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { GrantZutalkOutput, RefreshZutalkOutput, RevokeZutalkOutput, SaveToArchiveInput, SaveToArchiveOutput } from "../commands.ts";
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
  readonly grant: (to: string, cents: number, days: number) => Promise<ActionOutcome<GrantZutalkOutput>>;
  readonly revoke: (id: string) => Promise<ActionOutcome<RevokeZutalkOutput>>;
  readonly refresh?: (() => Promise<ActionOutcome<RefreshZutalkOutput>>) | undefined;
  readonly saveToArchive?: ((input: SaveToArchiveInput) => Promise<ActionOutcome<SaveToArchiveOutput>>) | undefined;
  backTo(fallback: InternalRoute): InternalRoute;
}

export type ZutalkProps = MainProps<ZutalkFace, "zutalk"> & ZutalkStoreProps;
type T = ZutalkProps["t"];

const HOUR_PRESETS: readonly number[] = [10, 20, 50, 100];
const DAY_PRESETS: readonly number[] = [30, 90, 180, 365];
const LANE_OPTIONS: readonly CaptionLanes[] = [1, 3];

export function formatHours(hours: number): string {
  if (!Number.isFinite(hours) || hours <= 0) return "0";
  if (hours < 0.1) return "<0.1";
  const rounded = Math.round(hours * 10) / 10;
  if (rounded >= 100 || Number.isInteger(rounded)) return fmt.number(Math.round(rounded));
  return rounded.toFixed(1);
}

export function formatDuration(seconds: number, t: T): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  if (safe === 0) return t("0m");
  if (safe < 60) return t("{s}s", { s: fmt.number(safe) });
  if (safe < 3600) return t("{m}m", { m: fmt.number(Math.max(1, Math.round(safe / 60))) });
  let hours = Math.floor(safe / 3600);
  let mins = Math.round((safe % 3600) / 60);
  if (mins === 60) {
    hours += 1;
    mins = 0;
  }
  return mins === 0
    ? t("{h}h", { $ctx: "hours, spelled out", h: fmt.number(hours) })
    : t("{h}h {m}m", { h: fmt.number(hours), m: fmt.number(mins) });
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
  saveToArchive,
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
  const plain = <PageBar title={title} picture={null} back={{ label: back === "/" ? t("Back to home") : t("Back"), go: () => go(back) }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-stoa", color: "green" } } }, { fallback: plain });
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
          <p className="zt-empty">{t("No city here yet")}</p>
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
            saveToArchive={saveToArchive}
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
  | "sub"
  | "useDesk"
  | "useStore"
  | "actions"
  | "useCity"
  | "useName"
  | "go"
  | "grant"
  | "revoke"
  | "refresh"
  | "saveToArchive"
  | "toast"
  | "t"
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
  saveToArchive,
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
          <ClientBlueprintSurface me={me} go={go} saveToArchive={saveToArchive} toast={toast} t={t} />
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
        { id: "quota", label: t("My quota") },
        { id: "client", label: t("Client") },
        { id: "pulse", label: t("City usage"), ...(liveOpenLanes > 0 ? { badge: `${liveOpenLanes}` } : {}) },
        { id: "accounts", label: t("Accounts"), ...(accountsCount > 0 ? { badge: `${accountsCount}` } : {}) },
      ]
    : [
        { id: "quota", label: t("My quota") },
        { id: "client", label: t("Client") },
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
        <nav className="zt-view-nav" aria-label={t("Views")} style={cssVars({ "--zt-nav-count": items.length, "--zt-nav-idx": activeIdx })}>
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
          <fieldset className="zt-lanes" aria-label={t("Caption stream rate")} style={cssVars({ "--zt-lane-idx": laneIdx })}>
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
                <span>{option === 1 ? t("1–2 langs") : t("3–4 langs")}</span>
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
  readonly onRefresh: StageProps["refresh"];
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
      ? t("Signed out")
      : isCoordinator
        ? t("Coordinator")
        : effectiveResident
          ? t("Residents")
          : grantTotalMicros > 0
            ? t("Grant holder")
            : t("Guest");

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
            <h2>{t("My caption quota")}</h2>
            {!loading ? <span className="zt-role-pill">{roleText}</span> : null}
          </div>
          {!loading ? (
            <div className="zt-hero-meta">
              {liveQuota ? (
                served && onRefresh ? (
                  <button type="button" className="zt-ghost-btn" disabled={refreshing} onClick={() => void handleRefresh()}>
                    {refreshing ? t("Syncing…") : t("Refresh")}
                  </button>
                ) : null
              ) : me !== "" ? (
                <span className="zt-offline-pill">{t("Local estimate")}</span>
              ) : null}
            </div>
          ) : null}
        </div>

        {loading ? (
          <SectionSkeleton variant="rows" rows={1} label={title} />
        ) : me === "" ? (
          <div className="zt-visitor-hero">
            <div className="zt-balance-main">
              <b>{t("{hours} hr", { hours: formatHours(defaultResidentHours) })}</b>
              <span>
                {lanes === 1
                  ? t("Default monthly 1–2 language live-caption allowance per resident")
                  : t("Default monthly 3–4 language interpretation allowance per resident")}
              </span>
            </div>
            <SwissRuler ticks={horizon.ticks} t={t} />
            <div className="zt-visitor-actions">
              <p className="zt-muted">
                {t(
                  "Sign in with your city identity to activate monthly quota; external guests can receive extra allocations from coordinators.",
                )}
              </p>
              <button type="button" className="zt-action-link" onClick={() => onSelectView("client")}>
                {t("Download & pair client")}
              </button>
            </div>
          </div>
        ) : !effectiveResident && totalLimitMicros === 0 ? (
          <div className="zt-visitor-hero">
            <p className="zt-muted">
              {t("You are not a city resident and have no active extra quota. Ask a coordinator for an allocation.")}
            </p>
            <button type="button" className="zt-action-link" onClick={() => onSelectView("client")}>
              {t("Download & pair client")}
            </button>
          </div>
        ) : (
          <>
            <div className="zt-balance-hero">
              <div className="zt-balance-main">
                <b>{t("{hours} hr", { hours: formatHours(leftHours) })}</b>
                <span>{lanes === 1 ? t("Shown at 1–2 language single-stream rate") : t("Shown at 3–4 language 3-stream rate")}</span>
              </div>
              <div className="zt-reset-stat">
                <span>{t("Monthly reset")}</span>
                <strong>{liveQuota ? fmt.date(liveQuota.monthResetsAt) : t("1st of month UTC")}</strong>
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
                  {t("Monthly base")}
                </span>
                <span>
                  <i className="zt-dot is-grant" aria-hidden />
                  {t("Extra quota")}
                </span>
                <span>
                  <i className="zt-dot is-used" aria-hidden />
                  {t("Used")}
                </span>
              </div>
            </div>

            <div className="zt-spec-grid">
              <div className="zt-spec-cell">
                <span className="zt-cell-label">{t("Monthly base quota")}</span>
                <div className="zt-spec-val">
                  <strong>
                    {effectiveResident
                      ? t("{left} / {limit} hr", { left: formatHours(monthlyLeftHours), limit: formatHours(monthlyLimitHours) })
                      : t("No resident monthly base")}
                  </strong>
                  <span>{effectiveResident ? t("Resets monthly · used first") : t("Draws from extra quota only")}</span>
                </div>
                <div className="zt-hair-bar" aria-hidden>
                  <i className="is-base" style={cssVars({ width: `${meterPercent(monthlyLeftMicros, monthlyLimitMicros)}%` })} />
                </div>
              </div>

              <div className="zt-spec-cell">
                <span className="zt-cell-label">{t("Extra quota")}</span>
                <div className="zt-spec-val">
                  <strong>{grantTotalMicros > 0 ? t("{hours} hr", { hours: formatHours(grantLeftHours) }) : t("None")}</strong>
                  <span>
                    {mine.until > 0
                      ? t("Until {date} · soonest-expiring first", { date: fmt.date(mine.until) })
                      : t("Allocated by coordinators beyond monthly base")}
                  </span>
                </div>
                <div className="zt-hair-bar" aria-hidden>
                  <i className="is-grant" style={cssVars({ width: `${meterPercent(grantLeftMicros, grantTotalMicros)}%` })} />
                </div>
              </div>
            </div>

            {keysMissing ? <p className="zt-warn-banner">{t("Speech or AI keys aren’t set up for this city yet.")}</p> : null}
          </>
        )}
      </section>

      {myGrants.length > 0 ? (
        <section className="zt-glass-card zt-voucher-section" aria-label={t("My extra quota grants")}>
          <div className="zt-swiss-head">
            <h2>{t("My extra quota grants")}</h2>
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

function ClientBlueprintSurface({
  me,
  go,
  saveToArchive,
  toast,
  t,
}: {
  readonly me: string;
  readonly go: StageProps["go"];
  readonly saveToArchive?: ZutalkFace["saveToArchive"];
  readonly toast: StageProps["toast"];
  readonly t: T;
}): ReactNode {
  const [jobId, setJobId] = useState("");
  const [title, setTitle] = useState("");
  const [isPrivate, setIsPrivate] = useState(true);
  const [saving, setSaving] = useState(false);

  const handleSaveToArchive = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!saveToArchive || saving) return;
    const cleanJob = jobId.trim();
    if (!cleanJob) return;
    setSaving(true);
    try {
      const res = await saveToArchive({
        job: cleanJob,
        ...(title.trim() ? { title: title.trim() } : {}),
        private: isPrivate,
      });
      if (!res.ok) {
        toast(res.error.messageKey, true);
        return;
      }
      go(res.data.demosHref as InternalRoute);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="zt-stack">
      <section className="zt-glass-card zt-client-hero">
        <div className="zt-swiss-head">
          <h2>{t("ZuTalk for macOS")}</h2>
          <span className="zt-offline-pill">macOS</span>
        </div>
        <p className="zt-client-lead">
          {t(
            "Live multilingual captions, meeting recordings, and bilingual polish. Pair with your city identity QR code to use community quota.",
          )}
        </p>
        <div className="zt-client-cta-row">
          <a className="zt-dl" href={ZUTALK_RELEASE_URL} target="_blank" rel="noreferrer">
            {t("Download for macOS")}
          </a>
          {me !== "" ? (
            <button type="button" className="zt-ghost-btn" onClick={() => go("/give")}>
              {t("Pair a new device via QR")}
            </button>
          ) : null}
        </div>
      </section>

      {saveToArchive && me !== "" ? (
        <section className="zt-glass-card">
          <form onSubmit={(e) => void handleSaveToArchive(e)}>
            <div className="zt-swiss-head">
              <h2>{t("Archive")}</h2>
              <span className="zt-offline-pill">{isPrivate ? t("Private") : t("Public")}</span>
            </div>
            <div className="zt-client-cta-row">
              <input
                type="text"
                className="zt-input"
                value={jobId}
                onChange={(e) => setJobId(e.currentTarget.value)}
                placeholder="ZuTalk job ID"
                disabled={saving}
              />
              <input
                type="text"
                className="zt-input"
                value={title}
                onChange={(e) => setTitle(e.currentTarget.value)}
                placeholder={t("Title")}
                disabled={saving}
              />
              <label>
                <input type="checkbox" checked={isPrivate} onChange={(e) => setIsPrivate(e.currentTarget.checked)} disabled={saving} />{" "}
                {t("Private")}
              </label>
              <button type="submit" className="zt-dl" disabled={saving || !jobId.trim()}>
                {saving ? t("Saving…") : t("Save")}
              </button>
            </div>
          </form>
        </section>
      ) : null}

      <section className="zt-step-grid" aria-label={t("Three-step setup")}>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">01</span>
          <h3>{t("Install & launch client")}</h3>
          <p>{t("Drag the macOS installer into Applications; works offline as a local recorder even before signing in.")}</p>
        </article>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">02</span>
          <h3>{t("Pair your city identity")}</h3>
          <p>{t("Choose QR sign-in in the app and scan with Connect new device on your signed-in phone.")}</p>
        </article>
        <article className="zt-glass-card zt-step-card">
          <span className="zt-idx">03</span>
          <h3>{t("Choose caption languages")}</h3>
          <p>{t("Selecting 1–2 languages opens a single bilingual stream; 3–4 languages open 3 concurrent interpretation lanes.")}</p>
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
      <section className="zt-pulse-kpis" aria-label={t("City service usage")}>
        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("Monthly per resident")}</strong>
          <b>{t("{hours} hr", { hours: formatHours(baseHoursPerResident) })}</b>
          <span>
            {overview
              ? t("{n} residents · {active} active this month", {
                  n: fmt.number(residentsCount),
                  active: fmt.number(overview.monthActiveUsers),
                })
              : t("{n} residents", { n: fmt.number(residentsCount) })}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("Live captions time")}</strong>
          <b>{overview ? formatDuration(overview.monthLiveSeconds, t) : "—"}</b>
          <span>
            {overview
              ? overview.openLanes > 0
                ? t("{lanes} live lanes active now", { lanes: fmt.number(overview.openLanes) })
                : t("Cumulative live caption time this month")
              : t("Connect to city service for live usage")}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("Audio STT & AI")}</strong>
          <b>{overview ? formatDuration(overview.monthAsyncSeconds, t) : "—"}</b>
          <span>
            {overview
              ? t("{calls} AI title & polish calls", { calls: fmt.number(overview.monthAiCalls) })
              : t("Connect to city service for per-service times")}
          </span>
        </div>

        <div className="zt-glass-card zt-kpi-cell">
          <strong>{t("Active extra quota")}</strong>
          <b>{t("{hours} hr", { hours: formatHours(activeGrantHours) })}</b>
          <span>{t("{n} active recipients", { n: fmt.number(activeRecipients) })}</span>
        </div>
      </section>

      {overview && (!overview.sttReady || !overview.aiReady) ? (
        <p className="zt-warn-banner" role="status">
          {t("City service keys are incomplete (Speech STT: {stt}, AI polish: {ai}); configure them in city service settings.", {
            stt: overview.sttReady ? t("ready") : t("missing"),
            ai: overview.aiReady ? t("ready") : t("missing"),
          })}
        </p>
      ) : null}

      <section className="zt-chart-pair" aria-label={t("Usage & pool utilization")}>
        <div className="zt-glass-card zt-chart-card">
          <div className="zt-swiss-head">
            <h2>{t("Service time breakdown")}</h2>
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
                {t("Live captions")} ({liveSharePct}%)
              </span>
              <strong>{formatDuration(liveSeconds, t)}</strong>
            </div>
            <div>
              <span>
                <i className="zt-dot is-grant" aria-hidden />
                {t("Audio STT")} ({asyncSharePct}%)
              </span>
              <strong>{formatDuration(asyncSeconds, t)}</strong>
            </div>
          </div>
        </div>

        <div className="zt-glass-card zt-chart-card">
          <div className="zt-swiss-head">
            <h2>{t("Quota pool utilization")}</h2>
          </div>
          <div className="zt-pool-bars">
            <div className="zt-pool-row">
              <div className="zt-pool-meta">
                <span>{t("City resident monthly pool")}</span>
                <code>{t("{used}h / {cap}h", { used: formatHours(cityUsedHours), cap: formatHours(cityCapHours) })}</code>
              </div>
              <div className="zt-hair-bar" aria-hidden>
                <i className="is-base" style={cssVars({ width: `${meterPercent(cityMonthlyUsed, cityMonthlyCap)}%` })} />
              </div>
            </div>

            <div className="zt-pool-row">
              <div className="zt-pool-meta">
                <span>{t("Extra quota pool")}</span>
                <code>{t("{used}h / {cap}h", { used: formatHours(grantUsedHours), cap: formatHours(grantCapHours) })}</code>
              </div>
              <div className="zt-hair-bar" aria-hidden>
                <i className="is-grant" style={cssVars({ width: `${meterPercent(grantUsed, grantCap)}%` })} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="zt-glass-card zt-rank-card" aria-label={t("Active account ranking")}>
        <div className="zt-swiss-head">
          <h2>{t("Top active accounts this month")}</h2>
          <button type="button" className="zt-ghost-btn" onClick={onJumpAccounts}>
            {t("View all accounts")}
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
          <p className="zt-empty-inline">{t("No settled live-caption or audio transcription sessions this month yet.")}</p>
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
          {formatDuration(row.liveSeconds, t)} · {formatDuration(row.asyncSeconds, t)} · {t("{n} calls", { n: fmt.number(row.aiCalls) })}
        </span>
      </div>
      <button type="button" className="zt-manage-btn" onClick={onOpen}>
        {t("Quota")}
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
    { id: "all", label: t("All ({n})", { n: fmt.number(accounts.length) }) },
    { id: "used", label: t("Active usage ({n})", { n: fmt.number(usedCount) }) },
    { id: "granted", label: t("With grants ({n})", { n: fmt.number(grantedCount) }) },
    ...(liveCount > 0 ? [{ id: "live" as const, label: t("Live now ({n})", { n: fmt.number(liveCount) }) }] : []),
  ];

  return (
    <section className="zt-accounts" aria-label={t("All accounts & quotas")}>
      <div className="zt-glass-card zt-omnibox-card">
        <div className="zt-swiss-head">
          <h2>{t("All accounts & quotas")}</h2>
          <fieldset className="zt-filters" aria-label={t("Filter accounts")}>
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
          placeholder={
            canWrite ? t("Search by name or DID, or paste an external guest DID to allocate quota…") : t("Search account name or DID…")
          }
          aria-label={t("Search accounts or paste DID")}
          dir="auto"
        />

        {externalCandidateDid ? (
          <div className="zt-external-card is-external-slot" data-did={externalCandidateDid}>
            <div className="zt-external-info">
              <span className="zt-acct-tag is-guest">{t("New external guest")}</span>
              <code dir="ltr">{externalCandidateDid}</code>
            </div>
            <button type="button" className="zt-manage-btn is-primary" onClick={() => onOpenAccount(externalCandidateDid)}>
              {t("Allocate extra quota")}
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
        <p className="zt-empty">{t("No matching accounts")}</p>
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
            <span className="zt-acct-tag is-coord">{t("Coordinator")}</span>
          ) : row.resident ? (
            <span className="zt-acct-tag is-res">{t("Resident")}</span>
          ) : (
            <span className="zt-acct-tag is-guest">{t("External guest")}</span>
          )}
          {activeGrantsCount > 0 ? (
            <span className="zt-acct-tag is-grant">{t("Extra +{h}h", { h: formatHours(extraTotalHours) })}</span>
          ) : null}
          {row.openLanes > 0 ? <span className="zt-acct-tag is-live">{t("{n} live", { n: fmt.number(row.openLanes) })}</span> : null}
        </div>
        <span className="zt-acct-did" dir="ltr">
          {shortDid(row.did)}
        </span>
      </div>

      <div className="zt-acct-services">
        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("Live captions")}</span>
            <b>{overviewLoaded ? formatDuration(row.liveSeconds, t) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-base" style={cssVars({ width: `${livePct}%` })} />
          </div>
        </div>

        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("Audio STT")}</span>
            <b>{overviewLoaded ? formatDuration(row.asyncSeconds, t) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-grant" style={cssVars({ width: `${asyncPct}%` })} />
          </div>
        </div>

        <div className="zt-svc-cell">
          <div className="zt-svc-top">
            <span>{t("AI polish")}</span>
            <b>{overviewLoaded ? t("{n} calls", { n: fmt.number(row.aiCalls) }) : "—"}</b>
          </div>
          <div className="zt-hair-bar" aria-hidden>
            <i className="is-guard" style={cssVars({ width: `${aiPct}%` })} />
          </div>
        </div>
      </div>

      <div className="zt-acct-right">
        <div className="zt-acct-rem">
          <b>{t("{hours} hr left", { hours: formatHours(totalHours) })}</b>
          <span>
            {row.resident && row.grantLeftMicros > 0
              ? t("Base {base}h + extra {extra}h", { base: formatHours(baseHours), extra: formatHours(extraHours) })
              : row.resident
                ? t("Monthly base {base}h", { base: formatHours(baseHours) })
                : t("Extra {extra}h", { extra: formatHours(extraHours) })}
          </span>
        </div>
        {canWrite || row.grants.length > 0 ? (
          <button type="button" className="zt-manage-btn" onClick={onOpen}>
            {row.grants.length > 0 ? t("Quota ({n})", { n: fmt.number(row.grants.length) }) : t("Quota")}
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
    const res = await grant(did, cents, days);
    if (!res.ok) toast(res.error.messageKey, true);
    setBusy(false);
  };

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) actions.setInspectorDid("");
      }}
      title={open ? resolvedName : t("Accounts")}
      {...(open ? { description: did } : {})}
      closeLabel={t("Close")}
      container={sheetHost}
      className="zt-glass-sheet"
    >
      {open ? (
        <div className="zt-sheet-body" data-inspector-did={did}>
          <div className="zt-sheet-metrics">
            <div>
              <span>{t("Live captions")}</span>
              <strong>{overviewLoaded ? formatDuration(row.liveSeconds, t) : "—"}</strong>
            </div>
            <div>
              <span>{t("Audio STT")}</span>
              <strong>{overviewLoaded ? formatDuration(row.asyncSeconds, t) : "—"}</strong>
            </div>
            <div>
              <span>{t("AI polish")}</span>
              <strong>{overviewLoaded ? t("{n} calls", { n: fmt.number(row.aiCalls) }) : "—"}</strong>
            </div>
            <div>
              <span>{t("Available now")}</span>
              <strong>{t("{h}h", { $ctx: "hours, spelled out", h: formatHours(totalLeftHours) })}</strong>
            </div>
          </div>

          {canWrite ? (
            <form className="zt-compose" onSubmit={submit}>
              <div className="zt-compose-head">
                <strong>{t("Add extra quota")}</strong>
              </div>

              <div className="zt-fields">
                <div className="zt-field">
                  <span>{t("Extra hours")}</span>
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
                          {t("{h}h", { $ctx: "hours, spelled out", h: preset })}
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
                      aria-label={t("Extra hours")}
                      className="zt-amount-input"
                    />
                  </div>
                </div>

                <div className="zt-field">
                  <span>{t("Valid for")}</span>
                  <div className="zt-chips">
                    {DAY_PRESETS.map((d) => (
                      <button key={d} type="button" className={days === d ? "zt-chip is-on" : "zt-chip"} onClick={() => actions.setDays(d)}>
                        {t("{n} days", { n: d })}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="zt-send">
                <span>
                  {validCents
                    ? t("~{h1} hr for 1–2 langs · ~{h3} hr for 3–4 langs", {
                        h1: formatHours(oneLaneHours),
                        h3: formatHours(threeLaneHours),
                      })
                    : t("Enter whole hours between {min} and {max}", { min: MIN_GRANT_HOURS, max: MAX_GRANT_HOURS })}
                </span>
                <button type="submit" className="zt-submit" disabled={!readyToSubmit}>
                  {t("Allocate")}
                </button>
              </div>
            </form>
          ) : null}

          {row.grants.length > 0 ? (
            <div className="zt-drawer-grants">
              <span className="zt-drawer-label">{t("Extra quota history")}</span>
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
            <p className="zt-empty-inline">{t("No extra quota allocations recorded for this account yet.")}</p>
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
    const res = await revoke(item.id);
    if (!res.ok) toast(res.error.messageKey, true);
    setAsking(false);
  };

  return (
    <article className={item.active ? "zt-row" : "zt-row is-expired"}>
      <div className="zt-row-main">
        <div className="zt-row-who">
          <span className="zt-badge">{t("+{h} hr", { h: formatHours(totalHours) })}</span>
          {purse && purse.usedMicros > 0 ? (
            <span className="zt-hours">{t("{hours} hr left", { hours: formatHours(leftHours) })}</span>
          ) : null}
          {!item.active ? <span className="zt-expired">{t("Expired")}</span> : null}
        </div>
        <div className="zt-row-meta">
          <span>
            {t("Until {date}", { date: fmt.date(item.until) })} · {byName} · {fmt.stamp(item.at)}
          </span>
          <Unsent pending={item.pending} />
          {canWrite && item.mineToRevoke && !asking ? (
            <button type="button" className="zt-off" onClick={() => setAsking(true)}>
              {t("Withdraw")}
            </button>
          ) : null}
        </div>
      </div>
      {asking ? (
        <div className="zt-ask" role="alertdialog" aria-label={t("Withdraw this allocation?")}>
          <span>{t("Withdraw this allocation?")}</span>
          <button type="button" className="zt-off" data-yes onClick={() => void confirmRevoke()}>
            {t("Withdraw")}
          </button>
          <button type="button" onClick={() => setAsking(false)}>
            {t("Cancel")}
          </button>
        </div>
      ) : null}
    </article>
  );
}
