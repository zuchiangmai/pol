import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { WorkKind, WorkLog, WorkStep } from "../work-log.ts";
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

const pageLang = () => globalThis.document?.documentElement.lang || undefined;

function formatWorkTime(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  const unit = (value: number, name: "hour" | "minute" | "second") =>
    new Intl.NumberFormat(pageLang(), { style: "unit", unit: name, unitDisplay: "narrow" }).format(value);
  if (seconds < 60) return unit(seconds, "second");
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return [unit(minutes, "minute"), ...(seconds % 60 ? [unit(seconds % 60, "second")] : [])].join(" ");
  return [unit(Math.floor(minutes / 60), "hour"), ...(minutes % 60 ? [unit(minutes % 60, "minute")] : [])].join(" ");
}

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

function summarize(steps: readonly WorkStep[], t: DemosTranslator): string {
  const counts = new Map<WorkKind, number>();
  for (const step of steps) if (step.kind !== "thought") counts.set(step.kind, (counts.get(step.kind) ?? 0) + 1);
  const parts = [...counts].map(([kind, n]) => {
    if (kind === "command") return t("ran {n, plural, one {# command} other {# commands}}", { n });
    if (kind === "search") return t("searched the web {n, plural, one {once} other {# times}}", { n });
    if (kind === "read") return t("read materials {n, plural, one {once} other {# times}}", { n });
    if (kind === "app") return t("checked apps {n, plural, one {once} other {# times}}", { n });
    if (kind === "draft") return t("worked on the draft {n, plural, one {once} other {# times}}", { n });
    return t("took {n, plural, one {# other step} other {# other steps}}", { n });
  });
  if (pageLang()?.startsWith("zh")) return parts.join("，");
  return new Intl.ListFormat(pageLang(), { type: "conjunction" }).format(parts);
}

const RECENT_STEP_MS = 1000;

export function useRecentStep(log: WorkLog | undefined): Exclude<WorkStep, { kind: "thought" }> | undefined {
  const last = log?.steps.at(-1);
  const step = last && last.kind !== "thought" && last.state !== "failed" ? last : undefined;
  const seq = step?.seq;
  const [expired, setExpired] = useState<number | undefined>(undefined);
  useEffect(() => {
    if (seq === undefined) return;
    const timer = setTimeout(() => setExpired(seq), RECENT_STEP_MS);
    return () => clearTimeout(timer);
  }, [seq]);
  return seq === expired ? undefined : step;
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

export function WorkLogView({ log, appLabel, t }: StepsProps): ReactNode {
  const [open, setOpen] = useState(false);
  if (log.endedAt === undefined) return null;
  const time = formatWorkTime(log.endedAt - log.startedAt - log.waitedMs);
  const summary = summarize(log.steps, t);
  return (
    <section className="dm-worklog">
      <button type="button" className="dm-worklog-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span>{t("Worked for {time}", { time })}</span>
        <DrawerIcon icon="chevron" />
      </button>
      {open ? (
        <div className="dm-worklog-panel">
          {summary ? (
            <p className="dm-worklog-summary">
              <DrawerIcon icon="tool" />
              <span>{summary}</span>
            </p>
          ) : null}
          <WorkSteps log={log} appLabel={appLabel} t={t} />
        </div>
      ) : null}
    </section>
  );
}
