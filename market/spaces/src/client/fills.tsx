import { eventSpaceStatus, hostsEvent, SLOT_TAKEN, type Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { ReasonSheet } from "@pol/ui-kit/reason-sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import type {} from "@pol-market/events";
import { type ReactNode, useMemo, useState } from "react";
import { spaceDutyOf } from "../duty.ts";
import { REVIEW_WHY_MAX, type SpacesBoard, type SpacesModel } from "../model.ts";
import "./fills.css";

/** What 空间's fills on 活动's pages are handed (index.ts): the board it read and the way to judge a hold. */
export interface FillFace {
  readonly hooks: { readonly board: Source<SpacesBoard> };
  readonly reviewHold: SpacesModel["reviewHold"];
}

/** What the banner is given: React keeps the owner's `key` to itself, so the event is `sub`. */
export type BannerProps = EntryProps<"events.banner", FillFace, never, "spaces">;
export type DutyProps = EntryProps<"events.duties", FillFace, never, "spaces">;

/** The space line of an event's role bar: its approval for hosts and officers, and the officer's approve or decline. */
export function SpaceBanner({ useBoard, useCity, sub, role, surface, phase, reviewHold, toast, t }: BannerProps): ReactNode {
  const loaded = useBoard((b) => b.loaded);
  const spaces = useBoard((b) => b.spaces);
  const holds = useBoard((b) => b.holds);
  const city = useBoard((b) => b.city?.id ?? null);
  const canManage = useBoard((b) => b.canManage);
  const closed = useCity((c) => c.closed !== undefined);
  const status = useMemo(() => (loaded ? eventSpaceStatus({ spaces, holds }, sub) : undefined), [loaded, spaces, holds, sub]);
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!status || city === null) return null;
  if (!canManage && !hostsEvent(role)) return null;
  if (status.rule === "direct" && status.standing === "ok") return null;
  const word = status.standing === "ok" ? t("Confirmed") : status.standing === "no" ? t("Not approved") : t("Awaiting approval");
  const acts = canManage && status.standing === "wait" && !closed && phase !== "cancelled";
  const approve = async (): Promise<void> => {
    setBusy(true);
    try {
      const out = await reviewHold({ city, holdId: status.holdId, decision: "approve" });
      if (out.ok) toast(t("Approved", { $ctx: "event page booking approved" }));
      else toast(t(out.error.messageKey), true);
    } catch {
      toast(t("Not saved. Please try again."), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sp-ban" data-standing={status.standing} data-compact={surface === "drawer" ? "" : undefined}>
      <span className="sp-ban-k">{t("Space approval")}</span>
      <span className="sp-ban-v">
        {status.spaceName} · <b>{word}</b>
        <Unsent pending={status.sync === "pending"} />
      </span>
      {status.standing === "no" && (status.lost || status.why) ? (
        <span className="sp-ban-why">{status.lost ? t(SLOT_TAKEN) : status.why}</span>
      ) : null}
      {acts ? (
        <span className="sp-ban-acts">
          <button type="button" className="btn sm" disabled={busy} onClick={() => setDeclining(true)}>
            {t("Decline", { $ctx: "event page booking decline" })}
          </button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => void approve()}>
            {t("Approve", { $ctx: "event page booking approve" })}
          </button>
        </span>
      ) : null}
      {declining ? (
        <ReasonSheet
          title={t("Decline the space booking")}
          label={t("Reason for declining (optional)")}
          placeholder={t("Briefly explain why")}
          submitLabel={t("Confirm Decline", { $ctx: "event page booking decline confirm" })}
          closeLabel={t("Close")}
          maxLength={REVIEW_WHY_MAX}
          optional
          onClose={() => setDeclining(false)}
          onSubmit={async (reason) => {
            try {
              const out = await reviewHold({ city, holdId: status.holdId, decision: "decline", reason });
              if (!out.ok) return t(out.error.messageKey);
            } catch {
              return t("Not saved. Please try again.");
            }
            toast(t("Declined", { $ctx: "event page booking declined" }));
            return "";
          }}
        />
      ) : null}
    </div>
  );
}

/** The space officer's row on the events home: how many holds wait for them. */
export function SpaceDuty({ useBoard, t }: DutyProps): ReactNode {
  const count = useBoard((b) => spaceDutyOf(b)?.count ?? 0);
  const target = useBoard((b) => spaceDutyOf(b)?.target ?? "");
  if (count === 0 || target === "") return null;
  return (
    <a className="sp-duty" href={target}>
      <b>{t("{n, plural, one {# space booking awaits approval} other {# space bookings await approval}}", { n: count })}</b>
    </a>
  );
}
