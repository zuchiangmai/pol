import type { EntryProps, Source } from "@pol/ui";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useRef } from "react";
import type { AccountItem, Person } from "../model.ts";
import type { NetHooks, Words } from "./page.tsx";
import "./identity.css";

/** Props injected into `MeSheet` (`shell.overlay` `identity.me`). */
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

/** Composed component props for `MeSheet`. */
export type MeProps = EntryProps<"shell.overlay", MeFace, never, "pol-identity">;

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
      <em>{t("切换")}</em>
    </button>
  );
}

/** Renders the active identity sheet opened from the desktop's top-right avatar button. */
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
  const secondaryLine = nickname && name ? `@${name} · ${t("找回方式、设备")}` : t("找回方式、设备");
  const others = accounts.filter((item) => item.did !== did);
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={words.hall("身份")}
      closeLabel={t("关闭")}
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
          {unregistered ? <span className="me-unregistered">{words["pol-shell"]("身份未注册")}</span> : <span>{secondaryLine}</span>}
        </span>
        <i>›</i>
      </a>
      {recovery === "unsaved" ? (
        <div className="me-sheet-save">
          <b>{t("恢复密钥还没保存")}</b>
          <p>{t("设备丢失后，没有它就找不回身份。")}</p>
          <a className="me-sheet-save-btn" href="/settings/hall/me/key" onClick={close}>
            {t("保存恢复密钥")}
          </a>
        </div>
      ) : null}
      {others.length > 0 && switchAccount ? (
        <section className="me-sheet-accounts" aria-label={t("切换账户")}>
          {others.map((acc) => (
            <AccountSwitchRow key={acc.did} acc={acc} useAvatar={useAvatar} useFile={useFile} switchAccount={switchAccount} t={t} />
          ))}
        </section>
      ) : null}
      <div className="me-sheet-rows">
        <a className="me-sheet-row" href="/receive/add" onClick={close}>
          <Icon name="i-plus" />
          <span>{t("添加账户")}</span>
          <i>›</i>
        </a>
        <a className="me-sheet-row" href="/settings" onClick={close}>
          <Icon name="i-gear" />
          <span>{words.kiln("设置")}</span>
          <i>›</i>
        </a>
        <a className="me-sheet-row" href="/give" onClick={close}>
          <Icon name="i-scan" />
          <span>{t("连接新设备")}</span>
          <i>›</i>
        </a>
      </div>
      {signOut ? (
        <div className="me-sheet-rows">
          <button type="button" className="me-sheet-row me-sheet-out" onClick={() => void signOut()}>
            <span>{t("退出登录")}</span>
          </button>
        </div>
      ) : null}
    </Sheet>
  );
}
