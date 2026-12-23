import { type DemosTaskDetail, isPlainRecord } from "./model.ts";
import { type DemosHomeTurn, isMailTool, isMessageTool, parseEventJson, QUIET_TOOLS, toolActivity } from "./turns.ts";

export type WorkKind = "command" | "search" | "read" | "app" | "draft" | "other";

export type WorkStep =
  | { readonly seq: number; readonly at: number; readonly kind: "thought"; readonly text: string }
  | {
      readonly seq: number;
      readonly at: number;
      readonly kind: WorkKind;
      readonly labelKey: string;
      readonly app?: string;
      readonly detail?: string;
      readonly state: "running" | "done" | "failed";
    };

export interface WorkLog {
  readonly startedAt: number;
  readonly waitedMs: number;
  readonly endedAt?: number;
  readonly steps: readonly WorkStep[];
}

const MAX_DETAIL_CHARS = 600;
const TURN_ENDS: ReadonlySet<string> = new Set(["done", "error", "stopped"]);
const COMMAND_TOOLS: ReadonlySet<string> = new Set(["bash", "exec", "shell", "run_command"]);
const KINDS: Readonly<Record<string, WorkKind>> = {
  "Checking {app}": "app",
  "Checking connections": "app",
  "Searching the web": "search",
  "Reading workspace files": "read",
  "Checking event materials": "read",
  "Reading slide deck": "read",
  "Transcribing audio": "read",
  "Organizing article draft": "draft",
  "Preparing draft": "draft",
  "Creating illustration": "draft",
};

function readRecord(value: unknown): Record<string, unknown> | undefined {
  if (isPlainRecord(value)) return value;
  return typeof value === "string" ? parseEventJson(value) : undefined;
}

function formatClock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function stepDetail(input: Record<string, unknown> | undefined): string | undefined {
  const value = [input?.command, input?.query, input?.q, input?.url, input?.path, input?.pattern, input?.title].find(
    (item): item is string => typeof item === "string" && !!item.trim(),
  );
  if (value) return value.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL_CHARS);
  const { startMs, endMs } = input ?? {};
  if (
    typeof startMs === "number" &&
    typeof endMs === "number" &&
    Number.isFinite(startMs) &&
    Number.isFinite(endMs) &&
    startMs >= 0 &&
    endMs > startMs
  ) {
    return `${formatClock(startMs)}–${formatClock(endMs)}`;
  }
  return undefined;
}

function toolFailed(payload: Record<string, unknown>): boolean {
  const result = readRecord(payload.result ?? payload.output);
  return payload.isError === true || payload.ok === false || !!payload.error || result?.ok === false || !!result?.error;
}

function readLog(
  events: DemosTaskDetail["events"],
  startedAt: number,
  active: boolean,
  details: boolean,
  knownApps: ReadonlySet<string> | undefined,
): WorkLog | undefined {
  const steps: WorkStep[] = [];
  const calls = new Map<string, number>();
  let waitingSince: number | undefined;
  let waitedMs = 0;
  for (const event of events) {
    const { seq, at } = event;
    if (event.kind === "question" || event.kind === "approval_req") waitingSince ??= at;
    if (event.kind === "approval_res" && waitingSince !== undefined) {
      waitedMs += Math.max(0, at - waitingSince);
      waitingSince = undefined;
    }
    if (event.kind !== "assistant" && event.kind !== "tool_call" && event.kind !== "tool_result") continue;
    const payload = parseEventJson(event.data);
    if (!payload) continue;
    if (event.kind === "assistant") {
      const text = typeof payload.text === "string" ? payload.text.trim() : "";
      if (details && text && typeof payload.calls === "number" && payload.calls > 0) steps.push({ seq, at, kind: "thought", text });
      continue;
    }
    const callId = typeof payload.callId === "string" ? payload.callId.trim() : "";
    if (event.kind === "tool_result") {
      const index = calls.get(callId);
      const step = index === undefined ? undefined : steps[index];
      if (index !== undefined && step && step.kind !== "thought")
        steps[index] = { ...step, state: toolFailed(payload) ? "failed" : "done" };
      continue;
    }
    const tool = [payload.tool, payload.name].find((name): name is string => typeof name === "string")?.trim() ?? "";
    if (!tool || QUIET_TOOLS.has(tool) || isMessageTool(tool)) continue;
    const rawInput = readRecord(payload.input ?? payload.args);
    const activity = toolActivity(tool, rawInput ? { ...payload, input: rawInput } : payload, knownApps);
    const command = COMMAND_TOOLS.has(tool);
    const labelKey = command ? "Run a command" : tool === "subagents" ? "Ask other Bots" : (activity?.labelKey ?? "Working on it");
    const kind = command ? "command" : (KINDS[labelKey] ?? "other");
    const detail = details && kind !== "app" && !isMailTool(tool) ? stepDetail(rawInput) : undefined;
    if (callId) calls.set(callId, steps.length);
    steps.push({
      seq,
      at,
      kind,
      labelKey,
      ...(activity?.app ? { app: activity.app } : {}),
      ...(detail ? { detail } : {}),
      state: "running",
    });
  }
  if (!steps.length) return undefined;
  if (active) return { startedAt, waitedMs, steps };
  return {
    startedAt,
    waitedMs,
    endedAt: Math.max(startedAt, waitingSince ?? events.at(-1)?.at ?? startedAt),
    steps: steps.map((step) => (step.kind !== "thought" && step.state === "running" ? { ...step, state: "done" } : step)),
  };
}

export function projectWorkLogs(
  task: DemosTaskDetail,
  turns: readonly DemosHomeTurn[],
  viewer: string | undefined,
  knownApps?: ReadonlySet<string>,
): ReadonlyMap<string, WorkLog> {
  const logs = new Map<string, WorkLog>();
  const starts = turns.filter((turn) => turn.kind === "user" || turn.kind === "routine");
  for (const [index, start] of starts.entries()) {
    const next = starts[index + 1];
    const events = task.events.filter((event) => event.seq > start.seq && (!next || event.seq < next.seq));
    const waiting = task.state === "queued" && !TURN_ENDS.has(events.at(-1)?.kind ?? "");
    const active = !next && (task.state === "running" || waiting);
    const log = readLog(events, start.at, active, task.owner === viewer, knownApps);
    if (log) logs.set(start.id, log);
  }
  return logs;
}
