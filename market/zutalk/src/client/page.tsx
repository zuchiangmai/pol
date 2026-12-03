import type { InternalRoute } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Unsent } from "@pol/ui-kit/unsent";
import { type FormEvent, type ReactNode, useState } from "react";
import {
  LIVE_CENTS_PER_HOUR,
  MAX_GRANT_CENTS,
  MIN_GRANT_CENTS,
  ZUTALK_RELEASE_URL,
  type ZutalkDesk,
  type ZutalkGrant,
  type ZutalkMine,
  type ZutalkModel,
} from "../model.ts";
import type { ZutalkStoreProps } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./zutalk.css";

export interface ZutalkFace {
  readonly hooks: { readonly desk: Source<ZutalkDesk> };
  readonly grant: ZutalkModel["grant"];
  readonly revoke: ZutalkModel["revoke"];
  /** Where the address says to go back to (its `?from=`, readSafeFrom): one of the city's own pages, else `fallback`. */
  backTo(fallback: InternalRoute): InternalRoute;
}

export type ZutalkProps = MainProps<ZutalkFace, "zutalk"> & ZutalkStoreProps;
type T = ZutalkProps["t"];

const AMOUNT_PRESETS: readonly number[] = [500, 1000, 2500, 5000];
const DAY_PRESETS: readonly number[] = [30, 90, 180];
const CUSTOM_RESIDENT = "__custom__";

/** Formats integer cents as USD (`$5` for whole dollars, `$2.50` otherwise). */
export function formatUsd(cents: number): string {
  const whole = Math.floor(cents / 100);
  const rem = Math.abs(cents % 100);
  return rem === 0 ? `$${fmt.number(whole)}` : `$${fmt.number(whole)}.${String(rem).padStart(2, "0")}`;
}

/** Estimates live caption hours at `LIVE_CENTS_PER_HOUR` (`$0.18/h`). */
export function estimateHours(cents: number): number {
  return Math.max(1, Math.round(cents / LIVE_CENTS_PER_HOUR));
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
            toast={toast}
            t={t}
          />
        )}
      </div>
    </div>
  );
}

type Parts = Pick<ZutalkProps, "useDesk" | "useStore" | "actions" | "useCity" | "useName" | "grant" | "revoke" | "toast" | "t">;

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
  toast,
  t,
}: Parts & { readonly loading: boolean; readonly title: string }): ReactNode {
  const me = useDesk((d) => d.me);
  const mine = useDesk((d) => d.mine);
  const residents = useDesk((d) => d.residents);
  const activeCents = useDesk((d) => d.activeCents);
  const activeRecipients = useDesk((d) => d.activeRecipients);
  const grants = useDesk((d) => d.grants);
  const closed = useCity((c) => c.closed !== undefined);
  const canGrant = useDesk((d) => d.can);
  const can = !loading && canGrant && !closed;

  return (
    <main className="zt-main">
      <section className="zt-top">
        <div className="zt-card zt-download">
          <div className="zt-card-body">
            <h2>{t("桌面客户端")}</h2>
            <p>{t("macOS 实时多语字幕、会议录音与双语精修。用本城身份扫码登录后可使用社区额度。")}</p>
          </div>
          <a className="zt-dl" href={ZUTALK_RELEASE_URL} target="_blank" rel="noreferrer">
            {t("下载 macOS 版")}
          </a>
        </div>
        <MineCard loading={loading} title={title} me={me} mine={mine} t={t} />
      </section>

      {loading ? (
        <SectionSkeleton variant="rows" rows={3} label={title} />
      ) : (
        <>
          {can ? (
            <>
              <section className="zt-stats" aria-label={t("额度概览")}>
                <Stat value={fmt.number(residents.length)} label={t("本城居民")} />
                <Stat value={fmt.number(activeRecipients)} label={t("有效受助人")} />
                <Stat value={formatUsd(activeCents)} label={t("有效总额")} />
              </section>
              <Compose residents={residents} useStore={useStore} actions={actions} useName={useName} grant={grant} toast={toast} t={t} />
            </>
          ) : null}

          {can || grants.length > 0 ? (
            <section className="zt-ledger" aria-label={t("分配记录")}>
              <h2>{t("分配记录")}</h2>
              {grants.length > 0 ? (
                <div className="zt-list">
                  {grants.map((item) => (
                    <GrantRow key={item.id} item={item} can={can} useName={useName} revoke={revoke} toast={toast} t={t} />
                  ))}
                </div>
              ) : (
                <p className="zt-empty">{t("暂无分配记录")}</p>
              )}
            </section>
          ) : null}
        </>
      )}
    </main>
  );
}

function MineCard({
  loading,
  title,
  me,
  mine,
  t,
}: {
  readonly loading: boolean;
  readonly title: string;
  readonly me: string;
  readonly mine: ZutalkMine;
  readonly t: T;
}): ReactNode {
  return (
    <div className="zt-card zt-mine">
      <h2>{t("我的社区额度")}</h2>
      {loading ? (
        <SectionSkeleton variant="rows" rows={1} label={title} />
      ) : me === "" ? (
        <p className="zt-muted">{t("登录后查看本城分配给你的字幕额度")}</p>
      ) : mine.cents > 0 ? (
        <div className="zt-mine-stats">
          <b>{formatUsd(mine.cents)}</b>
          <span>
            {t("约 {hours} 小时实时字幕", { hours: fmt.number(estimateHours(mine.cents)) })} ·{" "}
            {t("有效期至 {date}", { date: fmt.date(mine.until) })}
          </span>
        </div>
      ) : (
        <p className="zt-muted">{t("当前暂无有效额度，可联系本城协调者分配")}</p>
      )}
    </div>
  );
}

function Stat({ value, label }: { readonly value: string; readonly label: string }): ReactNode {
  return (
    <div className="zt-stat">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}

function ResidentOption({ did, useName }: { readonly did: string; readonly useName: Parts["useName"] }): ReactNode {
  const label = useName(did);
  return <option value={did}>{label === did ? did : `${label} (${did.slice(0, 14)}…)`}</option>;
}

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function Compose({
  residents,
  useStore,
  actions,
  useName,
  grant,
  toast,
  t,
}: Pick<Parts, "useStore" | "actions" | "useName" | "grant" | "toast" | "t"> & { readonly residents: readonly string[] }): ReactNode {
  const picked = useStore((s) => s.picked);
  const customDid = useStore((s) => s.customDid);
  const dollars = useStore((s) => s.dollars);
  const days = useStore((s) => s.days);
  const { setPicked, setCustomDid, setDollars, setDays } = actions;
  const [busy, setBusy] = useState(false);

  const chosen = picked === "" ? (residents[0] ?? CUSTOM_RESIDENT) : picked;
  const effectivePicked =
    chosen !== CUSTOM_RESIDENT && residents.includes(chosen)
      ? chosen
      : residents.length === 0 || chosen === CUSTOM_RESIDENT
        ? CUSTOM_RESIDENT
        : (residents[0] ?? CUSTOM_RESIDENT);
  const recipient = effectivePicked === CUSTOM_RESIDENT ? customDid.trim() : effectivePicked;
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
      if (ok && effectivePicked === CUSTOM_RESIDENT) setCustomDid("");
    } catch (err) {
      toast(said(err), true);
    }
    setBusy(false);
  };

  return (
    <form className="zt-compose" onSubmit={submit}>
      <h2>{t("分配额度")}</h2>
      <div className="zt-fields">
        <div className="zt-field">
          <span>{t("接收居民")}</span>
          {residents.length > 0 ? (
            <select value={effectivePicked} aria-label={t("接收居民")} onChange={(e) => setPicked(e.target.value)}>
              {residents.map((did) => (
                <ResidentOption key={did} did={did} useName={useName} />
              ))}
              <option value={CUSTOM_RESIDENT}>{t("填写其他 DID")}</option>
            </select>
          ) : null}
          {effectivePicked === CUSTOM_RESIDENT ? (
            <input
              type="text"
              value={customDid}
              onChange={(e) => setCustomDid(e.target.value)}
              placeholder="did:zu:…"
              aria-label={t("接收人 DID")}
              dir="ltr"
            />
          ) : null}
        </div>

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
          {validCents
            ? t("约可使用 {hours} 小时实时字幕", { hours: fmt.number(estimateHours(cents)) })
            : t("请输入 1 至 1000 之间的整数美元")}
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
  can,
  useName,
  revoke,
  toast,
  t,
}: Pick<Parts, "useName" | "revoke" | "toast" | "t"> & { readonly item: ZutalkGrant; readonly can: boolean }): ReactNode {
  const [asking, setAsking] = useState(false);
  const toName = useName(item.to);
  const byName = useName(item.by);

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
          <b dir="auto">{toName}</b>
          <span className="zt-badge">{formatUsd(item.cents)}</span>
          {!item.active ? <span className="zt-expired">{t("已到期")}</span> : null}
        </div>
        <div className="zt-row-meta">
          <span>
            {t("有效至 {date}", { date: fmt.date(item.until) })} · {byName} · {fmt.stamp(item.at)}
          </span>
          <Unsent pending={item.pending} />
          {can && item.mineToRevoke && !asking ? (
            <button type="button" className="zt-off" onClick={() => setAsking(true)}>
              {t("撤回")}
            </button>
          ) : null}
        </div>
      </div>
      {asking ? (
        <div className="zt-ask" role="alertdialog" aria-label={t("撤回这笔额度？")}>
          <span>{t("撤回这笔额度？")}</span>
          <button type="button" className="zt-off" data-yes onClick={confirmRevoke}>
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
