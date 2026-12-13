import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import { type AgentRoleId, type DemosAttachment, type DemosBot, type DemosScope, encodeBotIconSpec, parseBotIconSpec } from "../model.ts";

type DrawerTab = "activity" | "library" | "canvas";
export type LibraryFilter = "all" | "pages" | "files";
type RoutineTriggerPreset = "daily_08" | "weekly_fri_09" | "event_archive" | "event_events";

export interface BotEditorDraft {
  readonly mode: "create" | "edit";
  readonly id?: string;
  readonly name: string;
  readonly icon: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly description: string;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly custom?: boolean;
  readonly replaceSourceBotId?: string;
  readonly copySource?: { readonly id: string; readonly updatedAt: number; readonly context: string };
  readonly includeInstructions?: boolean;
}

interface RoutineEditorDraft {
  readonly name: string;
  readonly prompt: string;
  readonly preset: RoutineTriggerPreset;
}

interface BotDraft {
  readonly draft: string;
  readonly replyQuote: string;
  readonly attachments: readonly DemosAttachment[];
  readonly includeLocalContext: boolean;
  readonly fileError: string;
  readonly readingFiles: boolean;
  readonly revision: number;
}

const EMPTY_DRAFT: BotDraft = {
  draft: "",
  replyQuote: "",
  attachments: [],
  includeLocalContext: false,
  fileError: "",
  readingFiles: false,
  revision: 0,
};

export interface DemosUiState {
  draftBotId: string;
  draftsByBot: Readonly<Record<string, BotDraft>>;
  plusOpen: boolean;
  handoffJob: string;
  handoffTargetBot: string;
  handoffNote: string;
  handoffIncludeWorkspace: boolean;
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  allAgentsOpen: boolean;
  connectorsOpen: boolean;
  shareMenuOpen: boolean;
  confirmRemoveJob: string | null;
  canvasDeliverableId: string | null;
  canvasJobId: string | null;
  botEditor: BotEditorDraft | null;
  memoryAddOpen: boolean;
  memoryTopic: string;
  memoryText: string;
  routineFormOpen: boolean;
  routineDraft: RoutineEditorDraft;
  libraryQuery: string;
  libraryFilter: LibraryFilter;
}

const DEFAULT_ROUTINE_DRAFT: RoutineEditorDraft = {
  name: "",
  prompt: "",
  preset: "daily_08",
};

function createInitialDemosUiState(): DemosUiState {
  return {
    draftBotId: "",
    draftsByBot: {},
    plusOpen: false,
    handoffJob: "",
    handoffTargetBot: "",
    handoffNote: "",
    handoffIncludeWorkspace: false,
    drawerOpen: false,
    drawerTab: "activity",
    allAgentsOpen: false,
    connectorsOpen: false,
    shareMenuOpen: false,
    confirmRemoveJob: null,
    canvasDeliverableId: null,
    canvasJobId: null,
    botEditor: null,
    memoryAddOpen: false,
    memoryTopic: "Style",
    memoryText: "",
    routineFormOpen: false,
    routineDraft: DEFAULT_ROUTINE_DRAFT,
    libraryQuery: "",
    libraryFilter: "all",
  };
}

function makeBotEditorCreate(replaceSourceBotId?: string): BotEditorDraft {
  return {
    mode: "create",
    name: "",
    icon: "seal:aegean",
    scope: "city",
    role: "general",
    description: "",
    prompt: "",
    plugins: [],
    ...(replaceSourceBotId ? { replaceSourceBotId } : {}),
  };
}

function makeBotEditorEdit(bot: DemosBot, localizedName: string, localizedSummary = ""): BotEditorDraft {
  return {
    mode: "edit",
    id: bot.id,
    name: bot.custom ? bot.name : localizedName,
    icon: bot.icon,
    scope: "city",
    role: bot.role,
    description: bot.custom ? bot.prompt : localizedSummary,
    prompt: bot.prompt,
    plugins: [...bot.plugins],
    ...(bot.custom ? { custom: true } : {}),
  };
}

export type ChatUiState = DemosUiState & BotDraft;

export function draftFor(state: DemosUiState, bot: string): BotDraft {
  return Object.hasOwn(state.draftsByBot, bot) ? (state.draftsByBot[bot] ?? EMPTY_DRAFT) : EMPTY_DRAFT;
}

function patchDraft(state: DemosUiState, bot: string, patch: Partial<BotDraft>): void {
  const draft = draftFor(state, bot);
  state.draftsByBot = { ...state.draftsByBot, [bot]: { ...draft, ...patch, revision: draft.revision + 1 } };
}

export const demosUiStore = () =>
  defineStore({
    init: createInitialDemosUiState,
    actions: {
      setDraft(state, bot: string, draft: string) {
        patchDraft(state, bot, { draft });
      },
      setReadingFiles(state, bot: string, readingFiles: boolean) {
        patchDraft(state, bot, { readingFiles });
      },
      setReplyQuote(state, bot: string, replyQuote: string) {
        patchDraft(state, bot, { replyQuote });
      },
      markSent(state, bot: string, sent: BotDraft) {
        const current = draftFor(state, bot);
        const patch =
          current.revision === sent.revision
            ? EMPTY_DRAFT
            : {
                draft: current.draft === sent.draft ? "" : current.draft,
                replyQuote: current.replyQuote === sent.replyQuote ? "" : current.replyQuote,
                attachments: current.attachments.filter(
                  (item) =>
                    !sent.attachments.some(
                      (original) =>
                        original.name === item.name &&
                        original.text === item.text &&
                        original.base64 === item.base64 &&
                        original.cid === item.cid,
                    ),
                ),
                includeLocalContext: current.includeLocalContext && !sent.includeLocalContext,
              };
        patchDraft(state, bot, patch);
        if (state.draftBotId === bot) state.plusOpen = false;
      },
      syncDraftBot(state, botId: string) {
        if (!botId || state.draftBotId === botId) return;
        state.draftBotId = botId;
        state.plusOpen = false;
        state.shareMenuOpen = false;
        state.handoffJob = "";
        state.handoffNote = "";
        state.handoffTargetBot = "";
        state.handoffIncludeWorkspace = false;
        state.confirmRemoveJob = null;
        state.memoryAddOpen = false;
        state.memoryText = "";
        state.routineFormOpen = false;
        state.routineDraft = DEFAULT_ROUTINE_DRAFT;
        state.canvasJobId = null;
        state.canvasDeliverableId = null;
        state.drawerOpen = false;
        state.drawerTab = "activity";
        state.libraryQuery = "";
        state.libraryFilter = "all";
      },
      addAttachments(state, bot: string, items: readonly DemosAttachment[]) {
        const byName = new Map(draftFor(state, bot).attachments.map((a) => [a.name, a]));
        for (const item of items) byName.set(item.name, item);
        patchDraft(state, bot, { attachments: [...byName.values()].slice(0, 20), fileError: "" });
        if (state.draftBotId === bot) state.plusOpen = false;
      },
      removeAttachment(state, bot: string, name: string) {
        patchDraft(state, bot, { attachments: draftFor(state, bot).attachments.filter((a) => a.name !== name) });
      },
      setIncludeLocalContext(state, bot: string, include: boolean) {
        patchDraft(state, bot, { includeLocalContext: include });
      },
      setPlusOpen(state, open: boolean) {
        state.plusOpen = open;
        if (open) state.shareMenuOpen = false;
      },
      openHandoff(state, job: string, targetBotId: string) {
        state.handoffJob = job;
        state.handoffTargetBot = targetBotId;
        state.handoffIncludeWorkspace = false;
        state.handoffNote = "";
        state.plusOpen = false;
      },
      closeHandoff(state, sent?: Pick<DemosUiState, "handoffJob" | "handoffTargetBot" | "handoffNote">) {
        if (
          sent &&
          (state.handoffJob !== sent.handoffJob ||
            state.handoffNote !== sent.handoffNote ||
            state.handoffTargetBot !== sent.handoffTargetBot)
        )
          return;
        state.handoffJob = "";
        state.handoffNote = "";
      },
      patchHandoff(state, patch: { readonly targetBot?: string; readonly note?: string; readonly includeWorkspace?: boolean }) {
        if (patch.targetBot !== undefined) state.handoffTargetBot = patch.targetBot;
        if (patch.note !== undefined) state.handoffNote = patch.note;
        if (patch.includeWorkspace !== undefined) state.handoffIncludeWorkspace = patch.includeWorkspace;
      },
      setFileError(state, bot: string, message: string) {
        patchDraft(state, bot, { fileError: message });
      },
      setDrawerOpen(state, open: boolean, tab?: DrawerTab) {
        state.drawerOpen = open;
        if (tab !== undefined) state.drawerTab = tab;
        if (open) {
          state.allAgentsOpen = false;
          state.shareMenuOpen = false;
        }
      },
      setDrawerTab(state, tab: DrawerTab) {
        state.drawerTab = tab;
        state.drawerOpen = true;
      },
      setAllAgentsOpen(state, open: boolean) {
        state.allAgentsOpen = open;
        if (open) state.connectorsOpen = false;
      },
      setConnectorsOpen(state, open: boolean) {
        state.connectorsOpen = open;
        if (open) {
          state.allAgentsOpen = false;
          state.botEditor = null;
          state.shareMenuOpen = false;
        }
      },
      setShareMenuOpen(state, open: boolean) {
        state.shareMenuOpen = open;
      },
      askRemove(state, job: string | null) {
        state.confirmRemoveJob = job;
      },
      openCanvas(state, target: { readonly job: string; readonly deliverableId: string } | null) {
        state.canvasJobId = target ? target.job : null;
        state.canvasDeliverableId = target ? target.deliverableId : null;
        if (target) {
          state.drawerOpen = true;
          state.drawerTab = "canvas";
          state.shareMenuOpen = false;
        } else if (state.drawerTab === "canvas") {
          state.drawerTab = "activity";
        }
      },
      openCreateBot(state, replaceSourceBotId?: string) {
        state.botEditor = makeBotEditorCreate(replaceSourceBotId);
        state.allAgentsOpen = false;
        state.connectorsOpen = false;
      },
      openDuplicateBot(state, bot: DemosBot, name: string, context: string) {
        const { shape, tone } = parseBotIconSpec(bot);
        state.botEditor = {
          ...makeBotEditorCreate(),
          copySource: { id: bot.id, updatedAt: bot.updatedAt, context },
          name: name.slice(0, 120),
          icon: encodeBotIconSpec(shape, tone),
          role: bot.role,
          plugins: [...bot.plugins],
        };
        state.allAgentsOpen = false;
        state.connectorsOpen = false;
      },
      openEditBot(state, bot: DemosBot, localizedName: string, localizedSummary?: string) {
        state.botEditor = makeBotEditorEdit(bot, localizedName, localizedSummary);
        state.connectorsOpen = false;
      },
      patchBotEditor(state, patch: Partial<BotEditorDraft>) {
        if (!state.botEditor) return;
        state.botEditor = { ...state.botEditor, ...patch };
      },
      closeBotEditor(state) {
        state.botEditor = null;
      },
      setMemoryAddOpen(state, open: boolean) {
        state.memoryAddOpen = open;
      },
      patchMemoryDraft(state, patch: { readonly topic?: string; readonly text?: string }) {
        if (patch.topic !== undefined) state.memoryTopic = patch.topic;
        if (patch.text !== undefined) state.memoryText = patch.text;
      },
      resetMemoryDraft(state) {
        state.memoryText = "";
        state.memoryAddOpen = false;
      },
      setRoutineFormOpen(state, open: boolean) {
        state.routineFormOpen = open;
      },
      patchRoutineDraft(state, patch: Partial<RoutineEditorDraft>) {
        state.routineDraft = { ...state.routineDraft, ...patch };
      },
      resetRoutineDraft(state) {
        state.routineDraft = DEFAULT_ROUTINE_DRAFT;
        state.routineFormOpen = false;
      },
      setLibraryQuery(state, query: string) {
        state.libraryQuery = query;
      },
      setLibraryFilter(state, filter: LibraryFilter) {
        state.libraryFilter = filter;
      },
    },
  });

export type DemosUiActions = ReturnType<ReturnType<typeof demosUiStore>["create"]>["actions"];

export interface DemosStoreProps {
  readonly useStore: SourceHook<DemosUiState>;
  readonly actions: DemosUiActions;
}
