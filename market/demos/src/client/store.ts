import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { Dispatch, SetStateAction } from "react";
import type { AgentRoleId, DemosAttachment, DemosBot, DemosScope } from "../model.ts";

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
}

interface RoutineEditorDraft {
  readonly name: string;
  readonly prompt: string;
  readonly preset: RoutineTriggerPreset;
}

export interface DemosUiState {
  draft: string;
  draftBotId: string;
  draftsByBot: Readonly<Record<string, string>>;
  customAnswer: string;
  attachments: readonly DemosAttachment[];
  includeLocalContext: boolean;
  plusOpen: boolean;
  handoffOpen: boolean;
  handoffTargetBot: string;
  handoffNote: string;
  handoffIncludeWorkspace: boolean;
  fileError: string;
  drawerOpen: boolean;
  drawerTab: DrawerTab;
  allAgentsOpen: boolean;
  connectorsOpen: boolean;
  shareMenuOpen: boolean;
  restoreSeq: number | null;
  restoreJob: string | null;
  restoreAsk: string;
  confirmRemoveJob: string | null;
  canvasDeliverableId: string | null;
  canvasJobId: string | null;
  botEditor: BotEditorDraft | null;
  memoryAddOpen: boolean;
  memoryTopic: string;
  memoryText: string;
  routineFormOpen: boolean;
  routineDraft: RoutineEditorDraft;
  suggestionsHidden: boolean;
  libraryQuery: string;
  libraryFilter: LibraryFilter;
}

const DEFAULT_ROUTINE_DRAFT: RoutineEditorDraft = {
  name: "",
  prompt: "",
  preset: "daily_08",
};

export function createInitialDemosUiState(): DemosUiState {
  return {
    draft: "",
    draftBotId: "",
    draftsByBot: {},
    customAnswer: "",
    attachments: [],
    includeLocalContext: false,
    plusOpen: false,
    handoffOpen: false,
    handoffTargetBot: "",
    handoffNote: "",
    handoffIncludeWorkspace: true,
    fileError: "",
    drawerOpen: false,
    drawerTab: "activity",
    allAgentsOpen: false,
    connectorsOpen: false,
    shareMenuOpen: false,
    restoreSeq: null,
    restoreJob: null,
    restoreAsk: "",
    confirmRemoveJob: null,
    canvasDeliverableId: null,
    canvasJobId: null,
    botEditor: null,
    memoryAddOpen: false,
    memoryTopic: "Style",
    memoryText: "",
    routineFormOpen: false,
    routineDraft: DEFAULT_ROUTINE_DRAFT,
    suggestionsHidden: false,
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

export const demosUiStore = () =>
  defineStore({
    init: createInitialDemosUiState,
    actions: {
      setDraft(state, draft: string) {
        state.draft = draft;
        if (state.draftBotId !== "") {
          state.draftsByBot = { ...state.draftsByBot, [state.draftBotId]: draft };
        }
      },
      syncDraftBot(state, botId: string) {
        if (!botId || state.draftBotId === botId) return;
        const nextMap: Record<string, string> = { ...state.draftsByBot };
        if (state.draftBotId !== "") {
          nextMap[state.draftBotId] = state.draft;
        }
        state.draftsByBot = nextMap;
        state.draftBotId = botId;
        state.draft = nextMap[botId] ?? "";
      },
      setCustomAnswer(state, text: string) {
        state.customAnswer = text;
      },
      addAttachments(state, items: readonly DemosAttachment[]) {
        const byName = new Map(state.attachments.map((a) => [a.name, a]));
        for (const item of items) byName.set(item.name, item);
        state.attachments = [...byName.values()].slice(0, 20);
        state.fileError = "";
        state.plusOpen = false;
      },
      removeAttachment(state, name: string) {
        state.attachments = state.attachments.filter((a) => a.name !== name);
      },
      clearAttachments(state) {
        state.attachments = [];
        state.fileError = "";
      },
      setIncludeLocalContext(state, include: boolean) {
        state.includeLocalContext = include;
      },
      setPlusOpen(state, open: boolean) {
        state.plusOpen = open;
        if (open) state.shareMenuOpen = false;
      },
      openHandoff(state, targetBotId: string) {
        state.handoffOpen = true;
        state.handoffTargetBot = targetBotId;
        state.plusOpen = false;
      },
      closeHandoff(state) {
        state.handoffOpen = false;
        state.handoffNote = "";
      },
      patchHandoff(state, patch: { readonly targetBot?: string; readonly note?: string; readonly includeWorkspace?: boolean }) {
        if (patch.targetBot !== undefined) state.handoffTargetBot = patch.targetBot;
        if (patch.note !== undefined) state.handoffNote = patch.note;
        if (patch.includeWorkspace !== undefined) state.handoffIncludeWorkspace = patch.includeWorkspace;
      },
      setFileError(state, message: string) {
        state.fileError = message;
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
      openRestore(state, target: { readonly job: string; readonly seq: number } | null) {
        state.restoreJob = target ? target.job : null;
        state.restoreSeq = target ? target.seq : null;
        state.restoreAsk = "";
      },
      setRestoreAsk(state, ask: string) {
        state.restoreAsk = ask;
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
      setSuggestionsHidden(state, hidden: boolean) {
        state.suggestionsHidden = hidden;
      },
      setLibraryQuery(state, query: string) {
        state.libraryQuery = query;
      },
      setLibraryFilter(state, filter: LibraryFilter) {
        state.libraryFilter = filter;
      },
    },
  });

export interface DemosUiActions {
  readonly setDraft: (draft: string) => void;
  readonly syncDraftBot: (botId: string) => void;
  readonly setCustomAnswer: (text: string) => void;
  readonly addAttachments: (items: readonly DemosAttachment[]) => void;
  readonly removeAttachment: (name: string) => void;
  readonly clearAttachments: () => void;
  readonly setIncludeLocalContext: (include: boolean) => void;
  readonly setPlusOpen: (open: boolean) => void;
  readonly openHandoff: (targetBotId: string) => void;
  readonly closeHandoff: () => void;
  readonly patchHandoff: (patch: { readonly targetBot?: string; readonly note?: string; readonly includeWorkspace?: boolean }) => void;
  readonly setFileError: (message: string) => void;
  readonly setDrawerOpen: (open: boolean, tab?: DrawerTab) => void;
  readonly setDrawerTab: (tab: DrawerTab) => void;
  readonly setAllAgentsOpen: (open: boolean) => void;
  readonly setConnectorsOpen: (open: boolean) => void;
  readonly setShareMenuOpen: (open: boolean) => void;
  readonly openRestore: (target: { readonly job: string; readonly seq: number } | null) => void;
  readonly setRestoreAsk: (ask: string) => void;
  readonly askRemove: (job: string | null) => void;
  readonly openCanvas: (target: { readonly job: string; readonly deliverableId: string } | null) => void;
  readonly openCreateBot: (replaceSourceBotId?: string) => void;
  readonly openEditBot: (bot: DemosBot, localizedName: string, localizedSummary?: string) => void;
  readonly patchBotEditor: (patch: Partial<BotEditorDraft>) => void;
  readonly closeBotEditor: () => void;
  readonly setMemoryAddOpen: (open: boolean) => void;
  readonly patchMemoryDraft: (patch: { readonly topic?: string; readonly text?: string }) => void;
  readonly resetMemoryDraft: () => void;
  readonly setRoutineFormOpen: (open: boolean) => void;
  readonly patchRoutineDraft: (patch: Partial<RoutineEditorDraft>) => void;
  readonly resetRoutineDraft: () => void;
  readonly setSuggestionsHidden: (hidden: boolean) => void;
  readonly setLibraryQuery: (query: string) => void;
  readonly setLibraryFilter: (filter: LibraryFilter) => void;
}

export function createFallbackDemosUiActions(setState: Dispatch<SetStateAction<DemosUiState>>): DemosUiActions {
  const mutate = (fn: (draft: DemosUiState) => void): void => {
    setState((prev) => {
      const next: DemosUiState = { ...prev, routineDraft: { ...prev.routineDraft } };
      fn(next);
      return next;
    });
  };
  return {
    setDraft: (draft) =>
      mutate((s) => {
        s.draft = draft;
        if (s.draftBotId !== "") {
          s.draftsByBot = { ...s.draftsByBot, [s.draftBotId]: draft };
        }
      }),
    syncDraftBot: (botId) =>
      mutate((s) => {
        if (!botId || s.draftBotId === botId) return;
        const nextMap: Record<string, string> = { ...s.draftsByBot };
        if (s.draftBotId !== "") {
          nextMap[s.draftBotId] = s.draft;
        }
        s.draftsByBot = nextMap;
        s.draftBotId = botId;
        s.draft = nextMap[botId] ?? "";
      }),
    setCustomAnswer: (text) =>
      mutate((s) => {
        s.customAnswer = text;
      }),
    addAttachments: (items) =>
      mutate((s) => {
        const byName = new Map(s.attachments.map((a) => [a.name, a]));
        for (const item of items) byName.set(item.name, item);
        s.attachments = [...byName.values()].slice(0, 20);
        s.fileError = "";
        s.plusOpen = false;
      }),
    removeAttachment: (name) =>
      mutate((s) => {
        s.attachments = s.attachments.filter((a) => a.name !== name);
      }),
    clearAttachments: () =>
      mutate((s) => {
        s.attachments = [];
        s.fileError = "";
      }),
    setIncludeLocalContext: (include) =>
      mutate((s) => {
        s.includeLocalContext = include;
      }),
    setPlusOpen: (open) =>
      mutate((s) => {
        s.plusOpen = open;
        if (open) s.shareMenuOpen = false;
      }),
    openHandoff: (targetBotId) =>
      mutate((s) => {
        s.handoffOpen = true;
        s.handoffTargetBot = targetBotId;
        s.plusOpen = false;
      }),
    closeHandoff: () =>
      mutate((s) => {
        s.handoffOpen = false;
        s.handoffNote = "";
      }),
    patchHandoff: (patch) =>
      mutate((s) => {
        if (patch.targetBot !== undefined) s.handoffTargetBot = patch.targetBot;
        if (patch.note !== undefined) s.handoffNote = patch.note;
        if (patch.includeWorkspace !== undefined) s.handoffIncludeWorkspace = patch.includeWorkspace;
      }),
    setFileError: (message) =>
      mutate((s) => {
        s.fileError = message;
      }),
    setDrawerOpen: (open, tab) =>
      mutate((s) => {
        s.drawerOpen = open;
        if (tab !== undefined) s.drawerTab = tab;
        if (open) {
          s.allAgentsOpen = false;
          s.shareMenuOpen = false;
        }
      }),
    setDrawerTab: (tab) =>
      mutate((s) => {
        s.drawerTab = tab;
        s.drawerOpen = true;
      }),
    setAllAgentsOpen: (open) =>
      mutate((s) => {
        s.allAgentsOpen = open;
        if (open) s.connectorsOpen = false;
      }),
    setConnectorsOpen: (open) =>
      mutate((s) => {
        s.connectorsOpen = open;
        if (open) {
          s.allAgentsOpen = false;
          s.botEditor = null;
          s.shareMenuOpen = false;
        }
      }),
    setShareMenuOpen: (open) =>
      mutate((s) => {
        s.shareMenuOpen = open;
      }),
    openRestore: (target) =>
      mutate((s) => {
        s.restoreJob = target ? target.job : null;
        s.restoreSeq = target ? target.seq : null;
        s.restoreAsk = "";
      }),
    setRestoreAsk: (ask) =>
      mutate((s) => {
        s.restoreAsk = ask;
      }),
    askRemove: (job) =>
      mutate((s) => {
        s.confirmRemoveJob = job;
      }),
    openCanvas: (target) =>
      mutate((s) => {
        s.canvasJobId = target ? target.job : null;
        s.canvasDeliverableId = target ? target.deliverableId : null;
        if (target) {
          s.drawerOpen = true;
          s.drawerTab = "canvas";
          s.shareMenuOpen = false;
        } else if (s.drawerTab === "canvas") {
          s.drawerTab = "activity";
        }
      }),
    openCreateBot: (replaceSourceBotId) =>
      mutate((s) => {
        s.botEditor = makeBotEditorCreate(replaceSourceBotId);
        s.allAgentsOpen = false;
        s.connectorsOpen = false;
      }),
    openEditBot: (bot, localizedName, localizedSummary) =>
      mutate((s) => {
        s.botEditor = makeBotEditorEdit(bot, localizedName, localizedSummary);
        s.connectorsOpen = false;
      }),
    patchBotEditor: (patch) =>
      mutate((s) => {
        if (s.botEditor) s.botEditor = { ...s.botEditor, ...patch };
      }),
    closeBotEditor: () =>
      mutate((s) => {
        s.botEditor = null;
      }),
    setMemoryAddOpen: (open) =>
      mutate((s) => {
        s.memoryAddOpen = open;
      }),
    patchMemoryDraft: (patch) =>
      mutate((s) => {
        if (patch.topic !== undefined) s.memoryTopic = patch.topic;
        if (patch.text !== undefined) s.memoryText = patch.text;
      }),
    resetMemoryDraft: () =>
      mutate((s) => {
        s.memoryText = "";
        s.memoryAddOpen = false;
      }),
    setRoutineFormOpen: (open) =>
      mutate((s) => {
        s.routineFormOpen = open;
      }),
    patchRoutineDraft: (patch) =>
      mutate((s) => {
        s.routineDraft = { ...s.routineDraft, ...patch };
      }),
    resetRoutineDraft: () =>
      mutate((s) => {
        s.routineDraft = DEFAULT_ROUTINE_DRAFT;
        s.routineFormOpen = false;
      }),
    setSuggestionsHidden: (hidden) =>
      mutate((s) => {
        s.suggestionsHidden = hidden;
      }),
    setLibraryQuery: (query) =>
      mutate((s) => {
        s.libraryQuery = query;
      }),
    setLibraryFilter: (filter) =>
      mutate((s) => {
        s.libraryFilter = filter;
      }),
  };
}

export interface DemosStoreProps {
  readonly useStore?: SourceHook<DemosUiState>;
  readonly actions?: DemosUiActions;
}
