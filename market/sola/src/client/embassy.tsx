import { type ReactNode, useState } from "react";
import type { SolaAccount } from "../model.ts";
import { bindOf, here, manages, statusAt, useRun } from "./common.tsx";
import type { SolaPageProps } from "./face.ts";
import { useGroup } from "./parts.tsx";
import { GroupSheet, UnbindSheet } from "./sheets.tsx";

/** Owner props passed by Embassy's `/embassy/channels` page into `embassy.channels`. */
export interface EmbassyChannelsOwner {
  readonly city?: string;
  readonly base?: string;
}

type Sheet = { readonly kind: "group"; readonly account: SolaAccount | null; readonly via: string } | { readonly kind: "unbind" };

const shortAddress = (addr: string): string => (addr.length > 12 ? `${addr.slice(0, 6)}…${addr.slice(-4)}` : addr);

/** Social Layer account and target group binding card rendered inside Embassy's `/embassy/channels` page. */
export function EmbassyChannels(props: SolaPageProps & EmbassyChannelsOwner): ReactNode {
  const { sub, useLayer, useCity, group, connectWallet, copy, origin, toast, t } = props;
  const cid = props.city || sub;
  const [run, busy] = useRun(toast);
  const closed = useCity((x) => x.closed !== undefined);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const c = useLayer((l) => (here(l, cid) ? l.city : null));
  const coord = useLayer((l) => manages(l, cid));
  const served = useLayer((l) => l.served);
  const b = useLayer((l) => bindOf(l, cid));
  const st = useLayer((l) => statusAt(l, cid));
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
      toast(t("Machine account @{name} is ready", { name: got.account.name }));
    }
    if (!b) openGroupSheet(got.account);
  });

  const copyText = async (value: string, okText: string): Promise<void> => {
    const ok = await copy(value);
    toast(ok ? okText : t("Couldn’t copy."), !ok);
  };

  return (
    <div className="sl-em-wrap" data-sola-channels="">
      <section className="cu-card sl-em-card" data-sola-embassy="account">
        <h3>Social Layer</h3>
        {!served ? (
          <p className="cu-quiet">{t("This server doesn’t have Social Layer Outbox turned on.")}</p>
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
              <i className={`cu-tag ${st?.broken ? "bad" : "ok"}`}>{st?.broken ? t("Disconnected") : t("Auto-renewing")}</i>
              <span className="sl-coord">
                <button
                  type="button"
                  className="cu-b sm ghost"
                  data-copy-handle=""
                  onClick={() => void copyText(acct.name, t("Copied handle"))}
                >
                  {t("Copy Handle")}
                </button>
                <button
                  type="button"
                  className="cu-b sm ghost"
                  data-copy-address=""
                  onClick={() => void copyText(acct.address ?? "", t("Copied wallet address"))}
                >
                  {t("Copy Wallet")}
                </button>
                {st?.broken && !closed ? (
                  <button type="button" className="cu-b sm primary" disabled={busy} onClick={onGenerateWallet}>
                    {t("Reconnect")}
                  </button>
                ) : null}
              </span>
            </div>
            <p className="cu-to">
              {t(
                "Add @{name} as a manager of your target group on sola.day. This server holds its dedicated key and renews sign-in automatically.",
                {
                  name: acct.name,
                },
              )}
            </p>
          </div>
        ) : (
          <div className="sl-em-acct">
            <div className="sl-row">
              <span className="grow sl-em-main">
                <b>{acct?.name || b?.account?.name ? t("Switch to Machine Account") : t("Dedicated Machine Account")}</b>
                <span className="m">
                  {acct?.name || b?.account?.name
                    ? t(
                        "Currently using a legacy 30-day email login ({name}). Generate a dedicated wallet account to renew automatically.",
                        {
                          name: acct?.name || b?.account?.name || "",
                        },
                      )
                    : t(
                        "Generates a dedicated Ethereum key on this server and creates a Social Layer account that renews automatically once added as a group manager.",
                      )}
                </span>
              </span>
              {!closed ? (
                <button type="button" className="cu-b sm primary" data-sola-wallet="" disabled={busy} onClick={onGenerateWallet}>
                  {t("Generate Machine Account")}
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
                    {t("Change Group")}
                  </button>
                  <button type="button" className="cu-b sm danger" data-sola-unbind="" onClick={() => setSheet({ kind: "unbind" })}>
                    {t("Disconnect")}
                  </button>
                </span>
              ) : null}
            </div>
          </>
        ) : served && acct && !st?.broken && !closed ? (
          <>
            <div className="sl-em-sep" />
            <div className="sl-row">
              <span className="grow cu-quiet">{t("No target group selected yet")}</span>
              <button type="button" className="cu-b sm primary" data-sola-pick-group="" onClick={() => openGroupSheet()}>
                {t("Choose Group", { $ctx: "Button: pick a group using the Social Layer account already signed in for this city" })}
              </button>
            </div>
          </>
        ) : null}
      </section>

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
