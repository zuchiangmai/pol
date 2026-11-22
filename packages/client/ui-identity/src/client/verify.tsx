// 验证你的恢复密钥, now and then, on the device that keeps the key (owner
// 2026-11-21: 「用户的水平，会遗忘恢复密钥」, 「模仿signal」). After Signal's
// recovery-key reminder (Signal-Android Megaphones.buildVerifyBackupKeyMegaphone,
// VerifyBackupKeyReminderSchedule), in its Chinese:
// - a quiet card over the desktop asks once: 验证 / 稍后再说 (稍后再说 once,
//   for a week: person.ts later); two weeks after the key was saved, then
//   every half year (recovery.ts nextCheck);
// - 验证 opens a sheet: 输入你的恢复密钥, brought back from where it was kept,
//   the password manager or the 恢复单 picture (keeping.tsx Prove). Whom it is
//   for is said above it: their handle in this city, or their name's address;
// - 忘记密钥？: unlike Signal, this device keeps a copy, so it is kept again at
//   once, the same two ways (owner 2026-11-22), then 存好了，去验证;
// - what came of it is a toast: 恢复密钥正确。请妥善保管。 / 我们会在一周后再问你。
// Only on the desktop, so it never stops the person in the middle of a thing.

import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useState } from "react";
import type { Person, RecoveryCheck } from "../model.ts";
import { Manager, Prove, SheetSave, type SheetTools, type Way, Ways } from "./keeping.tsx";
import type { Words } from "./page.tsx";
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
  /** What the clipboard holds; undefined when the browser does not say. */
  readonly paste: () => Promise<string | undefined>;
  /** The 恢复单: made, kept and read back. */
  readonly sheet: SheetTools;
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

function VerifySheet(props: VerifyProps & { readonly person: Person; readonly onClose: () => void }): ReactNode {
  const { person, site, recoveryKey, copy, sheet, toast, words, t, onClose } = props;
  const [lost, setLost] = useState(false);
  const [way, setWay] = useState<Way>("manager");
  const key = recoveryKey() ?? "";
  const change = (next: boolean) => {
    if (!next) onClose();
  };
  if (lost)
    return (
      <Sheet
        open
        onOpenChange={change}
        title={t("这台设备上还有一份")}
        description={t("现在把它存好。换设备或设备丢了，只能用它找回身份。")}
        closeLabel={t("关闭")}
        className="verify-sheet"
      >
        <Who person={person} site={site} />
        <div className="verify-stack kp">
          <Ways way={way} onWay={setWay} t={t} />
          {way === "manager" ? (
            <Manager person={person} recoveryKey={key} site={sheet.site} copy={copy} words={words} t={t} />
          ) : (
            <SheetSave person={person} recoveryKey={key} tools={sheet} t={t} />
          )}
          <Button variant="primary" onClick={() => setLost(false)}>
            {t("存好了，去验证")}
          </Button>
        </div>
      </Sheet>
    );
  return (
    <Sheet
      open
      onOpenChange={change}
      title={t("输入你的恢复密钥")}
      description={t("从你存的地方取回来：密码管理器，或者恢复单图片。")}
      closeLabel={t("关闭")}
      className="verify-sheet"
    >
      <Who person={person} site={site} />
      <div className="kp">
        <Prove
          {...props}
          person={person}
          way={way}
          onWay={setWay}
          tools={sheet}
          onProved={() => {
            onClose();
            toast(t("恢复密钥正确。请妥善保管。"));
          }}
        >
          <Button variant="ghost" onClick={() => setLost(true)}>
            {t("忘记密钥？")}
          </Button>
        </Prove>
      </div>
    </Sheet>
  );
}
