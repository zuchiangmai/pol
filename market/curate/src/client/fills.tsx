import { isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useId, useState } from "react";
import { eventDutyOf } from "../duty.ts";
import { WHY_MAX } from "../model.ts";
import { FRAME } from "./icons.tsx";
import { type BannerProps, cityEvents, type DutyProps, type FillProps, reviewed } from "./kit.ts";
import { over } from "./lib/ev.ts";
import "./curate.css";

/** The review line of an event's role bar, for those who review it: where it stands, and approve or decline in place. */
export function CurateBanner({ useCurate, useCity, sub, surface, phase, from, reviewEvent, toast, t }: BannerProps): ReactNode {
  const e = useCurate((s) => s.world.get(sub));
  const c = useCurate(reviewed);
  const me = useCurate((s) => s.me);
  const sending = useCurate((s) => !s.online);
  const closed = useCity((x) => x.closed !== undefined);
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!e || e.trash || !c || c.id !== e.polis || e.scope === "link") return null;
  if (e.review === "" || (e.review === "ok" && e.reviewBy === "")) return null;
  const seg = e.review === "wait" ? "inbox" : e.review === "no" ? "returned" : "calendar";
  const to = withFrom(`/curate/${c.id}/${seg}/${e.id}`, from);
  const href = isSafeInternalRoute(to) ? to : "";
  const acts = e.review === "wait" && !closed && phase !== "cancelled" && e.archived !== true;
  const key = { city: c.id, event: e.id };
  const approve = async (): Promise<void> => {
    setBusy(true);
    try {
      const out = await reviewEvent({ key, decision: "approve" });
      if (out.ok) toast(t("已通过"));
      else toast(t(out.error.messageKey), true);
    } catch {
      toast(t("没有保存，请再试一次"), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cu-ban" data-review={e.review} data-compact={surface === "drawer" ? "" : undefined}>
      <span className="cu-ban-k">{t("活动审核")}</span>
      <b className="cu-ban-v">{e.review === "wait" ? t("待策展审核") : e.review === "no" ? t("已驳回") : t("已通过")}</b>
      <Unsent pending={sending && e.reviewBy === me} />
      {e.review === "no" && e.why ? <span className="cu-ban-why">{e.why}</span> : null}
      <span className="cu-ban-acts">
        {acts ? (
          <>
            <button type="button" className="btn sm" disabled={busy} onClick={() => setDeclining(true)}>
              {t("驳回", { $ctx: "按钮：不让这一场进城的日历" })}
            </button>
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void approve()}>
              {t("通过", { $ctx: "按钮：让这一场进城的日历" })}
            </button>
          </>
        ) : null}
        {href ? (
          <a className="btn sm cu-ban-open" href={href}>
            {t("在策展中打开")}
          </a>
        ) : null}
      </span>
      {declining ? (
        <DeclineSheet
          t={t}
          onClose={() => setDeclining(false)}
          onDecline={async (reason) => {
            try {
              const out = await reviewEvent({ key, decision: "decline", reason });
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
      title={t("驳回这场活动")}
      closeLabel={t("关闭")}
      className="cu-sheet"
      {...(error ? { error } : {})}
      actions={
        <button type="button" className="btn primary" disabled={busy || why.trim() === ""} onClick={() => void send()}>
          {t("确认驳回")}
        </button>
      }
    >
      <label className="cu-ban-field" htmlFor={id}>
        <span>{t("驳回理由")}</span>
        <textarea
          id={id}
          required
          rows={3}
          value={why}
          maxLength={WHY_MAX}
          dir="auto"
          placeholder={t("简短说明原因")}
          onChange={(x) => setWhy(x.target.value)}
        />
      </label>
    </Sheet>
  );
}

/** The reviewer's row on the events home: how many events wait for review. */
export function CurateDuty({ useCurate, t }: DutyProps): ReactNode {
  const count = useCurate((s) => eventDutyOf(s)?.count ?? 0);
  const target = useCurate((s) => eventDutyOf(s)?.target ?? "");
  if (count === 0 || target === "") return null;
  return (
    <a className="ev-duty cu-duty" href={target}>
      <b>{t("{n} 场活动待审核", { n: count })}</b>
    </a>
  );
}

export function TodayRow({ useCurate, useClock, sub, t }: FillProps): ReactNode {
  const c = useCurate(reviewed);
  const world = useCurate((s) => s.world);
  const now = useClock((n) => n);
  if (!c || c.id !== sub) return null;
  const list = cityEvents(world).filter((e) => e.review === "wait");
  if (!list.length) return null;
  const ahead = list.filter((e) => !over(e, now));
  const next = ahead.length ? Math.min(...ahead.map((e) => e.start)) : 0;
  return (
    <div className="cu-today slot-row">
      <span className="cu-today-i" aria-hidden="true">
        {FRAME}
      </span>
      <span className="grow">
        <b>{t("{n} 场活动待审核", { n: list.length })}</b>
        {next ? <span className="m">{t("最近一场 {date}", { date: fmt.date(next) })}</span> : null}
      </span>
      <a className="cu-b sm primary" href={`/curate/${c.id}/inbox`}>
        {t("前往策展", { $ctx: "按钮：去策展应用里审等着的活动" })}
      </a>
    </div>
  );
}
