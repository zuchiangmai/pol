import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { WorkLog, WorkStep } from "../work-log.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import { type DemosTranslator, formatTurnClock } from "./shared.ts";
import "./work-log.css";

const ICONS = {
  thought: "thought",
  command: "command",
  search: "globe",
  read: "file",
  app: "apps",
  draft: "edit",
  other: "tool",
} as const;

function stepLabel(labelKey: string, t: DemosTranslator, app: string | undefined): string {
  if (labelKey === "Checking {app}" && app) return t("Check {app}", { app });
  if (labelKey === "Checking connections") return t("Check connections");
  if (labelKey === "Searching the web") return t("Search the web");
  if (labelKey === "Reading workspace files") return t("Read files");
  if (labelKey === "Checking event materials") return t("Check event materials");
  if (labelKey === "Reading slide deck") return t("Read slide deck");
  if (labelKey === "Transcribing audio") return t("Transcribe audio");
  if (labelKey === "Organizing article draft") return t("Organize article draft");
  if (labelKey === "Preparing draft") return t("Prepare draft");
  if (labelKey === "Creating illustration") return t("Create illustration");
  if (labelKey === "Run a command") return t("Run a command");
  if (labelKey === "Ask other Bots") return t("Ask other Bots");
  return t("Other step");
}

function StepRow({ step, label, t }: { readonly step: WorkStep; readonly label: string; readonly t: DemosTranslator }): ReactNode {
  const [open, setOpen] = useState(false);
  const thought = step.kind === "thought";
  const failed = !thought && step.state === "failed";
  const detail = thought ? step.text : step.detail;
  const body = (
    <>
      <DrawerIcon icon={ICONS[step.kind]} />
      <span className="dm-worklog-text" dir="auto">
        {thought ? null : <span className="dm-worklog-label">{label}</span>}
        {detail ? <span className="dm-worklog-detail">{detail}</span> : null}
      </span>
      {failed ? <span className="dm-worklog-failed">{t("Failed")}</span> : null}
      <time className="dm-worklog-time">{formatTurnClock(step.at)}</time>
    </>
  );
  return (
    <li data-kind={step.kind} data-state={thought ? undefined : step.state} data-open={open}>
      {detail ? (
        <button type="button" className="dm-worklog-row" aria-expanded={open} onClick={() => setOpen(!open)}>
          {body}
        </button>
      ) : (
        <div className="dm-worklog-row">{body}</div>
      )}
    </li>
  );
}

interface StepsProps {
  readonly log: WorkLog;
  readonly appLabel: (app: string) => string;
  readonly t: DemosTranslator;
}

export function WorkSteps({ log, appLabel, t }: StepsProps): ReactNode {
  const running = log.endedAt === undefined;
  const list = useRef<HTMLOListElement>(null);
  const count = log.steps.length;
  useLayoutEffect(() => {
    if (running && count && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [running, count]);
  return (
    <ol className="dm-worklog-steps" ref={list}>
      {log.steps.map((step) => (
        <StepRow
          key={step.seq}
          step={step}
          label={step.kind === "thought" ? "" : stepLabel(step.labelKey, t, step.app && appLabel(step.app))}
          t={t}
        />
      ))}
    </ol>
  );
}
