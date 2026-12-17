import { defineStore } from "@pol/ui/helpers";
import type { DemosAttachment, DemosBot, DemosDraftRef, DemosScope, DemosSnapshot } from "../model.ts";

import { type EventInbox, respondToEvent } from "./event-rules.ts";

type DrawerTab = "activity" | "library" | "canvas";
export type LibraryFilter = "all" | "pages" | "files";
type RoutineTriggerPreset = "daily_08" | "weekly_fri_09" | "event_archive" | "event_events";

export interface BotEditorDraft {
  readonly restored?: boolean;
  readonly mode: "create" | "edit";
  readonly id?: string;
  readonly scope?: DemosScope;
  readonly name: string;
  readonly icon: string;
  readonly prompt: string;
  readonly replaceSourceBotId?: string;
  readonly choosingAvatar?: boolean;
  readonly plugins: readonly string[];
}

interface RoutineEditorDraft {
  readonly name: string;
  readonly prompt: string;
  readonly preset: RoutineTriggerPreset;
}

interface BotDraft {
  readonly eventRef: string;
  readonly eventQuestion: string;
  readonly draft: string;
  readonly replyQuote: string;
  readonly attachments: readonly DemosAttachment[];
  readonly includeLocalContext: boolean;
  readonly fileError: string;
  readonly readingFiles: boolean;
  readonly revision: number;
}

const EMPTY_DRAFT: BotDraft = {
  eventRef: "",
  eventQuestion: "",
  draft: "",
  replyQuote: "",
  attachments: [],
  includeLocalContext: false,
  fileError: "",
  readingFiles: false,
  revision: 0,
};

export interface DemosUiState {
  account: string;
  eventInbox: EventInbox | null;
  draftBotId: string;
  draftProject: string | undefined;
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
  draftRef: DemosDraftRef | null;
  botEditor: BotEditorDraft | null;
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
    account: "",
    eventInbox: null,
    draftBotId: "",
    draftProject: undefined,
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
    draftRef: null,
    botEditor: null,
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
    prompt: "",
    plugins: [],
    ...(replaceSourceBotId ? { replaceSourceBotId } : {}),
  };
}

function makeBotEditorEdit(bot: DemosBot, localizedName: string): BotEditorDraft {
  return {
    mode: "edit",
    id: bot.id,
    scope: bot.scope,
    name: localizedName,
    icon: bot.icon,
    prompt: bot.prompt,
    plugins: bot.plugins,
    ...(bot.restored ? { restored: true } : {}),
  };
}

export type ChatUiState = DemosUiState & BotDraft;

export function personalLearning(snap: DemosSnapshot) {
  return snap.me && snap.scope === "self" && snap.activeBot.scope === "self" && snap.learning?.bot === snap.activeBot.id
    ? snap.learning
    : undefined;
}

function draftKey(bot: string, project?: string): string {
  return project ? JSON.stringify([bot, project]) : bot;
}

export function draftOwner(snap: DemosSnapshot): string {
  return draftKey(snap.activeBot.id, personalLearning(snap)?.current);
}

export function draftFor(state: DemosUiState, bot: string): BotDraft {
  return Object.hasOwn(state.draftsByBot, bot) ? (state.draftsByBot[bot] ?? EMPTY_DRAFT) : EMPTY_DRAFT;
}

function uniqueFileName(name: string, taken: ReadonlySet<string>): string {
  const original = name.trim() || "attachment";
  if (!taken.has(original)) return original;
  const dot = original.lastIndexOf(".");
  const ext = dot > 0 && original.length - dot <= 32 ? original.slice(dot) : "";
  const stem = original.slice(0, original.length - ext.length);
  for (let i = 2; ; i++) {
    const suffix = ` (${i})${ext}`;
    const candidate = stem.slice(0, 200 - suffix.length) + suffix;
    if (!taken.has(candidate)) return candidate;
  }
}

function patchDraft(state: DemosUiState, bot: string, patch: Partial<BotDraft>): void {
  const draft = draftFor(state, bot);
  state.draftsByBot = { ...state.draftsByBot, [bot]: { ...draft, ...patch, revision: draft.revision + 1 } };
}

export const demosUiStore = () =>
  defineStore({
    init: createInitialDemosUiState,
    actions: {
      openAccount(state, account: string) {
        if (state.account !== account) Object.assign(state, createInitialDemosUiState(), { account });
      },
      setEventInbox(state, inbox: EventInbox) {
        state.eventInbox = inbox;
      },
      respondToEvent(state, owner: string, key: string, action: Parameters<typeof respondToEvent>[2]) {
        if (state.eventInbox?.owner === owner) state.eventInbox = respondToEvent(state.eventInbox, key, action);
      },
      selectEvent(state, bot: string, eventRef: string, eventQuestion = "") {
        patchDraft(state, bot, { eventRef, eventQuestion, ...(eventQuestion ? { replyQuote: "" } : {}) });
      },
      setDraft(state, bot: string, draft: string) {
        patchDraft(state, bot, { draft });
      },
      setReadingFiles(state, bot: string, readingFiles: boolean) {
        patchDraft(state, bot, { readingFiles, fileError: "" });
      },
      setReplyQuote(state, bot: string, replyQuote: string) {
        patchDraft(state, bot, { replyQuote, eventQuestion: "" });
      },
      removeDraftReference(state) {
        state.draftRef = null;
      },
      markSent(state, bot: string, sent: BotDraft & { readonly draftRef?: DemosDraftRef | null }) {
        if (
          draftKey(state.draftBotId, state.draftProject) === bot &&
          state.draftRef &&
          state.draftRef.job === sent.draftRef?.job &&
          state.draftRef.deliverableId === sent.draftRef.deliverableId
        )
          state.draftRef = null;
        const current = draftFor(state, bot);
        const sameEvent = current.eventRef === sent.eventRef && current.eventQuestion === sent.eventQuestion;
        const patch =
          current.revision === sent.revision
            ? EMPTY_DRAFT
            : {
                eventRef: sameEvent ? "" : current.eventRef,
                eventQuestion: sameEvent ? "" : current.eventQuestion,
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
        if (draftKey(state.draftBotId, state.draftProject) === bot) state.plusOpen = false;
      },
      restoreDraft(state, bot: string, saved: BotDraft & { readonly draftRef?: DemosDraftRef | null }) {
        const current = draftFor(state, bot);
        const isEmpty =
          !current.draft && !current.replyQuote && !current.eventRef && current.attachments.length === 0 && !current.includeLocalContext;
        if (!isEmpty) return;
        patchDraft(state, bot, {
          eventRef: saved.eventRef,
          eventQuestion: saved.eventQuestion,
          draft: saved.draft,
          replyQuote: saved.replyQuote,
          attachments: saved.attachments,
          includeLocalContext: saved.includeLocalContext,
        });
        if (draftKey(state.draftBotId, state.draftProject) === bot && !state.draftRef && saved.draftRef) {
          state.draftRef = saved.draftRef;
        }
      },
      syncDraftBot(state, botId: string, project?: string) {
        if (!botId || (state.draftBotId === botId && state.draftProject === project)) return;
        state.draftProject = project;
        state.draftBotId = botId;
        state.plusOpen = false;
        state.shareMenuOpen = false;
        state.handoffJob = "";
        state.handoffNote = "";
        state.handoffTargetBot = "";
        state.handoffIncludeWorkspace = false;
        state.confirmRemoveJob = null;
        state.routineFormOpen = false;
        state.routineDraft = DEFAULT_ROUTINE_DRAFT;
        state.canvasJobId = null;
        state.draftRef = null;
        state.canvasDeliverableId = null;
        state.drawerOpen = false;
        state.drawerTab = "activity";
        state.libraryQuery = "";
        state.libraryFilter = "all";
      },
      addAttachments(state, bot: string, items: readonly DemosAttachment[], result?: { account: string; error: string }) {
        if (result && state.account !== result.account) return;
        const draft = draftFor(state, bot);
        const attachments = [...draft.attachments];
        const names = new Set(attachments.map((item) => item.name));
        for (const item of items) {
          const name = uniqueFileName(item.name, names);
          names.add(name);
          attachments.push({ ...item, name });
        }
        patchDraft(state, bot, { attachments, readingFiles: false, fileError: result?.error || draft.fileError });
        if (draftKey(state.draftBotId, state.draftProject) === bot) state.plusOpen = false;
      },
      removeAttachment(state, bot: string, name: string) {
        patchDraft(state, bot, { attachments: draftFor(state, bot).attachments.filter((a) => a.name !== name), fileError: "" });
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
        if (open && state.drawerTab !== "canvas") state.draftRef = null;
        if (open) {
          state.allAgentsOpen = false;
          state.shareMenuOpen = false;
        }
      },
      setDrawerTab(state, tab: DrawerTab) {
        if (tab !== "canvas") state.draftRef = null;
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
      openCanvas(state, target: DemosDraftRef | null, reference = true) {
        state.draftRef = reference ? target : null;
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
      openEditBot(state, bot: DemosBot, localizedName: string, target?: "avatar") {
        state.botEditor = { ...makeBotEditorEdit(bot, localizedName), choosingAvatar: target === "avatar" };
        state.connectorsOpen = false;
      },
      patchBotEditor(state, patch: Partial<BotEditorDraft>) {
        if (!state.botEditor) return;
        state.botEditor = { ...state.botEditor, ...patch };
      },
      closeBotEditor(state) {
        state.botEditor = null;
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
