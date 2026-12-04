import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { type ReactNode, useState } from "react";
import type { Kit } from "./face.ts";
import { labelOf } from "./text.ts";

interface Asking {
  readonly session: string;
  readonly uid: string;
  readonly room: boolean;
}

export function useStop(k: Kit, after?: () => void): { readonly ask: (a: Asking) => void; readonly dialog: ReactNode } {
  const { t } = k;
  const [asking, setAsking] = useState<Asking | null>(null);
  const name = k.p.useNotes((notes) => (asking ? labelOf(t, notes, asking.uid) : ""));
  const stop = async (a: Asking): Promise<void> => {
    const r = await k.p.stop(a.session);
    if (!r.ok) return k.fail(r.code);
    k.p.refresh();
    after?.();
  };
  const dialog = asking ? (
    <AlertDialog
      open
      onOpenChange={(open) => !open && setAsking(null)}
      title={asking.room ? t("Check out {name}?", { name }) : t("End {name}’s test?", { name, $key: true })}
      description={
        asking.room
          ? t("After check-out, this room’s data is no longer sent to them.")
          : t("After the test ends, the device becomes available, and later results won’t be recorded under their name.", { $key: true })
      }
      cancelLabel={t("Cancel")}
      actionLabel={asking.room ? t("Check Out") : t("End")}
      danger
      onAction={() => void stop(asking)}
    />
  ) : null;
  return { ask: setAsking, dialog };
}
