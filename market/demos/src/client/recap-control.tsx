import { recapDelay } from "@pol/app-kit";
import { type ReactNode, useState } from "react";
import type { DemosRoutineItem } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import {
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  type eventReview,
  formatRoutineSubtitle,
  outcomeErrorMessage,
} from "./shared.ts";

interface Props {
  readonly routine: DemosRoutineItem;
  readonly busy: boolean;
  readonly save: DemosFace["saveRoutine"];
  readonly run: DemosFace["runRoutine"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function RecapControl({ routine, busy, save, run, go, toast, t }: Props): ReactNode {
  const [saving, setSaving] = useState(false);
  const enabled = routine.enabled;
  const [details, setDetails] = useState(false);
  const title = t("Event Recaps");
  const blocked = busy || saving;
  const change = async () => {
    if (blocked) return;
    setSaving(true);
    try {
      const result = await save({
        id: routine.id,
        bot: routine.bot,
        name: routine.name,
        prompt: routine.prompt,
        enabled: !enabled,
        ...(routine.schedule ? { schedule: routine.schedule } : {}),
        plugins: [],
      });
      if (!result.ok) toast(outcomeErrorMessage(result, t("Couldn’t save routine. Try again.")), true);
    } finally {
      setSaving(false);
    }
  };
  const check = async () => {
    if (blocked || !enabled) return;
    setSaving(true);
    try {
      const result = await run({ id: routine.id, bot: routine.bot });
      if (!result.ok) toast(outcomeErrorMessage(result, t("Couldn’t check events.")), true);
      else if (result.data.skipped)
        toast(
          result.data.reason === "already_running"
            ? t("Preparing drafts…")
            : result.data.reason === "no_new_materials"
              ? t("No new recordings with slides yet.")
              : t("Couldn’t check events."),
        );
    } finally {
      setSaving(false);
    }
  };
  const status = routine.lastStatus;
  return (
    <div className="dm-recap" data-event-recap="" data-routine-id={routine.id}>
      <div className="dm-drawer-routine-row">
        <button type="button" className="dm-recap-detail" aria-expanded={details} onClick={() => setDetails(!details)}>
          <span className="dm-drawer-glyph" aria-hidden="true">
            <DrawerIcon icon="routine" />
          </span>
          <span className="dm-work-main">
            <strong className="dm-work-title">{title}</strong>
            <span className="dm-work-sub">{enabled ? formatRoutineSubtitle(routine, t) : t("Paused")}</span>
          </span>
        </button>
        <button
          type="button"
          className="dm-recap-switch"
          role="switch"
          aria-checked={enabled}
          aria-label={title}
          disabled={blocked}
          onClick={() => void change()}
        >
          <span className="dm-switch" aria-hidden="true">
            <span className="dm-switch-thumb" />
          </span>
        </button>
      </div>
      {details ? (
        <div className="dm-recap-controls">
          <span>{eventSummary(recapDelay(routine.schedule) ?? 0, t)}</span>
          {enabled && status === "running" ? <span>{t("Preparing drafts…")}</span> : null}
          {enabled && (status === "stopped" || status === "failed" || status?.startsWith("error:")) ? (
            <span>{t("Drafts incomplete")}</span>
          ) : null}
          {enabled && status !== "running" ? (
            <button type="button" data-run-recap="" onClick={() => void check()} disabled={blocked}>
              {t("Check Now")}
            </button>
          ) : null}
          {status === "done" && routine.lastJob ? (
            <button type="button" onClick={() => go(`/post/recap/${encodeURIComponent(routine.lastJob ?? "")}`)}>
              {t("Open Post")}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function eventSummary(minutes: number, t: DemosTranslator) {
  const when =
    minutes === 0 ? t("at the end") : minutes === 60 ? t("an hour after the end") : t("{minutes} min after the end", { minutes });
  return t(
    "For every public city event with a recording and slides, prepare drafts {when}. Uses your assistant allowance. Nothing is published.",
    { when },
  );
}

interface ReviewProps {
  readonly review: NonNullable<ReturnType<typeof eventReview>>;
  readonly changing: boolean;
  readonly completed: boolean;
  readonly busy: boolean;
  readonly answer: DemosFace["answer"];
  readonly t: DemosTranslator;
  readonly toast: DemosProps["toast"];
}

export function EventReview({ review, changing, completed, busy, answer, t, toast }: ReviewProps): ReactNode {
  const [waiting, setWaiting] = useState(false);
  const decide = async (allow: boolean) => {
    if (busy || waiting) return;
    setWaiting(true);
    try {
      const res = await answer({ job: review.job, callId: review.callId, choice: "", allow });
      if (!res.ok) toast(outcomeErrorMessage(res, t("Couldn’t save routine. Try again.")), true);
    } finally {
      setWaiting(false);
    }
  };
  return (
    <section className="dm-bot-bubble dm-event-review" data-control="event-review" aria-label={t("Event Recaps")}>
      {eventSummary(review.minutes, t)}
      <div className="dm-acts">
        <button type="button" className="dm-pill-btn dm-pill-primary" disabled={waiting || busy} onClick={() => void decide(true)}>
          {changing ? t("Update") : t("Enable")}
        </button>
        <button type="button" className="dm-pill-btn" disabled={waiting || busy} onClick={() => void decide(false)}>
          {changing ? t("Cancel") : completed ? t("Just Once") : t("Not Now")}
        </button>
      </div>
    </section>
  );
}
