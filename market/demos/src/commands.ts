import {
  type ActionOutcome,
  type AppCommandSummary,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  defineCommands,
  hashCommandInput,
  type IdempotencyEntry,
  type IdempotencyStore,
  type Infer,
  type Schema,
  s,
} from "@pol/app-kit";
import type { AdoptResult } from "./adopt.ts";
import { type ArchiveRecapInput, type ArchiveRecapResult, archivedRecap, archiveRecapArgs } from "./archive-recap.ts";
import { coordinatorForbiddenOutcome, signInRequiredOutcome } from "./bus.ts";
import type { CityDesk } from "./city-desk.ts";
import { type GardenActions, gardenPreview, gardenRef, studioFiles } from "./garden.ts";
import {
  type AdoptTarget,
  type AgentRoleId,
  ARTICLE_OPENINGS,
  botPreviewText,
  type DemosAttachment,
  type DemosBot,
  type DemosCheckpoint,
  type DemosDraftRef,
  type DemosMemoryItem,
  type DemosMemoryKind,
  type DemosRoutineItem,
  type DemosScope,
  type DemosSnapshot,
  type DemosTaskDetail,
  isAdoptTarget,
  MEMORY_KINDS,
} from "./model.ts";
import type { PersonalDesk } from "./personal-desk.ts";
import { recoveryFor } from "./recovery.ts";
import type { MessageHit } from "./search.ts";

const ok = <T>(data: T): ActionOutcome<T> => ({ ok: true, data });

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly nextStep?: string;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};

type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export type RequestedScope = DemosScope;

export interface DispatchOptions {
  readonly ask: string;
  readonly uiLang?: string;
  readonly bot?: string;
  readonly scope?: RequestedScope;
  readonly web?: boolean;
  readonly continueBot?: boolean;
  readonly keepSelection?: boolean;
  readonly includeLocalPluginContext?: boolean;
  readonly attachments?: readonly DemosAttachment[];
  readonly fromJob?: string;
  readonly fromCheckpoint?: number;
  readonly idempotencyKey?: string;
}

export interface DispatchResult {
  readonly job: string;
  readonly bot: string;
  readonly state: string;
  readonly mode: "agent";
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
}

export interface SaveBotInput {
  readonly id?: string;
  readonly name: string;
  readonly icon?: string;
  readonly scope?: RequestedScope;
  readonly prompt?: string;
  readonly plugins?: readonly string[];
  readonly remove?: boolean;
  readonly restore?: boolean;
  readonly deviceOnly?: boolean;
  readonly dryRun?: boolean;
}

const eventReminderFields = {
  focus: s.oneOf("personal", "host", "discover", "off"),
  topic: s.string(256),
};
export const eventReminderSettings = s.object(eventReminderFields);
export type EventReminderSettings = Infer<typeof eventReminderSettings>;

export interface ConfigureInput {
  readonly eventReminders?: EventReminderSettings & { readonly city: string; readonly me: string };
  readonly bot?: string;
  readonly scope?: RequestedScope;
  readonly webEnabled?: boolean;
  readonly disabledPlugins?: readonly string[];
  readonly pinnedBots?: readonly string[];
  readonly hiddenBots?: readonly string[];
  readonly unreadBots?: readonly string[];
  readonly botOrder?: readonly string[];
  readonly mainBot?: string;
  readonly botGroup?: { readonly bot: string; readonly name: string };
  readonly libraryStar?: { readonly bot: string; readonly id: string; readonly starred: boolean };
  readonly clearActive?: boolean;
  readonly refresh?: boolean;
}

export interface SaveMemoryInput {
  readonly kind?: DemosMemoryKind;
  readonly bot?: string;
  readonly id?: string;
  readonly topic?: string;
  readonly text: string;
}

export interface SaveRoutineInput {
  readonly id?: string;
  readonly bot?: string;
  readonly name: string;
  readonly prompt: string;
  readonly enabled?: boolean;
  readonly schedule?: string;
  readonly timezone?: string;
  readonly eventType?: string;
  readonly plugins?: readonly string[];
}

export interface HandoffBotOptions {
  readonly uiLang?: string;
  readonly toBot: string;
  readonly summary: string;
  readonly ask: string;
  readonly fromBot?: string;
  readonly fromJob?: string;
  readonly includeWorkspace?: boolean;
}

export interface RunPluginActionInput {
  readonly app: string;
  readonly command: string;
  readonly argsJson?: string;
  readonly deliverableId?: string;
  readonly actionId?: string;
  readonly job?: string;
  readonly dryRun?: boolean;
}

export interface RunPluginActionResult {
  readonly executed: boolean;
  readonly app: string;
  readonly command: string;
  readonly deliverableId?: string;
  readonly actionId?: string;
  readonly resultJson: string;
  readonly receiptKey?: string;
  readonly dryRun?: boolean;
}

export interface DemosCommandOps extends GardenActions {
  ensureReady(): Promise<void>;
  readonly cityDesk: CityDesk;
  readonly personal: PersonalDesk;
  snapshot(): DemosSnapshot;
  search(query: string, bot?: string): readonly MessageHit[];
  listPlugins(): Promise<readonly AppCommandSummary[]>;
  saveBot(input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean; readonly dryRun?: boolean }>>;
  configure(input: ConfigureInput): Promise<
    ActionOutcome<{
      readonly activeBot: string;
      readonly scope: DemosScope;
      readonly webEnabled: boolean;
    }>
  >;
  open(jobId: string, output?: string): Promise<DemosTaskDetail | undefined>;
  dispatch(options: DispatchOptions): Promise<ActionOutcome<DispatchResult>>;
  answer(input: {
    readonly choice: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
    readonly skip?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>>;
  resume(input: { readonly job: string; readonly seq: number }): Promise<ActionOutcome<{ job: string; state: string }>>;
  steer(input: {
    readonly text: string;
    readonly uiLang?: string;
    readonly job?: string;
    readonly draftRef?: DemosDraftRef;
    readonly attachments?: readonly DemosAttachment[];
    readonly includeLocalPluginContext?: boolean;
  }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string; readonly state: string }>>;
  checkpoints(jobId?: string): Promise<ActionOutcome<{ readonly job?: string; readonly checkpoints: readonly DemosCheckpoint[] }>>;
  restore(input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>>;
  branchCheckpoint(input: {
    readonly seq: number;
    readonly ask: string;
    readonly uiLang?: string;
    readonly job?: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<DispatchResult>>;
  syncMemories(bot: string): Promise<void>;
  saveMemory(input: SaveMemoryInput): Promise<ActionOutcome<{ readonly memory: DemosMemoryItem }>>;
  deleteMemory(input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>>;
  saveRoutine(input: SaveRoutineInput): Promise<ActionOutcome<{ readonly routine: DemosRoutineItem }>>;
  deleteRoutine(input: {
    readonly id: string;
    readonly bot?: string;
    readonly dryRun?: boolean;
  }): Promise<ActionOutcome<{ readonly deleted: boolean; readonly id: string; readonly dryRun?: boolean }>>;
  runRoutine(input: {
    readonly id: string;
    readonly bot?: string;
  }): Promise<ActionOutcome<{ readonly state: string; readonly job?: string; readonly skipped?: boolean; readonly reason?: string }>>;
  handoffBot(input: HandoffBotOptions): Promise<ActionOutcome<{ readonly job: string; readonly state: string; readonly toBot: string }>>;
  archiveRecap(input: ArchiveRecapInput): Promise<ActionOutcome<ArchiveRecapResult>>;
  runAction(input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>>;
  adopt(input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
  }): Promise<ActionOutcome<AdoptResult>>;
  stop(jobId?: string): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string; readonly state: string }>>;
  remove(
    jobId: string,
    dryRun?: boolean,
  ): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string; readonly dryRun?: boolean }>>;
}

const MAX_IDEMPOTENCY_ITEMS = 128;

function memoryIdempotencyStore(cacheOwner: () => string | undefined): IdempotencyStore {
  const map = new Map<string, IdempotencyEntry>();
  const pendingOwners = new Map<string, string>();
  return {
    get(app, command, key) {
      const identity = cacheOwner();
      const lookup = JSON.stringify([app, command, key]);
      if (!identity) {
        pendingOwners.delete(lookup);
        return;
      }
      const cached = map.get(JSON.stringify([identity, lookup]));
      if (!cached) {
        if (pendingOwners.size >= MAX_IDEMPOTENCY_ITEMS) pendingOwners.clear();
        pendingOwners.set(lookup, identity);
      }
      return cached;
    },
    set(record) {
      const lookup = JSON.stringify([record.app, record.command, record.key]);
      const previous = pendingOwners.get(lookup);
      pendingOwners.delete(lookup);
      if (!record.outcome.ok || !previous || previous !== cacheOwner()) return;
      const composite = JSON.stringify([previous, lookup]);
      if (map.size >= MAX_IDEMPOTENCY_ITEMS && !map.has(composite)) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
      map.set(composite, {
        requestHash: record.requestHash,
        outcome: record.outcome,
        createdAt: record.createdAt,
      });
    },
  };
}

const uiLang = s.optional(s.doc(s.string(32), "Fallback language for replies when the conversation has no clear language"));

const attachmentSchema = s.object({
  name: s.doc(s.string(200), "Attachment filename staged in the cloud workspace"),
  mime: s.doc(s.string(120), "Attachment MIME media type"),
  text: s.optional(s.doc(s.string(200_000), "UTF-8 text content for text attachments")),
  base64: s.optional(s.doc(s.string(34_000_000), "Base64 payload for binary attachments")),
  cid: s.optional(s.doc(s.string(200), "Existing city blob CID string")),
});

const planStepSchema = s.object({
  title: s.doc(s.string(300), "Plan step label"),
  status: s.doc(s.oneOf("pending", "in_progress", "done", "skipped"), "Plan step execution status"),
});

const checkpointSchema = s.object({
  seq: s.doc(s.int(), "Monotonic checkpoint sequence number"),
  label: s.doc(s.string(300), "Checkpoint summary label"),
  createdAt: s.doc(s.int(), "Creation timestamp in epoch milliseconds"),
  bytes: s.doc(s.int(), "Compressed .tar.zst checkpoint size in bytes"),
});

const blobItemSchema = s.object({
  path: s.doc(s.string(300), "Workspace output path"),
  cid: s.doc(s.string(200), "Promoted host blob CID"),
  mime: s.doc(s.string(120), "Verified media MIME type"),
  size: s.doc(s.int(), "Blob byte size"),
  alt: s.optional(s.doc(s.string(400), "Optional image accessibility caption")),
});

const deliverableSchema = s.object({
  id: s.doc(s.string(120), "Stable deliverable identifier"),
  kind: s.doc(s.oneOf("post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"), "Structured deliverable kind"),
  title: s.doc(s.string(300), "Human-readable deliverable title"),
  summary: s.doc(s.string(1000), "Brief deliverable summary"),
  body: s.doc(s.string(200_000), "JSON-encoded structured deliverable payload"),
  createdAt: s.doc(s.int(), "Creation timestamp in epoch milliseconds"),
  blobs: s.array(blobItemSchema, 120),
});

const questionSchema = s.object({
  callId: s.doc(s.string(120), "Pending callId awaiting an answer"),
  prompt: s.doc(s.string(2000), "Clarifying question for the task owner"),
  options: s.array(s.string(300), 12),
});

const pendingSchema = s.object({
  callId: s.doc(s.string(120), "Pending tool call identifier"),
  tool: s.doc(s.string(120), "Tool name awaiting approval"),
  input: s.doc(s.string(20_000), "JSON-encoded tool arguments"),
});

const botSchema = s.object({
  id: s.doc(s.string(64), "Persistent Agent identifier"),
  name: s.doc(s.string(120), "Display name of the Agent"),
  icon: s.doc(s.string(48), "Avatar glyph for the Agent"),
  scope: s.doc(s.oneOf("self", "city"), "Personal ownership scope"),
  role: s.oneOf("general"),
  prompt: s.doc(s.string(4000), "Custom standing instructions for this Agent"),
  plugins: s.array(s.string(64), 32),
  preferredApps: s.optional(s.doc(s.array(s.string(64), 32), "Saved app choices only. These confer no permission on this device.")),
  restored: s.optional(s.boolean()),
  updatedAt: s.doc(s.int(), "Last update timestamp in milliseconds"),
  custom: s.optional(s.boolean()),
  pending: s.optional(s.boolean()),
});

const memoryKind = s.oneOf(...MEMORY_KINDS);

const memorySchema = s.object({
  kind: s.optional(memoryKind),
  origin: s.optional(s.oneOf("agent", "owner", "unknown")),
  id: s.doc(s.string(80), "Stable memory entry identifier"),
  bot: s.doc(s.string(80), "Persistent Agent identifier"),
  topic: s.doc(s.string(80), "Memory topic label"),
  text: s.doc(s.string(4000), "Persistent memory fact or standing preference"),
  tainted: s.doc(s.boolean(), "Whether this memory entry carries restricted reader taint"),
  updatedAt: s.doc(s.int(), "Last update timestamp in milliseconds"),
});

const routineSchema = s.object({
  id: s.doc(s.string(80), "Stable routine identifier"),
  bot: s.doc(s.string(80), "Target persistent Agent identifier"),
  owner: s.doc(s.string(256), "Owner DID of the routine"),
  role: s.oneOf("editor", "curator", "clerk", "general"),
  name: s.doc(s.string(160), "Human-readable routine label"),
  prompt: s.doc(s.string(8000), "Instruction prompt executed when triggered"),
  enabled: s.doc(s.boolean(), "Whether automatic routine ticks are active"),
  triggerKind: s.doc(s.oneOf("schedule", "event"), "Trigger kind: schedule or event"),
  schedule: s.optional(s.doc(s.string(120), "Schedule specification (daily:HH:MM, weekly:<0-6>:HH:MM)")),
  timezone: s.optional(s.doc(s.string(80), "IANA timezone identifier")),
  eventType: s.optional(s.doc(s.string(80), "City record type watched by an event routine")),
  plugins: s.optional(s.array(s.string(64), 32)),
  lastRunAt: s.optional(s.int()),
  lastStatus: s.optional(s.string(240)),
  lastJob: s.optional(s.string(120)),
  createdAt: s.int(),
  updatedAt: s.int(),
});

const pluginSummarySchema = s.object({
  app: s.doc(s.string(64), "Plugin short name or identifier"),
  title: s.doc(s.string(120), "Human-readable plugin title"),
  summary: s.doc(s.string(400), "Plugin description"),
  commandCount: s.doc(s.int(), "Number of exposed commands"),
  commands: s.array(s.string(64), 64),
});

const searchCursor: Schema<string | null> = {
  is: (value: unknown): value is string | null => value === null || typeof value === "string",
  field: { type: "any" },
};

const taskSummarySchema = s.object({
  job: s.doc(s.string(120), "Job identifier"),
  bot: s.doc(s.string(80), "Agent identifier"),
  owner: s.doc(s.string(256), "Owner DID (coordinator)"),
  scope: s.doc(s.oneOf("self", "city"), "Personal task scope"),
  role: s.oneOf("editor", "curator", "clerk", "general"),
  state: s.doc(s.string(40), "Current lifecycle state"),
  ask: s.doc(s.string(10_000), "Initial task instruction"),
  steps: s.doc(s.int(), "Completed step count"),
  tokens: s.doc(s.int(), "Tokens consumed"),
  deliverableCount: s.doc(s.int(), "Number of ready deliverables"),
  checkpointCount: s.doc(s.int(), "Number of saved checkpoints"),
  createdAt: s.doc(s.int(), "Creation timestamp in milliseconds"),
  updatedAt: s.doc(s.int(), "Last update timestamp in milliseconds"),
});

function paginateByKey<T>(
  all: readonly T[],
  keyOf: (item: T) => string,
  limit: number | undefined,
  cursor: string | undefined,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = all.findIndex((item) => keyOf(item) === trimmed);
    if (matched >= 0) {
      start = matched + 1;
    } else {
      const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = match ? Math.min(all.length, Number.parseInt(match[1] ?? "0", 10)) : all.length;
    }
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

export const settingsCommands = ["status", "configure"] as const satisfies readonly (keyof ReturnType<typeof demosCommands>)[];

const cityItemSchema = s.object({
  id: s.string(),
  kind: s.oneOf("event_recap", "pending_review", "event_preflight", "scheduled_notice"),
  title: s.string(),
  state: s.oneOf("new", "doing", "review", "snoozed", "done", "dismissed"),
  assignee: s.optional(s.string()),
  job: s.optional(s.string()),
  remindAt: s.optional(s.int()),
  version: s.int(),
  updatedAt: s.int(),
});

const cityJobSchema = s.object({
  job: s.string(),
  state: s.string(),
  itemId: s.optional(s.string()),
  owner: s.optional(s.string()),
  text: s.optional(s.string()),
  error: s.optional(s.string()),
  pending: s.optional(s.object({ callId: s.string(), tool: s.string(), input: s.string() })),
});

const cityJobArg = s.doc(s.text(120), "City job identifier from cityItems or cityItem");

const memoryEntrySchema = s.object({
  id: s.string(),
  shelf: s.oneOf("profile", "note"),
  category: s.string(),
  text: s.string(),
  autoAttach: s.boolean(),
  version: s.int(),
  updatedAt: s.int(),
  edit: s.string(),
});

const memoryConflictSchema = s.object({
  id: s.string(),
  edit: s.string(),
  category: s.string(),
  text: s.string(),
  autoAttach: s.boolean(),
  updatedAt: s.int(),
});

const personalTurnSchema = s.object({
  category: s.string(),
  attached: s.array(memoryEntrySchema, 200),
  removed: s.array(s.string(), 200),
  notes: s.array(memoryEntrySchema, 20),
  profileChars: s.int(),
});

const personalJobSchema = s.object({
  job: s.string(),
  state: s.string(),
  text: s.optional(s.string()),
  error: s.optional(s.string()),
  pending: s.optional(s.object({ callId: s.string(), tool: s.string(), input: s.string() })),
});

const reminderSchema = s.object({ id: s.string(), title: s.string(), state: s.string(), remindAt: s.optional(s.int()) });

const memoryCategoryArg = s.doc(s.text(32), "Category such as general, writing, events or personal-sensitive");

const personalJobArg = s.doc(s.text(120), "Personal job identifier from personalAsk");

const pageLimitArg = s.optional(s.doc(s.int(), "Most entries to return"));

const pageCursorArg = s.optional(s.doc(s.string(120), "Pagination cursor from a previous call"));

export function demosCommands(ops: DemosCommandOps, now?: () => number) {
  const cacheOwner = () => {
    const { city, me, canManageCity } = ops.snapshot();
    return canManageCity && city && me ? JSON.stringify([city, me]) : undefined;
  };
  const dispatchCache = new Map<
    string,
    {
      readonly request: string;
      readonly files: string;
      readonly outcome: ActionOutcome<DispatchResult>;
    }
  >();
  const ensureCoordinator = (messageKey?: string): ActionOutcome<never> | undefined => {
    const snap = ops.snapshot();
    if (!snap.me || !snap.city) return signInRequiredOutcome();
    if (!snap.canManageCity) return coordinatorForbiddenOutcome(messageKey);
    return undefined;
  };
  const ensureSignedIn = (): ActionOutcome<never> | undefined => {
    const snap = ops.snapshot();
    return !snap.me || !snap.city ? signInRequiredOutcome() : undefined;
  };
  const turnView = () => {
    const view = ops.personal.state.getSnapshot();
    return {
      category: view.category,
      attached: [...view.attached],
      removed: [...view.removed],
      notes: [...view.attachedNotes],
      profileChars: ops.personal.context().ephemeralProfile?.length ?? 0,
    };
  };

  const defs = {
    personalMemory: cmd({
      doc: "Show your private profile entries, cold notes, unresolved copies from other devices, and what the next message will attach. Read from this device's encrypted copy; limit and cursor page the notes.",
      effect: "read",
      args: s.object({ limit: pageLimitArg, cursor: pageCursorArg }),
      ret: s.object({
        profile: s.array(memoryEntrySchema, 200),
        notes: s.array(memoryEntrySchema, 5000),
        conflicts: s.array(memoryConflictSchema, 200),
        hotChars: s.int(),
        hotLimit: s.int(),
        turn: personalTurnSchema,
        nextCursor: s.optional(s.string()),
      }),
      async run({ limit, cursor }) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        await ops.personal.ready();
        const view = ops.personal.state.getSnapshot();
        const page = paginateByKey(view.notes, (note) => note.id, limit, cursor);
        return ok({
          profile: [...view.profile],
          notes: [...page.items],
          conflicts: [...view.conflicts],
          hotChars: view.hotChars,
          hotLimit: view.hotLimit,
          turn: turnView(),
          ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
        });
      },
    }),
    personalRemember: cmd({
      doc: "Save or edit a private memory entry, encrypted on your devices. Profile entries (2,000 characters in all) attach to messages by category; notes stay on the device until you attach one.",
      effect: "write",
      args: s.object({
        id: s.optional(s.doc(s.text(80), "Entry to edit")),
        shelf: s.doc(s.oneOf("profile", "note"), "profile attaches by category; note is searched and attached by hand"),
        category: memoryCategoryArg,
        text: s.doc(s.text(2000), "What to remember"),
        autoAttach: s.optional(s.doc(s.boolean(), "Attach to messages in its category; off for sensitive entries")),
      }),
      ret: s.object({ entry: memoryEntrySchema, hotChars: s.int() }),
      errs: {
        invalid: "Your profile can hold {limit} characters and has {left} left. Shorten an entry or move it to notes.",
        unavailable: "Personal memory needs this device's encrypted storage.",
      },
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.save(input);
      },
    }),
    personalForget: cmd({
      doc: "Delete a private memory entry from all your devices.",
      effect: "write",
      confirm: true,
      args: s.object({ id: s.doc(s.text(80), "Entry to delete") }),
      ret: s.object({ removed: s.boolean() }),
      async run({ id }) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.forget(id);
      },
    }),
    personalResolve: cmd({
      doc: "Keep one copy of an entry that two devices changed at the same time; the other copy is dropped.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(80), "Entry with copies"),
        keep: s.doc(s.text(40), "Edit identifier of the copy to keep"),
      }),
      ret: s.object({ entry: memoryEntrySchema }),
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.resolve(input);
      },
    }),
    personalRecall: cmd({
      doc: "Search your private notes on this device. Nothing is sent anywhere.",
      effect: "read",
      args: s.object({
        query: s.doc(s.text(200), "Words to look for, in any language"),
        limit: s.optional(s.doc(s.int(), "Most hits to return, 1-20")),
        cursor: pageCursorArg,
      }),
      ret: s.object({
        hits: s.array(s.object({ note: memoryEntrySchema, score: s.number() }), 20),
        nextCursor: s.optional(s.string()),
      }),
      async run({ query, limit, cursor }) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        await ops.personal.ready();
        const all = ops.personal.search(query, 20);
        const page = paginateByKey(all, (hit) => hit.note.id, Math.min(20, Math.max(1, limit ?? 8)), cursor);
        return ok({ hits: [...page.items], ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}) });
      },
    }),
    personalTurn: cmd({
      doc: "Choose what your next message carries: its category, profile entries to leave out, and notes to attach.",
      effect: "write",
      args: s.object({
        category: s.optional(memoryCategoryArg),
        detach: s.optional(s.doc(s.text(80), "Profile entry to leave out of the next message")),
        restore: s.optional(s.doc(s.text(80), "Profile entry to put back")),
        attachNote: s.optional(s.doc(s.text(80), "Note to attach to the next message")),
        dropNote: s.optional(s.doc(s.text(80), "Note to take off the next message")),
      }),
      ret: personalTurnSchema,
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        await ops.personal.ready();
        const changed = ops.personal.turn(input);
        return changed.ok ? ok(turnView()) : changed;
      },
    }),
    personalAsk: cmd({
      doc: "Ask your own assistant. The attached profile entries and notes are used for this message only and never stored by the city.",
      effect: "write",
      args: s.object({
        text: s.doc(s.text(4000), "What to ask"),
        category: s.optional(memoryCategoryArg),
      }),
      ret: personalJobSchema,
      errs: { unavailable: "Connect to the city assistant and try again." },
      nextStep: "Run demos personalJob --job <job> to follow it.",
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.ask(input);
      },
    }),
    personalJob: cmd({
      doc: "Open one of your own assistant's tasks.",
      effect: "read",
      args: s.object({ job: personalJobArg }),
      ret: personalJobSchema,
      async run({ job }) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.open(job);
      },
    }),
    personalReply: cmd({
      doc: "Reply to your own assistant's task, with the profile entries and notes chosen for this message.",
      effect: "write",
      args: s.object({ job: personalJobArg, text: s.doc(s.text(4000), "Your reply") }),
      ret: personalJobSchema,
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.reply(input);
      },
    }),
    personalConfirm: cmd({
      doc: "Confirm or decline the change your own assistant is waiting on.",
      effect: "write",
      confirm: true,
      args: s.object({
        job: personalJobArg,
        callId: s.doc(s.text(120), "Pending call identifier from personalJob"),
        allow: s.doc(s.boolean(), "Confirm (true) or decline (false)"),
      }),
      ret: personalJobSchema,
      async run(input) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        return ops.personal.confirm(input);
      },
    }),
    personalReminders: cmd({
      doc: "Show your own reminders that are due. Without sync, answers from this device's last copy.",
      effect: "read",
      args: s.object({
        sync: s.optional(s.doc(s.boolean(), "Fetch your current reminders from the city first")),
        limit: pageLimitArg,
        cursor: pageCursorArg,
      }),
      ret: s.object({ reminders: s.array(reminderSchema, 100), nextCursor: s.optional(s.string()) }),
      errs: { unavailable: "Connect to the city assistant and try again." },
      async run({ sync, limit, cursor }) {
        await ops.ensureReady();
        const denied = ensureSignedIn();
        if (denied) return denied;
        let reminders = ops.personal.state.getSnapshot().reminders;
        if (sync) {
          const fresh = await ops.personal.refreshReminders();
          if (!fresh.ok) return fresh;
          reminders = fresh.data.reminders;
        }
        const page = paginateByKey(reminders, (reminder) => reminder.id, limit, cursor);
        return ok({
          reminders: [...page.items],
          ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
        });
      },
    }),
    cityItems: cmd({
      doc: "List the city's shared work items that every coordinator sees, with the one to remind about first. Without sync, answers from this device's last copy.",
      effect: "read",
      args: s.object({
        sync: s.optional(s.doc(s.boolean(), "Fetch the current list from the city first")),
        limit: pageLimitArg,
        cursor: pageCursorArg,
      }),
      ret: s.object({
        items: s.array(cityItemSchema, 100),
        top: s.optional(cityItemSchema),
        syncedAt: s.optional(s.int()),
        nextCursor: s.optional(s.string()),
      }),
      errs: { unavailable: "Connect to the city assistant and try again." },
      async run({ sync, limit, cursor }) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (sync) {
          const fresh = await ops.cityDesk.refresh();
          if (!fresh.ok) return fresh;
        }
        const { items, top, syncedAt } = ops.cityDesk.state.getSnapshot();
        const page = paginateByKey(items, (item) => item.id, limit, cursor);
        return ok({
          items: [...page.items],
          ...(top ? { top } : {}),
          ...(syncedAt !== undefined ? { syncedAt } : {}),
          ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
        });
      },
    }),
    cityItem: cmd({
      doc: "Act on a shared city work item: do it now, remind later (4 hours), or dismiss it.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(120), "Work item identifier from cityItems"),
        action: s.doc(s.oneOf("do", "later", "dismiss"), "do claims and starts it; later snoozes; dismiss hides it"),
        version: s.doc(s.int(), "Item version last read"),
      }),
      ret: s.object({ item: s.optional(cityItemSchema), job: s.optional(s.string()), state: s.string() }),
      errs: {
        conflict: "Another coordinator changed this item first.",
        forbidden: "Only coordinators can work on city items.",
        unavailable: "Connect to the city assistant and try again.",
      },
      nextStep: "Run demos cityJob --job <job> to review the draft.",
      async run(input) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.cityDesk.act(input);
      },
    }),
    cityJob: cmd({
      doc: "Open a shared city job to review its draft and any change waiting for confirmation.",
      effect: "read",
      args: s.object({ job: cityJobArg }),
      ret: cityJobSchema,
      async run({ job }) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.cityDesk.open(job);
      },
    }),
    cityRevise: cmd({
      doc: "Ask the city assistant to revise a shared draft; a change waiting for confirmation is declined first.",
      effect: "write",
      args: s.object({ job: cityJobArg, text: s.doc(s.text(4000), "What to change") }),
      ret: cityJobSchema,
      async run(input) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.cityDesk.revise(input);
      },
    }),
    cityConfirm: cmd({
      doc: "Confirm or decline the change a shared city job is waiting on, optionally with edited input. You are recorded as the approver.",
      effect: "write",
      confirm: true,
      args: s.object({
        job: cityJobArg,
        callId: s.doc(s.text(120), "Pending call identifier from cityJob"),
        allow: s.doc(s.boolean(), "Confirm (true) or decline (false)"),
        input: s.optional(s.doc(s.string(100_000), "Edited JSON input to use instead of the proposed one")),
      }),
      ret: cityJobSchema,
      errs: { conflict: "Another coordinator changed this item first." },
      async run(input) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.cityDesk.confirm(input);
      },
    }),
    status: cmd({
      doc: "Return local assistant mode, active personal Bot, and task count offline.",
      effect: "read",
      ret: s.object({
        mode: s.oneOf("agent", "none"),
        busy: s.boolean(),
        webEnabled: s.boolean(),
        scope: s.oneOf("self", "city"),
        canManageCity: s.boolean(),
        activeBot: s.string(),
        totalBots: s.int(),
        totalTasks: s.int(),
        activeJob: s.optional(s.string()),
        activeState: s.optional(s.string()),
        error: s.optional(s.string()),
      }),
      async run() {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const snap = ops.snapshot();
        return {
          ok: true,
          data: {
            mode: snap.mode,
            busy: snap.busy,
            webEnabled: snap.webEnabled,
            scope: snap.scope,
            canManageCity: snap.canManageCity,
            activeBot: snap.activeBot.id,
            totalBots: snap.bots.length,
            totalTasks: snap.tasks.length,
            ...(snap.active ? { activeJob: snap.active.job, activeState: snap.active.state } : {}),
            ...(snap.error !== undefined ? { error: snap.error } : {}),
          },
        };
      },
    }),

    search: cmd({
      doc: "Find messages in your visible Bot chats loaded on this device.",
      effect: "read",
      args: s.object({
        query: s.doc(s.string(256), "Literal text to find"),
        bot: s.optional(s.doc(s.string(80), "Search only this Bot")),
        limit: s.optional(s.doc(s.int(), "Maximum matches to return, up to 50")),
        cursor: s.optional(s.doc(s.string(), "Message key from the previous page")),
      }),
      ret: s.object({
        items: s.array(
          s.object({
            key: s.string(),
            bot: s.string(80),
            botName: s.string(120),
            sender: s.oneOf("user", "assistant"),
            at: s.int(),
            text: s.string(400),
          }),
          50,
        ),
        nextCursor: searchCursor,
      }),
      async run({ query, bot, limit = 20, cursor }) {
        const owner = cacheOwner();
        await ops.ensureReady();
        const denied = ensureCoordinator() ?? (owner !== cacheOwner() ? signInRequiredOutcome() : undefined);
        if (denied && !denied.ok) return denied;
        const page = paginateByKey(ops.search(query, bot), (item) => item.key, Math.min(limit, 50), cursor);
        return { ok: true, data: { items: page.items, nextCursor: page.nextCursor ?? null } };
      },
    }),

    bots: cmd({
      doc: "List your active or deleted Bots on this device.",
      effect: "read",
      args: s.object({
        scope: s.optional(s.doc(s.oneOf("self", "city"), "Filter Agents by personal scope")),
        deleted: s.optional(s.doc(s.boolean(), "Only show deleted Bots that can be restored")),
        limit: s.optional(s.doc(s.int(), "Maximum number of Agents to return")),
        cursor: s.optional(s.doc(s.string(120), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        bots: s.array(botSchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const snap = ops.snapshot();
        if (args.scope === "city") {
          const forbidden = coordinatorForbiddenOutcome();
          if (!forbidden.ok) return forbidden;
        }
        const filtered = (args.deleted ? snap.deletedBots : snap.bots).filter(
          (bot) => args.scope === undefined || bot.scope === args.scope,
        );
        const page = paginateByKey(filtered, (b) => b.id, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: filtered.length,
            bots: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    saveBot: cmd({
      doc: "Create, edit, delete, or restore a personal Bot. App permissions stay on this device. Use deviceOnly for an unmodified built-in Bot.",
      effect: "write",
      confirm: true,
      args: s.object({
        id: s.optional(s.doc(s.string(64), "Existing Agent identifier to update (generated automatically when omitted)")),
        name: s.doc(s.string(120), "Display name of the Agent"),
        icon: s.optional(s.doc(s.string(48), "Avatar icon glyph")),
        scope: s.optional(s.doc(s.oneOf("self", "city"), "Personal (self) scope")),
        prompt: s.optional(s.doc(s.string(4000), "Standing soul instructions for this Agent")),
        plugins: s.optional(s.doc(s.array(s.string(64), 32), "Up to 32 plugin IDs for this bot")),
        remove: s.optional(s.doc(s.boolean(), "Delete a Bot but keep its conversation and files")),
        restore: s.optional(s.doc(s.boolean(), "Restore a deleted Bot by ID")),
        deviceOnly: s.optional(s.doc(s.boolean(), "Only remove or restore the Bot on this device for this account")),
        dryRun: s.optional(s.doc(s.boolean(), "Preview changes without saving")),
      }),
      ret: s.object({
        bot: botSchema,
        removed: s.optional(s.boolean()),
        dryRun: s.optional(s.boolean()),
      }),
      errs: {
        invalid: "Enter a name for the Agent.",
        forbidden: "Only coordinators can use Assistant.",
      },
      nextStep: "Run demos dispatch --bot <id> --ask <prompt> to message this Agent.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (!args.remove && !args.name.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "name",
              retryable: false,
              messageKey: "Enter a name for the Agent.",
            },
          };
        }
        return ops.saveBot({
          ...(args.id !== undefined ? { id: args.id } : {}),
          name: args.name.trim(),
          ...(args.icon !== undefined ? { icon: args.icon } : {}),
          ...(args.scope !== undefined ? { scope: args.scope } : {}),
          ...(args.prompt !== undefined ? { prompt: args.prompt } : {}),
          ...(args.plugins !== undefined ? { plugins: args.plugins } : {}),
          ...(args.remove !== undefined ? { remove: args.remove } : {}),
          ...(args.restore !== undefined ? { restore: args.restore } : {}),
          ...(args.deviceOnly !== undefined ? { deviceOnly: args.deviceOnly } : {}),
          ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
        });
      },
    }),

    memories: cmd({
      doc: "List persistent transparent memories for the active or specified Agent.",
      effect: "read",
      args: s.object({
        bot: s.optional(s.doc(s.string(80), "Agent identifier (defaults to active Agent)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of memories to return")),
        cursor: s.optional(s.doc(s.string(120), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        memories: s.array(memorySchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const targetBot = args.bot?.trim() || ops.snapshot().activeBot.id;
        await ops.syncMemories(targetBot);
        const list = ops.snapshot().memories.filter((m) => m.bot === targetBot);
        const page = paginateByKey(list, (m) => m.id, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: list.length,
            memories: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    saveMemory: cmd({
      doc: "Save or update a persistent memory fact or standing preference for an Agent.",
      effect: "write",
      args: s.object({
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier (defaults to active Agent)")),
        id: s.optional(s.doc(s.string(80), "Optional existing memory identifier to update")),
        kind: s.optional(s.doc(memoryKind, "Memory category. For article, choose one opening and omit the ID.")),
        topic: s.optional(s.doc(s.string(80), "Optional topic label such as Style or Schedule")),
        text: s.doc(s.string(4000), `Memory fact or preference. Article choices: ${ARTICLE_OPENINGS.join(" / ")}`),
      }),
      ret: s.object({
        memory: memorySchema,
      }),
      errs: {
        invalid: "Enter a memory fact to save.",
        forbidden: "Only coordinators can update personal Bot memories.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const text = args.text.trim();
        if (!text) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Enter a memory fact to save.",
            },
          };
        }
        if (args.kind === "article" && !ARTICLE_OPENINGS.some((opening) => opening === text)) {
          return { ok: false, error: { code: "invalid", field: "text", retryable: false, messageKey: "Choose an article opening." } };
        }
        return ops.saveMemory({
          ...(args.kind !== undefined ? { kind: args.kind } : {}),
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
          ...(args.id !== undefined ? { id: args.id } : {}),
          ...(args.topic !== undefined ? { topic: args.topic } : {}),
          text,
        });
      },
    }),

    deleteMemory: cmd({
      doc: "Delete a persistent memory entry by identifier from an Agent.",
      effect: "write",
      confirm: true,
      args: s.object({
        id: s.doc(s.string(80), "Memory entry identifier to forget"),
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier (defaults to active Agent)")),
        dryRun: s.optional(s.doc(s.boolean(), "Preview memory removal without deleting")),
      }),
      ret: s.object({
        deleted: s.boolean(),
        id: s.string(),
        dryRun: s.optional(s.boolean()),
      }),
      errs: {
        invalid: "Pass a memory identifier to delete.",
        forbidden: "Only coordinators can delete personal Bot memories.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const id = args.id.trim();
        if (!id) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "id",
              retryable: false,
              messageKey: "Pass a memory identifier to delete.",
            },
          };
        }
        return ops.deleteMemory({
          id,
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
          ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
        });
      },
    }),

    routines: cmd({
      doc: "List scheduled and event-triggered routines for the active or specified Agent.",
      effect: "read",
      args: s.object({
        bot: s.optional(s.doc(s.string(80), "Optional Agent identifier filter")),
        limit: s.optional(s.doc(s.int(), "Maximum number of routines to return")),
        cursor: s.optional(s.doc(s.string(120), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        routines: s.array(routineSchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const snap = ops.snapshot();
        const targetBot = args.bot?.trim() || snap.activeBot.id;
        const list = snap.routines.filter((r) => r.bot === targetBot);
        const page = paginateByKey(list, (r) => r.id, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: list.length,
            routines: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    saveRoutine: cmd({
      doc: "Create or update a scheduled or record-triggered routine for an Agent.",
      effect: "write",
      args: s.object({
        id: s.optional(s.doc(s.string(80), "Existing routine identifier to update")),
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier (defaults to active Agent)")),
        name: s.doc(s.string(160), "Human-readable routine label"),
        prompt: s.doc(s.string(8000), "Instruction prompt executed when triggered"),
        enabled: s.optional(s.doc(s.boolean(), "Whether automatic routine runs are active")),
        schedule: s.optional(s.doc(s.string(120), "Schedule for a personal routine")),
        timezone: s.optional(s.doc(s.string(80), "Optional IANA timezone (defaults to UTC)")),
        eventType: s.optional(s.doc(s.string(80), "Optional city record trigger such as arc/item or ev/event")),
        plugins: s.optional(s.doc(s.array(s.string(64), 32), "Up to 32 plugin IDs for this routine")),
      }),
      ret: s.object({
        routine: routineSchema,
      }),
      errs: {
        invalid: "Enter a routine name, prompt, and trigger.",
        forbidden: "Only coordinators can manage personal Bot routines.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (!args.name.trim() || !args.prompt.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "Enter a routine name, prompt, and trigger.",
            },
          };
        }
        return ops.saveRoutine({
          ...(args.id !== undefined ? { id: args.id } : {}),
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
          name: args.name.trim(),
          prompt: args.prompt.trim(),
          ...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
          ...(args.schedule !== undefined ? { schedule: args.schedule } : {}),
          ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
          ...(args.eventType !== undefined ? { eventType: args.eventType } : {}),
          ...(args.plugins !== undefined ? { plugins: args.plugins } : {}),
        });
      },
    }),

    deleteRoutine: cmd({
      doc: "Delete a saved routine by identifier from an Agent.",
      effect: "write",
      confirm: true,
      args: s.object({
        id: s.doc(s.string(80), "Routine identifier to delete"),
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier (defaults to active Agent)")),
        dryRun: s.optional(s.doc(s.boolean(), "Preview routine deletion without mutating")),
      }),
      ret: s.object({
        deleted: s.boolean(),
        id: s.string(),
        dryRun: s.optional(s.boolean()),
      }),
      errs: {
        invalid: "Pass a routine identifier to delete.",
        forbidden: "Only coordinators can delete personal Bot routines.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const id = args.id.trim();
        if (!id) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "id",
              retryable: false,
              messageKey: "Pass a routine identifier to delete.",
            },
          };
        }
        return ops.deleteRoutine({
          id,
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
          ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
        });
      },
    }),

    runRoutine: cmd({
      doc: "Trigger an immediate execution of a saved routine on the Agent's Home Chat.",
      effect: "write",
      args: s.object({
        id: s.doc(s.string(80), "Routine identifier to execute now"),
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier")),
      }),
      ret: s.object({
        state: s.string(),
        job: s.optional(s.string()),
        skipped: s.optional(s.boolean()),
        reason: s.optional(s.string()),
      }),
      errs: {
        not_found: "No routine matches that identifier.",
        offline: "Cloud Agent and AI services are unavailable.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const id = args.id.trim();
        if (!id) {
          return {
            ok: false,
            error: {
              code: "not_found",
              field: "id",
              retryable: false,
              messageKey: "No routine matches that identifier.",
            },
          };
        }
        return ops.runRoutine({
          id,
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
        });
      },
    }),

    handoffBot: cmd({
      doc: "Hand off current context, summary, and optional workspace files to another Agent.",
      effect: "write",
      args: s.object({
        toBot: s.doc(s.string(80), "Destination Agent identifier"),
        ask: s.doc(s.string(10_000), "Task instruction for the destination Agent"),
        uiLang,
        summary: s.optional(s.doc(s.string(4000), "Concise handoff summary from the current Agent")),
        fromBot: s.optional(s.doc(s.string(80), "Source Agent identifier (defaults to active Agent)")),
        fromJob: s.optional(s.doc(s.string(120), "Optional source job identifier")),
        includeWorkspace: s.optional(s.doc(s.boolean(), "Forward workspace checkpoint archive to destination Agent")),
      }),
      ret: s.object({
        job: s.string(),
        state: s.string(),
        toBot: s.string(),
      }),
      errs: {
        invalid: "Choose a destination Agent and enter handoff instructions.",
        forbidden: "Only coordinators can hand off to personal Bots.",
        offline: "Cloud Agent and AI services are unavailable.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const toBot = args.toBot.trim();
        const ask = args.ask.trim();
        const snap = ops.snapshot();
        const summary = (
          args.summary?.trim() ||
          botPreviewText(snap.active?.text || snap.active?.ask, snap.active?.job).slice(0, 600) ||
          ask
        ).trim();
        if (!toBot || !ask) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "Choose a destination Agent and enter handoff instructions.",
            },
          };
        }
        return ops.handoffBot({
          toBot,
          summary,
          ask,
          ...(args.uiLang && { uiLang: args.uiLang }),
          ...(args.fromBot !== undefined ? { fromBot: args.fromBot } : {}),
          ...(args.fromJob !== undefined ? { fromJob: args.fromJob } : {}),
          ...(args.includeWorkspace !== undefined ? { includeWorkspace: args.includeWorkspace } : {}),
        });
      },
    }),

    branchCheckpoint: cmd({
      doc: "Branch a fresh run from a saved workspace checkpoint with a new instruction.",
      effect: "write",
      args: s.object({
        seq: s.doc(s.int(), "Checkpoint sequence number to branch from"),
        ask: s.doc(s.string(10_000), "Instruction to execute on the branched workspace"),
        uiLang,
        job: s.optional(s.doc(s.string(120), "Source job identifier (defaults to active task)")),
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier")),
      }),
      ret: s.object({
        job: s.string(),
        bot: s.string(),
        state: s.string(),
        mode: s.oneOf("agent"),
        owner: s.string(),
        scope: s.oneOf("self", "city"),
        role: s.oneOf("editor", "curator", "clerk", "general"),
      }),
      errs: {
        invalid: "Provide a valid checkpoint sequence and instruction.",
        forbidden: "Sign in to use Assistant.",
        not_found: "No task or checkpoint matches that identifier.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const ask = args.ask.trim();
        if (args.seq < 1 || !ask) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "Provide a valid checkpoint sequence and instruction.",
            },
          };
        }
        return ops.branchCheckpoint({
          seq: args.seq,
          ask,
          ...(args.uiLang && { uiLang: args.uiLang }),
          ...(args.job !== undefined ? { job: args.job } : {}),
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
        });
      },
    }),

    plugins: cmd({
      doc: "List available device plugins and their local command counts via the cross-plugin command bus.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of plugins to return")),
        cursor: s.optional(s.doc(s.string(120), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        plugins: s.array(pluginSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const all = (await ops.listPlugins()).map((entry) => {
          const commandNames = Object.keys(entry.commands).sort();
          return {
            app: entry.app,
            title: entry.title,
            summary: entry.summary,
            commandCount: commandNames.length,
            commands: commandNames.slice(0, 64),
          };
        });
        const page = paginateByKey(all, (p) => p.app, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: all.length,
            plugins: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    list: cmd({
      doc: "List locally cached and synced personal or personal Bot tasks.",
      effect: "read",
      args: s.object({
        bot: s.optional(s.doc(s.string(80), "Filter tasks by Agent identifier")),
        scope: s.optional(s.doc(s.oneOf("self", "city"), "Filter tasks by personal ownership")),
        limit: s.optional(s.doc(s.int(), "Maximum number of newest tasks to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        tasks: s.array(taskSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        if (args.scope === "city") {
          const forbidden = coordinatorForbiddenOutcome();
          if (!forbidden.ok) return forbidden;
        }
        const filtered = ops.snapshot().tasks.filter((item) => {
          if (args.bot !== undefined && item.bot !== args.bot) return false;
          if (args.scope !== undefined && item.scope !== args.scope) return false;
          return true;
        });
        const page = paginateByKey(filtered, (t) => t.job, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            total: filtered.length,
            tasks: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    open: cmd({
      doc: "Open a task and return its live plan, checkpoints, deliverables, and questions.",
      effect: "read",
      args: s.object({
        job: s.doc(s.string(120), "Task job identifier to open"),
        output: s.optional(s.doc(s.string(120), "Inspect one deliverable without switching Bots")),
        limit: s.optional(s.doc(s.int(), "Optional maximum number of deliverables to return")),
        cursor: s.optional(s.doc(s.string(256), "Optional deliverable pagination cursor")),
      }),
      ret: s.object({
        job: s.string(),
        bot: s.string(),
        owner: s.string(),
        scope: s.oneOf("self", "city"),
        role: s.oneOf("editor", "curator", "clerk", "general"),
        state: s.string(),
        steps: s.int(),
        tokens: s.int(),
        plan: s.array(planStepSchema),
        checkpoints: s.array(checkpointSchema),
        deliverables: s.array(deliverableSchema),
        resumeSeq: s.optional(s.int()),
        resumeAfter: s.optional(s.int()),
        question: s.optional(questionSchema),
        pending: s.optional(pendingSchema),
        text: s.optional(s.string()),
        error: s.optional(s.string()),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No task matches that job identifier.",
      },
      nextStep: "Run demos list to inspect available task job identifiers.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const detail = await ops.open(args.job, args.output);
        if (!detail) {
          return {
            ok: false,
            error: {
              code: "not_found",
              retryable: false,
              messageKey: "No task matches that job identifier.",
              nextStep: "Run demos list to inspect available task job identifiers.",
            },
          };
        }
        const recovery = recoveryFor(detail);
        const outputs = args.output === undefined ? detail.deliverables : detail.deliverables.filter((d) => d.id === args.output);
        const delivPage = paginateByKey(outputs, (d) => d.id, args.limit, args.cursor);
        return {
          ok: true,
          data: {
            job: detail.job,
            bot: detail.bot,
            owner: detail.owner,
            scope: detail.scope,
            role: detail.role,
            state: detail.state,
            steps: detail.steps,
            tokens: detail.tokens,
            plan: [...detail.plan],
            checkpoints: [...detail.checkpoints],
            deliverables: [...delivPage.items],
            ...(recovery.kind === "resume" ? { resumeSeq: recovery.seq, ...(recovery.after ? { resumeAfter: recovery.after } : {}) } : {}),
            ...(detail.question !== undefined ? { question: detail.question } : {}),
            ...(detail.pending !== undefined ? { pending: detail.pending } : {}),
            ...(detail.text !== undefined ? { text: detail.text } : {}),
            ...(detail.error !== undefined ? { error: detail.error } : {}),
            ...(delivPage.nextCursor !== undefined ? { nextCursor: delivPage.nextCursor } : {}),
          },
        };
      },
    }),

    dispatch: cmd({
      doc: "Send a message or task to a Personal Agent.",
      effect: "write",
      args: s.object({
        ask: s.doc(s.string(20_000), "Message or instruction for the Agent"),
        uiLang,
        bot: s.optional(s.doc(s.string(80), "Target Agent identifier (defaults to active Agent)")),
        scope: s.optional(s.doc(s.oneOf("self", "city"), "Optional Personal scope override")),
        web: s.optional(s.doc(s.boolean(), "Enable or disable public web search and fetching for this turn")),
        keepSelection: s.optional(s.doc(s.boolean(), "Start the task without changing the coordinator’s selected Bot")),
        continueBot: s.optional(s.doc(s.boolean(), "Continue the Agent's persistent Home Chat session")),
        includeLocalPluginContext: s.optional(s.doc(s.boolean(), "Attach read-only snapshots from granted local plugins")),
        attachments: s.optional(
          s.doc(s.array(attachmentSchema, 20), "Up to 20 files to include with the message, each with a filename, MIME type and content"),
        ),
        fromJob: s.optional(s.doc(s.string(120), "Source job identifier when continuing from a checkpoint")),
        fromCheckpoint: s.optional(s.doc(s.int(), "Checkpoint sequence number to branch from")),
        idempotencyKey: s.optional(s.doc(s.string(120), "Client idempotency key for safe retries")),
      }),
      ret: s.object({
        job: s.string(),
        bot: s.string(),
        state: s.string(),
        mode: s.oneOf("agent"),
        owner: s.string(),
        scope: s.oneOf("self", "city"),
        role: s.oneOf("editor", "curator", "clerk", "general"),
      }),
      errs: {
        invalid: "Enter a task instruction.",
        forbidden: "Sign in to use Assistant.",
        offline: "Cloud Agent service is not connected.",
      },
      nextStep: "Run demos open --job <job> to inspect progress and deliverables.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const ask = args.ask.trim();
        if (!ask) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "ask",
              retryable: false,
              messageKey: "Enter a task instruction.",
              nextStep: "Provide a non-empty ask prompt and retry.",
            },
          };
        }
        if (args.scope === "city") {
          return coordinatorForbiddenOutcome();
        }
        const idemKey = args.idempotencyKey?.trim();
        const { me, city, learning } = ops.snapshot();
        const cacheKey = JSON.stringify([city, me, learning?.current, idemKey]);
        const request = idemKey ? hashCommandInput({ ...args, ask, attachments: undefined, uiLang: undefined, me, city }) : "";
        const files = idemKey && args.attachments ? hashCommandInput({ files: args.attachments }) : "";
        if (idemKey) {
          const cached = dispatchCache.get(cacheKey);
          if (cached) {
            if (cached.request === request && (!args.attachments || cached.files === files)) return cached.outcome;
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "idempotencyKey",
                retryable: false,
                messageKey: "This request ID has already been used for a different task.",
              },
            };
          }
        }
        const outcome = await ops.dispatch({
          ask,
          ...(args.uiLang && { uiLang: args.uiLang }),
          ...(args.bot !== undefined ? { bot: args.bot } : {}),
          ...(args.scope !== undefined ? { scope: args.scope } : {}),
          ...(args.web !== undefined ? { web: args.web } : {}),
          ...(args.keepSelection ? { keepSelection: true } : {}),
          ...(args.continueBot !== undefined ? { continueBot: args.continueBot } : {}),
          ...(args.includeLocalPluginContext !== undefined ? { includeLocalPluginContext: args.includeLocalPluginContext } : {}),
          ...(args.attachments !== undefined ? { attachments: args.attachments } : {}),
          ...(args.fromJob !== undefined ? { fromJob: args.fromJob } : {}),
          ...(args.fromCheckpoint !== undefined ? { fromCheckpoint: args.fromCheckpoint } : {}),
          ...(idemKey ? { idempotencyKey: idemKey } : {}),
        });
        if (idemKey && outcome.ok) {
          if (dispatchCache.size >= MAX_IDEMPOTENCY_ITEMS) {
            const oldest = dispatchCache.keys().next().value;
            if (oldest !== undefined) dispatchCache.delete(oldest);
          }
          dispatchCache.set(cacheKey, { request, files, outcome });
        }
        return outcome;
      },
    }),

    answer: cmd({
      doc: "Answer a parked clarifying question or approve a pending tool call.",
      effect: "write",
      args: s.object({
        choice: s.optional(
          s.doc(s.string(2000), "Answer, revised instruction when declining an event routine, or optional JSON tool argument override"),
        ),
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
        callId: s.optional(s.doc(s.string(120), "Pending question or tool call identifier")),
        allow: s.optional(s.doc(s.boolean(), "Whether to approve and continue (true by default)")),
        skip: s.optional(
          s.doc(s.boolean(), "Skip this specific owner question without resuming it. Requires job, callId and allow=false."),
        ),
      }),
      ret: s.object({
        job: s.string(),
        callId: s.string(),
        allow: s.boolean(),
        state: s.string(),
      }),
      errs: {
        invalid: "Choose or enter an answer.",
        not_found: "No parked question or approval request was found.",
        offline: "Cloud Agent service is not connected.",
      },
      nextStep: "Run demos open --job <job> to follow the resumed run.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const allow = args.allow ?? true;
        const choice = args.choice?.trim() ?? "";
        return ops.answer({
          choice,
          ...(args.skip ? { skip: true } : {}),
          ...(args.job !== undefined ? { job: args.job } : {}),
          ...(args.callId !== undefined ? { callId: args.callId } : {}),
          allow,
        });
      },
    }),

    resume: cmd({
      doc: "Continue a stopped or failed task at the interruption returned by open, keeping its previous messages and files.",
      effect: "write",
      args: s.object({
        job: s.doc(s.string(120), "Task job identifier"),
        seq: s.doc(s.int(), "The resumeSeq returned by open"),
      }),
      ret: s.object({ job: s.string(), state: s.string() }),
      errs: {
        not_found: "No task matches that job identifier.",
        invalid: "This task has changed. Open it again.",
        offline: "Cloud Agent service is not connected.",
      },
      nextStep: "Run demos open --job <job> to check the latest state and when the task can resume.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.resume(args);
      },
    }),

    steer: cmd({
      doc: "Send a mid-run steering instruction or follow-up message with optional attachments in Home Chat.",
      effect: "write",
      args: s.object({
        text: s.doc(s.string(10_000), "Steering instruction or follow-up message"),
        uiLang,
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
        draftRef: s.optional(s.doc(s.object({ job: s.string(120), deliverableId: s.string(200) }), "A draft selected in this chat")),
        attachments: s.optional(
          s.doc(s.array(attachmentSchema, 20), "Up to 20 files to include with the message, each with a filename, MIME type and content"),
        ),
        includeLocalPluginContext: s.optional(s.doc(s.boolean(), "Attach read-only snapshots from granted local plugins")),
      }),
      ret: s.object({
        sent: s.boolean(),
        job: s.string(),
        state: s.string(),
      }),
      errs: {
        invalid: "Enter a steering message.",
        not_found: "No active task to steer.",
        offline: "Cloud Agent service is not connected.",
      },
      nextStep: "Run demos open --job <job> to inspect updated steps and deliverables.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        const text = args.text.trim();
        if (!text) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "text",
              retryable: false,
              messageKey: "Enter a steering message.",
            },
          };
        }
        return ops.steer({
          text,
          ...(args.draftRef ? { draftRef: args.draftRef } : {}),
          ...(args.uiLang && { uiLang: args.uiLang }),
          ...(args.job !== undefined ? { job: args.job } : {}),
          ...(args.attachments !== undefined ? { attachments: args.attachments } : {}),
          ...(args.includeLocalPluginContext !== undefined ? { includeLocalPluginContext: args.includeLocalPluginContext } : {}),
        });
      },
    }),

    checkpoints: cmd({
      doc: "List saved workspace and session checkpoints for the active or specified task.",
      effect: "read",
      args: s.object({
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of checkpoints to return")),
        cursor: s.optional(s.doc(s.string(120), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        job: s.optional(s.string()),
        total: s.int(),
        checkpoints: s.array(checkpointSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No task matches that job identifier.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        const outcome = await ops.checkpoints(args.job);
        if (!outcome.ok) return outcome;
        const page = paginateByKey(outcome.data.checkpoints, (c) => String(c.seq), args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(outcome.data.job !== undefined ? { job: outcome.data.job } : {}),
            total: outcome.data.checkpoints.length,
            checkpoints: [...page.items],
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),

    restore: cmd({
      doc: "Restore a task workspace from a checkpoint archive and optionally continue with a new prompt.",
      effect: "write",
      args: s.object({
        seq: s.doc(s.int(), "Checkpoint sequence number to restore"),
        ask: s.optional(s.doc(s.string(10_000), "Optional instruction to run immediately after restoring")),
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
      }),
      ret: s.object({
        job: s.string(),
        restoredSeq: s.int(),
        state: s.string(),
      }),
      errs: {
        invalid: "Checkpoint sequence number must be at least 1.",
        not_found: "No task or checkpoint matches that identifier.",
        offline: "Cloud Agent service is not connected.",
      },
      nextStep: "Run demos open --job <job> to inspect the restored workspace run.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (args.seq < 1) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "seq",
              retryable: false,
              messageKey: "Checkpoint sequence number must be at least 1.",
            },
          };
        }
        return ops.restore({
          seq: args.seq,
          ...(args.ask !== undefined ? { ask: args.ask } : {}),
          ...(args.job !== undefined ? { job: args.job } : {}),
        });
      },
    }),

    archiveRecap: cmd({
      doc: "Add a verified event article to its public recording and slides in Archive. Preview the article and confirm first.",
      effect: "write",
      confirm: true,
      args: archiveRecapArgs,
      ret: archivedRecap,
      errs: {
        conflict: "Review the latest draft and source files.",
        forbidden: "Archive access is required.",
        invalid: "Choose a finished event article.",
        offline: "Connect to the city and try again.",
      },
      async run(input) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.archiveRecap(input);
      },
    }),
    gardenDraft: cmd({
      doc: "Prepare the current Studio draft for a personal chat on this device.",
      effect: "read",
      confirm: true,
      args: s.object({ bot: s.doc(s.text(80), "Personal assistant selected to receive this draft") }),
      ret: studioFiles,
      async run({ bot }) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.gardenDraft(bot);
      },
    }),
    previewGarden: cmd({
      doc: "Preview a website from this chat without saving it.",
      effect: "read",
      args: s.object(gardenRef),
      ret: gardenPreview,
      async run(ref) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.previewGarden(ref);
      },
    }),
    saveGarden: cmd({
      doc: "Save a reviewed website to the current Garden draft without publishing.",
      effect: "write",
      confirm: true,
      args: s.object({
        ...gardenRef,
        expectedRev: s.doc(s.int(), "Studio revision at the time of preview"),
        version: s.doc(s.text(64), "Website version returned by previewGarden"),
      }),
      ret: s.object({ rev: s.int() }),
      async run(input) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.saveGarden(input);
      },
    }),
    runAction: cmd({
      doc: "Sign and execute a proposed cross-plugin command action locally on this device via commandBus.",
      effect: "write",
      confirm: true,
      args: s.object({
        app: s.doc(s.string(64), "Target device plugin short name or identifier"),
        command: s.doc(s.string(64), "Target plugin command name"),
        argsJson: s.optional(s.doc(s.string(100_000), "JSON-encoded arguments object for the target plugin command")),
        deliverableId: s.optional(s.doc(s.string(120), "Deliverable identifier associated with this action")),
        actionId: s.optional(s.doc(s.string(120), "Action item identifier inside plugin_actions")),
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
        dryRun: s.optional(s.doc(s.boolean(), "Validate arguments against target plugin schema without mutating")),
      }),
      ret: s.object({
        executed: s.boolean(),
        app: s.string(),
        command: s.string(),
        deliverableId: s.optional(s.string()),
        actionId: s.optional(s.string()),
        resultJson: s.string(),
        receiptKey: s.optional(s.string()),
        dryRun: s.optional(s.boolean()),
      }),
      errs: {
        invalid: "Pass a valid plugin name, command name, and JSON arguments object.",
        forbidden: "Target plugin is not granted to this Agent.",
        not_found: "Target plugin or command was not found on this device.",
        unavailable: "Device command bus is unavailable.",
        conflict: "The content has changed. Review the updated request.",
        outcome_unknown: "Check the destination before trying again.",
      },
      nextStep: "Run demos plugins to inspect installed plugins and available commands.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (!args.app.trim() || !args.command.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "Pass a valid plugin name, command name, and JSON arguments object.",
            },
          };
        }
        return ops.runAction({
          app: args.app.trim(),
          command: args.command.trim(),
          ...(args.argsJson !== undefined ? { argsJson: args.argsJson } : {}),
          ...(args.deliverableId !== undefined ? { deliverableId: args.deliverableId } : {}),
          ...(args.actionId !== undefined ? { actionId: args.actionId } : {}),
          ...(args.job !== undefined ? { job: args.job } : {}),
          ...(args.dryRun !== undefined ? { dryRun: args.dryRun } : {}),
        });
      },
    }),

    adopt: cmd({
      doc: "Sign and adopt a deliverable locally into Post drafts, Post notes, Archive, or Notices.",
      effect: "write",
      args: s.object({
        deliverableId: s.doc(s.string(120), "Deliverable identifier to sign off locally"),
        target: s.optional(
          s.doc(s.oneOf("post_draft", "post_note", "archive_item", "bulletin_notice"), "Destination store or public record type"),
        ),
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
      }),
      ret: s.object({
        adopted: s.boolean(),
        job: s.string(),
        deliverableId: s.string(),
        target: s.oneOf("post_draft", "post_note", "archive_item", "bulletin_notice"),
        keys: s.array(s.string()),
        receiptKey: s.optional(s.string()),
      }),
      errs: {
        invalid: "Choose a valid deliverable and destination.",
        forbidden: "Only coordinators can post to Notices.",
        not_found: "No deliverable matches that identifier.",
        conflict: "The content has changed. Review the updated request.",
        outcome_unknown: "Check the destination before trying again.",
      },
      nextStep: "Open Post, Archive, or Notices to view the adopted record.",
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        if (!args.deliverableId.trim()) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "deliverableId",
              retryable: false,
              messageKey: "Choose a valid deliverable and destination.",
            },
          };
        }
        if (args.target !== undefined && !isAdoptTarget(args.target)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "target",
              retryable: false,
              messageKey: "Choose a valid deliverable and destination.",
            },
          };
        }
        return ops.adopt({
          deliverableId: args.deliverableId.trim(),
          ...(args.target !== undefined ? { target: args.target } : {}),
          ...(args.job !== undefined ? { job: args.job } : {}),
        });
      },
    }),

    stop: cmd({
      doc: "Stop the active or specified Cloud Agent task.",
      effect: "write",
      args: s.object({
        job: s.optional(s.doc(s.string(120), "Task job identifier (defaults to active task)")),
      }),
      ret: s.object({
        stopped: s.boolean(),
        job: s.string(),
        state: s.string(),
      }),
      errs: {
        not_found: "No active task to stop.",
        offline: "Cloud Agent service is not connected.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        return ops.stop(args.job);
      },
    }),

    remove: cmd({
      doc: "Remove a locally cached task record from this device.",
      effect: "write",
      confirm: true,
      args: s.object({
        job: s.doc(s.string(120), "Task job identifier to remove from local cache"),
        dryRun: s.optional(s.doc(s.boolean(), "Preview removal without deleting local cache")),
      }),
      ret: s.object({
        removed: s.boolean(),
        job: s.string(),
        dryRun: s.optional(s.boolean()),
      }),
      errs: {
        not_found: "No cached task matches that job identifier.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied && !denied.ok) return denied;
        return ops.remove(args.job, args.dryRun);
      },
    }),

    configure: cmd({
      doc: "Select active Agent, toggle Web capability, reset active session, or sync remote state.",
      effect: "write",
      args: s.object({
        bot: s.optional(s.doc(s.string(80), "Agent identifier to activate")),
        scope: s.optional(s.doc(s.oneOf("self", "city"), "Default task scope")),
        webEnabled: s.optional(s.doc(s.boolean(), "Enable or disable public web search capability")),
        disabledPlugins: s.optional(s.doc(s.array(s.string(64), 32), "Apps disabled for your Bots on this device")),
        pinnedBots: s.optional(s.doc(s.array(s.string(64), 64), "Pinned Bot identifiers in the left sidebar")),
        hiddenBots: s.optional(s.doc(s.array(s.string(64), 64), "Hidden Bot identifiers in the left sidebar")),
        unreadBots: s.optional(s.doc(s.array(s.string(64), 64), "Manually unread Bot identifiers in the left sidebar")),
        mainBot: s.optional(s.doc(s.text(80), "Personal Bot to open by default on this device")),
        botGroup: s.optional(
          s.doc(s.object({ bot: s.text(80), name: s.string(48) }), "Move a personal Bot to a group or clear its group with an empty name"),
        ),
        botOrder: s.optional(s.doc(s.array(s.string(64), 64), "Ordered Bot identifiers in the left sidebar")),
        eventReminders: s.optional(
          s.doc(
            s.object({
              city: s.string(256),
              me: s.string(256),
              ...eventReminderFields,
            }),
            "Event reminders and filter for the current city and account on this device",
          ),
        ),
        libraryStar: s.optional(
          s.doc(
            s.object({
              bot: s.doc(s.string(80), "Current Bot identifier"),
              id: s.doc(s.string(1024), "Local Library item identifier"),
              starred: s.doc(s.boolean(), "Star this Library item on this device"),
            }),
            "Bot and library item IDs with the star setting to save on this device",
          ),
        ),
        clearActive: s.optional(s.doc(s.boolean(), "Start a fresh session on the active Agent")),
        refresh: s.optional(s.doc(s.boolean(), "Refresh synced tasks, routines, memories, and device plugin schemas")),
      }),
      ret: s.object({
        activeBot: s.string(),
        scope: s.oneOf("self", "city"),
        webEnabled: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in to use Assistant.",
        not_found: "No Agent or Library item matches that identifier.",
        invalid: "You’ve reached the star limit.",
        external_failed: "Couldn’t save the star.",
      },
      async run(args) {
        await ops.ensureReady();
        const denied = ensureCoordinator();
        if (denied) return denied;
        return ops.configure(args);
      },
    }),
  };

  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs, {
    app: "demos",
    idempotencyStore: memoryIdempotencyStore(cacheOwner),
    ...(now ? { now } : {}),
  });
}

export type DemosCommands = ReturnType<typeof demosCommands>;
