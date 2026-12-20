import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type Cursor,
  defineDoc,
  defineDocFamily,
  defineEntry,
  type EntryId,
  type JsonObject,
  type Session,
  type Storage,
} from "@earendil-works/pi-durable";
import { isTextRef, readTranscript } from "./ledger.ts";
import { PolSessionMetaDoc } from "./pi-extensions.ts";
import type { AgentEventRow, AgentJobRow, CheckpointStateSnapshot } from "./store.ts";

const Layout = defineDoc<{ references: boolean }>({
  kind: "pol.checkpoints",
  version: 1,
  scope: "session",
  initial: () => ({ references: false }),
  checkpointWhen: () => true,
});

const Legacy = defineDocFamily<JsonObject, null>({
  kind: "pol.job",
  version: 1,
  family: true,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});
export const ThreadDoc = defineDoc<JsonObject>({
  kind: "pol.thread",
  scope: "conversation",
  history: "latest",
  fork: "initial",
  version: 1,
  initial: () => ({}),
  checkpointWhen: () => true,
});
const LegacyEvent = defineEntry<{ seq: number; kind: AgentEventRow["kind"]; at: number; payload: JsonObject }>("pol.job.event");
export const DisplayEntry = defineEntry<{ key: string; seq: number; kind: AgentEventRow["kind"]; at: number; payload: JsonObject }>(
  "pol.display",
);

export type Control = {
  job?: AgentJobRow;
  clients: { city: string; asker: string; clientId: string; digest: string; createdAt: number }[];
  checkpoints: { seq: number; state: CheckpointStateSnapshot }[];
  restoreSeq: number;
  approvalSeq: number;
  approvalInput?: string;
  envelopes?: Record<string, string>;
  pendingRestore?: { seq: number; sourceBot?: string };
  seq: number;
};
export type Change = { key: string; state?: Control; events: AgentEventRow[]; bind?: number };

function assertControl(value: unknown): asserts value is Control {
  if (
    !value ||
    typeof value !== "object" ||
    !("seq" in value) ||
    !Number.isSafeInteger(value.seq) ||
    !("clients" in value) ||
    !Array.isArray(value.clients) ||
    !("checkpoints" in value) ||
    !Array.isArray(value.checkpoints)
  )
    throw new Error("Invalid Pi control state.");
}

function referenceKey(name: string, value: unknown) {
  return JSON.stringify([name, value]);
}

function index(event: AgentEventRow, id: EntryId, refs: Map<string, EntryId>) {
  const add = (name: string, value: unknown) => {
    if (value !== undefined) refs.set(referenceKey(name, value), id);
  };
  const data = JSON.parse(event.data);
  switch (event.kind) {
    case "user":
      add("ask", data.text);
      break;
    case "approval_req":
      add("pending", data);
      break;
    case "plan":
      add("plan", data.steps);
      break;
    case "deliverable":
      add("delivery", data);
      break;
    case "error":
      add("failed", data.error);
      add("error", data.error);
      break;
    case "stopped":
      add("stopped", data.reason);
      break;
  }
}

function compact(state: Control, refs: Map<string, EntryId>) {
  const used = new Map<string, EntryId>();
  const value: JsonObject = JSON.parse(JSON.stringify(state));
  function pack(obj: JsonObject) {
    const ref = (key: string, v: unknown) => {
      const name = referenceKey(key, v);
      const id = refs.get(name);
      if (id) used.set(name, id);
      return id;
    };
    for (const key of ["ask", "plan", "pending", "stopReason", "error"]) {
      const id = obj[key] !== undefined && ref(key === "stopReason" ? String(obj.state) : key, obj[key]);
      if (id) obj[key] = id;
    }
    if (Array.isArray(obj.deliverables)) obj.deliverables = obj.deliverables.map((item) => ref("delivery", item) ?? item);
  }
  if (value.job) pack(value.job as JsonObject);
  for (const row of value.checkpoints as JsonObject[]) pack(row.state as JsonObject);
  return { value, used };
}

export function createControl(storage: Storage, session: Session) {
  const archives = new Map<string, ConversationId>();
  const previous = new Map<string, ConversationId[]>();
  const refs = new Map<string, Map<string, EntryId>>();
  const timelines = new Map<string, ConversationId>();

  async function decode(key: string, doc: JsonObject) {
    const timeline = doc.conversationId as ConversationId;
    const archive = doc.archive as ConversationId | undefined;
    if (archive) archives.set(key, archive);
    const earlier = (doc.previous ?? []) as ConversationId[];
    if (earlier.length) previous.set(key, earlier);
    const state = structuredClone(doc.state as JsonObject);
    const catalog = new Map<string, EntryId>();
    const loaded = new Map<number, JsonObject>();
    async function read(id: number, kind: string) {
      if (!timeline) throw new Error("Missing Pi job timeline.");
      if (!loaded.has(id)) {
        const entry = (await storage.entry(id as EntryId, ctx))?.entry;
        if (
          !entry ||
          !(
            ((entry.conversationId === timeline || earlier.includes(entry.conversationId)) &&
              DisplayEntry.is(entry) &&
              entry.data.key === key) ||
            (entry.conversationId === archive && LegacyEvent.is(entry))
          )
        )
          throw new Error("Invalid Pi job reference.");
        const { payload, ...event } = entry.data;
        index({ ...event, data: JSON.stringify(payload) }, entry.id, catalog);
        loaded.set(id, entry.data);
      }
      const data = loaded.get(id);
      if (!data || data.kind !== kind) throw new Error("Invalid Pi job entry kind.");
      return data.payload as JsonObject;
    }
    async function unpack(obj: JsonObject) {
      async function field(id: number, kind: string, key: string) {
        const value = (await read(id, kind))[key];
        if (value === undefined) throw new Error("Missing Pi job field.");
        return value;
      }
      if (typeof obj.ask === "number") obj.ask = await field(obj.ask, "user", "text");
      if (typeof obj.pending === "number") obj.pending = await read(obj.pending, "approval_req");
      if (typeof obj.plan === "number") obj.plan = await field(obj.plan, "plan", "steps");
      if (typeof obj.error === "number") obj.error = await field(obj.error, "error", "error");
      if (typeof obj.stopReason === "number")
        obj.stopReason =
          obj.state === "failed" ? await field(obj.stopReason, "error", "error") : await field(obj.stopReason, "stopped", "reason");
      if (Array.isArray(obj.deliverables)) {
        for (const [i, item] of obj.deliverables.entries())
          if (typeof item === "number") obj.deliverables[i] = await read(item, "deliverable");
      }
    }
    if (state.job) {
      if ((state.job as JsonObject).id !== key) throw new Error("Mismatched Pi job key.");
      await unpack(state.job as JsonObject);
    }
    for (const row of state.checkpoints as JsonObject[]) await unpack(row.state as JsonObject);
    refs.set(key, catalog);
    if (timeline) timelines.set(key, timeline);
    assertControl(state);
    return state;
  }

  async function verifyLegacy(state: Control, history: AgentEventRow[]) {
    const job = state.job;
    if (!job) return;
    const home = job.conversationId as ConversationId | undefined;
    const verifyOwner = async (id: ConversationId, branch: boolean) => {
      const meta = await session.snapshot(PolSessionMetaDoc, id, ctx);
      if (
        !meta?.jobId ||
        (!branch && meta.jobId !== job.id) ||
        meta.city !== job.city ||
        meta.owner !== job.owner ||
        meta.asker !== job.asker
      )
        throw new Error("Missing or mismatched legacy Pi conversation.");
    };
    if (home !== undefined) await verifyOwner(home, false);
    const open = async () => storage;
    await readTranscript(job, history, open);
    for (const { state: checkpoint } of state.checkpoints) {
      if (checkpoint.textRef) await readTranscript({ ...job, textRef: checkpoint.textRef }, [], open);
      if (checkpoint.entryId === undefined) continue;
      if (!isTextRef(checkpoint)) throw new Error("Invalid legacy Pi checkpoint.");
      const { conversationId, entryId } = checkpoint;
      if (conversationId !== home) await verifyOwner(conversationId, true);
      if (!(await storage.entry(conversationId, entryId, ctx))) throw new Error("Missing legacy Pi checkpoint.");
    }
    return home;
  }

  async function load(prepareMigration?: (city: string) => void): Promise<Map<string, Control>> {
    const rows = new Map<string, Control>();
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanConversations({}, 128, cursor, ctx);
      for (const { id } of page.items) {
        const record = await storage.findDocument(
          { scope: { kind: "conversation", conversationId: id }, kind: ThreadDoc.definition.kind },
          "current",
          ctx,
        );
        if (!record) continue;
        const doc = await storage.document(record.id, "current", ctx);
        if (!doc || doc.version !== 1) throw new Error("Unsupported Pi conversation metadata.");
        const key = doc.value.key;
        if (key === undefined) continue;
        if (typeof key !== "string" || rows.has(key)) throw new Error("Invalid Pi conversation binding.");
        rows.set(key, await decode(key, { ...doc.value, conversationId: id }));
      }
      cursor = page.next;
    } while (cursor);
    const legacy = [];
    const claimed = new Set(archives.values());
    do {
      const page = await storage.scanDocuments(
        { scope: { kind: "session" }, kind: Legacy.definition.kind, at: "current" },
        128,
        cursor,
        ctx,
      );
      for (const record of page.items) {
        const doc = await storage.document(record.id, "current", ctx);
        if (!record.key || !doc || doc.version !== 1 || rows.has(record.key)) throw new Error("Unsupported legacy Pi job.");
        const archive = doc.value.timeline as ConversationId;
        if (!archive || !doc.value.state || claimed.has(archive)) throw new Error("Missing or conflicting legacy Pi archive.");
        claimed.add(archive);
        legacy.push({ key: record.key, archive, value: doc.value.state });
      }
      cursor = page.next;
    } while (cursor);
    for (const { key, archive, value } of legacy) {
      const state = await decode(key, { state: value, conversationId: archive, archive });
      const history = await events(key, 0);
      if (history.length !== state.seq || history.some((e, i) => e.seq !== i + 1)) throw new Error("Incomplete Pi history.");
      const target = (await verifyLegacy(state, history)) ?? archive;
      rows.set(key, state);
      timelines.set(key, target);
      if (!prepareMigration) continue;
      if (state.job) prepareMigration(state.job.city);
      await session.commit(async (tx) => {
        const thread = await tx.doc(ThreadDoc, target);
        if (thread.key !== undefined) throw new Error("Conflicting Pi conversation binding.");
        thread.key = key;
        thread.archive = archive;
        thread.state = value;
        await tx.retireDoc(Legacy, key);
      }, ctx);
    }
    return rows;
  }

  async function events(key: string, after: number): Promise<AgentEventRow[]> {
    const home = timelines.get(key);
    if (!home) return [];
    const archive = archives.get(key);
    const rows: AgentEventRow[] = [];
    for (const conversationId of new Set([home, ...(previous.get(key) ?? []), ...(archive ? [archive] : [])])) {
      let cursor: Cursor | undefined;
      do {
        const page = await storage.scanEntries({ conversationId, order: "descending" }, 128, cursor, ctx);
        for (const entry of page.items) {
          if (entry.conversationId !== conversationId) continue;
          if (!(DisplayEntry.is(entry) && entry.data.key === key) && !(conversationId === archive && LegacyEvent.is(entry))) continue;
          const { seq, kind, at, payload } = entry.data;
          if (seq <= after) return rows.reverse();
          rows.push({ seq, kind, at, data: JSON.stringify(payload) });
        }
        cursor = page.next;
      } while (cursor);
    }
    return rows.reverse();
  }

  async function commit(changes: Change[]) {
    const saved = await session.commit(async (tx) => {
      const result = [];
      for (const { key, state, events, bind } of changes) {
        if (!state) {
          const home = timelines.get(key);
          if (home) await tx.retireDoc(ThreadDoc, home);
          continue;
        }
        const home = timelines.get(key);
        const seed = !home && state.restoreSeq ? state.checkpoints.find((row) => row.seq === state.restoreSeq)?.state : undefined;
        const timeline =
          (bind as ConversationId | undefined) ??
          home ??
          (seed?.conversationId && seed.entryId
            ? await tx.forkConversation(seed.conversationId as ConversationId, seed.entryId as EntryId, {
                ownership: { kind: "ownerless" },
              })
            : await tx.createConversation({ ownership: { kind: "ownerless" } })
          ).id;
        const doc = await tx.doc(ThreadDoc, timeline);
        if (doc.key !== undefined && doc.key !== key) throw new Error("Conflicting Pi conversation binding.");
        doc.key = key;
        const prior = home && home !== timeline ? [home, ...(previous.get(key) ?? [])] : undefined;
        if (prior && home) {
          const old = await tx.doc(ThreadDoc, home);
          if (old.key !== key) throw new Error("Invalid previous conversation.");
          doc.previous = prior;
          if (old.archive) doc.archive = old.archive;
          doc.state = old.state!;
          await tx.retireDoc(ThreadDoc, home);
        }
        const catalog = new Map(refs.get(key));
        let seq = Number((doc.state as JsonObject | undefined)?.seq ?? 0);
        for (const event of events) {
          if (event.seq !== ++seq) throw new Error("Out of order Pi job event.");
          const { data, ...fields } = event;
          const entry = await tx.appendEntry(DisplayEntry, timeline, { data: { key, ...fields, payload: JSON.parse(data) } });
          index(event, entry.id, catalog);
        }
        if (state.seq !== seq) throw new Error("Stale Pi job state.");

        const { value, used } = compact(state, catalog);
        doc.state = value;
        result.push({ key, timeline, catalog: used, prior });
      }
      return result;
    }, ctx);
    for (const change of changes)
      if (!change.state) {
        previous.delete(change.key);
        archives.delete(change.key);
        timelines.delete(change.key);
        refs.delete(change.key);
      }
    for (const { key, timeline, catalog, prior } of saved) {
      if (prior) previous.set(key, prior);
      timelines.set(key, timeline);
      refs.set(key, catalog);
    }
  }
  async function references(mode: string, legacy: boolean | undefined) {
    const current = await session.snapshot(Layout, ctx);
    const enable =
      mode === "upgrade" || current?.references === true || legacy === true || (!current && legacy === undefined && mode === "initialize");
    if (current?.references !== enable)
      await session.commit(async (tx) => {
        (await tx.doc(Layout)).references = enable;
      }, ctx);
    return enable;
  }
  return {
    load,
    events,
    commit,
    async importLegacy(key: string, state: Control, events: AgentEventRow[]) {
      const bind = await verifyLegacy(state, events);
      if (timelines.has(key)) {
        if (bind !== undefined && timelines.get(key) !== bind) throw new Error("Conflicting Pi conversation binding.");
        return;
      }
      await commit([{ key, state, events, ...(bind !== undefined ? { bind } : {}) }]);
    },
    references,
    home: (key: string) => timelines.get(key),
    timelines: (ids: string[]) =>
      new Map(
        ids.flatMap((id) => {
          const timeline = timelines.get(id);
          return timeline ? [[id, timeline] as const] : [];
        }),
      ),
    close: () => session.close(ctx),
  };
}
