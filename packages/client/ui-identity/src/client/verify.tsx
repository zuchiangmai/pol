// 验证你的恢复密钥, now and then, on the device that keeps the key (owner
// 2026-11-21: 「用户的水平，会遗忘恢复密钥」, 「模仿signal」). After Signal's
// recovery-key reminder (Signal-Android Megaphones.buildVerifyBackupKeyMegaphone,
// VerifyBackupKeyReminderSchedule, VerifyBackupPinScreen), in its Chinese:
// - a quiet card over the desktop asks once: 验证 / 稍后再说 (稍后再说 once,
//   for a week: person.ts later); two weeks after the key was saved, then
//   every half year (recovery.ts nextCheck);
// - 验证 opens a sheet: 输入你的恢复密钥, filled from the password manager or
//   pasted. Whom it is for is said under it: their handle in this city, or
//   their name's address here. Filled in whole and right, it passes by itself,
//   as Signal's PIN reminder does; 验证 is there for a key pasted or typed;
// - 忘记密钥？: unlike Signal, this device keeps a copy, so it is shown and
//   saved again at once (remember.tsx), the sheet staying as it is so the
//   browser's question stays open, then 存好了，去验证 fills it back;
// - what came of it is a toast: 恢复密钥正确。请妥善保管。 / 我们会在一周后再问你。
// Only on the desktop, so it never stops the person in the middle of a thing.

import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type FormEvent, type ReactNode, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import type { Words } from "./page.tsx";
import { KeyForm, SAVE_ASKED, username } from "./remember.tsx";
import { HOME } from "./save-card.tsx";
import "./identity.css";

export interface VerifyFace {
  readonly hooks: { readonly person: Source<Person | undefined> };
  /** The recovery key this device keeps. */
  readonly recoveryKey: () => string | undefined;
  readonly confirm: (typed: string) => Promise<RecoveryCheck>;
  /** 稍后再说: a week from now, once. */
  readonly later: () => Promise<void>;
  readonly copy: (text: string) => Promise<boolean>;
  /** This site's host (zuchiangmai.com), for a name's address when the city issues no handles. */
  readonly site: string;
  readonly words: Words;
}

export type VerifyProps = EntryProps<"shell.overlay", VerifyFace, never, "pol-identity">;

const KEY_ICON = (
  <svg
    aria-hidden="true"
    viewBox="0 0 24 24"
    width="22"
    height="22"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
  >
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M17 6l3 3" />
  </svg>
);

export function VerifyCard(props: VerifyProps): ReactNode {
  const { usePerson, usePanelInfo } = props;
  const home = usePanelInfo((info) => info.activePanelId === HOME);
  const person = usePerson((p) => (p?.recovery === "kept" && p.due ? p : undefined));
  if (!home || person === undefined) return null;
  return <Card key={person.did} {...props} person={person} />;
}

function Card(props: VerifyProps & { readonly person: Person }): ReactNode {
  const { person, later, toast, t } = props;
  const [open, setOpen] = useState(false);
  const snooze = async (): Promise<void> => {
    await later();
    toast(t("我们会在一周后再问你。"));
  };
  return (
    <section className="verify-card" aria-label={t("验证你的恢复密钥")}>
      <span className="verify-icon">{KEY_ICON}</span>
      <div className="verify-text">
        <b>{t("验证你的恢复密钥")}</b>
        <p>{t("我们偶尔会请你验证一次，确保你还能找到它。")}</p>
      </div>
      <div className="verify-acts">
        {person.snooze ? (
          <Button variant="ghost" onClick={() => void snooze()}>
            {t("稍后再说")}
          </Button>
        ) : null}
        <Button variant="primary" onClick={() => setOpen(true)}>
          {t("验证")}
        </Button>
      </div>
      {open ? <VerifySheet {...props} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

/** Whom the key is for: their handle in this city, or their name's address on this site. */
function Who({ person, site }: { readonly person: Person; readonly site: string }): ReactNode {
  const title = person.handle ?? person.name ?? `…${person.did.slice(-6)}`;
  const line = person.handle ? `zu://${person.handle}` : person.name ? `${site}/@${person.name}` : person.did;
  return (
    <div className="verify-who">
      <Sigil value={person.did} size={32} />
      <span>
        <b>{title}</b>
        <small>{line}</small>
      </span>
    </div>
  );
}

function VerifySheet({
  person,
  site,
  recoveryKey,
  confirm,
  copy,
  toast,
  words,
  t,
  onClose,
}: VerifyProps & { readonly person: Person; readonly onClose: () => void }): ReactNode {
  const [lost, setLost] = useState(false);
  const [said, setSaid] = useState("");
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);
  const account = username(person);
  const key = recoveryKey() ?? "";
  const whole = key.length;
  const check = async (typed: string, said: boolean): Promise<void> => {
    setBusy(true);
    const result = await confirm(typed);
    setBusy(false);
    if (result === "saved") {
      onClose();
      toast(t("恢复密钥正确。请妥善保管。"));
      return;
    }
    if (said) setSaid(result === "empty" ? words.kernel("请填入恢复密钥") : t("恢复密钥不正确"));
  };
  // Filled in whole, from the password manager or pasted: it passes by itself when it is the one.
  const typing = (event: ChangeEvent<HTMLInputElement>): void => {
    setSaid("");
    const typed = event.target.value;
    if (typed.replace(/\s+/g, "").length >= whole) void check(typed, true);
  };
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const field = event.currentTarget.elements.namedItem("password") as HTMLInputElement | null;
    void check(field?.value ?? "", true);
  };
  const take = async (): Promise<void> => {
    if (await copy(key)) toast(t("已复制"));
    else toast(t("复制失败"), true);
  };
  const change = (next: boolean) => {
    if (!next) onClose();
  };
  if (lost)
    return (
      <Sheet
        open
        onOpenChange={change}
        title={t("这台设备上还有一份")}
        description={t("现在把它存进密码管理器。换设备或设备丢了，只能用它找回身份。")}
        closeLabel={t("关闭")}
        className="verify-sheet"
      >
        <Who person={person} site={site} />
        <p className="verify-key">
          <code>{key}</code>
        </p>
        <KeyForm className="verify-stack" account={account} password={key} name={person.name} onSent={() => setAsked(true)}>
          <Button variant="ghost" onClick={() => void take()}>
            {t("复制")}
          </Button>
          <Button variant="primary" type="submit">
            {t("保存到密码管理器")}
          </Button>
          <Button onClick={() => setLost(false)}>{t("存好了，去验证")}</Button>
          {asked ? (
            <p className="verify-said ok" aria-live="polite">
              {t(SAVE_ASKED)}
            </p>
          ) : null}
        </KeyForm>
      </Sheet>
    );
  return (
    <Sheet
      open
      onOpenChange={change}
      title={t("输入你的恢复密钥")}
      description={t("从密码管理器填入，或者粘贴。")}
      closeLabel={t("关闭")}
      className="verify-sheet"
    >
      <Who person={person} site={site} />
      <form className="verify-form" onSubmit={submit} autoComplete="on">
        {/* The username a password manager matches the key by, and the key as a password. */}
        <input type="text" name="username" autoComplete="username" value={account} readOnly hidden />
        <input
          className={said ? "verify-field bad" : "verify-field"}
          type="password"
          name="password"
          autoComplete="current-password"
          placeholder={words.kernel("恢复密钥")}
          aria-label={words.kernel("恢复密钥")}
          aria-invalid={said !== ""}
          spellCheck={false}
          autoCapitalize="off"
          // biome-ignore lint/a11y/noAutofocus: the sheet opens to be filled; Signal's opens with the keyboard up.
          autoFocus
          onChange={typing}
        />
        <p className="verify-said" aria-live="polite">
          {said}
        </p>
        <div className="verify-foot">
          <Button variant="ghost" onClick={() => setLost(true)}>
            {t("忘记密钥？")}
          </Button>
          <Button variant="primary" type="submit" disabled={busy}>
            {t("验证")}
          </Button>
        </div>
      </form>
    </Sheet>
  );
}
