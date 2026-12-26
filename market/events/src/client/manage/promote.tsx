import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";
import type { Ev } from "../../model.ts";
import { evSlug, type Kit } from "../kit.ts";
import { EventShare } from "../sheets.tsx";
import { PostHint } from "./redistribute.tsx";
import { useManageOwner } from "./ui.tsx";

export async function copyFeedbackLink(k: Kit, e: Ev): Promise<void> {
  const url = k.a.publicUrl(`/events/${evSlug(k, e)}/feedback`);
  if (await k.a.copyText(url)) k.toast(k.t("Copied"));
  else k.open({ kind: "dump", dump: { name: k.t("Feedback Link"), text: url } });
}

export function PromoteSheet({ k, e, close }: { readonly k: Kit; readonly e: Ev; readonly close: () => void }): ReactNode {
  const { t } = k;
  const owner = useManageOwner(k, e, "prepare");
  return (
    <Sheet
      tone="warm"
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Promote & share")}
      closeLabel={t("Close")}
      className="ev-sheet ev-promote"
    >
      <EventShare k={k} e={e}>
        <div className="ev-promote-slot">{k.renderSlot("events.promote", owner)}</div>
        <PostHint k={k} e={e} owner={owner} />
      </EventShare>
    </Sheet>
  );
}
