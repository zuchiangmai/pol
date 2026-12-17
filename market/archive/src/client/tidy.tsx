import { Switch } from "@pol/ui-kit/switch";
import type { ReactNode } from "react";
import type { Archive, ArchivePref } from "../model.ts";
import { cityFor } from "./ai.ts";
import type { ArchiveFace, T } from "./store.ts";

export function tidyOptions(w: Archive, pref: ArchivePref, setPref: ArchiveFace["setPref"]) {
  return {
    on: pref.tidy !== false,
    setOn: (on: boolean) => void setPref("tidy", on).catch(() => undefined),
    able: (dest: string) => {
      const city = cityFor(w, dest);
      return city !== "" && w.residents.includes(w.me) && city === w.ai;
    },
  };
}
export type TidyOptions = ReturnType<typeof tidyOptions>;

export function TidyFooter({
  on,
  priv,
  setOn,
  t,
}: {
  readonly on: boolean;
  readonly priv: boolean;
  readonly setOn: (on: boolean) => void;
  readonly t: T;
}): ReactNode {
  return (
    <span
      className="aa-tidy"
      title={t("Send excerpts from public documents, notes and links to this city’s AI. Read photo credits on this device.")}
    >
      <Switch id="aa-tidy" checked={on && !priv} disabled={priv} onCheckedChange={setOn} />
      <label htmlFor="aa-tidy">{t("Tidy Up with AI")}</label>
    </span>
  );
}
