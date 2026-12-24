import { type ActionOutcome, cityWorkStatus } from "@pol/app-kit";
import {
  type BoardAgent,
  type BoardRule,
  type BoardService,
  type BoardSnapshot,
  type BoardTask,
  CITY_FEED_AGENT,
  CITY_RECAP_AGENT,
  CITY_REPLAY_AGENT,
} from "@pol/contract/svc/workflow";
import type { BoundCommands } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { BoardCommands } from "../commands.ts";
import type { BoardProps } from "./page.tsx";
import { workflowScheduleTime } from "./presentation.ts";

export { CITY_FEED_AGENT, CITY_RECAP_AGENT, CITY_REPLAY_AGENT };

const REPLAY_DEFAULT_DUTY =
  "Check missing recordings or slides and ask the host’s primary assistant for them. Transcribe recordings, match slides and subtitles, and produce complete Replays.";
const RECAP_DEFAULT_DUTY =
  "Start a private Recap for each eligible public event once Replay materials are ready, and leave publication to the host.";
const FEED_DEFAULT_DUTY = "Draft and publish public feed posts once ended public events have published Recaps and complete materials.";

export function isProtectedCityAgent(id: string) {
  return id === CITY_RECAP_AGENT || id === CITY_FEED_AGENT;
}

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
export const status = cityWorkStatus;
export function Badge({ t, value }: { t: T; value: string }) {
  return (
    <span className="cb-badge" data-state={value}>
      {status(t, value)}
    </span>
  );
}
export function money(micros: number | bigint) {
  const x = Number(micros) / 1_000_000;
  return new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 6 }).format(x);
}
export function at(value: number | bigint) {
  return Number(value) > 0
    ? new Date(Number(value)).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })
    : "—";
}
export function next(rule: BoardRule) {
  return Number(rule.nextAt) > 0 ? workflowScheduleTime(Number(rule.nextAt), rule.timeZone, undefined) : "—";
}
export function target(item: BoardAgent | BoardTask | BoardRule | BoardService) {
  return { id: item.id, revision: Number(item.revision) };
}
export function agentLabel(agent: Pick<BoardAgent, "id" | "name">, t?: T) {
  if (agent.id === CITY_RECAP_AGENT) return t ? t("Recap") : "Recap";
  if (agent.id === CITY_FEED_AGENT) return t ? t("Feed") : "Feed";
  if (agent.id === CITY_REPLAY_AGENT && agent.name === "Replay") return t ? t("Replay") : "Replay";
  return agent.name;
}
export function agentDuty(agent: Pick<BoardAgent, "id" | "duty">, t: T) {
  if (agent.id === CITY_RECAP_AGENT) return t(RECAP_DEFAULT_DUTY);
  if (agent.id === CITY_FEED_AGENT) return t(FEED_DEFAULT_DUTY);
  if (agent.id === CITY_REPLAY_AGENT && agent.duty === REPLAY_DEFAULT_DUTY) return t(REPLAY_DEFAULT_DUTY);
  return agent.duty;
}
export function agentName(b: BoardSnapshot, id: string, t?: T) {
  const found = b.agents.find((a) => a.id === id);
  if (found) return agentLabel(found, t);
  if (id === CITY_RECAP_AGENT) return t ? t("Recap") : "Recap";
  if (id === CITY_FEED_AGENT) return t ? t("Feed") : "Feed";
  if (id === CITY_REPLAY_AGENT) return t ? t("Replay") : "Replay";
  return id;
}
export function serviceName(service: BoardService, t: T) {
  if (service.name === "Replay subtitles") return t("Replay subtitles");
  if (service.name === "Replay transcription") return t("Replay transcription");
  return service.name;
}
export function sources(board: BoardSnapshot, t: T) {
  return [...board.rules, ...(board.services ?? []).map((service) => ({ ...service, name: serviceName(service, t) }))];
}
export function titleOf(b: BoardSnapshot, id: string, t: T) {
  const service = b.services?.find((s) => s.id === id);
  return service ? serviceName(service, t) : (b.rules.find((r) => r.id === id)?.name ?? id);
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
