import { SITE_NAME } from "@pol/app-kit";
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
    toast(t("You’ll be asked again in a week."));
  };
  return (
    <section className="verify-card" aria-label={t("Verify your recovery key")}>
      <span className="verify-icon">{KEY_ICON}</span>
      <div className="verify-text">
        <b>{t("Verify your recovery key")}</b>
        <p>{t("You’ll be asked to verify it now and then, to make sure you can still find it.")}</p>
      </div>
      <div className="verify-acts">
        {person.snooze ? (
          <Button variant="ghost" onClick={() => void snooze()}>
            {t("Not Now")}
          </Button>
        ) : null}
        <Button variant="primary" onClick={() => setOpen(true)}>
          {t("Verify")}
        </Button>
      </div>
      {open ? <VerifySheet {...props} onClose={() => setOpen(false)} /> : null}
    </section>
  );
}

function Who({ person, site }: { readonly person: Person; readonly site: string }): ReactNode {
  const title = person.handle ?? person.name ?? `…${person.did.slice(-6)}`;
  const line = person.handle
    ? `zu://${person.handle}`
    : person.name && SITE_NAME.test(person.name)
      ? `${site}/@${person.name}`
      : person.did;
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
        title={t("This device still has a copy")}
        description={t("Save it now. If you change or lose your device, it’s the only way to get your identity back.")}
        closeLabel={t("Close")}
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
            {t("Saved, Verify Now")}
          </Button>
        </div>
      </Sheet>
    );
  return (
    <Sheet
      open
      onOpenChange={change}
      title={t("Enter your recovery key")}
      description={t("Get it from where you saved it: your password manager or the recovery sheet image.")}
      closeLabel={t("Close")}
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
            toast(t("Recovery key is correct. Keep it safe."));
          }}
        >
          <Button variant="ghost" onClick={() => setLost(true)}>
            {t("Forgot your key?")}
          </Button>
        </Prove>
      </div>
    </Sheet>
  );
}
