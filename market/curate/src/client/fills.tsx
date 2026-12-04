import { recordSlug } from "@pol/app-kit";
import { isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { ReasonSheet } from "@pol/ui-kit/reason-sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useState } from "react";
import { eventDutyOf } from "../duty.ts";
import { WHY_MAX } from "../model.ts";
import { FRAME } from "./icons.tsx";
import { type BannerProps, cityEvents, type DutyProps, type FillProps, reviewed } from "./kit.ts";
import { over } from "./lib/ev.ts";
import "./curate.css";

/** The review line of an event's role bar, for those who review it: where it stands, and approve or decline in place. */
export function CurateBanner({ useCurate, useCity, sub, surface, phase, from, reviewEvent, toast, t }: BannerProps): ReactNode {
  const world = useCurate((s) => s.world);
  const e = world.get(sub);
  const c = useCurate(reviewed);
  const me = useCurate((s) => s.me);
  const sending = useCurate((s) => !s.online);
  const closed = useCity((x) => x.closed !== undefined);
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!e || e.trash || !c || c.id !== e.polis || e.scope === "link") return null;
  if (e.review === "" || (e.review === "ok" && e.reviewBy === "")) return null;
  const seg = e.review === "wait" ? "inbox" : e.review === "no" ? "returned" : "calendar";
  const to = withFrom(`/curate/${seg}/${recordSlug(e.id, e.title, world.keys())}`, from);
  const href = isSafeInternalRoute(to) ? to : "";
  const acts = e.review === "wait" && !closed && phase !== "cancelled" && e.archived !== true;
  const key = { city: c.id, event: e.id };
  const approve = async (): Promise<void> => {
    setBusy(true);
    try {
      const out = await reviewEvent({ key, decision: "approve" });
      if (out.ok) toast(t("Approved"));
      else toast(t(out.error.messageKey), true);
    } catch {
      toast(t("Not saved. Please try again."), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="cu-ban" data-review={e.review} data-compact={surface === "drawer" ? "" : undefined}>
      <span className="cu-ban-k">{t("Event review")}</span>
      <b className="cu-ban-v">{e.review === "wait" ? t("Awaiting review") : e.review === "no" ? t("Declined") : t("Approved")}</b>
      <Unsent pending={sending && e.reviewBy === me} />
      {e.review === "no" && e.why ? <span className="cu-ban-why">{e.why}</span> : null}
      <span className="cu-ban-acts">
        {acts ? (
          <>
            <button type="button" className="btn sm" disabled={busy} onClick={() => setDeclining(true)}>
              {t("Decline", { $ctx: "Button: keep this event out of the city calendar" })}
            </button>
            <button type="button" className="btn sm primary" disabled={busy} onClick={() => void approve()}>
              {t("Approve", { $ctx: "Button: let this event into the city calendar" })}
            </button>
          </>
        ) : null}
        {href ? (
          <a className="btn sm cu-ban-open" href={href}>
            {t("Open in Curate")}
          </a>
        ) : null}
      </span>
      {declining ? (
        <ReasonSheet
          title={t("Decline this event")}
          label={t("Reason for declining")}
          placeholder={t("Briefly say why")}
          submitLabel={t("Decline")}
          closeLabel={t("Close")}
          maxLength={WHY_MAX}
          className="cu-sheet"
          onClose={() => setDeclining(false)}
          onSubmit={async (reason) => {
            try {
              const out = await reviewEvent({ key, decision: "decline", reason });
              if (!out.ok) return t(out.error.messageKey);
            } catch {
              return t("Not saved. Please try again.");
            }
            toast(t("Declined"));
            return "";
          }}
        />
      ) : null}
    </div>
  );
}

/** The reviewer's row on the events home: how many events wait for review. */
export function CurateDuty({ useCurate, t }: DutyProps): ReactNode {
  const count = useCurate((s) => eventDutyOf(s)?.count ?? 0);
  const target = useCurate((s) => eventDutyOf(s)?.target ?? "");
  if (count === 0 || target === "") return null;
  return (
    <a className="cu-duty" href={target}>
      <b>{t("{n, plural, one {# event} other {# events}} to review", { n: count })}</b>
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
        <b>{t("{n, plural, one {# event} other {# events}} to review", { n: list.length })}</b>
        {next ? <span className="m">{t("Next event: {date}", { date: fmt.date(next) })}</span> : null}
      </span>
      <a className="cu-b sm primary" href="/curate/inbox">
        {t("Open Curation", { $ctx: "Button: go to the curation app to review waiting events" })}
      </a>
    </div>
  );
}
