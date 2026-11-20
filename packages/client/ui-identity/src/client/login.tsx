// The login page (/login), opened by a receiving page of another origin on
// this device (login.md "On the Same Device"). The opener asks; the person
// says whether this identity goes to that origin, the origin the browser
// reports, never one taken from a message. Listening to the opener and
// answering it are the interface plugin's (client/index.ts); this page draws.

import type { MainProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { Asked } from "../model.ts";
import { type Chrome, IdentityPage } from "./page.tsx";

export interface LoginFace extends Chrome {
  readonly hooks: { readonly asked: Source<Asked> };
  /** 交出: the identity goes to the opener, and the page closes. */
  readonly give: () => void;
  /** 不交: the page closes. */
  readonly refuse: () => void;
}

export type LoginProps = MainProps<LoginFace, "pol-identity">;

export function LoginPage(props: LoginProps): ReactNode {
  const { useAsked, give, refuse, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useAsked((a) => a);
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {at.step === "alone" ? <p className="muted">{t("这一页由要登录的网站打开。")}</p> : null}
      {at.step === "none" ? <p className="muted">{t("这台设备上的这个网站没有身份。")}</p> : null}
      {at.step === "waiting" ? <p className="muted">{t("等待请求…")}</p> : null}
      {at.step === "asked" ? (
        <>
          <p>{t("把这个身份交给 {origin}？", { origin: at.origin })}</p>
          <p className="mono">{at.did}</p>
          <div className="row">
            <button className="btn primary" type="button" onClick={give}>
              {t("交出")}
            </button>
            <button className="btn" type="button" onClick={refuse}>
              {t("不交")}
            </button>
          </div>
        </>
      ) : null}
    </IdentityPage>
  );
}
