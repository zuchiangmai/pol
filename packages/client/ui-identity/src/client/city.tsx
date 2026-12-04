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
      title={words.kernel("Sign In")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      {at.step === "done" ? (
        <Welcome
          {...props}
          did={at.did}
          rows={[{ id: "identity", label: t("Identity"), note: t("Private encrypted data synced"), state: "done", text: t("Received") }]}
          note={t("You stay signed in on {city}.", { city: at.city.name ?? at.city.site })}
        />
      ) : at.step === "ready" || at.step === "waiting" ? (
        <div className="jr">
          <h2 {...enter(0)}>{t("Confirm sign-in on {city}", { city: at.city.name ?? at.city.site })}</h2>
          <p {...enter(1, "muted")}>
            {t("Opens the city’s sign-in window. Once you approve, your identity and private encrypted data sync automatically.")}
          </p>
          <WhoCard
            mark={at.city.did}
            name={at.city.name ?? at.city.site}
            line={at.city.origin}
            rows={at.step === "ready" && at.accountLabel ? [[words.kernel("Account"), at.accountLabel]] : []}
            i={2}
          />
          <div {...enter(3, "jr-acts")}>
            <button className="btn primary" type="button" disabled={at.step === "waiting"} onClick={open}>
              {at.step === "waiting" ? t("Waiting for approval…") : t("Open Sign-In Window")}
            </button>
            <button className="link" type="button" onClick={backToEnter}>
              {t("Try another city")}
            </button>
          </div>
          <p className={said ? "jr-said warn" : "jr-said"} aria-live="polite">
            {said}
          </p>
        </div>
      ) : (
        <form className="jr" onSubmit={submit}>
          <h2 {...enter(0)}>{t("Sign in from another city")}</h2>
          <p {...enter(1, "muted")}>{t("Enter another city you’re signed in to in this browser, or your handle there.")}</p>
          <input
            ref={inputRef}
            className="id-field"
            type="text"
            autoComplete="url"
            placeholder={t("e.g. zuchiangmai.com or alice.zuchiangmai.com")}
            aria-label={t("City address or handle")}
            spellCheck={false}
            autoCapitalize="off"
          />
          <div className="jr-acts">
            <button className="btn primary" type="submit" disabled={at.busy || down}>
              {at.busy ? t("Verifying…") : needsCity(t("Continue"), down, words)}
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
