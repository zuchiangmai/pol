import { type ActionOutcome, presentationFile, presentationLabel, recapDelay, recapEditions, recapSource } from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import type { AdoptResult } from "../adopt.ts";
import type {
  ConfigureInput,
  DispatchOptions,
  DispatchResult,
  GrantCityPassInput,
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
  DemosCityPass,
  DemosDeliverable,
  DemosMemoryItem,
  DemosRoutineItem,
  DemosScope,
  DemosSnapshot,
  DemosTaskDetail,
} from "../model.ts";
import type { DemosStoreProps } from "./store.ts";

export interface DemosFace {
  readonly hooks: { readonly demos: Source<DemosSnapshot> };
  configure(input: ConfigureInput): Promise<
    ActionOutcome<{
      readonly activeBot: string;
      readonly scope: DemosScope;
      readonly activeRole: AgentRoleId;
      readonly webEnabled: boolean;
    }>
  >;
  saveBot(input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean }>>;
  grantCityPass(input: GrantCityPassInput): Promise<ActionOutcome<{ readonly pass: DemosCityPass }>>;
  revokeCityPass(bot: string): Promise<ActionOutcome<{ readonly revoked: boolean; readonly bot: string }>>;
  open(
    job: string,
    output?: string,
  ): Promise<
    ActionOutcome<{
      readonly job: string;
      readonly bot: string;
      readonly owner: string;
      readonly deliverables: readonly DemosDeliverable[];
    }>
  >;
  dispatch(input: DispatchOptions): Promise<ActionOutcome<DispatchResult>>;
  answer(input: {
    readonly choice?: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
    readonly skip?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>>;
  resume(input: { readonly job: string; readonly seq: number }): Promise<ActionOutcome<{ job: string; state: string }>>;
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
  if (bot.id === "pol" || bot.name === "Pol") return t("Pol");
  if (bot.id === "content" || bot.name === "Content") return t("Content");
  return bot.name;
}

export function botSummaryOf(bot: DemosBot, t: DemosTranslator): string {
  if (bot.custom && bot.prompt.trim() !== "") return bot.prompt;
  if (bot.id === "pol") {
    return t("Coordinate daily events, room conflicts, notices, and automated city routines.");
  }
  if (bot.id === "content") {
    return t("Synthesize talk recordings and slide decks into illustrated articles and clean manuscripts.");
  }
  return bot.prompt || roleLabel(bot.role, t);
}

export function botDirectQuestionOf(bot: DemosBot, t: DemosTranslator): string {
  if (!bot.custom && bot.id === "pol") {
    return t("What city task should I handle first?");
  }
  if ((!bot.custom && bot.id === "content") || bot.role === "editor") {
    return t("How should we turn your recording and slides into an article?");
  }
  return t("What would you like me to handle first?");
}

export function starterPromptLabel(promptText: string, t: DemosTranslator): string {
  if (promptText === "Check today’s events, room conflicts, and pending notices") {
    return t("Check today’s events, room conflicts, and pending notices");
  }
  if (promptText === "Prepare a weekly city operations briefing for Notices") {
    return t("Prepare a weekly city operations briefing for Notices");
  }
  if (promptText === "Hand off latest Archive recording and deck to Content") {
    return t("Hand off latest Archive recording and deck to Content");
  }
  if (promptText === "Summarize recent residents, roles, and active city services") {
    return t("Summarize recent residents, roles, and active city services");
  }
  if (promptText === "Synthesize recording and PPT into an illustrated article") {
    return t("Synthesize recording and PPT into an illustrated article");
  }
  if (promptText === "Turn an Archive talk recording and deck into a publishable article") {
    return t("Turn an Archive talk recording and deck into a publishable article");
  }
  if (promptText === "Polish talk transcript into a clean publishable article") {
    return t("Polish talk transcript into a clean publishable article");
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
  if (promptText === "Resolve schedule overlaps across upcoming sessions") {
    return t("Resolve schedule overlaps across upcoming sessions");
  }
  return promptText;
}

export function attachmentMediaBadge(att: Pick<DemosAttachment, "name" | "mime">, t: DemosTranslator): string | undefined {
  const mime = att.mime.trim().toLowerCase();
  const name = att.name.trim().toLowerCase();
  if (mime.startsWith("audio/") || /\.(?:mp3|m4a|wav|ogg|webm|aac|flac)$/.test(name)) {
    return t("Audio");
  }
  const deck = presentationFile({ name, type: mime });
  if (deck) return presentationLabel(deck);
  if (mime.startsWith("image/") || /\.(?:png|jpe?g|webp|gif|svg)$/.test(name)) {
    return t("Image");
  }
  return undefined;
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

export function liveActivityLabel(labelKey: string | undefined, t: DemosTranslator): string {
  if (labelKey === "Task queued") return t("Task queued");
  if (labelKey === "Waiting for a cloud computer. This task will start automatically.") {
    return t("Waiting for a cloud computer. This task will start automatically.");
  }
  if (labelKey === "All cloud computers are busy. This task will retry automatically.") {
    return t("All cloud computers are busy. This task will retry automatically.");
  }
  if (labelKey === "Checking connections") return t("Checking connections");
  if (labelKey === "Searching the web") return t("Searching the web");
  if (labelKey === "Reading workspace files") return t("Reading workspace files");
  if (labelKey === "Checking event materials") return t("Checking event materials");
  if (labelKey === "Reading slide deck") return t("Reading slide deck");
  if (labelKey === "Transcribing audio") return t("Transcribing audio");
  if (labelKey === "Organizing article draft") return t("Organizing article draft");
  if (labelKey === "Preparing draft") return t("Preparing draft");
  if (labelKey === "Creating illustration") return t("Creating illustration");
  if (labelKey === "Saving skill") return t("Saving skill");
  if (labelKey === "Setting up routine") return t("Setting up routine");
  if (labelKey === "Updating memory") return t("Updating memory");
  if (labelKey === "Handing off task") return t("Handing off task");
  if (labelKey === "Working on it") return t("Working on it");
  return t("Thinking carefully");
}

export function deliverableKindLabel(kind: AgentDeliverableKind, t: DemosTranslator): string {
  if (kind === "post_article") return t("Post Draft");
  if (kind === "archive_batch") return t("Archive");
  if (kind === "bulletin_notice") return t("Notices");
  if (kind === "plugin_actions") return t("Actions");
  return t("Report");
}

export function recapPath(task: DemosTaskDetail | undefined) {
  if (task?.state !== "done" || task.tainted) return;
  const trigger = task.events.find((event) => event.kind === "routine");
  const source = trigger && recapSource(trigger.data);
  if (source && recapEditions(task.deliverables, source)) return `/post/recap/${encodeURIComponent(task.job)}`;
  return;
}

export function adoptNavButtonOf(target: AdoptTarget, t: DemosTranslator): { readonly label: string; readonly route: string } {
  if (target === "archive_item") return { label: t("Open Archive"), route: "/archive" };
  if (target === "bulletin_notice") return { label: t("Open Notices"), route: "/bulletin" };
  return { label: t("Open in Post"), route: "/post" };
}

export function outcomeErrorMessage(res: { readonly error: { readonly messageKey: string } }, fallback: string): string {
  const msg = res.error.messageKey.trim();
  return msg && msg !== "Couldn’t send message. Try again." ? msg : fallback;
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
  const delay = recapDelay(sched);
  if (delay !== undefined) return delay === 0 ? t("At Event End") : t("{minutes} min after", { minutes: delay });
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
