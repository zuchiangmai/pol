import { createHash } from "node:crypto";
import {
  ASSIGNING_EDITOR,
  type BoardAgent,
  type BoardRule,
  type Method,
  type PublicReplay,
  type RuleInput,
} from "@pol/contract/svc/workflow";
import { SvcFailure } from "@pol/svc-kit";
import { nextScheduleTime } from "./kernel/index.ts";

export const DAY = 86_400_000;
export function hash(...input: unknown[]): string {
  return createHash("sha256")
    .update(JSON.stringify(input, (_, v) => (typeof v === "bigint" ? String(v) : v)))
    .digest("hex");
}
export function check(value: unknown, reason = "Refresh the board and try again."): asserts value {
  if (!value) throw new SvcFailure("bad", reason);
}
export function required<T>(value: T | undefined, reason?: string): T {
  check(value !== undefined, reason);
  return value;
}
export function clean(value: string | undefined, max = 140): string {
  const s = value?.trim();
  check(
    s && s.length <= max && Array.from(s).every((ch) => ch.charCodeAt(0) >= 32 || "\n\r\t".includes(ch)),
    "Check the text and try again.",
  );
  return s;
}
const MAX_REQUEST_ID_CHARS = 256;
export function parseRequestId(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const s = value.trim();
  if (!s || s.length > MAX_REQUEST_ID_CHARS) return undefined;
  for (let i = 0; i < s.length; i++) {
    const code = s.charCodeAt(i);
    if (code < 32 || code === 127) return undefined;
  }
  return s;
}
export function cleanRequestId(value: string | undefined): string {
  const parsed = parseRequestId(value);
  check(parsed !== undefined, "Check the text and try again.");
  return parsed;
}
export function approve(status: string, confirmed?: boolean) {
  check(status === "previewed" && confirmed === true, "Test this version and confirm the changes first.");
}
export function ruleInput(raw: RuleInput): RuleInput {
  const name = clean(raw.name);
  const { time, timeZone, trigger } = raw;
  check(["daily", "both", "event"].includes(trigger), "Choose an event or daily schedule.");
  check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time), "Choose a valid time.");
  try {
    new Intl.DateTimeFormat("en", { timeZone }).format();
  } catch {
    throw new SvcFailure("bad", "Choose a valid time zone.");
  }
  const days = Number(raw.days),
    budgetMicros = Number(raw.budgetMicros),
    monthlyMicros = Number(raw.monthlyMicros);
  check(Number.isInteger(days) && days >= 1 && days <= 30, "Choose between 1 and 30 days.");
  check(
    Number.isSafeInteger(budgetMicros) && budgetMicros > 0 && Number.isSafeInteger(monthlyMicros) && monthlyMicros >= budgetMicros,
    "Check the work and monthly limits.",
  );
  check(!raw.backup || raw.coordinator !== raw.backup, "Choose a different backup.");
  return {
    name,
    methodId: clean(raw.methodId),
    agentId: clean(raw.agentId),
    reviewerId: clean(raw.reviewerId),
    coordinator: clean(raw.coordinator),
    backup: raw.backup,
    trigger,
    time,
    timeZone,
    days,
    budgetMicros,
    monthlyMicros,
    autoAttach: raw.autoAttach,
    requireReview: raw.requireReview,
  };
}
export function nextAt(rule: RuleInput, now: number) {
  if (rule.trigger === "event") return 0;
  return nextScheduleTime({ repeat: "daily", time: rule.time, timeZone: rule.timeZone }, now) ?? 0;
}
export function candidates(rule: RuleInput, sources: PublicReplay[], at: number) {
  return sources.filter((s) => s.at >= at - Number(rule.days) * DAY && s.at <= at && s.state !== "locked" && s.state !== "attached");
}
export function trial(rule: RuleInput, method: Method, sources: PublicReplay[], at: number) {
  const items = candidates(rule, sources, at);
  const count = (state: string) => items.filter((i) => i.state === state).length;
  const work = count("ready") + count("conflict");
  const examples = Array.from(new Set(items.map((s) => s.state)))
    .map((s) => items.find((i) => i.state === s))
    .map((i) => i && `${i.title} · ${i.state}`)
    .join("\n");
  return {
    fingerprint: hash(ruleInput(rule), items.map((s) => [s.id, s.version, s.state]).sort()),
    preview: [
      `${method.name} v${method.version} · ${method.checks}`,
      count("ready") +
        " ready · " +
        count("conflict") +
        " to check · " +
        count("missing") +
        " waiting · " +
        (sources.length - items.length) +
        " excluded",
      examples,
      rule.autoAttach ? "Attach unique matches" : "Report only",
      rule.requireReview ? "Review before delivery" : "Ask on conflict",
      "Maximum $" +
        (Math.min(Number(rule.monthlyMicros), work * Number(rule.budgetMicros)) / 1e6).toFixed(6) +
        " · " +
        (nextAt(rule, at) ? new Date(nextAt(rule, at)).toISOString() : "On change"),
    ]
      .filter(Boolean)
      .join("\n"),
  };
}
export type Release = {
  grant?: { by: string; forAction: string; revision: number };
  rule: BoardRule;
  workflowId: string;
  versionId: string;
  fingerprint: string;
};
export const assigningEditor: BoardAgent = {
  id: ASSIGNING_EDITOR,
  name: "Assigning editor",
  duty: "Start a private Recap for each eligible public event. Ask the host’s primary assistant for missing material and leave publication to the host.",
  status: "active",
  revision: 1,
};
export const seedAgents: BoardAgent[] = [
  {
    id: "materials",
    name: "Materials",
    duty: "Check the public recording, transcript and slides. Report missing sources.",
    status: "active",
    revision: 1,
  },
  {
    id: "pairing",
    name: "Slides",
    duty: "Compare the recording and slides. Point out differences and cite the evidence.",
    status: "active",
    revision: 1,
  },
];
export const seedMethod: Method = {
  id: "replay",
  name: "Check Replay",
  steps: "Use only public event material. Compare the transcript with the slides and cite the page and the speaker’s words.",
  checks: "Only a unique match with supporting evidence can be attached.",
  exception: "Ask for evidence if sources conflict. Never replace an editor’s work.",
  version: 1,
  contributor: "",
};
