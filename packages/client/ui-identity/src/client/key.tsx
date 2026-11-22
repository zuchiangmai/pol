// 保存恢复密钥 (/new/key) in three screens, in the order of Signal's recovery
// key (MessageBackupsKeyEducationScreen, MessageBackupsKeyRecordScreen, then
// the key typed back): what it is and what losing it means, the key with the
// ways to keep it, and the whole key filled back to show it was saved
// (person.ts confirm: a part of it does not confirm; this device keeps its copy). Shown when this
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
import { KeyForm, SAVE_ASKED, username } from "./remember.tsx";

export interface KeyFace extends Chrome {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly ready: Source<boolean>;
    /** Opened by the upgrade for the did:zu it made: the key is new, and the old version's is no longer used. */
    readonly upgraded: Source<boolean>;
  };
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
type Step = "learn" | "record" | "check" | "kept";

/** V0.2's recovery key as V0.2 wrote it (packages/upgrade oldKey.ts), or person-os's backup code: not the new one. */
const OLD_KEY = /sibian-key-[12]:|^PC[1-9A-HJ-NP-Za-km-z]{50}$/;

/** How to keep it, said where it is shown and again once it is saved (owner 2026-11-21: 「UIUX设计提醒保管好」). */
function Tips({ lines }: { readonly lines: readonly string[] }): ReactNode {
  return (
    <ul className="id-tips">
      {lines.map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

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
  const { recoveryKey, done, usePerson, useUpgraded, t } = props;
  const [step, setStep] = useState<Step>("learn");
  const upgraded = useUpgraded((u) => u);
  // The password manager files the key under the handle and the DID (remember.tsx username).
  const account = usePerson((p) => (p ? username(p) : ""));
  const record = (): void => {
    if (recoveryKey() === undefined) done();
    else setStep("record");
  };
  if (step === "record") return <Record {...props} upgraded={upgraded} account={account} onNext={() => setStep("check")} />;
  if (step === "check") return <Check {...props} upgraded={upgraded} account={account} onAgain={record} onKept={() => setStep("kept")} />;
  if (step === "kept")
    return (
      <div className="id-stack">
        <h2>{upgraded ? t("新恢复密钥已保存") : t("恢复密钥已保存")}</h2>
        <p className="muted">{t("请保管好：")}</p>
        <Tips lines={[t("只存在你自己的密码管理器里"), t("任何人问你要，都不要给"), t("我们会偶尔请你验证一次，确保你还能找到它")]} />
        <button className="btn primary" type="button" onClick={done}>
          {t("完成")}
        </button>
      </div>
    );
  const tips = [t("存进密码管理器"), t("不要发给任何人，客服也不会问你要"), t("不要截图，也不要存在聊天里")];
  if (upgraded)
    return (
      <div className="id-stack">
        <h2>{t("你的新恢复密钥")}</h2>
        <p className="muted">{t("升级到新版后，你有一把新的恢复密钥。换设备或设备丢失时，用它找回身份。")}</p>
        <div className="id-note">
          <b>{t("原来的恢复密钥不再使用")}</b>
          <p>{t("上一个版本的密钥以后不要再用。换设备或设备丢失时，请用这把新的恢复密钥找回身份。")}</p>
        </div>
        <Tips lines={tips} />
        <button className="btn primary" type="button" onClick={record}>
          {t("查看新的恢复密钥")}
        </button>
      </div>
    );
  return (
    <div className="id-stack">
      <p>{t("恢复密钥是一串字符，用于在新设备上恢复你的身份。")}</p>
      <p className="muted">{t("如果密钥丢失，你将无法恢复你的身份。")}</p>
      <Tips lines={tips} />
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
  upgraded,
  onNext,
  words,
  t,
}: KeyProps & { readonly account: string; readonly upgraded: boolean; readonly onNext: () => void }): ReactNode {
  const key = recoveryKey() ?? "";
  const [said, setSaid] = useState("");
  const take = async (): Promise<void> => {
    setSaid((await copy(key)) ? words.kernel("已复制") : t("无法复制，请手动选择密钥。"));
  };
  // 保存到密码管理器 asks the browser to keep the key (remember.tsx: Chrome is asked outright, Safari is sent the
  // form) and stays, so the browser's question stays open; 下一步 moves on. Nothing on the page can tell whether the
  // person saved it, so nothing says it was; the check after does.
  return (
    <div className="id-stack">
      <KeyForm className="id-stack" account={account} password={key} onSent={() => setSaid(t(SAVE_ASKED))}>
        <h2>{upgraded ? t("记下你的新恢复密钥") : t("保存你的恢复密钥")}</h2>
        <p className="muted">{t("这是恢复身份时所需的密钥，请保存在安全的地方。")}</p>
        <p className="muted">{t("账号 {account}", { account })}</p>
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
      </KeyForm>
    </div>
  );
}

function Check({
  confirm,
  paste,
  account,
  upgraded,
  onAgain,
  onKept,
  words,
  t,
}: KeyProps & {
  readonly account: string;
  readonly upgraded: boolean;
  readonly onAgain: () => void;
  readonly onKept: () => void;
}): ReactNode {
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
      return onKept();
    }
    // The old version's key, filled in from the same password manager: said as such, not only that it does not match.
    const old = OLD_KEY.test((field.current?.value ?? "").replace(/\s+/g, ""));
    setSaid(
      result === "empty"
        ? words.kernel("请填入恢复密钥")
        : old
          ? t("这是原来的恢复密钥，已经不再使用。请填新的那一把（p256 开头）。")
          : words.kernel(NO_MATCH),
    );
  };
  return (
    <div className="id-stack">
      <form className="id-stack" onSubmit={(e) => void submit(e)}>
        <h2>{upgraded ? t("确认你的新恢复密钥") : t("确认你的恢复密钥")}</h2>
        <p className="muted">{upgraded ? t("从密码管理器填入刚存的那一条（did:zu 开头的账号）。") : t("请输入你刚刚保存的恢复密钥。")}</p>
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
