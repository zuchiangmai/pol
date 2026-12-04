import { SITE_NAME } from "@pol/app-kit";
import type { MainProps, RenderSlotOf, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PersonAvatar } from "@pol/ui-kit/figures";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { NameCheck, Person, RecoveryCheck, RecoveryState } from "../model.ts";
import { KeyText, Prove, SheetSave, type SheetTools, type Way } from "./keeping.tsx";
import type { Net, NetHooks, Words } from "./page.tsx";
import { username } from "./remember.tsx";
import "./section.css";

const HANDLE_CHECK_MS = 300;

/** Props injected into `IdentitySection` inside Settings (`hall.section`). */
export interface SectionFace extends Net {
  readonly hooks: { readonly person: Source<Person | undefined> } & NetHooks;
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** Signs out to a clean new-user view while keeping the account in this device's keyring. */
  readonly signOut: () => Promise<string | undefined>;
  /** Permanently removes the active account and its local stores from this device. */
  readonly removeAccount?: (force?: boolean) => Promise<string | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
  readonly paste: () => Promise<string | undefined>;
  readonly sheet: SheetTools;
  readonly words: Words;
  readonly saveNickname?: (nickname: string) => Promise<void>;
  readonly saveAvatar?: (bytes: Uint8Array, mime: string) => Promise<void>;
  readonly clearAvatar?: () => Promise<void>;
  readonly checkHandle?: (want: string) => Promise<NameCheck>;
  readonly saveHandle?: (want: string) => Promise<void>;
}

/** Slot owner passed by `app-hall` when rendering `hall.section`. */
export interface HallSectionOwner {
  readonly section: string;
  readonly place: string;
  readonly sub?: string;
  readonly home?: string;
}

/** Full component props for `IdentitySection`. */
export type SectionProps = Omit<MainProps<SectionFace, "pol-identity">, "sub" | "renderSlot"> &
  HallSectionOwner & {
    readonly renderSlot?: RenderSlotOf<"app-hall.card"> | object;
  };
type T = SectionProps["t"];

/** Renders the Identity (`身份`) section in Settings. */
export function IdentitySection(props: SectionProps): ReactNode {
  const { usePerson, section, place, sub = "", home = "/settings/hall", t } = props;
  const person = usePerson((p) => p);
  if (section !== "me" || place !== "pane") return null;
  if (!person) return <p className="meta">{t("There’s no identity on this device yet.")}</p>;
  const base = `${home}/me`;
  if (sub === "key/check" && (person.recovery === "unsaved" || person.recovery === "kept"))
    return <CheckPage {...props} person={person} base={base} />;
  if (sub === "key" || sub === "key/check") return <RecoveryPage {...props} person={person} base={base} />;
  return <Overview {...props} person={person} base={base} />;
}

type Inner = SectionProps & { readonly person: Person; readonly base: string };

type HandleStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "checking" }
  | { readonly kind: "bad" }
  | { readonly kind: "taken" }
  | { readonly kind: "offline" }
  | { readonly kind: "free" }
  | { readonly kind: "error"; readonly text: string };

const stateOf = (s: RecoveryState, due: boolean, t: T): { readonly text: string; readonly warn: boolean } =>
  s === "unsaved"
    ? { text: t("Not confirmed"), warn: true }
    : due
      ? { text: t("Needs confirmation"), warn: true }
      : s === "kept"
        ? { text: t("Confirmed"), warn: false }
        : s === "saved"
          ? { text: t("Saved"), warn: false }
          : { text: t("Not on this device"), warn: false };

const Go = (): ReactNode => (
  <i className="hl-go" aria-hidden="true">
    ›
  </i>
);

function handleHintOf(status: HandleStatus, t: T): { readonly text: string; readonly tone: "muted" | "ok" | "warn" } {
  switch (status.kind) {
    case "idle":
      return { text: t("2 to 32 characters: lowercase letters, numbers and hyphens"), tone: "muted" };
    case "checking":
      return { text: t("Checking…"), tone: "muted" };
    case "bad":
      return { text: t("2 to 32 characters: lowercase letters, numbers and hyphens"), tone: "warn" };
    case "taken":
      return { text: t("This handle is taken. Choose another."), tone: "warn" };
    case "offline":
      return { text: t("Couldn’t reach the city. Connect to the internet to change your handle."), tone: "warn" };
    case "free":
      return { text: t("Available"), tone: "ok" };
    case "error":
      return { text: status.text, tone: "warn" };
  }
}

function handleFailureText(err: unknown, t: T): string {
  const word = err !== null && typeof err === "object" && "word" in err ? String((err as { word: unknown }).word) : "";
  if (word === "deny") return t("This handle is taken. Choose another.");
  if (word === "bad") return t("This handle can't be used. Choose another.");
  if (word === "offline" || word === "timeout") return t("Couldn’t reach the city. Connect to the internet to change your handle.");
  return err instanceof Error ? err.message : String(err);
}

function ProfileCard({
  person,
  closed,
  down,
  useAvatar,
  useFile,
  saveNickname,
  saveAvatar,
  clearAvatar,
  checkHandle,
  saveHandle,
  toast,
  t,
}: Pick<
  Inner,
  "person" | "useAvatar" | "useFile" | "saveNickname" | "saveAvatar" | "clearAvatar" | "checkHandle" | "saveHandle" | "toast" | "t"
> & {
  readonly closed: boolean;
  readonly down: boolean;
}): ReactNode {
  const liveAvatar = useAvatar(person.did, (a) => a);
  const shownAvatar = person.avatar !== undefined ? (person.avatar ?? undefined) : liveAvatar;
  const nickname = person.nickname ?? null;
  const currentHandle = person.name;

  const [editing, setEditing] = useState<"nickname" | "handle" | null>(null);
  const [draftNickname, setDraftNickname] = useState("");
  const [savingNickname, setSavingNickname] = useState(false);
  const [draftHandle, setDraftHandle] = useState("");
  const [handleStatus, setHandleStatus] = useState<HandleStatus>({ kind: "idle" });
  const [savingHandle, setSavingHandle] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const nicknameInputRef = useRef<HTMLInputElement>(null);
  const handleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing === "nickname") nicknameInputRef.current?.focus();
    if (editing === "handle") handleInputRef.current?.focus();
  }, [editing]);

  const wantedHandle = draftHandle.trim().toLowerCase();

  useEffect(() => {
    if (editing !== "handle") return undefined;
    if (wantedHandle === "" || wantedHandle === (currentHandle ?? "")) {
      setHandleStatus({ kind: "idle" });
      return undefined;
    }
    if (!SITE_NAME.test(wantedHandle)) {
      setHandleStatus({ kind: "bad" });
      return undefined;
    }
    if (down) {
      setHandleStatus({ kind: "offline" });
      return undefined;
    }
    if (!checkHandle) {
      setHandleStatus({ kind: "free" });
      return undefined;
    }
    setHandleStatus({ kind: "checking" });
    let alive = true;
    const timer = setTimeout(() => {
      void checkHandle(wantedHandle).then((answer) => {
        if (!alive) return;
        if (answer === "taken") setHandleStatus({ kind: "taken" });
        else if (answer === "bad") setHandleStatus({ kind: "bad" });
        else if (answer === "unknown") setHandleStatus({ kind: "offline" });
        else setHandleStatus({ kind: "free" });
      });
    }, HANDLE_CHECK_MS);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [editing, wantedHandle, currentHandle, down, checkHandle]);

  const openNickname = (): void => {
    if (closed || !saveNickname) return;
    setDraftNickname(nickname ?? "");
    setEditing("nickname");
  };

  const openHandle = (): void => {
    if (closed || !saveHandle) return;
    setDraftHandle(currentHandle ?? "");
    setHandleStatus({ kind: "idle" });
    setEditing("handle");
  };

  const submitNickname = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!saveNickname || savingNickname) return;
    setSavingNickname(true);
    try {
      await saveNickname(draftNickname);
      setEditing(null);
      toast(t("Display name saved"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSavingNickname(false);
    }
  };

  const submitHandle = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (!saveHandle || savingHandle) return;
    if (wantedHandle === (currentHandle ?? "")) {
      setEditing(null);
      return;
    }
    if (handleStatus.kind !== "free") return;
    setSavingHandle(true);
    try {
      await saveHandle(wantedHandle);
      setEditing(null);
      toast(t("Handle updated"));
    } catch (err) {
      setHandleStatus({ kind: "error", text: handleFailureText(err, t) });
    } finally {
      setSavingHandle(false);
    }
  };

  const onPickAvatar = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !saveAvatar) return;
    setAvatarBusy(true);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const mime = file.type || "image/png";
      await saveAvatar(bytes, mime);
      toast(t("Avatar updated"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setAvatarBusy(false);
    }
  };

  const onClearAvatar = async (): Promise<void> => {
    if (!clearAvatar || avatarBusy) return;
    setAvatarBusy(true);
    try {
      await clearAvatar();
      toast(t("Restored default avatar"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setAvatarBusy(false);
    }
  };

  const hint = handleHintOf(handleStatus, t);
  const canSubmitHandle = wantedHandle !== "" && (wantedHandle === (currentHandle ?? "") || handleStatus.kind === "free") && !down;

  return (
    <div className="me-card">
      <div className="me-avatar-col">
        {!closed && saveAvatar ? (
          <>
            <button
              type="button"
              className="me-avatar-btn"
              title={t("Change Avatar")}
              aria-label={t("Change Avatar")}
              disabled={avatarBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              <PersonAvatar did={person.did} avatar={shownAvatar} useFile={useFile} size={64} />
            </button>
            <input
              ref={fileInputRef}
              className="me-hidden"
              type="file"
              accept="image/*"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => void onPickAvatar(e)}
            />
            {shownAvatar !== undefined && clearAvatar ? (
              <button type="button" className="link me-avatar-reset" disabled={avatarBusy} onClick={() => void onClearAvatar()}>
                {t("Reset")}
              </button>
            ) : null}
          </>
        ) : (
          <span className="me-sigil">
            <PersonAvatar did={person.did} avatar={shownAvatar} useFile={useFile} size={64} />
          </span>
        )}
      </div>

      <div className="me-card-fields">
        {editing === "nickname" ? (
          <form className="me-edit-row" onSubmit={(e) => void submitNickname(e)}>
            <span className="me-field-label">{t("Display Name")}</span>
            <input
              ref={nicknameInputRef}
              className="field me-inline-in"
              type="text"
              maxLength={40}
              value={draftNickname}
              placeholder={t("Enter a display name")}
              aria-label={t("Display Name")}
              disabled={savingNickname}
              onChange={(e) => setDraftNickname(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditing(null);
              }}
            />
            <button type="submit" className="btn primary me-inline-btn" disabled={savingNickname}>
              {t("Save")}
            </button>
            <button type="button" className="btn me-inline-btn" disabled={savingNickname} onClick={() => setEditing(null)}>
              {t("Cancel")}
            </button>
          </form>
        ) : (
          <div className="me-profile-line">
            <span className="me-field-label">{t("Display Name")}</span>
            {!closed && saveNickname ? (
              <>
                <button type="button" className="me-inline-val" onClick={openNickname}>
                  <b className={nickname ? "me-nickname" : "me-nickname is-empty"}>{nickname ?? t("Set a display name")}</b>
                </button>
                <button type="button" className="link" onClick={openNickname}>
                  {t("Edit")}
                </button>
              </>
            ) : (
              <b className="grow me-nickname">{nickname ?? t("Not set")}</b>
            )}
          </div>
        )}

        {editing === "handle" ? (
          <form className="me-edit-handle" onSubmit={(e) => void submitHandle(e)}>
            <div className="me-edit-row">
              <span className="me-field-label">{t("Handle")}</span>
              <span className="me-handle-box">
                <span aria-hidden="true">@</span>
                <input
                  ref={handleInputRef}
                  className="me-handle-in"
                  type="text"
                  maxLength={32}
                  autoComplete="off"
                  autoCapitalize="off"
                  spellCheck={false}
                  value={draftHandle}
                  placeholder={t("For example, lin")}
                  aria-label={t("Handle")}
                  disabled={savingHandle}
                  onChange={(e) => setDraftHandle(e.target.value.toLowerCase())}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEditing(null);
                  }}
                />
              </span>
              <button type="submit" className="btn primary me-inline-btn" disabled={!canSubmitHandle || savingHandle}>
                {t("Save")}
              </button>
              <button type="button" className="btn me-inline-btn" disabled={savingHandle} onClick={() => setEditing(null)}>
                {t("Cancel")}
              </button>
            </div>
            <p className={`me-handle-hint ${hint.tone}`} aria-live="polite">
              {hint.text}
            </p>
          </form>
        ) : (
          <div className="me-profile-line">
            <span className="me-field-label">{t("Handle")}</span>
            {!closed && saveHandle ? (
              <>
                <button type="button" className="me-inline-val" onClick={openHandle}>
                  <span className={currentHandle ? "me-handle-text" : "me-handle-text is-empty"}>
                    {currentHandle ? `@${currentHandle}` : t("Set a handle")}
                  </span>
                </button>
                <button type="button" className="link" onClick={openHandle}>
                  {currentHandle ? t("Change") : t("Set")}
                </button>
              </>
            ) : (
              <span className="grow me-handle-text">{currentHandle ? `@${currentHandle}` : t("Not set")}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Overview({
  person,
  base,
  signOut,
  removeAccount,
  copy,
  toast,
  useRegistration,
  useCity,
  useLink,
  useAvatar,
  useFile,
  saveNickname,
  saveAvatar,
  clearAvatar,
  checkHandle,
  saveHandle,
  need,
  renderSlot,
  t,
}: Inner): ReactNode {
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const closed = useCity((c) => c.closed !== undefined);
  const down = useLink((l) => l === "down");
  const [removing, setRemoving] = useState(false);
  const [said, setSaid] = useState("");
  const state = stateOf(person.recovery, person.due, t);
  const confirmRemove = async (force: boolean): Promise<void> => {
    if (!removeAccount) return;
    const refused = await removeAccount(force);
    if (refused !== undefined) setSaid(refused);
  };
  const take = async (text: string): Promise<void> => {
    if (await copy(text)) toast(t("Copied"));
    else toast(t("Couldn’t copy."), true);
  };
  const slotCard =
    typeof renderSlot === "function" ? (renderSlot as RenderSlotOf<"app-hall.card">)("app-hall.card", { did: person.did }) : null;
  return (
    <div className="me-sec">
      <ProfileCard
        person={person}
        closed={closed}
        down={down}
        useAvatar={useAvatar}
        useFile={useFile}
        {...(saveNickname ? { saveNickname } : {})}
        {...(saveAvatar ? { saveAvatar } : {})}
        {...(clearAvatar ? { clearAvatar } : {})}
        {...(checkHandle ? { checkHandle } : {})}
        {...(saveHandle ? { saveHandle } : {})}
        toast={toast}
        t={t}
      />
      {slotCard}
      {unregistered ? (
        <ul className="plain set hl-rows">
          <li>
            <button type="button" className="me-row" onClick={need}>
              <span className="grow">{t("PLC registration")}</span>
              <span className="meta me-unregistered">{t("Not registered")}</span>
              <Go />
            </button>
          </li>
        </ul>
      ) : null}

      <h3 className="hl-sub">{t("Recovery")}</h3>
      <ul className="plain set hl-rows">
        <li>
          <a className="me-row" href={`${base}/key`}>
            <span className="grow">{t("Recovery Key")}</span>
            <span className={state.warn ? "meta me-warn" : "meta"}>{state.text}</span>
            <Go />
          </a>
        </li>
      </ul>
      <p className="hl-foot">{t("If you change or lose your device, use it to get your identity back.")}</p>

      <h3 className="hl-sub">{t("Devices")}</h3>
      <ul className="plain set hl-rows">
        <li>
          <a className="me-row" href="/give">
            <span className="grow">{t("Connect New Device")}</span>
            <Go />
          </a>
        </li>
      </ul>

      <h3 className="hl-sub">{t("Advanced")}</h3>
      <ul className="plain set hl-rows">
        <li className="me-key">
          <span>{t("Identity ID")}</span>
          <code>{person.did}</code>
          <button type="button" className="link" onClick={() => void take(person.did)}>
            {t("Copy")}
          </button>
        </li>
        <li className="me-key">
          <span>{t("Public key")}</span>
          <code>{person.publicKey}</code>
          <button type="button" className="link" onClick={() => void take(person.publicKey)}>
            {t("Copy")}
          </button>
        </li>
      </ul>

      <ul className="plain set hl-rows me-out">
        <li>
          <button type="button" className="me-row" onClick={() => void signOut()}>
            <span className="grow">{t("Sign Out")}</span>
          </button>
        </li>
      </ul>
      <p className="hl-foot">
        {t("Returns to the signed-out view for new users. This account stays on this device, so you can sign in to switch back.")}
      </p>

      {removeAccount ? (
        removing ? (
          <div className={person.recovery === "unsaved" ? "me-confirm warn" : "me-confirm"}>
            {person.recovery === "unsaved" ? (
              <>
                <b>{t("Recovery key not saved")}</b>
                <p>
                  {t(
                    "This device holds the only recovery key. If you remove it from this device now, you can never get this identity back.",
                  )}
                </p>
                <div className="me-confirm-acts">
                  <a className="btn primary" href={`${base}/key`}>
                    {t("Save Recovery Key First")}
                  </a>
                  <button type="button" className="btn danger" onClick={() => void confirmRemove(true)}>
                    {t("Discard Identity and Remove")}
                  </button>
                  <button type="button" className="btn" onClick={() => setRemoving(false)}>
                    {t("Cancel")}
                  </button>
                </div>
              </>
            ) : (
              <>
                <p>
                  {t(
                    "Removing it from this device clears its keys and data here. To sign in on this device again, you’ll need to scan with a signed-in device or use your recovery key.",
                  )}
                </p>
                <div className="me-confirm-acts">
                  <button type="button" className="btn danger" onClick={() => void confirmRemove(false)}>
                    {t("Remove from This Device")}
                  </button>
                  <button type="button" className="btn" onClick={() => setRemoving(false)}>
                    {t("Cancel")}
                  </button>
                </div>
              </>
            )}
          </div>
        ) : (
          <ul className="plain set hl-rows me-remove">
            <li>
              <button type="button" className="me-row me-danger" onClick={() => setRemoving(true)}>
                {t("Remove Account from This Device…")}
              </button>
            </li>
          </ul>
        )
      ) : null}
      {said ? <p className="hl-foot me-warn">{said}</p> : null}
    </div>
  );
}

function Status({ title, line, tone }: { title: string; line: string; tone: "ok" | "warn" | "plain" }): ReactNode {
  return (
    <div className="me-status">
      <i className={`me-badge ${tone}`} aria-hidden="true">
        {tone === "ok" ? (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M6 12.5l4 4L18 8" />
          </svg>
        ) : (
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="22"
            height="22"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="8" cy="15" r="4" />
            <path d="M11 12l9-9M17 6l3 3" />
          </svg>
        )}
      </i>
      <span>
        <b>{title}</b>
        <span className="meta">{line}</span>
      </span>
    </div>
  );
}

const dayOf = (at: number): string => fmt.date(at);

function RecoveryPage({ person, base, recoveryKey, copy, sheet, go, toast, words, t }: Inner): ReactNode {
  const [shown, setShown] = useState(false);
  if (person.recovery === "saved")
    return (
      <Status
        tone="ok"
        title={t("Saved to your password manager")}
        line={t("This device deleted its copy. On a new device, enter it on the sign-in page.")}
      />
    );
  if (person.recovery === "elsewhere")
    return (
      <Status
        tone="plain"
        title={t("This device doesn’t keep the recovery key")}
        line={t("On a new device, fill it in from your password manager.")}
      />
    );
  const key = recoveryKey() ?? "";
  const kept = person.recovery === "kept" && !person.due;
  const check = (): void => go(`${base}/key/check`);
  const take = async (text: string): Promise<void> => {
    if (await copy(text)) toast(words.kernel("Copied"));
    else toast(t("Couldn’t copy."), true);
  };
  const visible = shown || !kept;
  return (
    <div className="me-sec kp-set">
      <div className={kept ? "kp-state ok" : "kp-state warn"}>
        <i aria-hidden="true">{kept ? "✓" : "!"}</i>
        <span>
          <b>
            {kept ? t("You can get this key back") : person.recovery === "kept" ? t("Time to confirm it") : t("Not confirmed as saved yet")}
          </b>
          <small>
            {kept && person.checked !== null
              ? t("Last confirmed: {day} · this device also keeps a copy", { day: dayOf(person.checked) })
              : t("After you save it, get it back once to confirm, so you can get your identity back on another device")}
          </small>
        </span>
        <button type="button" className={kept ? "btn" : "btn primary"} onClick={check}>
          {kept ? t("Confirm Again") : t("Confirm")}
        </button>
      </div>
      <div className="kp-line">
        {visible ? (
          <KeyText text={key} />
        ) : (
          <p className="kp-key">{`${key.slice(0, key.indexOf(":") + 1)}•••• •••• •••• •••• ${key.slice(-4)}`}</p>
        )}
        <span>
          {kept ? (
            <button type="button" className="link" onClick={() => setShown(!shown)}>
              {shown ? t("Hide") : t("Show")}
            </button>
          ) : null}
          <button type="button" className="link" onClick={() => void take(key)}>
            {t("Copy")}
          </button>
        </span>
      </div>
      <div className="kp-two">
        <section className="kp-way-card main">
          <h4>{t("Save to a Password Manager")}</h4>
          <p>
            {t(
              "Copy the key and add a new login to your password manager: website {site}, username {name}, and paste the key as the password.",
              {
                site: sheet.site,
                name: username(person),
              },
            )}
          </p>
          <span className="kp-acts">
            <button type="button" className="btn primary" onClick={() => void take(key)}>
              {t("Copy Key")}
            </button>
            <button type="button" className="link" onClick={() => void take(username(person))}>
              {t("Copy Username")}
            </button>
          </span>
        </section>
        <section className="kp-way-card">
          <h4>{t("Save Recovery Sheet Image")}</h4>
          <p>
            {t(
              "One image with your account, key and a QR code. Save it in your photos or files. On a new device, choose this image to get your identity back.",
            )}
          </p>
          <span className="kp-acts">
            <SheetSave person={person} recoveryKey={key} tools={sheet} bare t={t} />
          </span>
        </section>
      </div>
      <p className="hl-foot">{t("If you change or lose your device, use it to get your identity back. Never send it to anyone.")}</p>
    </div>
  );
}

function CheckPage(props: Inner): ReactNode {
  const { person, base, sheet, go, toast, t } = props;
  const [way, setWay] = useState<Way>("manager");
  return (
    <div className="me-sec kp">
      <p className="me-lead">{t("Get it from where you saved it.", { $ctx: "keeping section lead" })}</p>
      <Prove
        {...props}
        person={person}
        way={way}
        onWay={setWay}
        tools={sheet}
        onProved={() => {
          toast(t("Confirmed: you can get this key back."));
          go(`${base}/key`);
        }}
      >
        <a className="btn link" href={`${base}/key`}>
          {t("Cancel")}
        </a>
      </Prove>
    </div>
  );
}
