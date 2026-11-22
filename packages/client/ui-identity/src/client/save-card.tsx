// The card at the foot of the desktop (desk.css .save-remind) until the
// recovery key is saved: the key shows only on 显示; 存到密码管理器 asks the
// browser to keep it (remember.tsx); 我已保存 asks for the whole key back,
// filled in from the password manager, pasted or typed (person.ts confirm).
// Once saved, the device keeps its copy and asks for it now and then: that is
// verify.tsx. Drawn over the desktop (shell.overlay) while the page is the
// desktop: the desktop (ui-desk) leaves the card to this row.

import type { EntryProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { NO_MATCH } from "../recovery.ts";
import type { Words } from "./page.tsx";
import { KeyForm, SAVE_ASKED, username } from "./remember.tsx";
import "./identity.css";

/** The desktop's key in `main` (packages/client/ui-desk). */
export const HOME = "shell.home";

export interface SaveCardFace {
  readonly hooks: { readonly person: Source<Person | undefined> };
  /** The recovery key as the person saves it; undefined when this device does not keep it. */
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  readonly words: Words;
}

export type SaveCardProps = EntryProps<"shell.overlay", SaveCardFace, never, "pol-identity">;

export function SaveCard(props: SaveCardProps): ReactNode {
  const { usePerson, usePanelInfo } = props;
  const home = usePanelInfo((info) => info.activePanelId === HOME);
  const person = usePerson((p) => (p?.recovery === "unsaved" ? p : undefined));
  if (!home || person === undefined) return null;
  return <Card key={person.did} {...props} person={person} />;
}

function Card({ person, recoveryKey, confirm, words, t }: SaveCardProps & { readonly person: Person }): ReactNode {
  const { did, name } = person;
  const account = username(person);
  const [shown, setShown] = useState(false);
  const [back, setBack] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (back) field.current?.focus();
  }, [back]);
  const key = shown ? recoveryKey() : undefined;
  // Not found: back to the card, the key shown again to be saved.
  const lost = (): void => {
    setBack(false);
    setSaid("");
    setShown(true);
  };
  const submit = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const typed = field.current?.value ?? "";
    const result = await confirm(typed);
    if (result !== "saved") return setSaid(result === "empty" ? words.kernel("请填入恢复密钥") : words.kernel(NO_MATCH));
    if (field.current) field.current.value = "";
    setBusy(true);
  };
  return (
    <div className="save-remind">
      <b>{words.kernel("保存恢复密钥")}</b>
      <p>{t("换设备或丢了钥匙时要用它。存进密码管理器：账号填身份号，密码填恢复密钥。")}</p>
      <p className="key" hidden={key === undefined}>
        {key === undefined ? null : (
          <>
            <span>{t("账号 {did}", { did })}</span>
            <br />
            <span>{t("恢复密钥 {key}", { key })}</span>
          </>
        )}
      </p>
      {/* One of the two at a time, drawn or not: the acts' grid would show through a hidden attribute. */}
      {back ? (
        <form className="id-back" onSubmit={(e) => void submit(e)}>
          <p>{t("从密码管理器填入恢复密钥，或者粘贴、输入完整的密钥，确认已经存好。")}</p>
          {/* Typing it back: a username field the password manager can match, and the key as a password. */}
          <input type="text" name="username" autoComplete="username" value={account} readOnly hidden />
          <input
            ref={field}
            className="id-field"
            type="password"
            name="password"
            autoComplete="current-password"
            placeholder={t("粘贴或输入完整的恢复密钥")}
            spellCheck={false}
            aria-label={words.kernel("恢复密钥")}
          />
          <p className="id-warn">{said}</p>
          <div className="save-remind-acts">
            <button className="btn" type="button" onClick={lost}>
              {words.kernel("未找到恢复密钥？")}
            </button>
            <button className="btn primary" type="submit" disabled={busy}>
              {t("核对")}
            </button>
          </div>
        </form>
      ) : (
        <KeyForm account={account} password={recoveryKey() ?? ""} name={name} onSent={() => setAsked(true)}>
          {asked ? <p aria-live="polite">{t(SAVE_ASKED)}</p> : null}
          <div className="save-remind-acts">
            <button className="btn" type="button" onClick={() => setShown(true)} disabled={shown}>
              {words.kernel("显示")}
            </button>
            <button className="btn primary" type="submit">
              {t("存到密码管理器")}
            </button>
            <button className="btn wide" type="button" onClick={() => setBack(true)}>
              {t("我已保存")}
            </button>
          </div>
        </KeyForm>
      )}
    </div>
  );
}
