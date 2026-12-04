import type { MainProps } from "@pol/ui";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";
import type { RecoverCheck } from "../recover.ts";
import { readSheet as sheetOf } from "../recovery.ts";
import { enter, Rows } from "./journey.tsx";
import { type Way, Ways } from "./keeping.tsx";
import { type Chrome, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";
import { Card, Welcome } from "./receive.tsx";

export interface RecoverFace extends Chrome, Net {
  readonly hooks: NetHooks;
  readonly check: (account: string, key: string) => RecoverCheck | undefined;
  /** The DID the account names; undefined when none has that handle. */
  readonly find: (account: string) => Promise<string | undefined>;
  /** Logs in with the recovery key; rejects with what went wrong. */
  readonly recover: (account: string, key: string) => Promise<void>;
  /** The text of the QR code in a 恢复单 picture the person chose; undefined when it holds none. */
  readonly readSheet: (file: Blob) => Promise<string | undefined>;
  readonly enter?: (address?: string) => void;
  readonly saveNickname?: (nickname: string) => Promise<void>;
}

export type RecoverProps = MainProps<RecoverFace, "pol-identity">;

const refusal = (why: RecoverCheck, words: Words): string =>
  why === "no-key"
    ? words.kernel("Enter your recovery key.")
    : why === "bad-key"
      ? words.kernel("One character in the recovery key is wrong. Check it.")
      : words.kernel("Enter the account.");

type Screen =
  | { readonly at: "enter" }
  | { readonly at: "found"; readonly did: string }
  | { readonly at: "doing"; readonly did: string }
  | { readonly at: "done"; readonly did: string };

function Flow(props: RecoverProps & { readonly screen: Screen; readonly setScreen: (next: Screen) => void }): ReactNode {
  const { check, find, recover, readSheet, useLink, useRegistration, need, useName, screen, setScreen, words, t } = props;
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const account = useRef<HTMLInputElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const picked = useRef<{ readonly did: string; readonly key: string } | undefined>(undefined);
  const brought = useRef<string | undefined>(undefined);
  const [way, setWay] = useState<Way>("manager");
  const [sheetRead, setSheetRead] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);

  const given = (): { readonly account: string; readonly key: string } =>
    way === "sheet" && picked.current
      ? { account: picked.current.did, key: picked.current.key }
      : { account: account.current?.value ?? "", key: key.current?.value ?? "" };

  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (unregistered) return need();
    const { account: name, key: text } = given();
    const wrong = check(name, text);
    if (wrong) return setSaid(refusal(wrong, words));
    setBusy(true);
    setSaid("");
    try {
      const did = await find(name);
      if (!did) {
        setSaid(t("No identity has this handle"));
        return;
      }
      brought.current = text;
      if (key.current) key.current.value = "";
      setScreen({ at: "found", did });
    } catch (err) {
      setSaid(t("Couldn’t find it: {why}", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  const login = async (did: string): Promise<void> => {
    const text = brought.current ?? "";
    setScreen({ at: "doing", did });
    try {
      await recover(did, text);
      setScreen({ at: "done", did });
    } catch (err) {
      setScreen({ at: "enter" });
      setSaid(t("Couldn’t sign in: {why}", { why: err instanceof Error ? err.message : String(err) }));
    } finally {
      brought.current = undefined;
      picked.current = undefined;
      setSheetRead(false);
    }
  };

  const chosen = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const text = await readSheet(file).catch(() => undefined);
    const sheet = text === undefined ? undefined : sheetOf(text);
    if (!sheet) {
      setSheetRead(false);
      return setSaid(t("Couldn’t find a recovery sheet QR code in this image."));
    }
    picked.current = { did: sheet.did, key: sheet.key };
    setSheetRead(true);
    setSaid(t("Account and recovery key read from the recovery sheet."));
  };

  if (screen.at === "done")
    return (
      <Welcome
        {...props}
        did={screen.did}
        rows={[{ id: "identity", label: t("Identity"), note: t("Added a new key for this device"), state: "done", text: t("Restored") }]}
        note={t("Your other signed-in devices keep working as before.")}
      />
    );
  if (screen.at === "doing")
    return (
      <div className="jr">
        <h2 {...enter(0)}>{t("Restoring…")}</h2>
        <Rows
          rows={[
            { id: "identity", label: t("Identity"), note: t("Adding a new key for this device…"), state: "doing", text: t("Restoring…") },
          ]}
          label={t("Restore progress")}
          i={1}
        />
      </div>
    );
  if (screen.at === "found")
    return (
      <div className="jr">
        <h2 {...enter(0)}>{t("Sign in as this identity?")}</h2>
        <p {...enter(1, "muted")}>{t("Your account is:")}</p>
        <Card did={screen.did} useName={useName} t={t} i={2} />
        <p {...enter(3, "jr-note")}>{t("Adds a new key for this device. Your other signed-in devices stay signed in.")}</p>
        <div className="jr-acts">
          <button className="btn primary" type="button" disabled={down} onClick={() => void login(screen.did)}>
            {needsCity(t("That’s Me, Sign In"), down, words)}
          </button>
          <button
            className="link"
            type="button"
            onClick={() => {
              brought.current = undefined;
              setScreen({ at: "enter" });
            }}
          >
            {t("No, Try Another")}
          </button>
        </div>
      </div>
    );
  return (
    <form className="jr" onSubmit={(e) => void submit(e)}>
      <h2 {...enter(0)}>{t("Get your recovery key")}</h2>
      <p {...enter(1, "muted")}>{t("Get it from where you saved it.")}</p>
      {}
      <Ways way={way} onWay={setWay} t={t} />
      {}
      <div className={way === "manager" ? "jr" : "jr jr-hidden"}>
        <input
          ref={account}
          className="id-field"
          type="text"
          name="username"
          autoComplete="username"
          placeholder={t("Handle or Identity ID")}
          spellCheck={false}
          aria-label={words.kernel("Account")}
          autoCapitalize="off"
        />
        <input
          ref={key}
          className="id-field"
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder={words.kernel("Recovery key")}
          spellCheck={false}
          aria-label={words.kernel("Recovery key")}
          autoCapitalize="off"
        />
        <p className="muted">{t("Select a field, and your password manager will suggest the entry you saved for this site.")}</p>
      </div>
      {way === "sheet" ? (
        <label className="kp-pick">
          <b>{sheetRead ? t("Read. Choose another") : t("Choose Recovery Sheet Image")}</b>
          <span>{t("From your photos or files. The QR code is read only on this device.")}</span>
          <input type="file" accept="image/*" hidden onChange={(e) => void chosen(e)} />
        </label>
      ) : null}
      <div className="jr-acts">
        <button className="btn primary" type="submit" disabled={busy || down || (way === "sheet" && !sheetRead)}>
          {needsCity(t("Continue"), down, words)}
        </button>
      </div>
      <p className="jr-said" aria-live="polite">
        {said}
      </p>
    </form>
  );
}

export function RecoverPage(props: RecoverProps): ReactNode {
  const { usePanelInfo, renderFactorySlot, back, words } = props;
  const move = usePanelInfo((info) => info.move);
  const [screenState, setScreenState] = useState<{ readonly move: number; readonly screen: Screen }>({
    move,
    screen: { at: "enter" },
  });
  const screen: Screen = screenState.move === move ? screenState.screen : { at: "enter" };
  const setScreen = (next: Screen): void => setScreenState({ move, screen: next });
  const onStepBack = screen.at === "found" ? () => setScreen({ at: "enter" }) : undefined;
  return (
    <IdentityPage
      title={words.kernel("Sign In")}
      renderFactorySlot={renderFactorySlot}
      usePanelInfo={usePanelInfo}
      back={back}
      onStepBack={onStepBack}
    >
      <Flow key={move} {...props} screen={screen} setScreen={setScreen} />
    </IdentityPage>
  );
}
