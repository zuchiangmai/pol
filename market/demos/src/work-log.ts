import { type DemosTaskDetail, type DemosTurnEntry, isPlainRecord } from "./model.ts";
import { type DemosHomeTurn, isMailTool, isMessageTool, parseEventJson, QUIET_TOOLS, toolActivity } from "./turns.ts";

type WorkKind = "command" | "search" | "read" | "app" | "draft" | "other";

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
const TURN_END_MODES: ReadonlySet<string> = new Set(["done", "failed", "stopped"]);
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

function formatClock(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function stepDetail(input: Record<string, unknown> | undefined): string | undefined {
  if (!input) return undefined;
  const direct = typeof input.detail === "string" && input.detail.trim() ? input.detail : undefined;
  if (direct) return direct.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL_CHARS);
  const raw = isPlainRecord(input._rawInput) ? input._rawInput : input;
  const value = [raw.command, raw.query, raw.q, raw.url, raw.path, raw.pattern, raw.title].find(
    (item): item is string => typeof item === "string" && !!item.trim(),
  );
  if (value) return value.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL_CHARS);
  const { startMs, endMs } = raw;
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

function readLog(
  entries: readonly DemosTurnEntry[],
  startedAt: number,
  active: boolean,
  details: boolean,
  knownApps: ReadonlySet<string> | undefined,
): WorkLog | undefined {
  const steps: WorkStep[] = [];
  const calls = new Map<string, number>();
  let waitingSince: number | undefined;
  let waitedMs = 0;

  for (const entry of entries) {
    const seq = entry.entryId;
    const at = entry.at;
    const payload = entry.data ? parseEventJson(entry.data) : undefined;

    if (entry.kind === "question" || (entry.kind === "approval" && payload?.phase === "req")) {
      waitingSince ??= at;
      continue;
    }
    if (entry.kind === "approval" && payload?.phase !== "req") {
      if (waitingSince !== undefined) {
        waitedMs += Math.max(0, at - waitingSince);
        waitingSince = undefined;
      }
      continue;
    }

    if (entry.kind === "tool_result") {
      const callId = entry.callId?.trim() ?? "";
      const index = calls.get(callId);
      const step = index === undefined ? undefined : steps[index];
      if (index !== undefined && step && step.kind !== "thought") {
        const failed = entry.isError === true || payload?.ok === false || Boolean(payload?.error);
        steps[index] = { ...step, state: failed ? "failed" : "done" };
      }
      continue;
    }

    if (entry.kind === "assistant" && Array.isArray(payload?.tools)) {
      for (const item of payload.tools) {
        if (!isPlainRecord(item)) continue;
        const cid = typeof item.callId === "string" ? item.callId.trim() : "";
        const tName = typeof item.tool === "string" ? item.tool.trim() : "";
        if (!tName || QUIET_TOOLS.has(tName) || isMessageTool(tName)) continue;
        const activity = toolActivity(tName, item, knownApps);
        const command = COMMAND_TOOLS.has(tName);
        const labelKey = command ? "Run a command" : tName === "subagents" ? "Ask other Bots" : (activity?.labelKey ?? "Working on it");
        const kind = command ? "command" : (KINDS[labelKey] ?? "other");
        const detail = details && kind !== "app" && !isMailTool(tName) ? stepDetail(item) : undefined;
        const failed = item.failed === true || item.status === "error";
        if (cid) calls.set(cid, steps.length);
        steps.push({
          seq,
          at,
          kind,
          labelKey,
          ...(activity?.app ? { app: activity.app } : {}),
          ...(detail ? { detail } : {}),
          state: failed ? "failed" : "done",
        });
      }
      continue;
    }

    if (entry.kind !== "tool_call") continue;
    const thoughtText = entry.text?.trim();
    if (details && thoughtText) {
      steps.push({ seq, at, kind: "thought", text: thoughtText });
    }
    if (payload?.narrationOnly === true) continue;

    const pushCall = (callId: string, tool: string, args: Record<string, unknown> | undefined) => {
      if (!tool || QUIET_TOOLS.has(tool) || isMessageTool(tool)) return;
      const activity = toolActivity(tool, args, knownApps);
      const command = COMMAND_TOOLS.has(tool);
      const labelKey = command ? "Run a command" : tool === "subagents" ? "Ask other Bots" : (activity?.labelKey ?? "Working on it");
      const kind = command ? "command" : (KINDS[labelKey] ?? "other");
      const detail = details && kind !== "app" && !isMailTool(tool) ? stepDetail(args) : undefined;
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
    };

    const rawCalls = Array.isArray(payload?.calls) ? payload.calls : undefined;
    if (rawCalls && rawCalls.length > 0) {
      for (const item of rawCalls) {
        if (!isPlainRecord(item)) continue;
        const cid = typeof item.callId === "string" ? item.callId.trim() : "";
        const tName = typeof item.tool === "string" ? item.tool.trim() : "";
        pushCall(cid, tName, item);
      }
    } else {
      pushCall(entry.callId?.trim() ?? "", (entry.tool ?? "").trim(), payload);
    }
  }

  if (!steps.length) return undefined;
  if (active) return { startedAt, waitedMs, steps };
  return {
    startedAt,
    waitedMs,
    endedAt: Math.max(startedAt, waitingSince ?? entries.at(-1)?.at ?? startedAt),
    steps: steps.map((step) => (step.kind !== "thought" && step.state === "running" ? { ...step, state: "done" } : step)),
  };
}

interface CachedWorkLogs {
  readonly entriesRef: readonly DemosTurnEntry[] | undefined;
  readonly state: string;
  readonly viewer: string | undefined;
  readonly turnsRef: readonly DemosHomeTurn[];
  readonly logs: ReadonlyMap<string, WorkLog>;
}

const workLogsCache = new WeakMap<DemosTaskDetail, CachedWorkLogs>();

export function projectWorkLogs(
  task: DemosTaskDetail,
  turns: readonly DemosHomeTurn[],
  viewer: string | undefined,
  knownApps?: ReadonlySet<string>,
): ReadonlyMap<string, WorkLog> {
  const cached = workLogsCache.get(task);
  if (
    cached &&
    cached.entriesRef === task.entries &&
    cached.state === task.state &&
    cached.viewer === viewer &&
    cached.turnsRef === turns
  ) {
    return cached.logs;
  }
  const allEntries = task.entries ?? [];
  const logs = new Map<string, WorkLog>();
  const starts = turns.filter((turn) => turn.kind === "user" || turn.kind === "routine");
  for (const [index, start] of starts.entries()) {
    const next = starts[index + 1];
    const entries = allEntries.filter((entry) => entry.entryId > start.seq && (!next || entry.entryId < next.seq));
    const tail = entries.at(-1);
    const waiting = task.state === "queued" && !(tail?.kind === "status" && TURN_END_MODES.has(tail.mode ?? ""));
    const active = !next && (task.state === "running" || waiting);
    const log = readLog(entries, start.at, active, task.owner === viewer, knownApps);
    if (log) logs.set(start.id, log);
  }
  workLogsCache.set(task, {
    entriesRef: task.entries,
    state: task.state,
    viewer,
    turnsRef: turns,
    logs,
  });
  return logs;
}
