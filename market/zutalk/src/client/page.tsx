import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import { type FormEvent, type ReactNode, useState } from "react";
import {
  type AccountFilter,
  buildAccountRows,
  type CaptionLanes,
  DEFAULT_MICROS_PER_SECOND,
  DEFAULT_RESIDENT_MONTHLY_MICROS,
  estimateHours,
  MAX_GRANT_CENTS,
  MICROS_PER_CENT,
  MIN_GRANT_CENTS,
  microsToHours,
  ZUTALK_RELEASE_URL,
  type ZutalkAccountRow,
  type ZutalkDesk,
  type ZutalkGrant,
  type ZutalkGrantPurse,
  type ZutalkLiveQuota,
  type ZutalkMine,
  type ZutalkModel,
  type ZutalkOverview,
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

const AMOUNT_PRESETS: readonly number[] = [500, 1000, 2500, 5000];
const DAY_PRESETS: readonly number[] = [30, 90, 180, 365];
const LANE_OPTIONS: readonly CaptionLanes[] = [1, 3];

/** Formats integer cents as USD (`$5` for whole dollars, `$3.60` otherwise). */
export function formatUsd(cents: number): string {
  const safe = Math.max(0, Math.round(cents));
  const whole = Math.floor(safe / 100);
  const rem = safe % 100;
  return rem === 0 ? `$${fmt.number(whole)}` : `$${fmt.number(whole)}.${String(rem).padStart(2, "0")}`;
}

/** Formats micro-dollars as USD rounded to the nearest cent. */
export function formatMicrosUsd(micros: number): string {
  return formatUsd(Math.round(Math.max(0, micros) / MICROS_PER_CENT));
}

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

function meterPercent(left: number, limit: number): number {
  if (limit <= 0 || left <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((left / limit) * 100)));
}

function hasServiceUsage(row: ZutalkAccountRow): boolean {
  return row.liveSeconds > 0 || row.asyncSeconds > 0 || row.aiCalls > 0 || row.openLanes > 0 || row.monthlyUsedMicros > 0;
}

export function ZutalkPage({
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
  const city = useDesk((d) => d.city);
  const deskLoaded = useDesk((d) => d.loaded !== false);
  const ready = useCity((c) => c.loaded);
  const title = useApps((apps) => apps.find((a) => a.name === "zutalk")?.title ?? "ZuTalk");
  const back = backTo("/");
  const plain = <PageBar title={title} picture={null} back={{ label: back === "/" ? t("返回桌面") : t("返回"), go: () => go(back) }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { app: { icon: "a-caption", color: "green" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  return (
    <div className="frame zt-frame">
      {bar}
      {line}
      <div className="zt">
        {!city && ready && deskLoaded ? (
          <p className="zt-empty">{t("暂无所在的城")}</p>
        ) : (
          <DeskPart
            loading={!city}
            title={title}
            useDesk={useDesk}
            useStore={useStore}
            actions={actions}
            useCity={useCity}
            useName={useName}
            grant={grant}
            revoke={revoke}
            refresh={refresh}
            toast={toast}
            t={t}
          />
        )}
      </div>
    </div>
  );
}

type Parts = Pick<ZutalkProps, "useDesk" | "useStore" | "actions" | "useCity" | "useName" | "grant" | "revoke" | "refresh" | "toast" | "t">;

function DeskPart({
  loading,
  title,
  useDesk,
  useStore,
  actions,
  useCity,
  useName,
  grant,
  revoke,
  refresh,
  toast,
  t,
}: Parts & { readonly loading: boolean; readonly title: string }): ReactNode {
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
  const isCoordinator = useDesk((d) => d.can);
  const closed = useCity((c) => c.closed !== undefined);
  const canWrite = !loading && isCoordinator && !closed;
  const lanes = useStore((s) => s.lanes);

  const rateMicros = liveQuota?.microsPerSecond ?? overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
  const baseMonthlyMicros = overview?.residentMonthlyMicros ?? DEFAULT_RESIDENT_MONTHLY_MICROS;
  const purseByCid = new Map<string, ZutalkGrantPurse>();
  if (liveQuota) {
    for (const p of liveQuota.grants) purseByCid.set(p.cid, p);
  }

  const accounts =
    !loading && isCoordinator
      ? buildAccountRows({
          residents,
          coordinators: coordinators ?? (isCoordinator && me !== "" ? [me] : []),
          grants,
          overview,
        })
      : [];
  const myGrants = loading || me === "" ? [] : grants.filter((g) => g.to === me);

  return (
    <main className="zt-main">
      <section className="zt-top">
        <PersonalQuotaCard
          loading={loading}
          title={title}
          me={me}
          isResident={isResident}
          isCoordinator={isCoordinator}
          served={served}
          mine={mine}
          liveQuota={liveQuota}
          lanes={lanes}
          rateMicros={rateMicros}
          onSetLanes={actions.setLanes}
          onRefresh={refresh}
          t={t}
        />
        <DesktopAppCard compact={!loading && isCoordinator} t={t} />
      </section>

      {loading ? (
        <SectionSkeleton variant="rows" rows={3} label={title} />
      ) : isCoordinator ? (
        <>
          <CoordinatorServiceSummary
            residentsCount={residents.length}
            activeCents={activeCents}
            activeRecipients={activeRecipients}
            overview={overview}
            lanes={lanes}
            rateMicros={rateMicros}
            baseMonthlyMicros={baseMonthlyMicros}
            t={t}
          />
          <CoordinatorAccountsTable
            accounts={accounts}
            overviewLoaded={overview !== null}
            canWrite={canWrite}
            lanes={lanes}
            rateMicros={rateMicros}
            purseByCid={purseByCid}
            useStore={useStore}
            actions={actions}
            useName={useName}
            grant={grant}
            revoke={revoke}
            toast={toast}
            t={t}
          />
        </>
      ) : myGrants.length > 0 ? (
        <section className="zt-ledger" aria-label={t("我的补充额度记录")}>
          <div className="zt-section-head">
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
    </main>
  );
}

function PersonalQuotaCard({
  loading,
  title,
  me,
  isResident,
  isCoordinator,
  served,
  mine,
  liveQuota,
  lanes,
  rateMicros,
  onSetLanes,
  onRefresh,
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
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly onSetLanes: (lanes: CaptionLanes) => void;
  readonly onRefresh: (() => Promise<void>) | undefined;
  readonly t: T;
}): ReactNode {
  const [refreshing, setRefreshing] = useState(false);
  const effectiveResident = liveQuota?.isResident ?? isResident;
  const monthlyLimitMicros = liveQuota ? liveQuota.monthlyLimitMicros : effectiveResident ? DEFAULT_RESIDENT_MONTHLY_MICROS : 0;
  const monthlyLeftMicros = liveQuota ? liveQuota.monthlyLeftMicros : monthlyLimitMicros;
  const grantTotalMicros = liveQuota ? liveQuota.grantTotalMicros : mine.cents * MICROS_PER_CENT;
  const grantLeftMicros = liveQuota ? liveQuota.grantLeftMicros : grantTotalMicros;
  const totalLeftMicros = liveQuota ? liveQuota.leftMicros : monthlyLeftMicros + grantLeftMicros;
  const totalLimitMicros = liveQuota ? liveQuota.totalLimitMicros : monthlyLimitMicros + grantTotalMicros;

  const leftHours = microsToHours(totalLeftMicros, lanes, rateMicros);
  const monthlyLimitHours = microsToHours(monthlyLimitMicros, lanes, rateMicros);
  const monthlyLeftHours = microsToHours(monthlyLeftMicros, lanes, rateMicros);
  const grantLeftHours = microsToHours(grantLeftMicros, lanes, rateMicros);
  const defaultResidentHours = microsToHours(DEFAULT_RESIDENT_MONTHLY_MICROS, lanes, rateMicros);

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

  return (
    <div className="zt-card zt-mine">
      <div className="zt-mine-head">
        <div className="zt-mine-title">
          <h2>{t("我的字幕额度")}</h2>
          {!loading ? <span className="zt-role-pill">{roleText}</span> : null}
        </div>
        <fieldset className="zt-lanes" aria-label={t("字幕路数折算")}>
          {LANE_OPTIONS.map((option) => (
            <button
              key={option}
              type="button"
              className={lanes === option ? "zt-lane-btn is-on" : "zt-lane-btn"}
              aria-pressed={lanes === option}
              data-lanes={option}
              onClick={() => onSetLanes(option)}
            >
              {option === 1 ? t("1 路 · 1–2 语") : t("3 路 · 3–4 语")}
            </button>
          ))}
        </fieldset>
      </div>

      <p className="zt-rate-note">{lanes === 1 ? t("单路实时转写或双语互译 · 约 $0.18/小时") : t("三路并发多语同传 · 约 $0.54/小时")}</p>

      {loading ? (
        <SectionSkeleton variant="rows" rows={1} label={title} />
      ) : me === "" ? (
        <p className="zt-muted">
          {t("登录本城身份后，每位居民每月享有 {hours} 小时实时字幕额度。", { hours: formatHours(defaultResidentHours) })}
        </p>
      ) : !effectiveResident && totalLimitMicros === 0 ? (
        <p className="zt-muted">{t("当前身份非本城居民且暂无有效补充额度，可联系本城协调者分配。")}</p>
      ) : (
        <>
          <div className="zt-mine-stats">
            <div className="zt-balance-main">
              <b>{t("{hours} 小时", { hours: formatHours(leftHours) })}</b>
              <span>
                {t("按 {lanes} 路折算剩余 · 折合 {usd}", {
                  lanes,
                  usd: formatMicrosUsd(totalLeftMicros),
                })}
              </span>
            </div>
            <div className="zt-sync-box">
              <span className={liveQuota ? "zt-sync is-live" : "zt-sync"}>{liveQuota ? t("实时账本") : t("本地估算")}</span>
              {served && onRefresh ? (
                <button type="button" className="zt-refresh" disabled={refreshing} onClick={() => void handleRefresh()}>
                  {t("刷新")}
                </button>
              ) : null}
            </div>
          </div>

          {liveQuota && !liveQuota.sttReady ? <p className="zt-warn">{t("本城尚未配置语音转写密钥，桌面端暂无法发起实时字幕。")}</p> : null}

          <div className="zt-pools">
            {effectiveResident ? (
              <div className="zt-pool">
                <div className="zt-pool-row">
                  <span>{t("本月居民基础额度")}</span>
                  <b>{t("{left} / {limit} 小时", { left: formatHours(monthlyLeftHours), limit: formatHours(monthlyLimitHours) })}</b>
                </div>
                <div className="zt-meter" aria-hidden="true">
                  <div className="zt-meter-fill" style={{ width: `${meterPercent(monthlyLeftMicros, monthlyLimitMicros)}%` }} />
                </div>
                <span className="zt-pool-note">
                  {liveQuota && liveQuota.monthResetsAt > 0
                    ? t("下次重置：{date} · 优先扣减", { date: fmt.date(liveQuota.monthResetsAt) })
                    : t("每月 1 日 UTC 自动重置 · 优先扣减")}
                </span>
              </div>
            ) : null}

            <div className="zt-pool">
              <div className="zt-pool-row">
                <span>{t("协调者补充额度")}</span>
                <b>
                  {grantTotalMicros > 0
                    ? t("{left} 小时（{usd}）", { left: formatHours(grantLeftHours), usd: formatMicrosUsd(grantLeftMicros) })
                    : t("暂无补充")}
                </b>
              </div>
              {grantTotalMicros > 0 ? (
                <>
                  <div className="zt-meter" aria-hidden="true">
                    <div className="zt-meter-fill is-grant" style={{ width: `${meterPercent(grantLeftMicros, grantTotalMicros)}%` }} />
                  </div>
                  <span className="zt-pool-note">
                    {mine.until > 0
                      ? t("有效期至 {date} · 按最早到期优先扣减", { date: fmt.date(mine.until) })
                      : t("基础额度用尽后自动启用")}
                  </span>
                </>
              ) : (
                <span className="zt-pool-note">{t("超出月度基础额度时，可由协调者追加专项额度")}</span>
              )}
            </div>
          </div>

          {liveQuota ? (
            <p className="zt-guard">
              {t("今日调用保护：语音会话 {sUsed}/{sLimit} · AI 精修 {aUsed}/{aLimit}", {
                sUsed: fmt.number(liveQuota.sonioxUsed),
                sLimit: fmt.number(liveQuota.sonioxLimit),
                aUsed: fmt.number(liveQuota.aiUsed),
                aLimit: fmt.number(liveQuota.aiLimit),
              })}
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function DesktopAppCard({ compact, t }: { readonly compact: boolean; readonly t: T }): ReactNode {
  return (
    <div className="zt-card zt-download">
      <div className="zt-card-body">
        <h2>{t("桌面客户端")}</h2>
        <p>{t("macOS 实时多语字幕、会议录音与双语精修。用本城身份扫码登录后可使用社区额度。")}</p>
        {!compact ? (
          <ol className="zt-steps">
            <li>{t("安装并打开 macOS 版 ZuTalk")}</li>
            <li>{t("在设置中选择本城并扫码登录")}</li>
            <li>{t("选 1–2 语走 1 路，选 3–4 语自动开 3 路同传")}</li>
          </ol>
        ) : null}
      </div>
      <a className="zt-dl" href={ZUTALK_RELEASE_URL} target="_blank" rel="noreferrer">
        {t("下载 macOS 版")}
      </a>
    </div>
  );
}

function CoordinatorServiceSummary({
  residentsCount,
  activeCents,
  activeRecipients,
  overview,
  lanes,
  rateMicros,
  baseMonthlyMicros,
  t,
}: {
  readonly residentsCount: number;
  readonly activeCents: number;
  readonly activeRecipients: number;
  readonly overview: ZutalkOverview | null;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly baseMonthlyMicros: number;
  readonly t: T;
}): ReactNode {
  const perResidentHours = formatHours(microsToHours(baseMonthlyMicros, lanes, rateMicros));
  const grantPoolHours = formatHours(microsToHours(activeCents * MICROS_PER_CENT, lanes, rateMicros));

  return (
    <section className="zt-overview" aria-label={t("额度概览")}>
      <div className="zt-section-head">
        <h2>{t("本城三项服务总览")}</h2>
        {overview ? (
          <div className="zt-svc-pills">
            <span className={overview.sttReady ? "zt-svc is-ok" : "zt-svc is-warn"}>
              {overview.sttReady ? t("语音转写已就绪") : t("语音转写未配密钥")}
            </span>
            <span className={overview.aiReady ? "zt-svc is-ok" : "zt-svc is-warn"}>
              {overview.aiReady ? t("AI 精修已就绪") : t("AI 精修未配密钥")}
            </span>
          </div>
        ) : null}
      </div>
      <div className="zt-stats">
        {overview ? (
          <>
            <Stat
              value={formatDuration(overview.monthLiveSeconds, t)}
              label={t("实时字幕用时")}
              note={t("本月 {usd} · 并发 {open}/{max} 路", {
                usd: formatMicrosUsd(overview.monthLiveMicros),
                open: fmt.number(overview.openLanes),
                max: fmt.number(overview.maxOpenLanes),
              })}
            />
            <Stat
              value={formatDuration(overview.monthAsyncSeconds, t)}
              label={t("录音转写用时")}
              note={t("本月 {usd} · 整场高精度转写", {
                usd: formatMicrosUsd(overview.monthAsyncMicros),
              })}
            />
            <Stat
              value={t("{n} 次", { n: fmt.number(overview.monthAiCalls) })}
              label={t("AI 双语精修")}
              note={t("本月活跃 {n} 人", { n: fmt.number(overview.monthActiveUsers) })}
            />
          </>
        ) : (
          <>
            <Stat
              value={t("{hours} 小时", { hours: perResidentHours })}
              label={t("每位居民月度额度")}
              note={t("{n} 位本城居民", { n: fmt.number(residentsCount) })}
            />
            <Stat value="—" label={t("实时字幕用时")} note={t("连接本城服务后显示实时消耗")} />
            <Stat value="—" label={t("录音转写与 AI")} note={t("连接本城服务后显示分项用时")} />
          </>
        )}
        <Stat
          value={formatUsd(activeCents)}
          label={t("有效总额")}
          note={t("{n} 位受助人 · 约 {hours} 小时", { n: fmt.number(activeRecipients), hours: grantPoolHours })}
        />
      </div>
    </section>
  );
}

function Stat({ value, label, note }: { readonly value: string; readonly label: string; readonly note: string }): ReactNode {
  return (
    <div className="zt-stat">
      <b>{value}</b>
      <span>{label}</span>
      <small>{note}</small>
    </div>
  );
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function CoordinatorAccountsTable({
  accounts,
  overviewLoaded,
  canWrite,
  lanes,
  rateMicros,
  purseByCid,
  useStore,
  actions,
  useName,
  grant,
  revoke,
  toast,
  t,
}: Pick<Parts, "useStore" | "actions" | "useName" | "grant" | "revoke" | "toast" | "t"> & {
  readonly accounts: readonly ZutalkAccountRow[];
  readonly overviewLoaded: boolean;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly purseByCid: ReadonlyMap<string, ZutalkGrantPurse>;
}): ReactNode {
  const query = useStore((s) => s.query);
  const accountFilter = useStore((s) => s.accountFilter);
  const expandedDid = useStore((s) => s.expandedDid);
  const { setQuery, setAccountFilter, setExpandedDid } = actions;

  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const usedCount = accounts.filter(hasServiceUsage).length;
  const grantedCount = accounts.filter((a) => a.grants.length > 0).length;

  const filtered =
    accountFilter === "used"
      ? accounts.filter(hasServiceUsage)
      : accountFilter === "granted"
        ? accounts.filter((a) => a.grants.length > 0)
        : accounts;

  const exactExists = trimmed !== "" && accounts.some((a) => a.did === trimmed);
  const externalCandidate: ZutalkAccountRow | null =
    canWrite && trimmed !== "" && !exactExists && isGrantDid(trimmed)
      ? {
          did: trimmed,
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
        }
      : null;

  const changeFilter = (next: AccountFilter): void => {
    setAccountFilter(next);
  };

  return (
    <section className="zt-accounts" aria-label={t("全部账号与配额")}>
      <div className="zt-section-head">
        <div className="zt-accounts-title">
          <h2>{t("全部账号与配额")}</h2>
          <p>{t("查看每位居民与受助访客的三项服务用时，点开任意账号直接追加或撤回额度。")}</p>
        </div>
        <fieldset className="zt-filters" aria-label={t("筛选账号")}>
          <button
            type="button"
            className={accountFilter === "all" ? "zt-filter-btn is-on" : "zt-filter-btn"}
            aria-pressed={accountFilter === "all"}
            onClick={() => changeFilter("all")}
          >
            {t("全部 ({n})", { n: fmt.number(accounts.length) })}
          </button>
          <button
            type="button"
            className={accountFilter === "used" ? "zt-filter-btn is-on" : "zt-filter-btn"}
            aria-pressed={accountFilter === "used"}
            onClick={() => changeFilter("used")}
          >
            {t("有用量 ({n})", { n: fmt.number(usedCount) })}
          </button>
          <button
            type="button"
            className={accountFilter === "granted" ? "zt-filter-btn is-on" : "zt-filter-btn"}
            aria-pressed={accountFilter === "granted"}
            onClick={() => changeFilter("granted")}
          >
            {t("含补充额度 ({n})", { n: fmt.number(grantedCount) })}
          </button>
        </fieldset>
      </div>

      <div className="zt-toolbar">
        <input
          type="search"
          className="zt-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={canWrite ? t("搜索居民昵称、DID，或直接粘贴外部访客 DID 分配额度…") : t("搜索居民昵称或 DID…")}
          aria-label={t("搜索账号或输入 DID")}
          dir="auto"
        />
      </div>

      {externalCandidate ? (
        <div className="zt-acct-list is-external-slot">
          <AccountRow
            key={externalCandidate.did}
            row={externalCandidate}
            needle=""
            external
            expanded
            overviewLoaded={overviewLoaded}
            canWrite={canWrite}
            lanes={lanes}
            rateMicros={rateMicros}
            purseByCid={purseByCid}
            onToggle={() => setQuery("")}
            onAllocated={() => {
              setQuery("");
              setExpandedDid(externalCandidate.did);
            }}
            useStore={useStore}
            actions={actions}
            useName={useName}
            grant={grant}
            revoke={revoke}
            toast={toast}
            t={t}
          />
        </div>
      ) : null}

      {filtered.length > 0 ? (
        <>
          <div className="zt-acct-list">
            {filtered.map((row) => {
              const isOpen = expandedDid === row.did;
              return (
                <AccountRow
                  key={row.did}
                  row={row}
                  needle={needle}
                  external={false}
                  expanded={isOpen}
                  overviewLoaded={overviewLoaded}
                  canWrite={canWrite}
                  lanes={lanes}
                  rateMicros={rateMicros}
                  purseByCid={purseByCid}
                  onToggle={() => setExpandedDid(isOpen ? "" : row.did)}
                  onAllocated={undefined}
                  useStore={useStore}
                  actions={actions}
                  useName={useName}
                  grant={grant}
                  revoke={revoke}
                  toast={toast}
                  t={t}
                />
              );
            })}
          </div>
          {!externalCandidate ? (
            <p className="zt-empty zt-search-empty">{t("未找到匹配的账号；可直接输入完整 did:zu: 或 did:web: 分配专项额度")}</p>
          ) : null}
        </>
      ) : !externalCandidate ? (
        <p className="zt-empty">{accounts.length === 0 ? t("暂无账号；可在上方输入完整 DID 直接分配额度") : t("当前筛选下暂无账号")}</p>
      ) : null}
    </section>
  );
}

function AccountRow({
  row,
  needle,
  external,
  expanded,
  overviewLoaded,
  canWrite,
  lanes,
  rateMicros,
  purseByCid,
  onToggle,
  onAllocated,
  useStore,
  actions,
  useName,
  grant,
  revoke,
  toast,
  t,
}: Pick<Parts, "useStore" | "actions" | "useName" | "grant" | "revoke" | "toast" | "t"> & {
  readonly row: ZutalkAccountRow;
  readonly needle: string;
  readonly external: boolean;
  readonly expanded: boolean;
  readonly overviewLoaded: boolean;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly purseByCid: ReadonlyMap<string, ZutalkGrantPurse>;
  readonly onToggle: () => void;
  readonly onAllocated: (() => void) | undefined;
}): ReactNode {
  const name = useName(row.did) ?? row.did;
  if (needle !== "" && !name.toLowerCase().includes(needle) && !row.did.toLowerCase().includes(needle)) {
    return null;
  }

  const leftHours = formatHours(microsToHours(row.totalLeftMicros, lanes, rateMicros));
  const baseLeftHours = formatHours(microsToHours(row.monthlyLeftMicros, lanes, rateMicros));
  const grantLeftHours = formatHours(microsToHours(row.grantLeftMicros, lanes, rateMicros));
  const activeGrantsCount = row.grants.filter((g) => g.active).length;
  const showDrawerButton = canWrite || row.grants.length > 0;
  const showDrawer = expanded && (canWrite || row.grants.length > 0);

  const roleBadge = external ? t("新外部 DID") : row.coordinator ? t("协调者") : row.resident ? t("居民") : t("访客");

  return (
    <article className={expanded ? "zt-acct is-open" : "zt-acct"} data-did={row.did}>
      <div className="zt-acct-summary">
        <div className="zt-acct-who">
          <div className="zt-acct-name-line">
            <b dir="auto">{name}</b>
            <span className={row.resident ? "zt-kind is-res" : "zt-kind"}>{roleBadge}</span>
            {row.openLanes > 0 ? <span className="zt-live-pill">{t("直播中 {n} 路", { n: fmt.number(row.openLanes) })}</span> : null}
            {activeGrantsCount > 0 ? (
              <span className="zt-grant-pill">{t("补充 {usd}", { usd: formatMicrosUsd(row.grantLeftMicros) })}</span>
            ) : null}
          </div>
          <span className="zt-acct-did" dir="ltr">
            {shortDid(row.did)}
          </span>
        </div>

        <div className="zt-acct-services">
          <div className="zt-svc-cell">
            <span>{t("实时字幕")}</span>
            <b>{overviewLoaded ? formatDuration(row.liveSeconds, t) : "—"}</b>
          </div>
          <div className="zt-svc-cell">
            <span>{t("录音转写")}</span>
            <b>{overviewLoaded ? formatDuration(row.asyncSeconds, t) : "—"}</b>
          </div>
          <div className="zt-svc-cell">
            <span>{t("AI 精修")}</span>
            <b>{overviewLoaded ? t("{n} 次", { n: fmt.number(row.aiCalls) }) : "—"}</b>
          </div>
        </div>

        <div className="zt-acct-quota">
          <div className="zt-acct-left">
            <b>{t("剩 {hours} 小时", { hours: leftHours })}</b>
            <span>
              {row.resident
                ? row.grantTotalMicros > 0
                  ? t("基础 {b}h + 补充 {g}h", { b: baseLeftHours, g: grantLeftHours })
                  : t("月度基础 {b}h", { b: baseLeftHours })
                : row.grantTotalMicros > 0
                  ? t("专项补充 {g}h", { g: grantLeftHours })
                  : t("无有效额度")}
            </span>
          </div>
          {showDrawerButton ? (
            <button
              type="button"
              className={expanded ? "zt-manage-btn is-on" : "zt-manage-btn"}
              aria-expanded={expanded}
              onClick={onToggle}
            >
              {expanded
                ? t("收起")
                : canWrite
                  ? row.grants.length > 0
                    ? t("管理 ({n})", { n: fmt.number(row.grants.length) })
                    : t("分配额度")
                  : t("记录 ({n})", { n: fmt.number(row.grants.length) })}
            </button>
          ) : null}
        </div>
      </div>

      {showDrawer ? (
        <div className="zt-drawer">
          {canWrite ? (
            <InlineAllocateForm
              recipient={row.did}
              recipientIsResident={row.resident}
              rateMicros={rateMicros}
              onAllocated={onAllocated}
              useStore={useStore}
              actions={actions}
              grant={grant}
              toast={toast}
              t={t}
            />
          ) : null}

          {row.grants.length > 0 ? (
            <div className="zt-drawer-grants">
              <span className="zt-drawer-label">{t("该账号的补充额度记录")}</span>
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
          ) : null}
        </div>
      ) : null}
    </article>
  );
}

function InlineAllocateForm({
  recipient,
  recipientIsResident,
  rateMicros,
  onAllocated,
  useStore,
  actions,
  grant,
  toast,
  t,
}: Pick<Parts, "useStore" | "actions" | "grant" | "toast" | "t"> & {
  readonly recipient: string;
  readonly recipientIsResident: boolean;
  readonly rateMicros: number;
  readonly onAllocated: (() => void) | undefined;
}): ReactNode {
  const dollars = useStore((s) => s.dollars);
  const days = useStore((s) => s.days);
  const { setDollars, setDays } = actions;
  const [busy, setBusy] = useState(false);

  const parsedDollars = Number(dollars);
  const cents = Number.isSafeInteger(parsedDollars) ? parsedDollars * 100 : 0;
  const validCents = cents >= MIN_GRANT_CENTS && cents <= MAX_GRANT_CENTS;
  const readyToSubmit = recipient !== "" && validCents && !busy;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!readyToSubmit) return;
    setBusy(true);
    try {
      const ok = await grant(recipient, cents, days);
      if (ok && onAllocated) onAllocated();
    } catch (err) {
      toast(said(err), true);
    }
    setBusy(false);
  };

  const hours1 = formatHours(microsToHours(cents * MICROS_PER_CENT, 1, rateMicros));
  const hours3 = formatHours(microsToHours(cents * MICROS_PER_CENT, 3, rateMicros));

  return (
    <form className="zt-compose" onSubmit={submit}>
      <div className="zt-compose-head">
        <h3>{t("追加专项额度")}</h3>
        <p>
          {recipientIsResident
            ? t("本城居民每月基础额度用尽后，自动按最早到期顺序扣减此专项额度。")
            : t("外部访客无月度基础额度，将直接使用此专项额度。")}
        </p>
      </div>
      <div className="zt-fields">
        <div className="zt-field">
          <span>{t("额度（美元）")}</span>
          <div className="zt-chips">
            {AMOUNT_PRESETS.map((preset) => {
              const d = String(preset / 100);
              return (
                <button key={preset} type="button" className={dollars === d ? "zt-chip is-on" : "zt-chip"} onClick={() => setDollars(d)}>
                  {formatUsd(preset)}
                </button>
              );
            })}
            <input
              type="number"
              min={MIN_GRANT_CENTS / 100}
              max={MAX_GRANT_CENTS / 100}
              step={1}
              value={dollars}
              onChange={(e) => setDollars(e.target.value)}
              aria-label={t("额度（美元）")}
              className="zt-amount-input"
            />
          </div>
        </div>

        <div className="zt-field">
          <span>{t("有效期")}</span>
          <div className="zt-chips">
            {DAY_PRESETS.map((d) => (
              <button key={d} type="button" className={days === d ? "zt-chip is-on" : "zt-chip"} onClick={() => setDays(d)}>
                {t("{n} 天", { n: d })}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="zt-send">
        <span>
          {validCents ? t("折合 1 路约 {h1} 小时 · 3 路约 {h3} 小时", { h1: hours1, h3: hours3 }) : t("请输入 1 至 1000 之间的整数美元")}
        </span>
        <button type="submit" className="zt-submit" disabled={!readyToSubmit}>
          {t("分配")}
        </button>
      </div>
    </form>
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
}: Pick<Parts, "useName" | "revoke" | "toast" | "t"> & {
  readonly item: ZutalkGrant;
  readonly canWrite: boolean;
  readonly lanes: CaptionLanes;
  readonly rateMicros: number;
  readonly purse: ZutalkGrantPurse | undefined;
}): ReactNode {
  const [asking, setAsking] = useState(false);
  const byName = useName(item.by);
  const hours = formatHours(microsToHours(item.cents * MICROS_PER_CENT, lanes, rateMicros));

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
          <span className="zt-badge">{formatUsd(item.cents)}</span>
          <span className="zt-hours">{t("约 {hours} 小时", { hours })}</span>
          {purse && item.active ? (
            <span className="zt-row-usage">
              {t("本笔剩余 {left} / 已用 {used}", {
                left: formatMicrosUsd(purse.leftMicros),
                used: formatMicrosUsd(purse.usedMicros),
              })}
            </span>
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
