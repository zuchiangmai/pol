import { RECAP_BOT, RECAP_DEFAULT_DELAY, recapDelay } from "@pol/app-kit";
import { type ReactNode, useState } from "react";
import type { DemosRoutineItem } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage } from "./shared.ts";

interface Props {
  readonly routine?: DemosRoutineItem;
  readonly busy: boolean;
  readonly save: DemosFace["saveRoutine"];
  readonly run: DemosFace["runRoutine"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function RecapControl({ routine, busy, save, run, go, toast, t }: Props): ReactNode {
  const [saving, setSaving] = useState(false);
  const delay = recapDelay(routine?.schedule) ?? RECAP_DEFAULT_DELAY;
  const enabled = routine?.enabled ?? false;
  const title = t("Event Recaps");
  const blocked = busy || saving;
  const change = async (active: boolean, minutes: number) => {
    if (blocked) return;
    setSaving(true);
    try {
      const result = await save({
        ...(routine ? { id: routine.id } : {}),
        bot: RECAP_BOT,
        name: routine?.name ?? title,
        prompt: routine?.prompt ?? "Prepare a visual story and an edited talk in the original language for the city’s Post drafts.",
        enabled: active,
        schedule: `after-event:${minutes}`,
        plugins: [],
      });
      if (!result.ok) toast(outcomeErrorMessage(result, t("Couldn’t save routine. Try again.")), true);
    } finally {
      setSaving(false);
    }
  };
  const check = async () => {
    if (blocked || !routine) return;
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
  const status = routine?.lastStatus;
  return (
    <div className="dm-recap" data-event-recap="">
      <div className="dm-drawer-routine-row">
        <span className="dm-drawer-glyph" aria-hidden="true">
          <DrawerIcon icon="routine" />
        </span>
        <div className="dm-work-main">
          <strong className="dm-work-title">{title}</strong>
          <span className="dm-work-sub">{t("Story and manuscript in Post")}</span>
        </div>
        <button
          type="button"
          className="dm-recap-switch"
          role="switch"
          aria-checked={enabled}
          aria-label={title}
          disabled={blocked}
          onClick={() => void change(!enabled, delay)}
        >
          <span className="dm-switch" aria-hidden="true">
            <span className="dm-switch-thumb" />
          </span>
        </button>
      </div>
      {enabled ? (
        <div className="dm-recap-controls">
          <select
            value={delay}
            aria-label={t("After Event")}
            disabled={blocked}
            onChange={(e) => void change(enabled, Number(e.currentTarget.value))}
          >
            {[...new Set([0, 15, 30, 60, 120, delay])]
              .sort((a, b) => a - b)
              .map((m) => (
                <option key={m} value={m}>
                  {m === 0 ? t("At Event End") : t("{minutes} min after", { minutes: m })}
                </option>
              ))}
          </select>
          <button type="button" data-run-recap="" onClick={() => void check()} disabled={blocked}>
            {t("Check Now")}
          </button>
        </div>
      ) : null}
      <div className="dm-recap-controls">
        <span>
          {!enabled ? `${delay === 0 ? t("At Event End") : t("{minutes} min after", { minutes: delay })} · ` : null}
          {t("Uses your assistant allowance.")}
        </span>
        {enabled && status === "done" ? (
          <button type="button" onClick={() => go(routine?.lastJob ? `/post/recap/${encodeURIComponent(routine.lastJob)}` : "/post")}>
            {t("Open Post")}
          </button>
        ) : null}
        {enabled && status === "running" ? <span>{t("Preparing drafts…")}</span> : null}
        {enabled && (status === "stopped" || status === "failed" || status?.startsWith("error:")) ? (
          <span>{t("Drafts incomplete")}</span>
        ) : null}
      </div>
    </div>
  );
}
