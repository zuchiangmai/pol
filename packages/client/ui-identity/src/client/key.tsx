// 保存恢复密钥 (/new/key) in three screens, in the order of Signal's recovery
// key (MessageBackupsKeyEducationScreen, MessageBackupsKeyRecordScreen, then
// the key typed back): what it is and what losing it means, the key with the
// ways to keep it, and the whole key filled back before this device lets its
// copy go (person.ts confirm: a part of it does not confirm). Shown when this
// device holds a recovery key it has not seen saved: right after 新建身份. A
// device linked from another holds no recovery key, and one signed in with
// the key has just used it, so neither comes here; the card over the desktop
// stays for whoever leaves before the end.
//
// The screen is this page's own state, afresh at each visit, as before: going
// back leaves the page, and it starts again from the first screen.

import type { MainProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { NO_MATCH } from "../recovery.ts";
import { type Chrome, IdentityPage } from "./page.tsx";

export interface KeyFace extends Chrome {
  readonly hooks: { readonly person: Source<Person | undefined>; readonly ready: Source<boolean> };
  /** The recovery key as the person saves it; undefined once this device no longer holds it. */
  readonly recoveryKey: () => string | undefined;
  /** Checks the key filled back and, when it is the one, lets this device's copy go. */
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** After the key is confirmed, or when there is nothing left to save: back where the person came from. */
  readonly done: () => void;
  /** Copies `text`; false when the browser would not. */
  readonly copy: (text: string) => Promise<boolean>;
  /** What the clipboard holds; undefined when the browser does not say. */
  readonly paste: () => Promise<string | undefined>;
}

export type KeyProps = MainProps<KeyFace, "pol-identity">;
type Step = "learn" | "record" | "check";

export function KeyPage(props: KeyProps): ReactNode {
  const { useReady, usePanelInfo, renderFactorySlot, back, words } = props;
  const ready = useReady((r) => r);
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={words.kernel("恢复密钥")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      {ready ? <Flow key={move} {...props} /> : null}
    </IdentityPage>
  );
}

/**
 * The fields a password manager saves from: the DID as the username, the key as a new password. Out of sight but not
 * display:none, which some managers skip. They are filled in, never typed, so they take no focus.
 */
function Credential({ account, password }: { readonly account: string; readonly password?: string }): ReactNode {
  return (
    <>
      <input
        type="text"
        name="username"
        autoComplete="username"
        value={account}
        readOnly
        tabIndex={-1}
        className="visually-hidden"
        aria-hidden="true"
      />
      {password === undefined ? null : (
        <input
          type="password"
          name="password"
          autoComplete="new-password"
          value={password}
          readOnly
          tabIndex={-1}
          className="visually-hidden"
          aria-hidden="true"
        />
      )}
    </>
  );
}

function Flow(props: KeyProps): ReactNode {
  const { recoveryKey, done, usePerson, t } = props;
  const [step, setStep] = useState<Step>("learn");
  // The password manager files the key under the DID, the one name of the person that never changes.
  const account = usePerson((p) => p?.did ?? "");
  const record = (): void => {
    if (recoveryKey() === undefined) done();
    else setStep("record");
  };
  if (step === "record") return <Record {...props} account={account} onNext={() => setStep("check")} />;
  if (step === "check") return <Check {...props} account={account} onAgain={record} />;
  return (
    <div className="id-stack">
      <p>{t("恢复密钥是一串字符，用于在新设备上恢复你的身份。")}</p>
      <p className="muted">{t("请将恢复密钥保存在密码管理器等安全的地方，不要与任何人共享。")}</p>
      <p className="muted">{t("如果密钥丢失，你将无法恢复你的身份。")}</p>
      <button className="btn primary" type="button" onClick={record}>
        {t("查看恢复密钥")}
      </button>
    </div>
  );
}

function Record({
  recoveryKey,
  copy,
  account,
  onNext,
  words,
  t,
}: KeyProps & { readonly account: string; readonly onNext: () => void }): ReactNode {
  const key = recoveryKey() ?? "";
  const [said, setSaid] = useState("");
  const take = async (): Promise<void> => {
    setSaid((await copy(key)) ? words.kernel("已复制") : t("无法复制，请手动选择密钥。"));
  };
  // 保存到密码管理器 sends a form with the DID and the key and moves on: a browser offers to save a password when a
  // form holding one is sent and leaves the page (Safari, Chrome, Firefox, and the managers that fill them alike).
  // Nothing on the page can tell whether the person saved it, so nothing says it was; the check after does.
  const send = (event: FormEvent): void => {
    event.preventDefault();
    onNext();
  };
  return (
    <div className="id-stack">
      <form className="id-stack" onSubmit={send}>
        <h2>{t("保存你的恢复密钥")}</h2>
        <p className="muted">{t("这是恢复身份时所需的密钥，请保存在安全的地方。")}</p>
        <p className="muted">{t("账号 {account}", { account })}</p>
        <Credential account={account} password={key} />
        <p className="id-key">{key}</p>
        <button className="btn" type="button" onClick={() => void take()}>
          {t("复制到剪贴板")}
        </button>
        <button className="btn" type="submit">
          {t("保存到密码管理器")}
        </button>
        <p className="muted id-status" aria-live="polite">
          {said}
        </p>
        <button className="btn primary" type="button" onClick={onNext}>
          {words.kernel("下一步")}
        </button>
      </form>
    </div>
  );
}

function Check({
  confirm,
  done,
  paste,
  account,
  onAgain,
  words,
  t,
}: KeyProps & { readonly account: string; readonly onAgain: () => void }): ReactNode {
  const field = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  useLayoutEffect(() => field.current?.focus(), []);
  const fill = async (): Promise<void> => {
    const text = await paste();
    if (text === undefined || !field.current) field.current?.focus();
    else field.current.value = text;
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    setBusy(true);
    const result = await confirm(field.current?.value ?? "");
    setBusy(false);
    if (result === "saved") {
      if (field.current) field.current.value = "";
      return done();
    }
    setSaid(result === "empty" ? words.kernel("请填入恢复密钥") : words.kernel(NO_MATCH));
  };
  return (
    <div className="id-stack">
      <form className="id-stack" onSubmit={(e) => void submit(e)}>
        <h2>{t("确认你的恢复密钥")}</h2>
        <p className="muted">{t("请输入你刚刚保存的恢复密钥。")}</p>
        {/* A username the password manager can match, and the key as a password, so it fills the key back. */}
        <Credential account={account} />
        <input
          ref={field}
          type="password"
          name="password"
          autoComplete="current-password"
          className="id-field"
          placeholder={t("粘贴或输入完整的恢复密钥")}
          spellCheck={false}
          aria-label={words.kernel("恢复密钥")}
          autoCapitalize="off"
        />
        <button className="btn" type="button" onClick={() => void fill()}>
          {t("粘贴")}
        </button>
        <p className="id-warn" aria-live="polite">
          {said}
        </p>
        <button className="btn primary" type="submit" disabled={busy}>
          {words.kernel("确认")}
        </button>
        <button className="link" type="button" onClick={onAgain}>
          {t("再次查看密钥")}
        </button>
      </form>
    </div>
  );
}
