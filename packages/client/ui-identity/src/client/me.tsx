// 「我」's sheet, under the desktop's avatar: the active person, any other
// accounts kept on this device (one tap to switch), 添加账户, 设置, 连接新设备,
// and 退出登录 (one tap to return to a clean new-user view while keeping every
// account in this device's keyring).

import type { EntryProps, Source } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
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

export function MeSheet({ usePerson, useAccounts, useOpen, useRegistration, switchAccount, signOut, close, words, t }: MeProps): ReactNode {
  const cardRef = useRef<HTMLAnchorElement>(null);
  const open = useOpen((o) => o);
  const person = usePerson((p) => p);
  const accounts = useAccounts((list) => list);
  const unregistered = useRegistration((r) => r.state === "unregistered");
  if (!person) return null;
  const { did, name, recovery } = person;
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
        <Sigil value={did} size={56} />
        <span>
          <b>{name ?? `…${did.slice(-6)}`}</b>
          {unregistered ? <span className="me-unregistered">{words["pol-shell"]("身份未注册")}</span> : <span>{t("找回方式、设备")}</span>}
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
            <button key={acc.did} type="button" className="me-sheet-row me-sheet-switch" onClick={() => void switchAccount(acc.did)}>
              <Sigil value={acc.did} size={32} />
              <span className="me-sheet-who">
                <b>{acc.name ?? `…${acc.did.slice(-6)}`}</b>
                <small>{`…${acc.did.slice(-6)}`}</small>
              </span>
              <em>{t("切换")}</em>
            </button>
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
