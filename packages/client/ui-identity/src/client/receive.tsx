import { shortName } from "@pol/contract/names";
import type { MainProps, Source } from "@pol/ui";
import { Qr, Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useState } from "react";
import type { AccountItem, Receiving } from "../model.ts";
import { CityMark, DoneHead, enter, type Row, Rows, WhoCard } from "./journey.tsx";
import { type Chrome, cityName, EmbeddedNote, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";

export interface ReceiveFace extends Chrome, Net {
  /** Whether the upgrade's page is on this device (its row shows it), and any accounts kept in the keyring. */
  readonly hooks: {
    readonly upgradable: Source<boolean>;
    readonly accounts: Source<readonly AccountItem[]>;
  } & NetHooks;
  readonly switchAccount?: (did: string) => Promise<boolean>;
  readonly removeAccount?: (did: string, force?: boolean) => Promise<string | undefined>;
}

export type ReceiveProps = MainProps<ReceiveFace, "pol-identity">;

const NEW_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="10" cy="8" r="3.5" />
    <path d="M4 19c0-3.2 2.7-5.5 6-5.5s6 2.3 6 5.5" />
    <path d="M19 8v6M16 11h6" />
  </svg>
);
const QR_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <rect x="4" y="4" width="6" height="6" rx="1" />
    <rect x="14" y="4" width="6" height="6" rx="1" />
    <rect x="4" y="14" width="6" height="6" rx="1" />
    <path d="M14 14h2v2h-2zM18 18h2v2h-2zM14 20h2M20 14v2" />
  </svg>
);
const KEY_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M17 6l3 3M14.5 8.5l2 2" />
  </svg>
);
const CITY_ICON = (
  <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="12" cy="12" r="8" />
    <path d="M4 12h16M12 4a12 12 0 0 1 0 16M12 4a12 12 0 0 0 0 16" />
  </svg>
);

export function ReceivePage(props: ReceiveProps): ReactNode {
  const {
    useUpgradable,
    useAccounts,
    useLink,
    useRegistration,
    need,
    switchAccount,
    removeAccount,
    embedded,
    useCity,
    usePanelInfo,
    renderFactorySlot,
    back,
    go,
    words,
    t,
  } = props;
  const upgradable = useUpgradable((on) => on);
  const accounts = useAccounts((list) => list);
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const [removing, setRemoving] = useState<string | null>(null);
  const city = useCity((c) => c.did);
  const name = cityName(
    useCity((c) => c.name),
    words,
  );
  const hasAccounts = accounts.length > 0 && switchAccount !== undefined;

  return (
    <IdentityPage title={words.kernel("Sign In")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        {embedded ? <EmbeddedNote t={t} /> : null}
        <CityMark did={city} />
        <h2 {...enter(1, "center")}>{name}</h2>
        <p {...enter(2, "muted center")}>
          {hasAccounts
            ? t("Choose an account saved on this device, or sign in another way.")
            : t("Scan with a device that’s already signed in, or sign in with your recovery key.")}
        </p>
        {hasAccounts ? (
          <ul {...enter(3, "jr-accounts")}>
            {accounts.map((acc) => {
              const label = acc.name ?? `…${acc.did.slice(-6)}`;
              const sub = acc.handle ?? `${acc.did.slice(0, 12)}…${acc.did.slice(-6)}`;
              const isRemoving = removing === acc.did;
              return (
                <li key={acc.did} className="jr-account">
                  {isRemoving && removeAccount ? (
                    <div className="jr-account-confirm">
                      <p>
                        {acc.recovery === "unsaved"
                          ? t(
                              "This account’s recovery key hasn’t been saved yet. If you remove the account from this device, you can never get it back.",
                            )
                          : t(
                              "Remove {name} from this device? To sign in here again, you’ll need to scan with a signed-in device or use the recovery key.",
                              { name: label },
                            )}
                      </p>
                      <div className="jr-account-acts">
                        <button
                          type="button"
                          className="btn danger"
                          onClick={() => {
                            void removeAccount(acc.did, acc.recovery === "unsaved").then(() => setRemoving(null));
                          }}
                        >
                          {acc.recovery === "unsaved" ? t("Discard and Remove") : t("Remove", { $ctx: "confirm dialog action" })}
                        </button>
                        <button type="button" className="btn" onClick={() => setRemoving(null)}>
                          {t("Cancel")}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="jr-account-row">
                      <button type="button" className="jr-account-enter" onClick={() => void switchAccount(acc.did)}>
                        <Sigil value={acc.did} size={44} />
                        <span className="jr-account-text">
                          <b>{label}</b>
                          <small>{sub}</small>
                        </span>
                        <i aria-hidden="true">›</i>
                      </button>
                      {removeAccount ? (
                        <button
                          type="button"
                          className="jr-account-rm"
                          aria-label={t("Remove {name} from This Device", { name: label })}
                          onClick={() => setRemoving(acc.did)}
                        >
                          {t("Remove")}
                        </button>
                      ) : null}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        <button
          {...enter(hasAccounts ? 4 : 3, "jr-choice")}
          type="button"
          disabled={down}
          onClick={() => (unregistered ? need() : go("/receive/scan"))}
        >
          <i>{QR_ICON}</i>
          <span>
            <b>{needsCity(t("Scan to Sign In"), down, words)}</b>
            <span>{t("A phone or computer already signed in to this city")}</span>
          </span>
          <em>{t("Fastest")}</em>
        </button>
        <button
          {...enter(hasAccounts ? 5 : 4, "jr-choice")}
          type="button"
          disabled={down}
          onClick={() => (unregistered ? need() : go("/receive/city"))}
        >
          <i>{CITY_ICON}</i>
          <span>
            <b>{needsCity(t("Sign in from another city", { $ctx: "sign-in option" }), down, words)}</b>
            <span>{t("Use a city already signed in on this browser")}</span>
          </span>
        </button>
        <button {...enter(hasAccounts ? 6 : 5, "jr-choice")} type="button" onClick={() => go("/recover")}>
          <i>{KEY_ICON}</i>
          <span>
            <b>{t("Use Recovery Key")}</b>
            <span>{t("Recovery sheet image, or the key in your password manager")}</span>
          </span>
        </button>
        <div {...enter(hasAccounts ? 7 : 6, "jr-acts")}>
          <p className="jr-aside">
            {t("Don’t have an account?")}
            <button className="link" type="button" onClick={() => go(hasAccounts ? "/new?add=1" : "/new")}>
              {t("Sign Up", { $ctx: "new account option" })}
            </button>
          </p>
          {upgradable ? (
            <p className="jr-aside">
              {t("Have a recovery key from the old version?")}
              <button className="link" type="button" onClick={() => go("/upgrade/key")}>
                {t("Upgrade Old Identity")}
              </button>
            </p>
          ) : null}
        </div>
      </div>
    </IdentityPage>
  );
}

/** 添加账户 (/receive/add): adds another identity alongside the ones already kept on this device. */
export function AddAccountPage(props: ReceiveProps): ReactNode {
  const { useLink, usePanelInfo, renderFactorySlot, back, go, words, t } = props;
  const down = useLink((link) => link === "down");
  return (
    <IdentityPage title={t("Add Account")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <div className="jr">
        <h2 {...enter(0)}>{t("Add Another Account")}</h2>
        <p {...enter(1, "muted")}>{t("Your current account stays on this device, and you can switch back anytime.")}</p>
        <button {...enter(2, "jr-choice")} type="button" onClick={() => go("/new?add=1")}>
          <i>{NEW_ICON}</i>
          <span>
            <b>{t("Sign Up", { $ctx: "new account option" })}</b>
            <span>{t("Choose a name to create a new account")}</span>
          </span>
        </button>
        <button {...enter(3, "jr-choice")} type="button" disabled={down} onClick={() => go("/receive/scan")}>
          <i>{QR_ICON}</i>
          <span>
            <b>{needsCity(t("Scan to Sign In"), down, words)}</b>
            <span>{t("A phone or computer already signed in to this city")}</span>
          </span>
          <em>{t("Fastest")}</em>
        </button>
        <button {...enter(4, "jr-choice")} type="button" disabled={down} onClick={() => go("/receive/city")}>
          <i>{CITY_ICON}</i>
          <span>
            <b>{needsCity(t("Sign in from another city", { $ctx: "sign-in option" }), down, words)}</b>
            <span>{t("Use a city already signed in on this browser")}</span>
          </span>
        </button>
        <button {...enter(5, "jr-choice")} type="button" onClick={() => go("/recover")}>
          <i>{KEY_ICON}</i>
          <span>
            <b>{t("Use Recovery Key")}</b>
            <span>{t("Recovery sheet image, or the key in your password manager")}</span>
          </span>
        </button>
      </div>
    </IdentityPage>
  );
}

export function WaysPage(props: ReceiveProps): ReactNode {
  return <ReceivePage {...props} />;
}

const CODE_MS = 5 * 60_000;

const clock = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

export interface ScanFace extends Chrome {
  readonly hooks: { readonly receiving: Source<Receiving>; readonly said: Source<string> };
  readonly again: () => void;
  readonly yes: () => Promise<boolean>;
  readonly no: () => void;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
  readonly copy: (text: string) => Promise<boolean>;
  readonly now: () => number;
}

export type ScanProps = MainProps<ScanFace, "pol-identity">;
type T = ScanProps["t"];

function Again({ again, words }: { again: () => void; words: Words }): ReactNode {
  return (
    <div className="row">
      <button className="btn primary" type="button" onClick={again}>
        {words.kernel("Generate Again")}
      </button>
    </div>
  );
}

interface CodeProps {
  readonly url: string;
  readonly until: number;
  readonly now: () => number;
  readonly copy: ScanFace["copy"];
  readonly city: string;
  readonly words: Words;
  readonly t: T;
}

function Code({ url, until, now, copy, city, words, t }: CodeProps): ReactNode {
  const [, tick] = useState(0);
  const [copied, setCopied] = useState("");
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  const ms = until - now();
  const share = Math.max(0, Math.min(100, (ms / CODE_MS) * 100));
  const take = async (): Promise<void> =>
    setCopied((await copy(url)) ? words.kernel("Copied") : words.health("Couldn’t copy. Copy it manually."));
  return (
    <>
      <h2>{t("Sign In with Your Phone")}</h2>
      <div className="id-qr">
        <Qr value={url} />
      </div>
      <ol className="id-steps">
        <li>{city ? t("Open “{city}” on a device that’s signed in", { city }) : t("Open this city on a device that’s signed in")}</li>
        <li>{t("Choose your avatar, then “Connect New Device”, or use your phone’s camera")}</li>
        <li>{t("Scan this QR code")}</li>
      </ol>
      <p className="id-left">
        <span className="id-bar">
          <i style={{ width: `${share}%` }} />
        </span>
        <span>{t("Expires in {time}", { time: clock(ms) })}</span>
      </p>
      <div className="row">
        <button className="btn" type="button" onClick={() => void take()}>
          {t("Copy Link")}
        </button>
      </div>
      <p className="muted">{copied}</p>
    </>
  );
}

function Step({ at, props, onTaken }: { at: Receiving; props: ScanProps; onTaken: (did: string) => void }): ReactNode {
  const { again, yes, no, copy, now, useCity, words, t } = props;
  const city = cityName(
    useCity((c) => c.name),
    words,
  );
  switch (at.step) {
    case "starting":
      return null;
    case "code":
      return <Code url={at.url} until={at.until} now={now} copy={copy} city={city} words={words} t={t} />;
    case "expired":
      return (
        <>
          <h2>{t("Code expired")}</h2>
          <Again again={again} words={words} />
        </>
      );
    case "unreadable":
      return (
        <>
          <h2>{t("Couldn’t Sign In")}</h2>
          <p className="muted">{t("The information received couldn’t be verified. Scan again.")}</p>
          <Again again={again} words={words} />
        </>
      );
    case "cancelled":
      return (
        <>
          <h2>{t("Sign-in canceled for your safety")}</h2>
          <p className="muted">{t("The numbers don’t match. Create a new code and try again.")}</p>
          <Again again={again} words={words} />
        </>
      );
    case "compare":
      return (
        <div className="jr">
          <h2 {...enter(0)}>{t("Is this you?")}</h2>
          <p {...enter(1, "muted")}>{t("Does the signed-in device show the same number?")}</p>
          <p {...enter(2, "id-code")}>{at.number}</p>
          <Card did={at.did} useName={props.useName} t={t} />
          {at.replaces ? (
            <p className="muted">{t("Your current identity stays on this device, and you can switch back anytime.")}</p>
          ) : null}
          {at.refused ? (
            <Again again={again} words={words} />
          ) : (
            <div className="jr-acts">
              <button
                className="btn primary"
                type="button"
                disabled={at.taking}
                onClick={() => {
                  void yes().then((taken) => taken && onTaken(at.did));
                }}
              >
                {t("They Match, Sign In")}
              </button>
              <button className="btn" type="button" disabled={at.taking} onClick={no}>
                {words.kernel("Doesn’t Match")}
              </button>
            </div>
          )}
        </div>
      );
  }
}

export function ScanPage(props: ScanProps): ReactNode {
  const { useReceiving, useSaid, usePanelInfo, renderFactorySlot, back, words, t } = props;
  const at = useReceiving((r) => r);
  const said = useSaid((s) => s);
  const [taken, setTaken] = useState<string | undefined>(undefined);
  return (
    <IdentityPage title={words.kernel("Sign In")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {taken !== undefined ? (
        <Welcome
          {...props}
          did={taken}
          rows={[{ id: "identity", label: t("Identity"), state: "done", text: t("Received") }]}
          note={t("Your other device still works as before.")}
        />
      ) : (
        <>
          <div>
            <div className="id-link">
              <Step at={at} props={props} onTaken={setTaken} />
            </div>
            <p className="muted id-status" aria-live="polite">
              {said}
            </p>
          </div>
          <p className="muted">
            {at.step === "compare" && at.refused ? t("Couldn’t sign in: the information received couldn’t be verified.") : ""}
          </p>
        </>
      )}
    </IdentityPage>
  );
}

type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export function standingWord(city: { readonly resident: boolean; readonly roles: readonly string[] }, t: Say): string {
  if (city.roles.includes("coordinator")) return t("Coordinator");
  if (city.roles.includes("curator")) return t("Curator");
  if (city.roles.includes("inviter")) return t("Inviter");
  return city.resident ? t("Resident") : t("Visitor");
}

export function Card({
  did,
  useName,
  t,
  i = 3,
}: {
  readonly did: string;
  readonly useName: ScanProps["useName"];
  readonly t: Say;
  readonly i?: number;
}): ReactNode {
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const short = `${did.slice(0, 12)}…${did.slice(-6)}`;
  return <WhoCard mark={did} name={name || t("This identity")} line={short} i={i} />;
}

export interface WelcomeProps {
  readonly did: string;
  readonly rows: readonly Row[];
  readonly note?: string;
  readonly useCity: ScanProps["useCity"];
  readonly useName: ScanProps["useName"];
  readonly go: (address: string) => void;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
  readonly t: Say;
}

export function Welcome({ did, rows, note, useCity, useName, go, enter: enterDesk, saveNickname, t }: WelcomeProps): ReactNode {
  const city = useCity((c) => c.did);
  const loaded = useCity((c) => c.loaded);
  const standing = useCity((c) => standingWord(c, t));
  const resident = useCity((c) => c.resident);
  const name = useName(did, (n) => (n === shortName(did) ? "" : n));
  const [nickname, setNickname] = useState("");
  const [saving, setSaving] = useState(false);
  const all: Row[] = [
    ...rows,
    loaded
      ? { id: "city", label: t("This city"), state: resident ? "done" : "wait", text: standing }
      : { id: "city", label: t("This city"), state: "doing", text: t("Reading…", { $ctx: "status row text" }) },
  ];
  const finish = async (): Promise<void> => {
    const clean = nickname.trim();
    if (clean !== "" && saveNickname) {
      setSaving(true);
      await saveNickname(clean).catch(() => undefined);
    }
    if (enterDesk) enterDesk("/");
    else go("/");
  };
  return (
    <div className="jr">
      <DoneHead city={city} title={name ? t("Welcome back, {name}", { name }) : t("Welcome back")} />
      <Rows rows={all} label={t("Sign-in progress")} i={2} />
      {loaded && name === "" ? (
        <div className="jr-field jr-nick">
          <label className="jr-field-tag" htmlFor="welcome-nickname">
            {t("Display Name")}
          </label>
          <input
            id="welcome-nickname"
            type="text"
            name="nickname"
            autoComplete="nickname"
            maxLength={40}
            placeholder={t("Nickname in this city (optional)")}
            aria-label={t("Display Name")}
            value={nickname}
            onChange={(e) => setNickname(e.target.value)}
          />
        </div>
      ) : null}
      {note ? <p className="muted">{note}</p> : null}
      <div className="jr-acts">
        <button className="btn primary" type="button" disabled={saving} onClick={() => void finish()}>
          {t("Go to Home")}
        </button>
      </div>
    </div>
  );
}
