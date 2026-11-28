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
