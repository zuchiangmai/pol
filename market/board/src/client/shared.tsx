import type { ActionOutcome } from "@pol/app-kit";
import type { BoardAgent, BoardRule, BoardSnapshot, BoardTask } from "@pol/contract/svc/workflow";
import type { BoundCommands } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { BoardCommands } from "../commands.ts";
import type { BoardProps } from "./page.tsx";
import { workflowScheduleTime } from "./presentation.ts";

export { ASSIGNING_EDITOR } from "@pol/contract/svc/workflow";

export type T = BoardProps["t"];
export type Commands = BoundCommands<BoardCommands>;
export interface Panel {
  board: BoardSnapshot;
  t: T;
  commands: Commands;
  readonly readOnly: boolean;
  readonly busy: boolean;
  go: (path: string) => void;
  run: (call: () => Promise<ActionOutcome<unknown>>, after?: () => void) => Promise<void>;
}
export function status(t: T, key: string) {
  switch (key) {
    case "active":
      return t("Active");
    case "paused":
      return t("Paused");
    case "revoked":
      return t("Revoked");
    case "draft":
      return t("Draft");
    case "previewed":
      return t("Tested");
    case "running":
      return t("In progress");
    case "consulting":
      return t("Asking an assistant");
    case "waiting_review":
      return t("Review needed");
    case "waiting":
      return t("Waiting");
    case "processing":
      return t("Processing");
    case "quality_hold":
      return t("Check quality");
    case "ready":
      return t("Ready");
    case "unassigned":
      return t("Unassigned");
    case "needs_recording":
      return t("Recording needed");
    case "needs_slides":
      return t("Slides needed");
    case "needs_check":
      return t("Check recording");
    case "writing":
      return t("Preparing draft");
    case "review":
      return t("Draft ready for review");
    case "failed":
      return t("Couldn’t prepare draft");
    case "published":
      return t("Published");
    case "needs_attention":
      return t("Needs attention");
    case "queued":
      return t("Queued");
    case "completed":
      return t("Completed");
    case "stopped":
    case "terminated":
      return t("Stopped");
    default:
      return key;
  }
}
export function Badge({ t, value }: { t: T; value: string }) {
  return (
    <span className="cb-badge" data-state={value}>
      {status(t, value)}
    </span>
  );
}
export function money(micros: number | bigint) {
  const x = Number(micros) / 1_000_000;
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: x > 0 && x < 0.01 ? 6 : 2 }).format(
    x,
  );
}
export function at(value: number | bigint) {
  return Number(value) > 0
    ? new Date(Number(value)).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
}
export function next(rule: BoardRule) {
  return Number(rule.nextAt) > 0 ? workflowScheduleTime(Number(rule.nextAt), rule.timeZone, undefined) : "—";
}
export function target(item: BoardAgent | BoardTask | BoardRule) {
  return { id: item.id, revision: Number(item.revision) };
}
export function agentName(b: BoardSnapshot, id: string) {
  return b.agents.find((a) => a.id === id)?.name ?? id;
}
export function titleOf(b: BoardSnapshot, id: string) {
  return b.rules.find((r) => r.id === id)?.name ?? id;
}
export function owner(b: BoardSnapshot, did: string, t: T) {
  return did === b.me ? t("You") : did.length > 20 ? `${did.slice(0, 10)}…${did.slice(-7)}` : did;
}
export function waiting(task: BoardTask) {
  return task.status === "needs_attention" || task.status === "waiting_review";
}
export function active(task: BoardTask) {
  return task.status !== "completed" && task.status !== "terminated";
}
export function Evidence({ go, href, children }: { go: Panel["go"]; href: string; children: ReactNode }) {
  if (!href.startsWith("/") || href.startsWith("//") || href.includes("\\")) return null;
  return (
    <a
      href={href}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey) {
          event.preventDefault();
          go(href);
        }
      }}
    >
      {children}
    </a>
  );
}
export function Confirm({
  title,
  detail,
  action,
  cancel,
  warning = false,
}: {
  title: string;
  detail: ReactNode;
  action: () => void;
  cancel: string;
  warning?: boolean;
}) {
  return (
    <details className="cb-confirm">
      <summary className={warning ? "cb-danger" : "cb-cta"}>{title}</summary>
      <div className="cb-box">
        {detail}
        <div className="cb-row">
          <button type="button" onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")}>
            {cancel}
          </button>
          <button
            type="button"
            className={warning ? "cb-danger" : "cb-cta"}
            onClick={(e) => {
              e.currentTarget.closest("details")?.removeAttribute("open");
              action();
            }}
          >
            {title}
          </button>
        </div>
      </div>
    </details>
  );
}
export function field(f: FormData, k: string) {
  return String(f.get(k) ?? "").trim();
}
