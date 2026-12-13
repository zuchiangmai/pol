import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { DemosSnapshot, DemosTaskDetail } from "../model.ts";
import { recoveryFor } from "../recovery.ts";
import type { DemosHomeTurn } from "../turns.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";

export function RecoveryCard({
  task,
  turn,
  snap,
  resume,
  onRetry,
  onFollowUp,
  message,
  t,
}: {
  readonly task: DemosTaskDetail;
  readonly turn: Extract<DemosHomeTurn, { kind: "status" }>;
  readonly snap: DemosSnapshot;
  readonly resume: DemosFace["resume"];
  readonly onRetry: () => Promise<void>;
  readonly onFollowUp: () => void;
  readonly message: (reason: string) => string;
  readonly t: DemosTranslator;
}): ReactNode {
  const action = recoveryFor(task);
  const after = action.kind === "resume" ? action.after : undefined;
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState("");
  const busy = useRef(false);
  const locked = after !== undefined && now < after;
  useEffect(() => {
    if (!after || !locked) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(86_400_000, after - now));
    return () => clearTimeout(timer);
  }, [after, locked, now]);
  const run = async () => {
    if (busy.current || locked || snap.busy || snap.mode === "none" || snap.cityClosed) return;
    busy.current = true;
    setError("");
    try {
      if (action.kind === "retry") return await onRetry();
      if (action.kind !== "resume") return;
      const result = await resume({ job: task.job, seq: action.seq });
      if (!result.ok) setError(result.error.messageKey);
    } catch {
      setError("Couldn’t resume. Check the task and try again.");
    } finally {
      busy.current = false;
    }
  };

  const failed = turn.status === "failed";
  const label = failed ? t("Failed") : t("Stopped");
  const completed = task.plan.filter((step) => step.status === "done").length;
  const canContinue =
    action.kind === "resume" &&
    /^(?:step limit reached|This turn reached its |The reply reached its output limit|The response was truncated)/i.test(turn.message);
  const reason = after
    ? t("The task paused at the daily limit.")
    : canContinue
      ? t("Your progress is saved. Resume when you’re ready.")
      : /context window|conversation is too long|earlier checkpoint/i.test(turn.message)
        ? t("There’s too much to process at once. Tell me which part to focus on.")
        : turn.message === "stopped by user"
          ? t("Stopped by you.")
          : turn.message === "host shutting down"
            ? t("Work was interrupted.")
            : turn.message
              ? message(turn.message)
              : failed
                ? t("Task failed.")
                : t("Task stopped.");

  return (
    <section className="dm-action-box dm-status-card" data-status={turn.status} role={failed ? "alert" : "status"} aria-label={label}>
      <div className="dm-action-head">
        <span className="dm-badge" data-tone={failed ? "danger" : "warn"}>
          {label}
        </span>
        {completed > 0 ? (
          <span>{t("{count} of {total} steps complete", { count: String(completed), total: String(task.plan.length) })}</span>
        ) : null}
      </div>
      <p className="dm-article-p" dir="auto">
        {reason}
        {locked ? (
          <>
            {" "}
            <time dateTime={new Date(after).toISOString()}>
              {t("Resume after {time}.", {
                time: new Intl.DateTimeFormat(globalThis.document?.documentElement.lang || undefined, {
                  dateStyle: "medium",
                  timeStyle: "short",
                }).format(after),
              })}
            </time>
          </>
        ) : null}
      </p>
      {error ? (
        <p className="dm-alert" role="alert">
          {message(error)}
        </p>
      ) : null}
      {!snap.cityClosed && action.kind !== "blocked" ? (
        <div className="dm-acts">
          {action.kind !== "manual" ? (
            <Button type="button" variant="primary" disabled={snap.busy || snap.mode === "none" || locked} onClick={() => void run()}>
              {action.kind === "retry" ? t("Retry") : t("Resume")}
            </Button>
          ) : null}
          {action.kind === "manual" ? (
            <Button type="button" variant="ghost" disabled={snap.busy || snap.mode === "none"} onClick={onFollowUp}>
              {t("Follow Up")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
