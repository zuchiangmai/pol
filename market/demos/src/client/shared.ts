import type { ActionOutcome } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import type { AdoptResult } from "../adopt.ts";
import type {
  DispatchOptions,
  DispatchResult,
  HandoffBotOptions,
  RunPluginActionInput,
  RunPluginActionResult,
  SaveBotInput,
  SaveMemoryInput,
  SaveRoutineInput,
} from "../commands.ts";
import type {
  AdoptTarget,
  AgentDeliverableKind,
  AgentRoleId,
  DemosAttachment,
  DemosBot,
  DemosMemoryItem,
  DemosRoutineItem,
  DemosScope,
  DemosSnapshot,
} from "../model.ts";
import type { DemosStoreProps } from "./store.ts";

export interface DemosFace {
  readonly hooks: { readonly demos: Source<DemosSnapshot> };
  configure(input: {
    readonly bot?: string;
    readonly scope?: DemosScope;
    readonly role?: AgentRoleId;
    readonly webEnabled?: boolean;
    readonly clearActive?: boolean;
    readonly refresh?: boolean;
  }): Promise<
    ActionOutcome<{
      readonly activeBot: string;
      readonly scope: DemosScope;
      readonly activeRole: AgentRoleId;
      readonly webEnabled: boolean;
    }>
  >;
  saveBot(input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean }>>;
  open(job: string): Promise<ActionOutcome<{ readonly job: string }>>;
  dispatch(input: DispatchOptions): Promise<ActionOutcome<DispatchResult>>;
  answer(input: {
    readonly choice?: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>>;
  steer(input: {
    readonly text: string;
    readonly job?: string;
    readonly attachments?: readonly DemosAttachment[];
    readonly includeLocalPluginContext?: boolean;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string }>>;
  restore(input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>>;
  branchCheckpoint(input: {
    readonly seq: number;
    readonly ask: string;
    readonly job?: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<DispatchResult>>;
  saveMemory(input: SaveMemoryInput): Promise<ActionOutcome<{ readonly memory: DemosMemoryItem }>>;
  deleteMemory(input: {
    readonly id: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string }>>;
  saveRoutine(input: SaveRoutineInput): Promise<ActionOutcome<{ readonly routine: DemosRoutineItem }>>;
  deleteRoutine(input: {
    readonly id: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string }>>;
  runRoutine(input: {
    readonly id: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<{ readonly state: string; readonly job?: string; readonly skipped?: boolean; readonly reason?: string }>>;
  handoffBot(input: HandoffBotOptions): Promise<ActionOutcome<{ readonly job: string; readonly state: string; readonly toBot: string }>>;
  runAction(input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>>;
  adopt(input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
  }): Promise<ActionOutcome<AdoptResult>>;
  stop(job?: string): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string }>>;
  remove(job: string): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string }>>;
}

export type DemosProps = MainProps<DemosFace, "demos"> & DemosStoreProps;
export type DemosTranslator = DemosProps["t"];

export function botTitleOf(bot: DemosBot, t: DemosTranslator): string {
  if (bot.custom) return bot.name;
  if (bot.name === "Editorial Writer") return t("Editorial Writer");
  if (bot.name === "Personal Assistant") return t("Personal Assistant");
  if (bot.name === "Events & Spaces Steward") return t("Events & Spaces Steward");
  if (bot.name === "City Editorial Lead") return t("City Editorial Lead");
  if (bot.name === "Archive Curator") return t("Archive Curator");
  return bot.name;
}

export function botMonogramOf(bot: DemosBot): string {
  if (bot.id === "my-writer") return "W";
  if (bot.id === "my-assistant") return "A";
  if (bot.id === "city-ops") return "S";
  if (bot.id === "city-editor") return "E";
  if (bot.id === "city-curator") return "C";
  const trimmed = bot.name.trim();
  if (!trimmed) return "D";
  const words = trimmed.split(/\s+/).filter(Boolean);
  const last = words.at(-1) ?? trimmed;
  const ch = [...last][0] ?? "D";
  return ch.toUpperCase();
}

export function botSummaryOf(bot: DemosBot, t: DemosTranslator): string {
  if (bot.custom && bot.prompt.trim() !== "") return bot.prompt;
  if (bot.id === "my-writer") return t("Turn personal notes, transcripts, and references into structured illustrated pages.");
  if (bot.id === "my-assistant") return t("Organize personal schedules, room bookings, and private notes.");
  if (bot.id === "city-ops") return t("Check space availability, schedule community events without conflicts, and draft notices.");
  if (bot.id === "city-editor") return t("Prepare official community articles, recaps, and illustrated pages.");
  if (bot.id === "city-curator") return t("Curate transcripts, recordings, links, and session notes into Archive materials.");
  return bot.prompt || roleLabel(bot.role, t);
}

export function starterPromptLabel(promptText: string, t: DemosTranslator): string {
  if (promptText === "Turn my latest talk notes into an illustrated article") {
    return t("Turn my latest talk notes into an illustrated article");
  }
  if (promptText === "Summarize this week’s Archive transcripts with numbered sections") {
    return t("Summarize this week’s Archive transcripts with numbered sections");
  }
  if (promptText === "Draft a concise salon recap and keep it in Post drafts") {
    return t("Draft a concise salon recap and keep it in Post drafts");
  }
  if (promptText === "Organize raw seminar links and notes into tagged Archive items") {
    return t("Organize raw seminar links and notes into tagged Archive items");
  }
  if (promptText === "Extract key references and takeaways from attached notes") {
    return t("Extract key references and takeaways from attached notes");
  }
  if (promptText === "Watch for new Archive transcripts and prepare clean summaries") {
    return t("Watch for new Archive transcripts and prepare clean summaries");
  }
  if (promptText === "Check room availability and draft a Friday venue notice") {
    return t("Check room availability and draft a Friday venue notice");
  }
  if (promptText === "Prepare a weekly community events briefing for review") {
    return t("Prepare a weekly community events briefing for review");
  }
  if (promptText === "Resolve schedule overlaps across upcoming sessions") {
    return t("Resolve schedule overlaps across upcoming sessions");
  }
  if (promptText === "Review my upcoming events and organize today’s schedule") {
    return t("Review my upcoming events and organize today’s schedule");
  }
  if (promptText === "Audit an attached CSV and summarize key totals") {
    return t("Audit an attached CSV and summarize key totals");
  }
  if (promptText === "Draft a clean handoff brief for Editorial Writer") {
    return t("Draft a clean handoff brief for Editorial Writer");
  }
  return promptText;
}

export function pluginTitleOf(app: string, summaryTitle: string | undefined, shellTitle: string | undefined, t: DemosTranslator): string {
  if (app === "archive") return t("Archive");
  if (app === "bulletin") return t("Notices");
  if (app === "card") return t("Profile Card");
  if (app === "clock") return t("Clock");
  if (app === "curate") return t("Curation");
  if (app === "echo") return t("Echo");
  if (app === "embassy") return t("Embassy");
  if (app === "events") return t("Events");
  if (app === "garden") return t("Garden");
  if (app === "live") return t("Live");
  if (app === "local") return t("Nearby");
  if (app === "notes") return t("Notes");
  if (app === "plaza") return t("Plaza");
  if (app === "poap") return t("POAP");
  if (app === "podcast") return t("Podcast");
  if (app === "podcast-r2") return t("Podcast Hosting");
  if (app === "post") return t("Post");
  if (app === "role") return t("Role Groups");
  if (app === "sola") return t("Social Layer");
  if (app === "spaces") return t("Spaces", { $ctx: "plugin.name" });
  if (app === "who") return t("Directory");
  if (app === "zutalk") return t("ZuTalk");
  if (shellTitle && shellTitle.trim() !== "" && shellTitle !== app && shellTitle !== "Bulletin") return shellTitle.trim();
  if (summaryTitle && summaryTitle.trim() !== "" && summaryTitle !== "Bulletin") return summaryTitle.trim();
  return app.charAt(0).toUpperCase() + app.slice(1);
}

export function roleLabel(role: AgentRoleId, t: DemosTranslator): string {
  if (role === "editor") return t("Editorial Lead");
  if (role === "curator") return t("Archive Curator");
  if (role === "clerk") return t("Operations Clerk");
  return t("General Studio");
}

export function stateLabel(state: string, t: DemosTranslator): string {
  if (state === "queued") return t("Queued");
  if (state === "running") return t("Running");
  if (state === "waiting_approval") return t("Needs Your Input");
  if (state === "done") return t("Done");
  if (state === "stopped") return t("Stopped");
  if (state === "failed") return t("Failed");
  return state;
}

export function deliverableKindLabel(kind: AgentDeliverableKind, t: DemosTranslator): string {
  if (kind === "post_article") return t("Post Draft");
  if (kind === "archive_batch") return t("Archive");
  if (kind === "bulletin_notice") return t("Notices");
  if (kind === "plugin_actions") return t("Actions");
  return t("Report");
}

export function adoptNavButtonOf(target: AdoptTarget, t: DemosTranslator): { readonly label: string; readonly route: string } {
  if (target === "archive_item") return { label: t("Open Archive"), route: "/archive" };
  if (target === "bulletin_notice") return { label: t("Open Notices"), route: "/bulletin" };
  return { label: t("Open in Post"), route: "/post" };
}

export function outcomeErrorMessage(res: { readonly error: { readonly messageKey: string } }, fallback: string): string {
  const msg = res.error.messageKey.trim();
  return msg !== "" ? msg : fallback;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatTurnClock(epochMs: number): string {
  if (!Number.isFinite(epochMs) || epochMs <= 0) return "";
  const d = new Date(epochMs);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatRoutineSubtitle(routine: DemosRoutineItem, t: DemosTranslator): string {
  if (routine.triggerKind === "event") {
    if (routine.eventType === "arc/item") return t("On new Archive item");
    if (routine.eventType === "ev/event") return t("On new Event");
    return routine.eventType ?? t("Event");
  }
  const sched = routine.schedule ?? "";
  if (sched.startsWith("daily:")) return `${t("Daily")} ${sched.slice(6)}`;
  if (sched.startsWith("weekdays:")) return `${t("Weekdays")} ${sched.slice(9)}`;
  const weeklyMatch = /^weekly:(\d):(\d{2}:\d{2})$/.exec(sched);
  if (weeklyMatch) {
    const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    const day = days[Number(weeklyMatch[1])] ?? "Fri";
    return `${day} ${weeklyMatch[2]}`;
  }
  return sched || t("Scheduled");
}

export async function copyToClipboardSafe(text: string): Promise<boolean> {
  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(text);
      return true;
    }
    return false;
  } catch {
    return false;
  }
}
