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
      title={words.kernel("Sign In")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={popupBack}
    >
      {at.step === "alone" ? <p className="muted">{t("This page was opened by the site you’re signing in to.")}</p> : null}
      {at.step === "none" ? <p className="muted">{t("This site has no identity on this device.")}</p> : null}
      {at.step === "waiting" ? <p className="muted">{t("Waiting for the request…")}</p> : null}
      {at.step === "checking" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("Verifying city…")}</h2>
          <p {...enter(1, "muted")}>{at.origin}</p>
        </div>
      ) : null}
      {at.step === "refused" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("Can’t sign in to this site")}</h2>
          <p {...enter(1, "muted")}>
            {at.why === "framed"
              ? t("The sign-in page can’t be opened inside another page.")
              : at.why === "same-origin"
                ? t("This is already the current city.")
                : at.why === "unreachable"
                  ? t("Couldn’t verify {origin} in the directory. Sign-in was declined for your safety.", { origin: at.origin })
                  : t("{origin} isn’t a registered Pol city. Sign-in was declined.", { origin: at.origin })}
          </p>
          <div className="jr-acts">
            <button className="btn" type="button" onClick={refuse}>
              {t("Close")}
            </button>
          </div>
        </div>
      ) : null}
      {at.step === "asked" ? (
        <div className="jr">
          <CityMark did={at.city.did} />
          <h2 {...enter(1, "center")}>{t("Sign in to {city}?", { city: at.city.name ?? at.city.site })}</h2>
          {singleAccount !== undefined ? (
            <>
              <p {...enter(2, "muted center")}>
                {t("Approving syncs your identity and private encrypted data to {origin}.", { origin: at.city.origin })}
              </p>
              <WhoCard
                mark={singleAccount.did}
                name={singleAccount.name ?? t("This identity")}
                line={singleAccount.handle ?? shortDid(singleAccount.did)}
                i={3}
              />
            </>
          ) : (
            <>
              <p {...enter(2, "muted center")}>
                {at.signedOut
                  ? t("You’re signed out here. Choose an account to sign in to {origin}:", { origin: at.city.origin })
                  : t("Choose an account to sign in to {origin}:", { origin: at.city.origin })}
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
              {t("Approve Sign-In")}
            </button>
            <button className="btn" type="button" disabled={at.giving} onClick={refuse}>
              {words.kernel("Cancel")}
            </button>
          </div>
        </div>
      ) : null}
    </IdentityPage>
  );
}
