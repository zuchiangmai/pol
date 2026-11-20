// 「我」's sheet, under the desktop's avatar: the person (身份未注册 under their
// name while the directory lacks their identity, as the owner's canvas
// 「身份未注册：提示与恢复」 has it), a word when the recovery key is not
// saved, 设置, and 连接新设备 (the viewfinder at /give, for
// a home-screen app whose phone camera opens a browser that does not hold the
// identity). The desktop's only way to 设置: it has no tile. Laid over the
// page (shell.overlay) as the parts library's sheet; open while the desktop
// says so (ctx.uiIdentity.openMe), and each row closes it as it leads away.

import type { EntryProps, Source } from "@pol/ui";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";
import type { Person } from "../model.ts";
import type { NetHooks, Words } from "./page.tsx";
import "./identity.css";

export interface MeFace {
  readonly hooks: { readonly person: Source<Person | undefined>; readonly open: Source<boolean> } & NetHooks;
  readonly close: () => void;
  readonly words: Words;
}

export type MeProps = EntryProps<"shell.overlay", MeFace, never, "pol-identity">;

export function MeSheet({ usePerson, useOpen, useRegistration, close, words, t }: MeProps): ReactNode {
  const open = useOpen((o) => o);
  const person = usePerson((p) => p);
  const unregistered = useRegistration((r) => r.state === "unregistered");
  if (!person) return null;
  const { did, name, recovery } = person;
  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
      title={words.hall("身份")}
      closeLabel={t("关闭")}
      className="me-sheet"
    >
      <a className="me-sheet-card" href="/settings/hall/me" onClick={close}>
        <Sigil value={did} size={56} />
        {/* No name yet: the last six of the DID, as @pol/ui's shortName says it (zumind 0156). */}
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
          <a className="btn primary" href="/settings/hall/me/key" onClick={close}>
            {t("保存恢复密钥")}
          </a>
        </div>
      ) : null}
      <div className="me-sheet-rows">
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
    </Sheet>
  );
}
