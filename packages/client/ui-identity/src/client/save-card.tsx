// The card at the foot of the desktop (desk.css .save-remind) while the
// recovery key is not yet shown kept: what it is for, and 保存恢复密钥, which
// opens the screens that keep it (key.tsx: the password manager or the
// picture, then the key brought back). The card itself keeps nothing: one way
// through, the same as right after 新建身份. Once kept, the device asks for it
// now and then: that is verify.tsx. Drawn over the desktop (shell.overlay)
// while the page is the desktop: the desktop (ui-desk) leaves the card to
// this row.

import type { EntryProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { Person } from "../model.ts";
import type { Words } from "./page.tsx";
import "./identity.css";

/** The desktop's key in `main` (packages/client/ui-desk). */
export const HOME = "shell.home";

export interface SaveCardFace {
  readonly hooks: { readonly person: Source<Person | undefined> };
  /** Opens 保存恢复密钥 (/new/key). */
  readonly save: () => void;
  readonly words: Words;
}

export type SaveCardProps = EntryProps<"shell.overlay", SaveCardFace, never, "pol-identity">;

export function SaveCard({ usePerson, usePanelInfo, save, words, t }: SaveCardProps): ReactNode {
  const home = usePanelInfo((info) => info.activePanelId === HOME);
  const unsaved = usePerson((p) => p?.recovery === "unsaved");
  if (!home || !unsaved) return null;
  return (
    <div className="save-remind">
      <b>{words.kernel("保存恢复密钥")}</b>
      <p>{t("换设备或设备丢失时，只有它能找回你的身份。还没确认存好。")}</p>
      <div className="save-remind-acts">
        <button className="btn primary wide" type="button" onClick={save}>
          {words.kernel("保存恢复密钥")}
        </button>
      </div>
    </div>
  );
}
