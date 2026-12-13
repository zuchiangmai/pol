import { Button } from "@pol/ui-kit/button";
import { Textarea } from "@pol/ui-kit/textarea";
import { useRef, useState } from "react";
import type { DemosTaskDetail } from "../model.ts";
import type { DemosFace, DemosProps, DemosTranslator } from "./shared.ts";

interface VersionsProps {
  readonly task: DemosTaskDetail;
  readonly busy: boolean;
  readonly restore: DemosFace["restore"];
  readonly branchCheckpoint: DemosFace["branchCheckpoint"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function Versions({ task, busy, restore, branchCheckpoint, toast, t }: VersionsProps) {
  const [selected, setSelected] = useState<number>();
  const [note, setNote] = useState("");
  const pending = useRef(false);
  const disabled = busy || task.state === "running" || task.state === "queued" || task.state === "waiting_approval";
  const submit = async (seq: number, copy: boolean) => {
    const ask = note.trim();
    if (pending.current || disabled || selected !== seq || (copy && !ask)) return;
    pending.current = true;
    try {
      const result = copy
        ? await branchCheckpoint({ job: task.job, bot: task.bot, seq, ask })
        : await restore({ job: task.job, seq, ...(ask ? { ask } : {}) });
      if (result.ok) {
        setSelected(undefined);
        setNote("");
      } else toast(t("Couldn’t open this version. Try again."), true);
    } finally {
      pending.current = false;
    }
  };
  const date = new Intl.DateTimeFormat(globalThis.document?.documentElement.lang || undefined, { dateStyle: "medium", timeStyle: "short" });
  return (
    <details className="dm-brain-section dm-versions">
      <summary>{t("Version History")}</summary>
      <div className="dm-drawer-card">
        {[...task.checkpoints].reverse().map((version) => {
          const open = selected === version.seq;
          const title = version.label.startsWith("Deliverable: ")
            ? version.label.slice("Deliverable: ".length)
            : version.label === "Turn complete"
              ? t("Reply")
              : t("Saved Progress");
          return (
            <div key={version.seq}>
              <button
                type="button"
                className="dm-drawer-item"
                data-version={version.seq}
                aria-expanded={open}
                onClick={() => {
                  setSelected(open ? undefined : version.seq);
                  setNote("");
                }}
              >
                <span className="dm-work-main">
                  <span className="dm-work-title" dir="auto">
                    {title}
                  </span>
                  <span className="dm-work-sub">{date.format(version.createdAt)}</span>
                </span>
                <span className="dm-drawer-chev" aria-hidden="true">
                  {open ? "−" : "+"}
                </span>
              </button>
              {open ? (
                <div className="dm-action-box">
                  <span>{t("Restoring replaces the current work. Add instructions to work on a copy instead.")}</span>
                  <Textarea
                    className="dm-textarea-compact"
                    rows={2}
                    value={note}
                    disabled={disabled}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder={t("What would you like to change?")}
                  />
                  <div className="dm-acts">
                    <Button
                      type="button"
                      variant="primary"
                      disabled={disabled}
                      data-restore=""
                      onClick={() => void submit(version.seq, !!note.trim())}
                    >
                      {note.trim() ? t("Work on a Copy") : t("Restore")}
                    </Button>
                    <Button type="button" variant="ghost" onClick={() => setSelected(undefined)}>
                      {t("Cancel")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </details>
  );
}
