import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useCallback, useRef, useState } from "react";
import type { Giving } from "../model.ts";
import { type Chrome, cityName, EmbeddedNote, IdentityPage, type Words } from "./page.tsx";

export interface GiveFace extends Chrome {
  readonly hooks: { readonly giving: Source<Giving>; readonly said: Source<string>; readonly ready: Source<boolean> };
  /** A code the viewfinder read: true once one is taken; false for what is not a code. */
  readonly take: (code: string) => boolean;
  /** 允许: the sealed key goes to the new device's room. */
  readonly allow: () => Promise<void>;
  /** 取消: nothing is handed over. */
  readonly cancel: () => void;
  /** The camera's viewfinder in `box`, reading codes; what it returns closes it. */
  readonly lens: (box: HTMLElement, onCode: (code: string) => void) => () => void;
  /** What the city is called on a home screen (the page's apple-mobile-web-app-title); undefined when it says nothing. */
  readonly appName: () => string | undefined;
}

export type GiveProps = MainProps<GiveFace, "pol-identity">;
type T = GiveProps["t"];

function Back({ label, onClick }: { label: string; onClick: () => void }): ReactNode {
  return (
    <div className="row">
      <button className="btn primary" type="button" onClick={onClick}>
        {label}
      </button>
    </div>
  );
}

function describeRelayError(why: string, t: T): string {
  if (/the relay answered 429\b/.test(why)) return t("The sign-in relay is busy (429). Wait a moment and tap Try again.");
  if (/the relay answered (?:408|5\d\d)\b/.test(why)) return t("The sign-in relay is temporarily busy. Wait a moment and tap Try again.");
  return why;
}

function Answer({
  at,
  allow,
  cancel,
  go,
  words,
  t,
}: {
  at: Giving;
  allow: () => Promise<void>;
  cancel: () => void;
  go: (address: string) => void;
  words: Words;
  t: T;
}): ReactNode {
  const done = (): void => go("/");
  switch (at.step) {
    case "reading":
      return <p className="muted">{t("Reading…")}</p>;
    case "confirm":
      return (
        <>
          <h2>{at.name ? t("Let a new device sign in as “{name}”?", { name: at.name }) : t("Let a new device sign in as you?")}</h2>
          <p className="muted">{t("After it signs in, that device can act as you.")}</p>
          <dl className="id-rows">
            {at.city ? (
              <>
                <dt>{t("City")}</dt>
                <dd>{at.city}</dd>
              </>
            ) : null}
            <dt>{t("URL")}</dt>
            <dd>{at.site}</dd>
          </dl>
          <div className="row">
            <button
              className="btn"
              type="button"
              disabled={at.sending}
              onClick={() => {
                cancel();
                done();
              }}
            >
              {words.kernel("Cancel")}
            </button>
            <button className="btn primary" type="button" disabled={at.sending} onClick={() => void allow()}>
              {t("Allow")}
            </button>
          </div>
        </>
      );
    case "sent":
      return (
        <>
          <h2>{t("Check the number")}</h2>
          <p className="muted">{t("The new device should show the same number.")}</p>
          <p className="id-code">{at.number}</p>
          <Back label={t("Done")} onClick={done} />
        </>
      );
    case "used":
      return (
        <>
          <h2>{t("This code has already been used")}</h2>
          <p className="muted">{t("Create a new one on the new device.")}</p>
          <Back label={t("OK", { $ctx: "acknowledge button" })} onClick={done} />
        </>
      );
    case "failed":
      return (
        <>
          <h2>{t("Not handed over")}</h2>
          <p className="muted">{describeRelayError(at.why, t)}</p>
          {at.answered ? (
            <div className="row">
              <button
                className="btn"
                type="button"
                disabled={at.retrying === true}
                onClick={() => {
                  cancel();
                  done();
                }}
              >
                {words.kernel("Cancel")}
              </button>
              <button className="btn primary" type="button" disabled={at.retrying === true} onClick={() => void allow()}>
                {t("Try again")}
              </button>
            </div>
          ) : null}
        </>
      );
    default:
      return null;
  }
}

function Viewfinder({
  take,
  lens,
  onInvalid,
  t,
}: {
  take: GiveFace["take"];
  lens: GiveFace["lens"];
  onInvalid: (wrong: boolean) => void;
  t: T;
}): ReactNode {
  const [taken, setTaken] = useState(false);
  const [link, setLink] = useState("");
  const hit = useRef<(code: string) => void>(() => {});
  hit.current = (code) => {
    if (taken) return;
    const ok = take(code.trim());
    onInvalid(!ok);
    if (ok) setTaken(true);
  };
  const submit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    const trimmed = link.trim();
    if (!trimmed) return;
    hit.current(trimmed);
  };
  const cam = useCallback((node: HTMLDivElement | null) => (node ? lens(node, (code) => hit.current(code)) : undefined), [lens]);
  return (
    <>
      <p className="id-lead">{t("On the new device, choose “Sign In with Your Phone”, then scan the code it shows.")}</p>
      {taken ? <div className="id-cam" /> : <div className="id-cam" ref={cam} />}
      <form className="id-paste" onSubmit={submit}>
        <input
          className="id-field"
          type="url"
          autoComplete="off"
          placeholder={t("Paste the sign-in link from the new device")}
          aria-label={t("Paste the sign-in link from the new device")}
          value={link}
          onChange={(e) => {
            setLink(e.target.value);
            onInvalid(false);
          }}
        />
        <button className="btn" type="submit">
          {t("OK")}
        </button>
      </form>
    </>
  );
}

function NoIdentity({ city, app, t }: { readonly city: string; readonly app: string; readonly t: T }): ReactNode {
  return (
    <>
      <h2>{t("This device isn’t signed in")}</h2>
      <p className="muted">{t("Scan this code with a phone that’s signed in to {city}.", { city })}</p>
      <div className="id-hint">
        <strong>{t("Added “{app}” to your Home Screen?", { app })}</strong>
        <p className="muted">
          {t(
            "Your identity is there. Open “{app}” from the Home Screen, choose your avatar in the top-right corner, then choose Connect New Device.",
            { app },
          )}
        </p>
      </div>
    </>
  );
}

export function GivePage(props: GiveProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, t } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={t("Connect New Device")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Give key={move} {...props} /> : null}
    </IdentityPage>
  );
}

function Give({ useGiving, useSaid, useCity, embedded, appName, take, allow, cancel, lens, go, words, t }: GiveProps): ReactNode {
  const at = useGiving((g) => g);
  const said = useSaid((s) => s);
  const city = cityName(
    useCity((c) => c.name),
    words,
  );
  const app = appName() || city;
  const [invalid, setInvalid] = useState(false);
  return (
    <div>
      <div className="id-link">
        {embedded ? <EmbeddedNote t={t} /> : null}
        {at.step === "scan" ? (
          <Viewfinder take={take} lens={lens} onInvalid={setInvalid} t={t} />
        ) : at.step === "none" ? (
          <NoIdentity city={city} app={app} t={t} />
        ) : (
          <Answer at={at} allow={allow} cancel={cancel} go={go} words={words} t={t} />
        )}
      </div>
      <p className="muted id-status" aria-live="polite">
        {invalid ? words.kernel("This code isn’t valid.") : said}
      </p>
    </div>
  );
}

/** /link: the same question as the viewfinder's; without an identity here, where it is. */
export function LinkPage(props: GiveProps): ReactNode {
  const { useGiving, useCity, usePanelInfo, renderFactorySlot, back, embedded, allow, cancel, appName, go, words, t } = props;
  const at = useGiving((g) => g);
  const city = cityName(
    useCity((c) => c.name),
    words,
  );
  const app = appName() || city;
  return (
    <IdentityPage title={t("Connect New Device")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="id-link">
        {embedded ? <EmbeddedNote t={t} /> : null}
        {at.step === "cut" ? (
          <>
            <h2>{t("This link is incomplete.")}</h2>
            <p className="muted">{t("Create a new code on the new device and scan again.")}</p>
          </>
        ) : at.step === "none" ? (
          <NoIdentity city={city} app={app} t={t} />
        ) : (
          <Answer at={at} allow={allow} cancel={cancel} go={go} words={words} t={t} />
        )}
      </div>
    </IdentityPage>
  );
}
