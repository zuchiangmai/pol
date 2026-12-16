import { type ActionOutcome, cell, derive, type PodRow } from "@pol/app-kit";
import type { Source } from "@pol/contract";
import { hexId } from "./bots.ts";
import { type DemosCtx, errorMessage } from "./bus.ts";
import {
  ATTACH_NOTES_MAX,
  attachPlan,
  editKey,
  foldMemory,
  hotChars,
  type MemoryConflict,
  type MemoryEdit,
  type MemoryEntry,
  type MemoryShelf,
  NOTE_MAX_CHARS,
  type NoteHit,
  NoteIndex,
  PersonalMemoryTable,
  PROFILE_MAX_CHARS,
} from "./personal-memory.ts";

interface PersonalReminder {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly remindAt?: number;
}

interface PersonalJobView {
  readonly job: string;
  readonly state: string;
  readonly text?: string;
  readonly error?: string;
  readonly pending?: { readonly callId: string; readonly tool: string; readonly input: string };
}

export interface PersonalDeskState {
  readonly synced: boolean;
  readonly busy: boolean;
  readonly profile: readonly MemoryEntry[];
  readonly notes: readonly MemoryEntry[];
  readonly conflicts: readonly MemoryConflict[];
  readonly hotChars: number;
  readonly hotLimit: number;
  readonly category: string;
  readonly attached: readonly MemoryEntry[];
  readonly removed: readonly string[];
  readonly attachedNotes: readonly MemoryEntry[];
  readonly reminders: readonly PersonalReminder[];
  readonly view?: PersonalJobView;
  readonly error?: string;
}

interface TurnState {
  readonly busy: boolean;
  readonly category: string;
  readonly removed: readonly string[];
  readonly noteIds: readonly string[];
  readonly reminders: readonly PersonalReminder[];
  readonly view?: PersonalJobView;
  readonly error?: string;
}

interface SaveMemoryEntry {
  readonly id?: string;
  readonly shelf: MemoryShelf;
  readonly category: string;
  readonly text: string;
  readonly autoAttach?: boolean;
}

interface TurnChange {
  readonly category?: string;
  readonly detach?: string;
  readonly restore?: string;
  readonly attachNote?: string;
  readonly dropNote?: string;
}

interface TurnContext {
  readonly ephemeralProfile?: string;
  readonly ephemeralNotes?: readonly { readonly id: string; readonly text: string }[];
}

export interface PersonalDesk {
  readonly state: Source<PersonalDeskState>;
  ready(): Promise<void>;
  save(input: SaveMemoryEntry): Promise<ActionOutcome<{ readonly entry: MemoryEntry; readonly hotChars: number }>>;
  forget(id: string): Promise<ActionOutcome<{ readonly removed: boolean }>>;
  resolve(input: { readonly id: string; readonly keep: string }): Promise<ActionOutcome<{ readonly entry: MemoryEntry }>>;
  search(query: string, limit?: number): NoteHit[];
  turn(change: TurnChange): ActionOutcome<PersonalDeskState>;
  context(): TurnContext;
  ask(input: { readonly text: string; readonly category?: string }): Promise<ActionOutcome<PersonalJobView>>;
  reply(input: { readonly job: string; readonly text: string }): Promise<ActionOutcome<PersonalJobView>>;
  open(job: string): Promise<ActionOutcome<PersonalJobView>>;
  confirm(input: { readonly job: string; readonly callId: string; readonly allow: boolean }): Promise<ActionOutcome<PersonalJobView>>;
  refreshReminders(): Promise<ActionOutcome<{ readonly reminders: readonly PersonalReminder[] }>>;
}

const CATEGORY = /^[a-z0-9-]{1,32}$/;

const fail = (code: "invalid" | "unavailable" | "not_found" | "forbidden", messageKey: string, field?: string): ActionOutcome<never> => ({
  ok: false,
  error: { code, retryable: code === "unavailable", messageKey, ...(field ? { field } : {}) },
});

const NO_POD = fail("unavailable", "Personal memory needs this device's encrypted storage.");
const OFFLINE = fail("unavailable", "Connect to the city assistant and try again.");

function failed(err: unknown): ActionOutcome<never> {
  const word = err && typeof err === "object" && "word" in err ? String((err as { word: unknown }).word) : "";
  if (word === "none") return fail("not_found", "There is no such task.");
  if (word === "deny" || word === "denied") return fail("forbidden", "You cannot use this task.");
  return { ok: false, error: { code: "external_failed", retryable: true, messageKey: errorMessage(err) } };
}

export function personalDesk(ctx: Pick<DemosCtx, "svc.agent" | "clock" | "random" | "city" | "pod">): PersonalDesk {
  const pod = ctx.pod;
  const live = pod ? PersonalMemoryTable.live(pod) : undefined;
  const rows: Source<readonly PodRow<MemoryEdit>[]> = live ?? cell<readonly PodRow<MemoryEdit>[]>([]);
  const local = cell<TurnState>({ busy: false, category: "general", removed: [], noteIds: [], reminders: [] });
  let synced = !live;
  const loaded = live
    ? live.ready().then(() => {
        synced = true;
        local.set({ ...local.getSnapshot() });
      })
    : Promise.resolve();

  const folded = derive([rows], (list) => foldMemory(list));
  let index: { readonly notes: readonly MemoryEntry[]; readonly search: NoteIndex } | undefined;

  const state = derive([folded, local], (memory, turn): PersonalDeskState => {
    const removed = new Set(turn.removed);
    const plan = attachPlan(memory.doc.profileEntries, turn.category, removed);
    const attachedNotes = turn.noteIds.flatMap((id) => memory.doc.coldNotes.filter((note) => note.id === id));
    return {
      synced,
      busy: turn.busy,
      profile: memory.doc.profileEntries,
      notes: memory.doc.coldNotes,
      conflicts: memory.doc.conflicts,
      hotChars: hotChars(memory.doc.profileEntries),
      hotLimit: PROFILE_MAX_CHARS,
      category: turn.category,
      attached: plan.entries,
      removed: turn.removed,
      attachedNotes,
      reminders: turn.reminders,
      ...(turn.view ? { view: turn.view } : {}),
      ...(turn.error !== undefined ? { error: turn.error } : {}),
    };
  });

  const patch = (next: Partial<TurnState>, clear: readonly ("view" | "error")[] = []) => {
    const merged: { -readonly [K in keyof TurnState]: TurnState[K] } = { ...local.getSnapshot(), ...next };
    for (const key of clear) delete merged[key];
    local.set(merged);
  };

  const write = async (id: string, body: Omit<MemoryEdit, "entry" | "version" | "updatedAt" | "edit">) => {
    if (!pod) throw new Error("no pod");
    const memory = folded.getSnapshot();
    const version = (memory.versionOf.get(id) ?? 0) + 1;
    const edit = hexId(ctx.random.bytes(8));
    const row: MemoryEdit = { ...body, entry: id, version, updatedAt: ctx.clock.now(), edit };
    await PersonalMemoryTable.put(pod, { key: editKey(id, version, edit), body: row });
    for (const key of memory.keysOf.get(id) ?? []) await PersonalMemoryTable.remove(pod, { key });
    return row;
  };

  const entryOf = (row: MemoryEdit): MemoryEntry => ({
    id: row.entry,
    shelf: row.shelf,
    category: row.category,
    text: row.text,
    autoAttach: row.autoAttach,
    version: row.version,
    updatedAt: row.updatedAt,
    edit: row.edit,
  });

  const save: PersonalDesk["save"] = async (input) => {
    if (!pod) return NO_POD;
    await loaded;
    const text = input.text.trim();
    if (!text) return fail("invalid", "Write something to remember.", "text");
    if (text.length > NOTE_MAX_CHARS) return fail("invalid", "Keep each entry under 2,000 characters.", "text");
    if (!CATEGORY.test(input.category)) return fail("invalid", "Choose a category of lowercase letters, digits and dashes.", "category");
    const memory = folded.getSnapshot().doc;
    const current = [...memory.profileEntries, ...memory.coldNotes].find((entry) => entry.id === input.id);
    if (input.id !== undefined && !current) return fail("not_found", "There is no such memory entry.", "id");
    if (input.shelf === "profile") {
      const others = hotChars(memory.profileEntries.filter((entry) => entry.id !== input.id));
      if (others + text.length > PROFILE_MAX_CHARS) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "text",
            retryable: false,
            messageKey: "Your profile can hold {limit} characters and has {left} left. Shorten an entry or move it to notes.",
            messageValues: { limit: PROFILE_MAX_CHARS, left: Math.max(0, PROFILE_MAX_CHARS - others) },
          },
        };
      }
    }
    const id = input.id ?? `pm_${hexId(ctx.random.bytes(8))}`;
    const row = await write(id, {
      shelf: input.shelf,
      category: input.category,
      text,
      autoAttach: input.autoAttach ?? (input.shelf === "profile" && input.category !== "personal-sensitive"),
    });
    const after = folded.getSnapshot().doc.profileEntries;
    return { ok: true, data: { entry: entryOf(row), hotChars: hotChars(after) } };
  };

  const forget: PersonalDesk["forget"] = async (id) => {
    if (!pod) return NO_POD;
    await loaded;
    const keys = folded.getSnapshot().keysOf.get(id) ?? [];
    for (const key of keys) await PersonalMemoryTable.remove(pod, { key });
    const turn = local.getSnapshot();
    patch({ removed: turn.removed.filter((r) => r !== id), noteIds: turn.noteIds.filter((n) => n !== id) });
    return { ok: true, data: { removed: keys.length > 0 } };
  };

  const resolve: PersonalDesk["resolve"] = async (input) => {
    if (!pod) return NO_POD;
    await loaded;
    const memory = folded.getSnapshot().doc;
    const current = [...memory.profileEntries, ...memory.coldNotes].find((entry) => entry.id === input.id);
    const copy = memory.conflicts.find((c) => c.id === input.id && c.edit === input.keep);
    const kept = copy ?? (current?.edit === input.keep ? current : undefined);
    if (!current || !kept) return fail("not_found", "There is no such copy to keep.", "keep");
    const row = await write(input.id, { shelf: current.shelf, category: kept.category, text: kept.text, autoAttach: kept.autoAttach });
    return { ok: true, data: { entry: entryOf(row) } };
  };

  const search: PersonalDesk["search"] = (query, limit = 8) => {
    const notes = folded.getSnapshot().doc.coldNotes;
    if (index?.notes !== notes) index = { notes, search: new NoteIndex(notes) };
    return index.search.search(query, limit);
  };

  const turn: PersonalDesk["turn"] = (change) => {
    const memory = folded.getSnapshot().doc;
    const now = local.getSnapshot();
    let { category, removed, noteIds } = now;
    if (change.category !== undefined) {
      if (!CATEGORY.test(change.category)) return fail("invalid", "Choose a category of lowercase letters, digits and dashes.", "category");
      category = change.category;
    }
    if (change.detach !== undefined && !removed.includes(change.detach)) removed = [...removed, change.detach];
    if (change.restore !== undefined) removed = removed.filter((id) => id !== change.restore);
    if (change.attachNote !== undefined && !noteIds.includes(change.attachNote)) {
      if (!memory.coldNotes.some((note) => note.id === change.attachNote)) return fail("not_found", "There is no such note.", "attachNote");
      if (noteIds.length >= ATTACH_NOTES_MAX) return fail("invalid", "Attach at most 20 notes to one message.", "attachNote");
      noteIds = [...noteIds, change.attachNote];
    }
    if (change.dropNote !== undefined) noteIds = noteIds.filter((id) => id !== change.dropNote);
    patch({ category, removed, noteIds });
    return { ok: true, data: state.getSnapshot() };
  };

  const context: PersonalDesk["context"] = () => {
    const view = state.getSnapshot();
    const plan = attachPlan(view.profile, view.category, new Set(view.removed));
    return {
      ...(plan.profile !== undefined ? { ephemeralProfile: plan.profile } : {}),
      ...(view.attachedNotes.length > 0 ? { ephemeralNotes: view.attachedNotes.map((note) => ({ id: note.id, text: note.text })) } : {}),
    };
  };

  const viewOf = async (job: string): Promise<PersonalJobView> => {
    const agent = ctx["svc.agent"];
    if (!agent) throw new Error("offline");
    const res = await agent.call("get", { job });
    const shown: PersonalJobView = {
      job: res.job,
      state: res.state,
      ...(res.text !== undefined ? { text: res.text } : {}),
      ...(res.error !== undefined ? { error: res.error } : {}),
      ...(res.pending ? { pending: { callId: res.pending.callId, tool: res.pending.tool, input: res.pending.input } } : {}),
    };
    patch({ view: shown });
    return shown;
  };

  const busy = async <T>(work: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    patch({ busy: true });
    try {
      const out = await work();
      if (out.ok) patch({ busy: false }, ["error"]);
      else patch({ busy: false, error: out.error.messageKey });
      return out;
    } catch (err) {
      const out = failed(err);
      patch({ busy: false, ...(!out.ok ? { error: out.error.messageKey } : {}) });
      return out;
    }
  };

  const sent = () => patch({ removed: [], noteIds: [] });

  const wire = () => {
    const turnContext = context();
    return {
      ...(turnContext.ephemeralProfile !== undefined ? { ephemeralProfile: turnContext.ephemeralProfile } : {}),
      ...(turnContext.ephemeralNotes
        ? { ephemeralNotes: turnContext.ephemeralNotes.map((note) => ({ id: note.id, text: note.text })) }
        : {}),
    };
  };

  const ask: PersonalDesk["ask"] = (input) =>
    busy<PersonalJobView>(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return OFFLINE;
      if (!ctx.city.source.getSnapshot().me) return fail("forbidden", "Sign in to use Assistant.");
      await loaded;
      if (input.category !== undefined) {
        const changed = turn({ category: input.category });
        if (!changed.ok) return changed;
      }
      const started = await agent.call("start", { scope: "self", ask: input.text, ...wire() });
      sent();
      return { ok: true, data: await viewOf(started.job) };
    });

  const reply: PersonalDesk["reply"] = (input) =>
    busy<PersonalJobView>(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return OFFLINE;
      const current = await agent.call("get", { job: input.job });
      const active = ["queued", "running", "waiting_approval"].includes(current.state);
      await agent.call("say", { job: input.job, text: input.text, mode: active ? "steer" : "followup", ...wire() });
      sent();
      return { ok: true, data: await viewOf(input.job) };
    });

  const open: PersonalDesk["open"] = (job) => busy<PersonalJobView>(async () => ({ ok: true, data: await viewOf(job) }));

  const confirm: PersonalDesk["confirm"] = (input) =>
    busy<PersonalJobView>(async () => {
      const agent = ctx["svc.agent"];
      if (!agent) return OFFLINE;
      await agent.call("approve", { job: input.job, callId: input.callId, allow: input.allow });
      return { ok: true, data: await viewOf(input.job) };
    });

  const refreshReminders: PersonalDesk["refreshReminders"] = async () => {
    const agent = ctx["svc.agent"];
    if (!agent) return OFFLINE;
    try {
      const res = await agent.call("item-list", { scope: "self", limit: 100 });
      const now = ctx.clock.now();
      const reminders: PersonalReminder[] = [];
      for (const raw of res.items) {
        const remindAt = typeof raw.remindAt === "number" ? raw.remindAt : undefined;
        const due = raw.state === "new" || raw.state === "review" || (raw.state === "snoozed" && (remindAt ?? 0) <= now);
        if (!due) continue;
        reminders.push({
          id: String(raw.id),
          title: String(raw.title ?? ""),
          state: String(raw.state),
          ...(remindAt !== undefined ? { remindAt } : {}),
        });
      }
      patch({ reminders });
      return { ok: true, data: { reminders } };
    } catch (err) {
      return failed(err);
    }
  };

  return { state, ready: () => loaded, save, forget, resolve, search, turn, context, ask, reply, open, confirm, refreshReminders };
}
