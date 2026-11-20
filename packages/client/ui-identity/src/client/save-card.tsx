// The card at the foot of the desktop until the recovery key is saved (desk.css
// .save-remind): 保存恢复密钥. The key shows only on 显示; 我已保存 asks for the
// whole key back, filled in from the password manager, pasted or typed, before
// this device lets the key go (person.ts confirm). Drawn while this device
// holds the key's only copy: in the place the desktop leaves for it
// (home.card), or, on a desktop that leaves none, over the desktop
// (shell.overlay) while the page is the desktop.

import type { EntryProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { NO_MATCH } from "../recovery.ts";
import type { Words } from "./page.tsx";
import "./identity.css";

/** The desktop's key in `main` (packages/client/ui-desk). */
export const HOME = "shell.home";

export interface SaveCardFace {
  /** `inDesk`: the desktop draws the card in its own place (home.card), so the one over it is not drawn. */
  readonly hooks: { readonly person: Source<Person | undefined>; readonly inDesk: Source<boolean> };
  /** Where this registration draws it: in the desktop's place, or over the desktop (shell.overlay). */
  readonly where: "desk" | "overlay";
  /** The recovery key as the person saves it; undefined once this device no longer holds it. */
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  readonly words: Words;
}

export type SaveCardProps = EntryProps<"shell.overlay", SaveCardFace, never, "pol-identity">;

export function SaveCard(props: SaveCardProps): ReactNode {
  const { usePerson, usePanelInfo, useInDesk, where } = props;
  const home = usePanelInfo((info) => info.activePanelId === HOME);
  const inDesk = useInDesk((on) => on);
  const did = usePerson((p) => (p?.recovery === "unsaved" ? p.did : undefined));
  const here = where === "desk" || (home && !inDesk);
  if (!here || did === undefined) return null;
  return <Card key={did} {...props} did={did} />;
}

function Card({ did, recoveryKey, confirm, words, t }: SaveCardProps & { readonly did: string }): ReactNode {
  const [shown, setShown] = useState(false);
  const [back, setBack] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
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
      <div className="save-remind-acts" hidden={back}>
        <button className="btn" type="button" onClick={() => setShown(true)}>
          {words.kernel("显示")}
        </button>
        <button className="btn primary" type="button" onClick={() => setBack(true)}>
          {t("我已保存")}
        </button>
      </div>
      <form className="id-back" hidden={!back} onSubmit={(e) => void submit(e)}>
        <p>{t("从密码管理器填入恢复密钥，或者粘贴、输入完整的密钥，确认已经存好。")}</p>
        {/* Typing it back: a username field the password manager can match, and the key as a password. */}
        <input type="text" name="username" autoComplete="username" value={did} readOnly hidden />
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
    </div>
  );
}
