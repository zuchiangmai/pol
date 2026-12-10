import type { SourceHook } from "@pol/ui";
import { defineStore } from "@pol/ui/helpers";
import type { AgentRoleId, DemosAttachment, DemosBot, DemosScope } from "../model.ts";

export type LibraryFilter = "all" | "pages" | "actions" | "checkpoints";

export interface BotEditorDraft {
  readonly mode: "create" | "edit";
  readonly id?: string;
  readonly name: string;
  readonly icon: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly custom?: boolean;
}

export interface DemosUiState {
  draft: string;
  customAnswer: string;
  attachments: readonly DemosAttachment[];
  includeLocalContext: boolean;
  plusOpen: boolean;
  fileError: string;
  libraryOpen: boolean;
  libraryFilter: LibraryFilter;
  mobileRailOpen: boolean;
  restoreSeq: number | null;
  restoreJob: string | null;
  restoreAsk: string;
  confirmRemoveJob: string | null;
  readingDeliverableId: string | null;
  readingJobId: string | null;
  botEditor: BotEditorDraft | null;
}

export const demosUiStore = () =>
  defineStore({
    init: (): DemosUiState => ({
      draft: "",
      customAnswer: "",
      attachments: [],
      includeLocalContext: false,
      plusOpen: false,
      fileError: "",
      libraryOpen: false,
      libraryFilter: "all",
      mobileRailOpen: false,
      restoreSeq: null,
      restoreJob: null,
      restoreAsk: "",
      confirmRemoveJob: null,
      readingDeliverableId: null,
      readingJobId: null,
      botEditor: null,
    }),
    actions: {
      setDraft(state, draft: string) {
        state.draft = draft;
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
      },
      setFileError(state, message: string) {
        state.fileError = message;
      },
      setLibraryOpen(state, open: boolean) {
        state.libraryOpen = open;
        if (open) state.mobileRailOpen = false;
      },
      setLibraryFilter(state, filter: LibraryFilter) {
        state.libraryFilter = filter;
      },
      setMobileRailOpen(state, open: boolean) {
        state.mobileRailOpen = open;
        if (open) state.libraryOpen = false;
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
      openReader(state, target: { readonly job: string; readonly deliverableId: string } | null) {
        state.readingJobId = target ? target.job : null;
        state.readingDeliverableId = target ? target.deliverableId : null;
      },
      openCreateBot(state, defaultScope: DemosScope) {
        state.botEditor = {
          mode: "create",
          name: "",
          icon: defaultScope === "city" ? "🏛️" : "📝",
          scope: defaultScope,
          role: defaultScope === "city" ? "clerk" : "editor",
          prompt: "",
          plugins: defaultScope === "city" ? ["events", "spaces", "bulletin"] : ["post", "archive", "notes"],
        };
      },
      openEditBot(state, bot: DemosBot, localizedName: string) {
        state.botEditor = {
          mode: "edit",
          id: bot.id,
          name: bot.custom ? bot.name : localizedName,
          icon: bot.icon,
          scope: bot.scope,
          role: bot.role,
          prompt: bot.prompt,
          plugins: [...bot.plugins],
          ...(bot.custom ? { custom: true } : {}),
        };
      },
      patchBotEditor(state, patch: Partial<BotEditorDraft>) {
        if (!state.botEditor) return;
        state.botEditor = { ...state.botEditor, ...patch };
      },
      closeBotEditor(state) {
        state.botEditor = null;
      },
    },
  });

export interface DemosStoreProps {
  readonly useStore?: SourceHook<DemosUiState>;
  readonly actions?: {
    readonly setDraft: (draft: string) => void;
    readonly setCustomAnswer: (text: string) => void;
    readonly addAttachments: (items: readonly DemosAttachment[]) => void;
    readonly removeAttachment: (name: string) => void;
    readonly clearAttachments: () => void;
    readonly setIncludeLocalContext: (include: boolean) => void;
    readonly setPlusOpen: (open: boolean) => void;
    readonly setFileError: (message: string) => void;
    readonly setLibraryOpen: (open: boolean) => void;
    readonly setLibraryFilter: (filter: LibraryFilter) => void;
    readonly setMobileRailOpen: (open: boolean) => void;
    readonly openRestore: (target: { readonly job: string; readonly seq: number } | null) => void;
    readonly setRestoreAsk: (ask: string) => void;
    readonly askRemove: (job: string | null) => void;
    readonly openReader: (target: { readonly job: string; readonly deliverableId: string } | null) => void;
    readonly openCreateBot: (defaultScope: DemosScope) => void;
    readonly openEditBot: (bot: DemosBot, localizedName: string) => void;
    readonly patchBotEditor: (patch: Partial<BotEditorDraft>) => void;
    readonly closeBotEditor: () => void;
  };
}
