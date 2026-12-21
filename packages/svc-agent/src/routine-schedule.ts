import { hashCommandInput, recapDelay } from "@pol/app-kit";
import { asObject, SvcFailure } from "@pol/svc-kit";
import { Cron } from "croner";
import type { AgentRoutineRow } from "./store.ts";

export const ROUTINE_EVENT_TYPES = ["ev/event", "arc/item", "bulletin/notice", "tape/take", "tape/reel", "post/page"] as const;

type RoutineEventType = (typeof ROUTINE_EVENT_TYPES)[number];

export function validateRoutineTimezone(raw: string | undefined): string {
  const clean = raw?.trim() || "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: clean }).format(new Date(0));
    return clean;
  } catch {
    throw new SvcFailure("bad", `invalid timezone ${clean}`);
  }
}

export function isRoutineEventType(raw: string): raw is RoutineEventType {
  return (ROUTINE_EVENT_TYPES as readonly string[]).includes(raw);
}

export function parseRoutineSchedule(raw: string, timezone = "UTC") {
  const clean = raw.trim();
  const once = /^once:(\d+)$/.exec(clean);
  if (once) {
    const at = Number(once[1]);
    if (!Number.isSafeInteger(at) || at <= 0) throw new SvcFailure("bad", "once schedule requires a positive epoch millisecond integer");
    return at;
  }
  const match = /^(?:daily|weekdays|weekly:([0-6])):([01]?\d|2[0-3]):([0-5]\d)$/.exec(clean);
  if (!match) throw new SvcFailure("bad", "schedule must match once:<epochMs>, daily:HH:MM, weekdays:HH:MM, or weekly:<0-6>:HH:MM");
  const days = match[1] ?? (clean.startsWith("weekdays:") ? "1-5" : "*");
  return new Cron(`${match[3]} ${match[2]} * * ${days}`, { timezone });
}

export function routineSlot(
  { schedule, timezone = "UTC", lastCursor }: Pick<AgentRoutineRow, "schedule" | "timezone" | "lastCursor">,
  now: number,
) {
  if (!schedule) return;
  const cron = parseRoutineSchedule(schedule, timezone);
  if (typeof cron === "number") {
    if (lastCursor === "once:fired") return;
    return { due: now >= cron, nextAt: cron, nextCursor: "once:fired", disableAfter: true };
  }
  const dates = new Intl.DateTimeFormat("sv-SE", { timeZone: timezone });
  const today = dates.format(now);
  const nextCursor = "slot:" + today;
  const previous = cron.previousRuns(1, new Date(now + 1))[0];
  const due = lastCursor !== nextCursor && previous !== undefined && dates.format(previous) === today;
  return { due, nextAt: cron.nextRun(new Date(now))?.getTime(), nextCursor, disableAfter: false };
}

export function parseToolArgs(raw: string): Record<string, unknown> {
  const parsed = asObject(JSON.parse(raw));
  if (!parsed) throw new Error("override input must be a JSON object");
  return parsed;
}

export function routineReview(
  pending: { tool: string; input: string },
  requester: string,
  asker: string,
  input: { allow: boolean; input?: string },
) {
  const proposed = pending.tool === "routine_save" ? parseToolArgs(pending.input) : undefined;
  const schedule = typeof proposed?.schedule === "string" ? proposed.schedule.trim() : undefined;
  const eventReview = recapDelay(schedule) !== undefined && proposed?.enabled !== false;
  let revision: string | undefined;
  if (eventReview && requester !== asker) throw new SvcFailure("deny", "Start your own session with this assistant.");
  if (eventReview && !input.allow && input.input) {
    const change = parseToolArgs(input.input).revision;
    if (typeof change !== "string" || !change.trim() || change.length > 2000) {
      throw new SvcFailure("bad", "Enter a new instruction for the routine.");
    }
    revision = change.trim();
  }

  return {
    revision,
    verifyOverride: eventReview
      ? (parsedOverride: Record<string, unknown>) => {
          if (proposed && hashCommandInput(parsedOverride) !== hashCommandInput(proposed)) {
            throw new SvcFailure("bad", "The schedule has changed. Review the new time before approving.");
          }
        }
      : undefined,
  };
}
