import type { EntryProps, Source } from "@pol/ui";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useRef } from "react";
import type { AccountItem, Person } from "../model.ts";
import type { NetHooks, Words } from "./page.tsx";
import "./identity.css";

export interface MeFace {
  readonly hooks: {
    readonly person: Source<Person | undefined>;
    readonly accounts: Source<readonly AccountItem[]>;
    readonly open: Source<boolean>;
  } & NetHooks;
  readonly switchAccount?: (did: string) => Promise<boolean>;
  readonly signOut?: () => Promise<undefined>;
  readonly close: () => void;
  readonly words: Words;
}

export type MeProps = EntryProps<"shell.overlay", MeFace, never, "pol-identity">;

type NavProps = Pick<MeProps, "useMe" | "useName" | "useAvatar" | "useFile" | "t"> & {
  readonly bootedDid?: () => string | undefined;
  readonly home?: string;
  readonly section: string;
  readonly sub?: string;
};

export function IdentityNav({
  useMe,
  useName,
  useAvatar,
  useFile,
  bootedDid,
  t,
  home = "/settings/hall",
  section,
  sub,
}: NavProps): ReactNode {
  const did = useMe((m) => m.did) ?? bootedDid?.() ?? "";
  const name = useName(did);
  const avatar = useAvatar(did, (a) => a);
  return (
    <a className={`hl-me${section === "me" ? " on" : ""}`} href={`${home}/me`} {...(sub !== undefined ? { "data-replace": "" } : {})}>
      <span>
        <PersonAvatar did={did} avatar={did ? avatar : undefined} useFile={useFile} size={48} />
      </span>
      <span className="grow">
        <b>{did ? name : ""}</b>
        <span>{t("Recovery and devices")}</span>
      </span>
      <i className="hl-go">›</i>
    </a>
  );
}

function AccountSwitchRow({
  acc,
  useAvatar,
  useFile,
  switchAccount,
  t,
}: {
  readonly acc: AccountItem;
  readonly useAvatar: MeProps["useAvatar"];
  readonly useFile: MeProps["useFile"];
  readonly switchAccount: (did: string) => Promise<boolean>;
  readonly t: MeProps["t"];
}): ReactNode {
  const avatar = useAvatar(acc.did, (a) => a);
  const title = acc.nickname || (acc.name ? `@${acc.name}` : `…${acc.did.slice(-6)}`);
  const sub = acc.nickname && acc.name ? `@${acc.name}` : `…${acc.did.slice(-6)}`;
  return (
    <button type="button" className="me-sheet-row me-sheet-switch" onClick={() => void switchAccount(acc.did)}>
      <PersonAvatar did={acc.did} avatar={avatar} useFile={useFile} size={32} />
      <span className="me-sheet-who">
        <b>{title}</b>
        <small>{sub}</small>
      </span>
      <em>{t("Switch")}</em>
    </button>
  );
}

export function MeSheet({
  usePerson,
  useAccounts,
  useOpen,
  useRegistration,
  useAvatar,
  useFile,
  switchAccount,
  signOut,
  close,
  words,
  t,
}: MeProps): ReactNode {
  const cardRef = useRef<HTMLAnchorElement>(null);
  const open = useOpen((o) => o);
  const person = usePerson((p) => p);
  const accounts = useAccounts((list) => list);
  const unregistered = useRegistration((r) => r.state === "unregistered");
  const liveAvatar = useAvatar(person?.did ?? "", (a) => a);
  if (!person) return null;
  const { did, nickname, name, recovery } = person;
  const shownAvatar = person.avatar !== undefined ? (person.avatar ?? undefined) : liveAvatar;
  const primaryTitle = nickname || (name ? `@${name}` : `…${did.slice(-6)}`);
  const secondaryLine = nickname && name ? `@${name} · ${t("Recovery and devices")}` : t("Recovery and devices");
  const others = accounts.filter((item) => item.did !== did);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={words.hall("Identity")}
      closeLabel={t("Close")}
      className="me-sheet"
      onOpenAutoFocus={(e) => {
        if (!cardRef.current) return;
        e.preventDefault();
        cardRef.current.focus();
      }}
    >
      <a ref={cardRef} className="me-sheet-card" href="/settings/hall/me" onClick={close}>
        <PersonAvatar did={did} avatar={shownAvatar} useFile={useFile} size={56} />
        <span>
          <b>{primaryTitle}</b>
          {unregistered ? (
            <span className="me-unregistered">{words["pol-shell"]("Identity not registered")}</span>
          ) : (
            <span>{secondaryLine}</span>
          )}
        </span>
        <i>›</i>
      </a>
      {recovery === "unsaved" ? (
        <div className="me-sheet-save">
          <b>{t("Recovery key not saved")}</b>
          <p>{t("If you lose this device, you can’t get your identity back without it.")}</p>
          <a className="me-sheet-save-btn" href="/settings/hall/me/key" onClick={close}>
            {t("Save Recovery Key")}
          </a>
        </div>
      ) : null}
      {others.length > 0 && switchAccount ? (
        <section className="me-sheet-accounts" aria-label={t("Switch Account")}>
          {others.map((acc) => (
            <AccountSwitchRow key={acc.did} acc={acc} useAvatar={useAvatar} useFile={useFile} switchAccount={switchAccount} t={t} />
          ))}
        </section>
      ) : null}
      <div className="me-sheet-rows">
        <a className="me-sheet-row" href="/receive/add" onClick={close}>
          <Icon name="i-plus" />
          <span>{t("Add Account")}</span>
          <i>›</i>
        </a>
        <a className="me-sheet-row" href="/settings" onClick={close}>
          <Icon name="i-gear" />
          <span>{words.kiln("Settings")}</span>
          <i>›</i>
        </a>
        <a className="me-sheet-row" href="/give" onClick={close}>
          <Icon name="i-scan" />
          <span>{t("Connect New Device")}</span>
          <i>›</i>
        </a>
      </div>
      {signOut ? (
        <div className="me-sheet-rows">
          <button type="button" className="me-sheet-row me-sheet-out" onClick={() => void signOut()}>
            <span>{t("Sign Out")}</span>
          </button>
        </div>
      ) : null}
    </Sheet>
  );
}
