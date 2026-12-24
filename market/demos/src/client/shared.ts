import { draftSchedule, presentationFile, presentationLabel, recapArticles, recapDelay, recapSource } from "@pol/app-kit";
import type { BoundCommands, FactoryProps, Source } from "@pol/ui";
import type { CalendarEntry } from "../event-calendar.ts";
import {
  type AdoptTarget,
  type AgentDeliverableKind,
  type DemosAttachment,
  type DemosBot,
  type DemosDeliverable,
  type DemosModel,
  type DemosRoutineItem,
  type DemosSnapshot,
  type DemosTaskDetail,
  isRecapPostArticle,
} from "../model.ts";
import type { LiveTurnSnapshot } from "../turn-store.ts";
import { parseEventJson } from "../turns.ts";
import type { DemosWorkFace } from "./panel-cache.ts";
import type { onDraftReview } from "./review-events.ts";
import type { bindDemosShortcuts, checkForAppUpdates } from "./shortcuts.ts";
import type { demosUiStore } from "./store.ts";

export type MaterialSources = "empty" | "other" | "slides" | "recording" | "pair" | "article";
export type EventMaterials = ReadonlyMap<
  string,
  {
    readonly sources: MaterialSources;
    readonly canUpload: boolean;
    readonly hasReplay?: boolean;
    readonly canPairReplay?: boolean;
  }
>;

type Commands = BoundCommands<DemosModel["commands"]>;

type DockSize = { collapsed: boolean; wide?: number };

export interface DemosFace
  extends Pick<
    Commands,
    | "configure"
    | "saveBot"
    | "dispatch"
    | "answer"
    | "resume"
    | "steer"
    | "restore"
    | "branchCheckpoint"
    | "saveRoutine"
    | "deleteRoutine"
    | "runRoutine"
    | "saveMemory"
    | "deleteMemory"
    | "runAction"
    | "adopt"
    | "previewGarden"
    | "saveGarden"
    | "gardenDraft"
  > {
  readonly hooks: {
    readonly names: Source<import("@pol/ui/helpers").NamesSnapshot>;
    readonly demos: Source<DemosSnapshot>;
    readonly calendar: Source<readonly CalendarEntry[] | null>;
    readonly minute: Source<number>;
    readonly materials: Source<EventMaterials>;
    readonly live: Source<ReadonlyMap<string, LiveTurnSnapshot>>;
  };
  onChatFind(root: Element, open: () => void): () => void;
  readonly onPreviewEscape?: ((frame: () => Window | null, close: () => void) => () => void) | undefined;
  readonly onDemosShortcuts?: typeof bindDemosShortcuts;
  readonly checkForUpdates?: typeof checkForAppUpdates;
  readonly appleShortcuts?: boolean;
  readonly search?: Commands["search"];
  readonly onDraftReview?: typeof onDraftReview;
  readonly cards?: DemosModel["cards"];
  readonly readDeck?: DemosModel["readDeck"];
  readonly sidebar?: { read(account: string): DockSize; write(account: string, size: DockSize | undefined): void };
  readonly requests?: Pick<Commands, "serviceProgress" | "unfollowService"> & { readonly onWake?: (refresh: () => void) => () => void };
  readonly work?: DemosWorkFace;
  readonly loadEarlier?: DemosModel["loadEarlier"];
  readonly prefetchBot?: DemosModel["prefetchBot"];
  readonly memories?: Commands["memories"];
  readonly retrySubmission?: (
    requestId: string,
  ) => Promise<import("@pol/app-kit").ActionOutcome<{ readonly requestId: string; readonly job: string; readonly state: string }>>;
  readonly dismissSubmission?: DemosModel["dismissSubmission"];
  readonly uploadAttachment?: DemosModel["uploadAttachment"];
  readonly archiveRecap?: Commands["archiveRecap"];
  readonly gardenSeats?: Commands["gardenSeats"];
  readonly deployGarden?: Commands["deployGarden"];
  readonly channels?: Commands["channels"];
  readonly guideChannel?: Commands["guideChannel"];
  readonly confirmChannel?: Commands["confirmChannel"];
  readonly connectChannel?: Commands["connectChannel"];
  readonly toggleChannel?: Commands["toggleChannel"];
  readonly disconnectChannel?: Commands["disconnectChannel"];
  open(job: string, output?: string): ReturnType<Commands["open"]>;
  stop(job?: string): ReturnType<Commands["stop"]>;
  remove(job: string): ReturnType<Commands["remove"]>;
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "demos.garden": { kind: "keyed"; scope: "root"; owner: { readonly html: string; readonly title: string } };
    "demos.materials": {
      kind: "keyed";
      scope: "root";
      owner: { readonly sub: string; readonly view?: "summary" | "organized" };
    };
  }
}

declare module "@pol/ui" {
  interface ShellFactories {
    "demos.chat": {
      scope: "root";
      props: { readonly home: boolean; readonly sub: string };
      store: ReturnType<typeof demosUiStore>;
      inject: DemosFace;
      locale: "demos";
      children: { "demos.garden": { kind: "keyed"; scope: "root" }; "demos.materials": { kind: "keyed"; scope: "root" } };
    };
  }
}
export type DemosProps = FactoryProps<"demos.chat">;
export type DemosTranslator = DemosProps["t"];

export function botTitleOf(bot: DemosBot, t: DemosTranslator): string {
  if (bot.custom) return bot.name;
  if (bot.id === "demos" || bot.name === "Demos") return t("Demos");
  if (bot.id === "content" || bot.name === "Content") return t("Content");
  return bot.name;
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
  if (app === "clock") return t("Water Clock");
  if (app === "curate") return t("Curation");
  if (app === "echo") return t("Echo");
  if (app === "embassy") return t("Embassy");
  if (app === "events") return t("Events");
  if (app === "garden") return t("Garden");
  if (app === "health") return t("Health");
  if (app === "health-desk") return t("Health Desk");
  if (app === "live") return t("Live");
  if (app === "local") return t("Nearby");
  if (app === "notes") return t("Notes", { $ctx: "plugin.name" });
  if (app === "passport") return t("Passport");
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

const BANNED_CONNECTOR_JARGON = /\b(?:Auto-Ready|MCP|Capabilities\s*&\s*Services|Cloud\s*Computer)\b/gi;

export function pluginDescriptionOf(
  app: string,
  summary: string | undefined,
  shellSummary: string | undefined,
  t: DemosTranslator,
): string {
  if (app === "archive") return t("Collect and organize shared materials");
  if (app === "board") return t("Track tasks and city coordination");
  if (app === "bulletin") return t("Read and post city notices");
  if (app === "card") return t("Manage your resident profile card");
  if (app === "clock") return t("Track shared schedules and timers");
  if (app === "curate") return t("Curate collections and highlights");
  if (app === "echo") return t("Transcribe recordings and talks");
  if (app === "embassy") return t("Manage residents, invitations, and roles");
  if (app === "events") return t("Create events, manage RSVPs, and check in");
  if (app === "garden") return t("Edit and publish personal pages");
  if (app === "health") return t("View health programs and records");
  if (app === "health-desk") return t("Coordinate health desk appointments");
  if (app === "live") return t("Run live Q&A and polls during sessions");
  if (app === "local") return t("Discover nearby places and recommendations");
  if (app === "notes") return t("Write and organize notes");
  if (app === "plaza") return t("Browse community discussions and feeds");
  if (app === "poap") return t("Issue and collect attendance badges");
  if (app === "podcast") return t("Publish podcast shows and episodes");
  if (app === "podcast-r2") return t("Host podcast audio and RSS feeds");
  if (app === "post") return t("Draft, schedule, and publish posts");
  if (app === "role") return t("Manage role groups and permissions");
  if (app === "sola") return t("Sync Social Layer events and badges");
  if (app === "spaces") return t("Check schedules and book rooms");
  if (app === "who") return t("Look up residents and reserved visas");
  if (app === "zutalk") return t("Live captions and multilingual transcripts");
  const raw = (summary || shellSummary || "").replace(BANNED_CONNECTOR_JARGON, "").replace(/\s+/g, " ").trim();
  return raw ? t(raw) : t("1 connector");
}

export function formatBotCount(count: number, t: DemosTranslator): string {
  return count === 1 ? t("{count} Bot", { count }) : t("{count} Bots", { count });
}

export function liveActivityLabel(labelKey: string | undefined, t: DemosTranslator, appLabel?: string): string {
  if (labelKey === "Checking {app}" && appLabel) return t("Checking {app}", { app: appLabel });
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

export function recapSourceFor(task: DemosTaskDetail | undefined, deliverable?: Pick<DemosDeliverable, "kind" | "body">) {
  if (task?.state === "done") {
    const rawTrigger =
      task.recapProvenance?.triggerJson ??
      task.entries?.findLast((entry) => entry.kind === "routine")?.data ??
      task.events.findLast((event) => event.kind === "routine")?.data;
    const routineSource = rawTrigger ? recapSource(rawTrigger) : undefined;
    if (routineSource) return routineSource;
  }
  if (deliverable?.kind === "post_article" && parseEventJson(deliverable.body)?.workKind !== "article") {
    return recapSource(deliverable.body);
  }
  return;
}

export function isRecapDeliverable(deliverable: Pick<DemosDeliverable, "kind" | "body">, task?: DemosTaskDetail | undefined): boolean {
  return isRecapPostArticle(deliverable, Boolean(recapPath(task)));
}

export function recapPath(task: DemosTaskDetail | undefined) {
  if (!task) return;
  const source = recapSourceFor(task);
  if (source && recapArticles(task.deliverables, source)) return `/post/recap/${encodeURIComponent(task.job)}`;
  return;
}

export function draftActions(task: DemosTaskDetail | undefined, selected?: string) {
  if (!task) return;
  const pair = recapPath(task);
  const deliverable = selected
    ? task.deliverables.find((item) => item.id === selected)
    : pair
      ? (task.deliverables.find((item) => item.kind === "post_article" && parseEventJson(item.body)?.edition !== "manuscript") ??
        task.deliverables.at(-1))
      : task.deliverables.at(-1);
  if (!deliverable) return;
  const body = pair ? parseEventJson(deliverable.body) : undefined;
  const lang = typeof body?.lang === "string" && body.lang.trim() ? body.lang.trim() : undefined;
  const edition = body?.edition;
  const suffix = lang ?? (edition === "story" || edition === "manuscript" ? edition : undefined);
  return { job: task.job, deliverable, post: pair && suffix ? `${pair}/${encodeURIComponent(suffix)}` : pair };
}

export function adoptNavButtonOf(
  target: AdoptTarget,
  t: DemosTranslator,
  key?: string,
): { readonly label: string; readonly route: string } {
  if (target === "archive_item") return { label: t("Open Archive"), route: "/archive" };
  if (target === "bulletin_notice") return { label: t("Open Notices"), route: "/bulletin" };
  return {
    label: t("Open in Post"),
    route: target === "post_draft" && key && /^demos-[0-9a-f]{32}$/.test(key) ? `/post?draft=${key}` : "/post",
  };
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

export function formatRoutineSubtitle(
  routine: Pick<DemosRoutineItem, "triggerKind" | "eventType" | "schedule">,
  t: DemosTranslator,
): string {
  if (routine.triggerKind === "event") {
    if (routine.eventType === "arc/item") return t("On new Archive item");
    if (routine.eventType === "ev/event") return t("On new Event");
    return routine.eventType ?? t("Event");
  }
  const sched = routine.schedule ?? "";
  const drafts = draftSchedule(sched);
  if (drafts) return t("After {minutes} min · Up to {limit} drafts", { minutes: drafts.delay, limit: drafts.limit });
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
