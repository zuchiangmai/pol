// The card at the foot of the desktop (desk.css .save-remind), in two kinds:
// - 保存恢复密钥, until the recovery key is saved: the key shows only on 显示;
//   存到密码管理器 asks the browser to keep it (remember.tsx); 我已保存 asks
//   for the whole key back, filled in from the password manager, pasted or
//   typed (person.ts confirm).
// - 确认恢复密钥, now and then once it is saved and this device keeps a copy
//   (owner 2026-11-21: people forget it; V0.2's rhythm, recovery.ts
//   nextCheck): fill it in from the password manager to show it is still
//   there; 稍后 asks again in a week; 未找到恢复密钥？ shows the key and the
//   button to save it again.
// Drawn over the desktop (shell.overlay) while the page is the desktop: the
// desktop (ui-desk) leaves the card to this row.

import type { EntryProps, Source } from "@pol/ui";
import { type FormEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { NO_MATCH } from "../recovery.ts";
import type { Words } from "./page.tsx";
import { KeyForm } from "./remember.tsx";
import "./identity.css";

/** The desktop's key in `main` (packages/client/ui-desk). */
export const HOME = "shell.home";

export interface SaveCardFace {
  readonly hooks: { readonly person: Source<Person | undefined> };
  /** The recovery key as the person saves it; undefined when this device does not keep it. */
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** 稍后: asked again in a week. */
  readonly later: () => Promise<void>;
  readonly words: Words;
}

export type SaveCardProps = EntryProps<"shell.overlay", SaveCardFace, never, "pol-identity">;
type Kind = "save" | "confirm";

export function SaveCard(props: SaveCardProps): ReactNode {
  const { usePerson, usePanelInfo } = props;
  const home = usePanelInfo((info) => info.activePanelId === HOME);
  const did = usePerson((p) => (p?.recovery === "unsaved" || (p?.recovery === "kept" && p.due) ? p.did : undefined));
  const kind = usePerson((p): Kind => (p?.recovery === "unsaved" ? "save" : "confirm"));
  const name = usePerson((p) => p?.name ?? null);
  if (!home || did === undefined) return null;
  return <Card key={`${did} ${kind}`} {...props} did={did} name={name} kind={kind} />;
}

function Card({
  did,
  name,
  kind,
  recoveryKey,
  confirm,
  later,
  words,
  t,
}: SaveCardProps & { readonly did: string; readonly name: string | null; readonly kind: Kind }): ReactNode {
  const [shown, setShown] = useState(false);
  // Confirming opens on the field; saving opens on the key's buttons.
  const [back, setBack] = useState(kind === "confirm");
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (back && kind === "save") field.current?.focus();
  }, [back, kind]);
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
  const confirming = kind === "confirm";
  return (
    <div className="save-remind">
      <b>{confirming ? words.kernel("确认恢复密钥") : words.kernel("保存恢复密钥")}</b>
      <p>
        {confirming && back
          ? words.kernel("从密码管理器填入，确认仍可取用")
          : t("换设备或丢了钥匙时要用它。存进密码管理器：账号填身份号，密码填恢复密钥。")}
      </p>
      <p className="key" hidden={key === undefined}>
        {key === undefined ? null : (
          <>
            <span>{t("账号 {did}", { did })}</span>
            <br />
            <span>{t("恢复密钥 {key}", { key })}</span>
          </>
        )}
      </p>
      <KeyForm account={did} password={recoveryKey() ?? ""} name={name} onSent={() => setBack(true)}>
        <div className="save-remind-acts" hidden={back}>
          <button className="btn" type="button" onClick={() => setShown(true)} hidden={shown}>
            {words.kernel("显示")}
          </button>
          <button className="btn" type="submit">
            {t("存到密码管理器")}
          </button>
          <button className="btn primary" type="button" onClick={() => setBack(true)}>
            {t("我已保存")}
          </button>
        </div>
      </KeyForm>
      <form className="id-back" hidden={!back} onSubmit={(e) => void submit(e)}>
        {confirming ? null : <p>{t("从密码管理器填入恢复密钥，或者粘贴、输入完整的密钥，确认已经存好。")}</p>}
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
          {confirming ? (
            <button className="btn" type="button" onClick={() => void later()}>
              {words.kernel("稍后")}
            </button>
          ) : null}
          <button className="btn primary" type="submit" disabled={busy}>
            {confirming ? words.kernel("确认") : t("核对")}
          </button>
        </div>
      </form>
    </div>
  );
}
