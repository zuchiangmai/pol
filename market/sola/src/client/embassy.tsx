import { type ReactNode, useState } from "react";
import { KINDS, type SolaAccount } from "../model.ts";
import { bindOf, here, manages, reviews, ruleOf, statusAt, useRun } from "./common.tsx";
import type { SolaPageProps } from "./face.ts";
import { PlaceVenue, useGroup } from "./parts.tsx";
import { FollowGroupsCard } from "./pull.tsx";
import { HostAccounts } from "./section.tsx";
import { GroupSheet, UnbindSheet } from "./sheets.tsx";

/** Owner props passed by Embassy's `/embassy/channels` page into `embassy.channels`. */
export interface EmbassyChannelsOwner {
  readonly city?: string;
  readonly base?: string;
}

type Sheet = { readonly kind: "group"; readonly account: SolaAccount | null; readonly via: string } | { readonly kind: "unbind" };

const KIND = (k: string): string => k.charAt(0).toUpperCase() + k.slice(1);
const shortAddress = (addr: string): string => (addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr);

/** Centralized Social Layer configuration hub rendered inside Embassy's `/embassy/channels` page. */
export function EmbassyChannels(props: SolaPageProps & EmbassyChannelsOwner): ReactNode {
  const { sub, useLayer, useCity, group, setRule, connectWallet, copy, origin, toast, t } = props;
  const cid = props.city || sub;
  const [run, busy] = useRun(toast);
  const closed = useCity((x) => x.closed !== undefined);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const c = useLayer((l) => (here(l, cid) ? l.city : null));
  const coord = useLayer((l) => manages(l, cid));
  const reviewer = useLayer((l) => reviews(l, cid));
  const served = useLayer((l) => l.served);
  const b = useLayer((l) => bindOf(l, cid));
  const st = useLayer((l) => statusAt(l, cid));
  const r = useLayer((l) => ruleOf(l, cid));
  const spaces = useLayer((l) => (here(l, cid) ? (l.spaces ?? []) : []));
  const img = useGroup(group, b)?.image || "";
  if (!c || !coord) return null;

  const close = (): void => setSheet(null);
  const acct = st?.account ?? null;
  const isWallet = Boolean(acct?.address);

  const openGroupSheet = (acctOverride?: SolaAccount | null): void => {
    const held = acctOverride ?? acct ?? b?.account ?? null;
    let via = origin;
    try {
      via = b?.via || (st?.host ? `${new URL(origin).protocol}//${st.host}` : origin);
    } catch {
      via = origin;
    }
    setSheet({ kind: "group", account: held?.id ? held : null, via });
  };

  const onGenerateWallet = run(async () => {
    const got = await connectWallet(c);
    if (got.account?.name) {
      toast(t("机器账号 @{name} 已就绪", { name: got.account.name }));
    }
    if (!b) openGroupSheet(got.account);
  });

  const copyText = async (value: string, okText: string): Promise<void> => {
    const ok = await copy(value);
    toast(ok ? okText : t("复制失败"), !ok);
  };

  const POL = [
    ["auto", t("通过后发送")],
    ["pick", t("逐场选择")],
    ["off", t("不发送", { $ctx: "发送范围：一场也不发到 Social Layer" })],
  ] as const;

  return (
    <div className="sl-em-wrap" data-sola-channels="">
      <section className="cu-card sl-em-card" data-sola-embassy="account">
        <h3>Social Layer</h3>
        {!served ? (
          <p className="cu-quiet">{t("此服务器未启用 Social Layer 发件箱")}</p>
        ) : isWallet && acct ? (
          <div className="sl-em-acct">
            <div className="sl-row">
              <span className="grow sl-em-main">
                <b>
                  <a
                    className="sl-em-link"
                    href={`https://sola.day/profile/${encodeURIComponent(acct.name)}`}
                    target="_blank"
                    rel="noopener"
                  >
                    @{acct.name}
                  </a>
                </b>
                <span className="m">{shortAddress(acct.address ?? "")}</span>
              </span>
              <i className={`cu-tag ${st?.broken ? "bad" : "ok"}`}>{st?.broken ? t("连接已断开") : t("自动续签中")}</i>
              <span className="sl-coord">
                <button
                  type="button"
                  className="cu-b sm ghost"
                  data-copy-handle=""
                  onClick={() => void copyText(acct.name, t("已复制账号名"))}
                >
                  {t("复制账号名")}
                </button>
                <button
                  type="button"
                  className="cu-b sm ghost"
                  data-copy-address=""
                  onClick={() => void copyText(acct.address ?? "", t("已复制钱包地址"))}
                >
                  {t("复制钱包地址")}
                </button>
                {st?.broken && !closed ? (
                  <button type="button" className="cu-b sm primary" disabled={busy} onClick={onGenerateWallet}>
                    {t("重新连接")}
                  </button>
                ) : null}
              </span>
            </div>
            <p className="cu-to">
              {t("请在 sola.day 将 @{name} 加入目标群组的管理员名单；主机持有专用密钥并在后台自动续签凭证。", {
                name: acct.name,
              })}
            </p>
          </div>
        ) : (
          <div className="sl-em-acct">
            <div className="sl-row">
              <span className="grow sl-em-main">
                <b>{acct?.name || b?.account?.name ? t("切换为机器账号") : t("本城专用机器账号")}</b>
                <span className="m">
                  {acct?.name || b?.account?.name
                    ? t("当前为旧版 30 天邮箱凭证（{name}），生成专用密钥账号后可自动续签。", {
                        name: acct?.name || b?.account?.name || "",
                      })
                    : t("主机生成一把专用以太坊密钥并在 Social Layer 自动建号，加入群组管理员后永久自动续签。")}
                </span>
              </span>
              {!closed ? (
                <button type="button" className="cu-b sm primary" data-sola-wallet="" disabled={busy} onClick={onGenerateWallet}>
                  {t("生成机器账号")}
                </button>
              ) : null}
            </div>
          </div>
        )}

        {b ? (
          <>
            <div className="sl-em-sep" />
            <div className="sl-row">
              <span className="sl-gimg big" style={img ? { backgroundImage: `url("${img}")` } : undefined} />
              <span className="grow sl-em-main">
                <b>{b.group.nickname}</b>
                <span className="m">@{b.group.name}</span>
              </span>
              {!closed ? (
                <span className="sl-coord">
                  <button type="button" className="cu-b sm" data-sola-regroup="" onClick={() => openGroupSheet()}>
                    {t("更换组")}
                  </button>
                  <button type="button" className="cu-b sm danger" data-sola-unbind="" onClick={() => setSheet({ kind: "unbind" })}>
                    {t("断开")}
                  </button>
                </span>
              ) : null}
            </div>
          </>
        ) : served && acct && !st?.broken && !closed ? (
          <>
            <div className="sl-em-sep" />
            <div className="sl-row">
              <span className="grow cu-quiet">{t("尚未绑定发送群组")}</span>
              <button type="button" className="cu-b sm primary" data-sola-pick-group="" onClick={() => openGroupSheet()}>
                {t("选择组", { $ctx: "按钮：用这座城已经登录的 Social Layer 账号挑一个组" })}
              </button>
            </div>
          </>
        ) : null}
      </section>

      {b ? (
        <section className="cu-card sl-em-card" data-sola-embassy="rules">
          <h3>{t("发送规则与场地映射")}</h3>
          <div className="sl-row">
            <span className="cu-quiet">{t("发送范围")}</span>
            {closed ? (
              <b>{POL.find(([k]) => k === r.policy)?.[1]}</b>
            ) : (
              <div className="cu-seg sl-policy" role="radiogroup" aria-label={t("发送范围")}>
                {POL.map(([k, label]) => (
                  // biome-ignore lint/a11y/useSemanticElements: segmented control matching curate and embassy controls
                  <button
                    key={k}
                    type="button"
                    role="radio"
                    aria-checked={r.policy === k}
                    className={r.policy === k ? "on" : ""}
                    disabled={busy || !reviewer}
                    onClick={run(() => setRule(c, { policy: k }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="sl-row">
            <span className="cu-quiet">{t("默认类型")}</span>
            {closed ? (
              <b>{KIND(r.kind)}</b>
            ) : (
              <select
                className="sl-select"
                aria-label={t("默认类型")}
                value={r.kind}
                disabled={busy || !reviewer}
                onChange={(ev) => void run(() => setRule(c, { kind: ev.target.value }))()}
              >
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND(k)}
                  </option>
                ))}
              </select>
            )}
          </div>
          <p className="cu-to">{t("标题、时间、地点、介绍、议程、封面和发起人名称将发送至 Social Layer")}</p>
          {spaces.length > 0 && reviewer ? (
            <div className="sl-em-spaces">
              <div className="sl-em-sep" />
              <h4>{t("Social Layer 的场地")}</h4>
              <ul className="cu-rows">
                {spaces.map((sp) => (
                  <li key={sp.id}>
                    <span className="grow" dir="auto">
                      <b>{sp.name}</b>
                    </span>
                    <PlaceVenue {...props} sub={sp.name} city={cid} />
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </section>
      ) : null}

      <div className="sl-em-grid">
        <FollowGroupsCard {...props} c={c} />
        <section className="cu-card sl-em-card" data-sola-embassy="accounts">
          <h3>{t("发起人账号")}</h3>
          <HostAccounts {...props} c={c} embedded />
        </section>
      </div>

      {sheet?.kind === "group" ? (
        <GroupSheet
          c={c}
          account={sheet.account}
          via={sheet.via}
          accountGroups={props.accountGroups}
          searchGroups={props.searchGroups}
          bindGroup={props.bindGroup}
          onClose={close}
          t={t}
        />
      ) : null}
      {sheet?.kind === "unbind" ? <UnbindSheet c={c} unbindGroup={props.unbindGroup} logout={props.logout} onClose={close} t={t} /> : null}
    </div>
  );
}
