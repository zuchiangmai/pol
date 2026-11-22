// 使用恢复密钥登录 (/recover), under Signal's words for the screen
// (EnterAepScreen): the account (the DID, or a handle that names it) and the
// recovery key, as a username and a password so the password manager fills
// them; what happens to the identity's other devices is said before the
// button (recover.ts). The key stays in its field, never in the page's state,
// and the field is emptied once the key is used.

import type { MainProps } from "@pol/ui";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";
import type { RecoverCheck } from "../recover.ts";
import { readSheet as sheetOf } from "../recovery.ts";
import { type Chrome, IdentityPage, type Net, type NetHooks, needsCity, type Words } from "./page.tsx";

export interface RecoverFace extends Chrome, Net {
  readonly hooks: NetHooks;
  readonly check: (account: string, key: string) => RecoverCheck | undefined;
  /** Logs in with the recovery key; rejects with what went wrong. */
  readonly recover: (account: string, key: string) => Promise<void>;
  /** The text of the QR code in a 恢复单 picture the person chose; undefined when it holds none. */
  readonly readSheet: (file: Blob) => Promise<string | undefined>;
}

export type RecoverProps = MainProps<RecoverFace, "pol-identity">;

const refusal = (why: RecoverCheck, words: Words): string =>
  why === "no-key"
    ? words.kernel("请填入恢复密钥")
    : why === "bad-key"
      ? words.kernel("恢复密钥有一位字符不正确，请核对")
      : words.kernel("请填写账号");

function Form({ check, recover, readSheet, go, useLink, useRegistration, need, words, t }: RecoverProps): ReactNode {
  const down = useLink((link) => link === "down");
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const account = useRef<HTMLInputElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    if (unregistered) return need();
    const name = account.current?.value ?? "";
    const text = key.current?.value ?? "";
    const wrong = check(name, text);
    if (wrong) return setSaid(refusal(wrong, words));
    setBusy(true);
    setSaid(t("正在登录…"));
    try {
      await recover(name, text);
      if (key.current) key.current.value = "";
      go("/");
    } catch (err) {
      setSaid(t("没有登录成功：{why}", { why: err instanceof Error ? err.message : String(err) }));
      setBusy(false);
    }
  };
  // A 恢复单 picture: its QR code holds the identity and the key, so both fields are filled from it at once.
  const chosen = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const picked = event.target.files?.[0];
    event.target.value = "";
    if (!picked) return;
    const text = await readSheet(picked).catch(() => undefined);
    const sheet = text === undefined ? undefined : sheetOf(text);
    if (!sheet) return setSaid(t("这张图里没有找到恢复单的二维码。"));
    if (account.current) account.current.value = sheet.did;
    if (key.current) key.current.value = sheet.key;
    setSaid(t("已从恢复单读出账号和恢复密钥。"));
  };
  return (
    <form onSubmit={(e) => void submit(e)}>
      <input
        ref={account}
        className="id-field"
        type="text"
        name="username"
        autoComplete="username"
        placeholder={t("句柄或身份号")}
        spellCheck={false}
        aria-label={words.kernel("账号")}
        autoCapitalize="off"
      />
      <input
        ref={key}
        className="id-field"
        type="password"
        name="password"
        autoComplete="current-password"
        placeholder={words.kernel("恢复密钥")}
        spellCheck={false}
        aria-label={words.kernel("恢复密钥")}
        autoCapitalize="off"
      />
      <label className="kp-pick small">
        <b>{t("或者选择恢复单图片")}</b>
        <span>{t("账号和恢复密钥都在二维码里，只在本机读取")}</span>
        <input type="file" accept="image/*" hidden onChange={(e) => void chosen(e)} />
      </label>
      <p className="muted">{t("用恢复密钥登录后，这个身份在其他设备上会停用，之后从这台设备重新连接。")}</p>
      <div className="row">
        <button className="btn primary" type="submit" disabled={busy || down}>
          {needsCity(words.kernel("登录"), down, words)}
        </button>
      </div>
      <p className="muted id-status" aria-live="polite">
        {said}
      </p>
    </form>
  );
}

export function RecoverPage(props: RecoverProps): ReactNode {
  const { usePanelInfo, renderFactorySlot, back, words, t } = props;
  const move = usePanelInfo((info) => info.move);
  return (
    <IdentityPage title={words.kernel("登录")} renderFactorySlot={renderFactorySlot} usePanelInfo={usePanelInfo} back={back}>
      <h2>{t("输入你的恢复密钥")}</h2>
      <p className="muted">{t("恢复密钥是恢复身份的必要密钥。")}</p>
      <Form key={move} {...props} />
    </IdentityPage>
  );
}
