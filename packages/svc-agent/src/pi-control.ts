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

type Projection = { state: Control; rows: AgentEventRow[] };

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
export const DisplayEntry = defineEntry<{
  key: string;
  seq: number;
  kind: AgentEventRow["kind"];
  at: number;
  requestId?: string;
  payload: JsonObject;
}>("pol.display");

export type Control = {
  job?: AgentJobRow;
  clients: { city: string; asker: string; holder?: string; cap?: string; clientId: string; digest: string; createdAt: number }[];
  checkpoints: { seq: number; state: CheckpointStateSnapshot }[];
  restoreSeq: number;
  approvalSeq: number;
  approvalInput?: string;
  envelopes?: Record<string, string>;
  pendingRestore?: { seq: number; sourceBot?: string };
  seq: number;
};
export type Change = {
  key: string;
  state: Control;
  events: AgentEventRow[];
  bind?: number;
  legacyEnvelopes?: Record<string, string> | null;
};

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
  const data: JsonObject = JSON.parse(event.data);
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
  return data;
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
    const rows: AgentEventRow[] = [];
    const entries = new Map<number, AgentEventRow>();
    const sources = new Set([timeline, ...earlier]);
    const ordered = [...sources].reverse();
    if (archive && !sources.has(archive)) ordered.unshift(archive);
    for (const conversationId of ordered) {
      let cursor: Cursor | undefined;
      do {
        const page = await storage.scanEntries({ conversationId, order: "ascending" }, 128, cursor, ctx);
        for (const entry of page.items) {
          if (entry.conversationId !== conversationId) continue;
          if (
            !(sources.has(conversationId) && DisplayEntry.is(entry) && entry.data.key === key) &&
            !(conversationId === archive && LegacyEvent.is(entry))
          )
            continue;
          const { seq, kind, at, payload } = entry.data;
          if (seq !== rows.length + 1) throw new Error("Incomplete Pi conversation history.");
          const requestId = "requestId" in entry.data && typeof entry.data.requestId === "string" ? entry.data.requestId : undefined;
          const row: AgentEventRow = {
            seq,
            kind,
            at,
            data: JSON.stringify(payload),
            ...(requestId !== undefined ? { requestId } : {}),
          };
          rows.push(row);
          entries.set(entry.id, row);
        }
        cursor = page.next;
      } while (cursor);
    }
    function read(id: number, kind: AgentEventRow["kind"], field?: string) {
      const row = entries.get(id);
      if (row?.kind !== kind) throw new Error("Invalid Pi job reference.");
      const payload = index(row, id as EntryId, catalog);
      const value = field ? payload[field] : payload;
      if (value === undefined) throw new Error("Missing Pi job field.");
      return value;
    }
    function unpack(obj: JsonObject) {
      if (typeof obj.ask === "number") obj.ask = read(obj.ask, "user", "text");
      if (typeof obj.pending === "number") obj.pending = read(obj.pending, "approval_req");
      if (typeof obj.plan === "number") obj.plan = read(obj.plan, "plan", "steps");
      if (typeof obj.error === "number") obj.error = read(obj.error, "error", "error");
      if (typeof obj.stopReason === "number")
        obj.stopReason = obj.state === "failed" ? read(obj.stopReason, "error", "error") : read(obj.stopReason, "stopped", "reason");
      if (Array.isArray(obj.deliverables))
        obj.deliverables = obj.deliverables.map((item) => (typeof item === "number" ? read(item, "deliverable") : item));
    }
    if (state.job) {
      if ((state.job as JsonObject).id !== key) throw new Error("Mismatched Pi job key.");
      unpack(state.job as JsonObject);
    }
    for (const row of state.checkpoints as JsonObject[]) unpack(row.state as JsonObject);
    refs.set(key, catalog);
    if (timeline) timelines.set(key, timeline);
    assertControl(state);
    if (state.seq !== rows.length) throw new Error("Incomplete Pi conversation history.");
    return { state, rows };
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
    await readTranscript(job, history, storage);
    for (const { state: checkpoint } of state.checkpoints) {
      if (checkpoint.textRef) await readTranscript({ ...job, textRef: checkpoint.textRef }, [], storage);
      if (checkpoint.entryId === undefined) continue;
      if (!isTextRef(checkpoint)) throw new Error("Invalid legacy Pi checkpoint.");
      const { conversationId, entryId } = checkpoint;
      if (conversationId !== home) await verifyOwner(conversationId, true);
      if (!(await storage.entry(conversationId, entryId, ctx))) throw new Error("Missing legacy Pi checkpoint.");
    }
    return home;
  }

  async function load(
    prepareMigration?: (city: string) => void,
    include?: (job: Pick<AgentJobRow, "city" | "createdAt" | "taskId">) => boolean,
  ) {
    const rows = new Map<string, Projection>();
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
        if (include) {
          const state = doc.value.state;
          assertControl(state);
          if (!state.job || !include(state.job)) continue;
        }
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
      const record = await decode(key, { state: value, conversationId: archive, archive });
      const { state } = record;
      const target = (await verifyLegacy(state, record.rows)) ?? archive;
      if (!include || (state.job && include(state.job))) rows.set(key, record);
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

  async function commit(changes: Change[]) {
    const saved = await session.commit(async (tx) => {
      const result = [];
      for (const { key, state, events, bind, legacyEnvelopes } of changes) {
        const home = timelines.get(key);
        const seed = !home && state.restoreSeq ? state.checkpoints.find((row) => row.seq === state.restoreSeq)?.state : undefined;
        const forked = bind === undefined && home === undefined && Boolean(seed?.conversationId && seed.entryId);
        const timeline =
          (bind as ConversationId | undefined) ??
          home ??
          (forked && seed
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
        if (legacyEnvelopes !== undefined) {
          const hasEnvelopes = legacyEnvelopes !== null && Object.keys(legacyEnvelopes).length > 0;
          if (hasEnvelopes || forked || bind !== undefined) {
            const meta = await tx.doc(PolSessionMetaDoc, timeline);
            if (state.job && (!meta.jobId || bind === undefined)) {
              meta.jobId = state.job.id;
              meta.city = state.job.city;
              meta.asker = state.job.asker;
              meta.owner = state.job.owner;
            }
            if (hasEnvelopes) {
              meta.envelopes = { ...legacyEnvelopes };
            } else {
              delete meta.envelopes;
            }
          }
        }
        result.push({ key, timeline, catalog: used, prior });
      }
      return result;
    }, ctx);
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
    commit,
    async importLegacy(key: string, state: Control, events: AgentEventRow[], envelopes?: Record<string, string>) {
      const bind = await verifyLegacy(state, events);
      if (timelines.has(key)) {
        const timeline = timelines.get(key);
        if (bind !== undefined && timeline !== bind) throw new Error("Conflicting Pi conversation binding.");
        if (timeline !== undefined && envelopes && Object.keys(envelopes).length > 0) {
          const current = await session.snapshot(PolSessionMetaDoc, timeline, ctx);
          if (current?.envelopes === undefined) {
            await session.commit(async (tx) => {
              const meta = await tx.doc(PolSessionMetaDoc, timeline);
              if (!meta.jobId && state.job) {
                meta.jobId = state.job.id;
                meta.city = state.job.city;
                meta.asker = state.job.asker;
                meta.owner = state.job.owner;
              }
              meta.envelopes ??= { ...envelopes };
            }, ctx);
          }
        }
        return;
      }
      await commit([
        {
          key,
          state,
          events,
          ...(bind !== undefined ? { bind } : {}),
          legacyEnvelopes: envelopes ?? null,
        },
      ]);
    },
    references,
    home: (key: string) => timelines.get(key),
    close: () => session.close(ctx),
  };
}
