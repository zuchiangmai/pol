import { eventSpaceStatus, type Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import type {} from "@pol-market/events";
import { type ReactNode, useId, useMemo, useState } from "react";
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

const HOSTS: ReadonlySet<string> = new Set(["host", "steward"]);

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
  if (!canManage && !HOSTS.has(role)) return null;
  if (status.rule === "direct" && status.standing === "ok") return null;
  const word = status.standing === "ok" ? t("已确认") : status.standing === "no" ? t("未通过") : t("待审批");
  const acts = canManage && status.standing === "wait" && !closed && phase !== "cancelled";
  const approve = async (): Promise<void> => {
    setBusy(true);
    try {
      const out = await reviewHold({ city, holdId: status.holdId, decision: "approve" });
      if (out.ok) toast(t("已通过"));
      else toast(t(out.error.messageKey), true);
    } catch {
      toast(t("没有保存，请再试一次"), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="sp-ban" data-standing={status.standing} data-compact={surface === "drawer" ? "" : undefined}>
      <span className="sp-ban-k">{t("空间审批")}</span>
      <span className="sp-ban-v">
        {status.spaceName} · <b>{word}</b>
        <Unsent pending={status.sync === "pending"} />
      </span>
      {status.standing === "no" && status.why ? <span className="sp-ban-why">{status.why}</span> : null}
      {acts ? (
        <span className="sp-ban-acts">
          <button type="button" className="btn sm" disabled={busy} onClick={() => setDeclining(true)}>
            {t("驳回")}
          </button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => void approve()}>
            {t("通过")}
          </button>
        </span>
      ) : null}
      {declining ? (
        <DeclineSheet
          t={t}
          onClose={() => setDeclining(false)}
          onDecline={async (reason) => {
            try {
              const out = await reviewHold({ city, holdId: status.holdId, decision: "decline", reason });
              if (!out.ok) return t(out.error.messageKey);
            } catch {
              return t("没有保存，请再试一次");
            }
            toast(t("已驳回"));
            return "";
          }}
        />
      ) : null}
    </div>
  );
}

function DeclineSheet({
  t,
  onClose,
  onDecline,
}: {
  readonly t: BannerProps["t"];
  readonly onClose: () => void;
  readonly onDecline: (reason: string) => Promise<string>;
}): ReactNode {
  const id = useId();
  const [why, setWhy] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async (): Promise<void> => {
    setBusy(true);
    try {
      const said = await onDecline(why);
      if (said === "") onClose();
      else setError(said);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("驳回空间预订")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <button type="button" className="btn primary" disabled={busy || why.trim() === ""} onClick={() => void send()}>
          {t("确认驳回")}
        </button>
      }
    >
      <label className="sp-ban-field" htmlFor={id}>
        <span>{t("驳回理由")}</span>
        <textarea
          id={id}
          required
          rows={3}
          value={why}
          maxLength={REVIEW_WHY_MAX}
          dir="auto"
          placeholder={t("简短说明原因")}
          onChange={(e) => setWhy(e.target.value)}
        />
      </label>
    </Sheet>
  );
}

/** The space officer's row on the events home: how many holds wait for them. */
export function SpaceDuty({ useBoard, t }: DutyProps): ReactNode {
  const count = useBoard((b) => spaceDutyOf(b)?.count ?? 0);
  const target = useBoard((b) => spaceDutyOf(b)?.target ?? "");
  if (count === 0 || target === "") return null;
  return (
    <a className="ev-duty sp-duty" href={target}>
      <b>{t("{n} 条空间预订待审批", { n: count })}</b>
    </a>
  );
}
