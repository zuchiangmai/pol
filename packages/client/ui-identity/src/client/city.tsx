import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useRef } from "react";
import type { SameLogin } from "../model.ts";
import { enter, WhoCard } from "./journey.tsx";
import { type Chrome, IdentityPage, type Net, type NetHooks, needsCity } from "./page.tsx";
import { Welcome } from "./receive.tsx";

export interface CityLoginFace extends Chrome, Net {
  readonly hooks: {
    readonly same: Source<SameLogin>;
    readonly said: Source<string>;
  } & NetHooks;
  readonly find: (input: string) => Promise<void>;
  readonly open: () => void;
  readonly backToEnter: () => void;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
}

export type CityLoginProps = MainProps<CityLoginFace, "pol-identity">;

export function CityLoginPage(props: CityLoginProps): ReactNode {
  const { useSame, useSaid, useLink, useRegistration, need, find, open, backToEnter, usePanelInfo, renderFactorySlot, back, words, t } =
    props;
  const at = useSame((s) => s);
  const said = useSaid((s) => s);
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const inputRef = useRef<HTMLInputElement>(null);

  const onStepBack = at.step === "ready" || at.step === "waiting" ? backToEnter : undefined;

  const submit = (e: FormEvent): void => {
    e.preventDefault();
    if (unregistered) {
      need();
      return;
    }
    void find(inputRef.current?.value ?? "");
  };

  return (
    <IdentityPage
      title={words.kernel("登录")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      {at.step === "done" ? (
        <Welcome
          {...props}
          did={at.did}
          rows={[{ id: "identity", label: t("身份"), note: t("已同步私人加密数据"), state: "done", text: t("已接收") }]}
          note={t("「{city}」上的登录状态不受影响。", { city: at.city.name ?? at.city.site })}
        />
      ) : at.step === "ready" || at.step === "waiting" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("前往「{city}」确认登录", { city: at.city.name ?? at.city.site })}</h2>
          <p {...enter(1, "muted")}>{t("将在新窗口打开该城邦登录页，点同意后自动同步身份与私人加密数据。")}</p>
          <WhoCard
            mark={at.city.did}
            name={at.city.name ?? at.city.site}
            line={at.city.origin}
            rows={at.step === "ready" && at.accountLabel ? [[words.kernel("账号"), at.accountLabel]] : []}
            i={2}
          />
          <div {...enter(3, "jr-acts")}>
            <button className="btn primary" type="button" disabled={at.step === "waiting"} onClick={open}>
              {at.step === "waiting" ? t("等待窗口确认…") : t("打开登录窗口")}
            </button>
            <button className="link" type="button" onClick={backToEnter}>
              {t("换一座城邦")}
            </button>
          </div>
          <p className={said ? "jr-said warn" : "jr-said"} aria-live="polite">
            {said}
          </p>
        </div>
      ) : (
        <form className="jr" onSubmit={submit}>
          <h2 {...enter(0)}>{t("从其他城邦登录")}</h2>
          <p {...enter(1, "muted")}>{t("输入本浏览器已登录的另一座城邦网址，或你在那里的句柄。")}</p>
          <input
            ref={inputRef}
            className="id-field"
            type="text"
            autoComplete="url"
            placeholder={t("例如 zuchiangmai.com 或 alice.zuchiangmai.com")}
            aria-label={t("城邦网址或句柄")}
            spellCheck={false}
            autoCapitalize="off"
          />
          <div className="jr-acts">
            <button className="btn primary" type="submit" disabled={at.busy || down}>
              {at.busy ? t("正在核验…") : needsCity(t("继续"), down, words)}
            </button>
          </div>
          <p className={said ? "jr-said warn" : "jr-said"} aria-live="polite">
            {said}
          </p>
        </form>
      )}
    </IdentityPage>
  );
}
