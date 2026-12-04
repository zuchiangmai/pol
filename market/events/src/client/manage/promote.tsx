import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import type { ReactNode } from "react";
import type { Ev } from "../../model.ts";
import { evSlug, type Kit } from "../kit.ts";
import { PostHint } from "./redistribute.tsx";
import { useManageOwner } from "./ui.tsx";

/** Copies the address of the event's feedback form, or shows it to copy by hand. */
export async function copyFeedbackLink(k: Kit, e: Ev): Promise<void> {
  const url = k.a.publicUrl(`/events/${evSlug(k, e)}/feedback`);
  if (await k.a.copyText(url)) k.toast(k.t("Copied"));
  else k.open({ kind: "dump", dump: { name: k.t("Feedback Link"), text: url } });
}

/** 宣发与分享: the event's link and poster code in one place, with what the city's apps offer to spread it. */
export function PromoteSheet({ k, e, close }: { readonly k: Kit; readonly e: Ev; readonly close: () => void }): ReactNode {
  const { t } = k;
  const owner = useManageOwner(k, e, "prepare");
  const url = k.a.publicUrl(`/events/${evSlug(k, e)}`);
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  return (
    <Sheet
      tone="warm"
      open
      onOpenChange={(on) => (on ? undefined : close())}
      title={t("Promote & share")}
      closeLabel={t("Close")}
      className="ev-sheet ev-promote"
    >
      <div className="ev-qr-box">
        <Qr value={url} className="ev-qr" />
      </div>
      <p className="ev-sheet-meta center">{t("Poster QR code: residents open it with Scan in the app.")}</p>
      <div className="ev-sheet-acts center">
        <button type="button" className="ev-sbtn primary" onClick={() => void copy()}>
          {t("Copy Link")}
        </button>
        {k.a.canShare() ? (
          <button type="button" className="ev-sbtn" onClick={() => void k.a.share(e.title, url)}>
            {t("Share")}
          </button>
        ) : null}
      </div>
      <div className="ev-promote-slot">{k.renderSlot("events.promote", owner)}</div>
      <PostHint k={k} e={e} owner={owner} />
    </Sheet>
  );
}
