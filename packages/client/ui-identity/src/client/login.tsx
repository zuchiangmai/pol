import type { MainProps, Source } from "@pol/ui";
import { Sigil } from "@pol/ui-kit/figures";
import type { ReactNode } from "react";
import type { Asked } from "../model.ts";
import { CityMark, enter, WhoCard } from "./journey.tsx";
import { type Chrome, IdentityPage } from "./page.tsx";

export interface LoginFace extends Chrome {
  readonly hooks: { readonly asked: Source<Asked> };
  readonly select: (did: string) => void;
  /** 同意登录: the identity and VaultKeyring go to the verified Pol city opener, and the page closes. */
  readonly give: () => void;
  /** 取消 / 关闭: the page closes without handing over any key. */
  readonly refuse: () => void;
}

export type LoginProps = MainProps<LoginFace, "pol-identity">;

const shortDid = (did: string): string => `${did.slice(0, 12)}…${did.slice(-6)}`;

export function LoginPage(props: LoginProps): ReactNode {
  const { useAsked, select, give, refuse, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useAsked((a) => a);
  const from = usePanelInfo((info) => info.from);
  const popupBack = from === undefined && (at.step === "checking" || at.step === "refused" || at.step === "asked") ? refuse : undefined;
  const singleAccount =
    at.step === "asked" && !at.signedOut && at.accounts.length === 1 && at.selectedDid === at.accounts[0]?.did ? at.accounts[0] : undefined;
  return (
    <IdentityPage
      title={words.kernel("登录")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={popupBack}
    >
      {at.step === "alone" ? <p className="muted">{t("这一页由要登录的网站打开。")}</p> : null}
      {at.step === "none" ? <p className="muted">{t("这台设备上的这个网站没有身份。")}</p> : null}
      {at.step === "waiting" ? <p className="muted">{t("等待请求…")}</p> : null}
      {at.step === "checking" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("正在核验城邦身份…")}</h2>
          <p {...enter(1, "muted")}>{at.origin}</p>
        </div>
      ) : null}
      {at.step === "refused" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("无法向该网站交出身份")}</h2>
          <p {...enter(1, "muted")}>
            {at.why === "framed"
              ? t("登录页不能嵌套在其他网页内打开。")
              : at.why === "same-origin"
                ? t("这是本城自己的网址，无需通过跨城窗口登录。")
                : at.why === "unreachable"
                  ? t("暂时无法向目录核验 {origin} 的城邦身份，为安全起见已拒绝登录请求。", { origin: at.origin })
                  : t("{origin} 未在目录登记为合法城邦，已拒绝登录请求。", { origin: at.origin })}
          </p>
          <div className="jr-acts">
            <button className="btn" type="button" onClick={refuse}>
              {t("关闭")}
            </button>
          </div>
        </div>
      ) : null}
      {at.step === "asked" ? (
        <div className="jr">
          <CityMark did={at.city.did} />
          <h2 {...enter(1, "center")}>{t("登录「{city}」？", { city: at.city.name ?? at.city.site })}</h2>
          {singleAccount !== undefined ? (
            <>
              <p {...enter(2, "muted center")}>{t("同意后将同步你的身份与私人加密数据到 {origin}。", { origin: at.city.origin })}</p>
              <WhoCard
                mark={singleAccount.did}
                name={singleAccount.name ?? t("这个身份")}
                line={singleAccount.handle ?? shortDid(singleAccount.did)}
                i={3}
              />
            </>
          ) : (
            <>
              <p {...enter(2, "muted center")}>
                {at.signedOut
                  ? t("你在本城已退出登录。请选择要用于登录 {origin} 的账号：", { origin: at.city.origin })
                  : t("选择要同步到 {origin} 的账号：", { origin: at.city.origin })}
              </p>
              <ul {...enter(3, "jr-accounts")}>
                {at.accounts.map((acc) => {
                  const label = acc.name ?? `…${acc.did.slice(-6)}`;
                  const sub = acc.handle ?? shortDid(acc.did);
                  const selected = at.selectedDid === acc.did;
                  return (
                    <li key={acc.did} className="jr-account">
                      <div className="jr-account-row">
                        <button
                          type="button"
                          className={selected ? "jr-account-enter on" : "jr-account-enter"}
                          aria-pressed={selected}
                          onClick={() => select(acc.did)}
                        >
                          <Sigil value={acc.did} size={44} />
                          <span className="jr-account-text">
                            <b>{label}</b>
                            <small>{sub}</small>
                          </span>
                          <i aria-hidden="true">{selected ? "✓" : "›"}</i>
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          <div {...enter(4, "jr-acts")}>
            <button className="btn primary" type="button" disabled={at.giving || at.selectedDid === undefined} onClick={give}>
              {t("同意登录")}
            </button>
            <button className="btn" type="button" disabled={at.giving} onClick={refuse}>
              {words.kernel("取消")}
            </button>
          </div>
        </div>
      ) : null}
    </IdentityPage>
  );
}
