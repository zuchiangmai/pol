import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type Cursor,
  createSession,
  defineDoc,
  defineDocFamily,
  defineEntry,
  type EntryId,
  type JsonObject,
  type Storage,
} from "@earendil-works/pi-durable";
import type { AgentEventRow, AgentJobRow, CheckpointStateSnapshot } from "./store.ts";

const Layout = defineDoc<{ references: boolean }>({
  kind: "pol.checkpoints",
  version: 1,
  scope: "session",
  initial: () => ({ references: false }),
  checkpointWhen: () => true,
});

export const JobDoc = defineDocFamily<JsonObject, null>({
  kind: "pol.job",
  version: 1,
  family: true,
  scope: "session",
  initial: () => ({}),
  checkpointWhen: () => true,
});
export const JobEvent = defineEntry<{ seq: number; kind: AgentEventRow["kind"]; at: number; payload: JsonObject }>("pol.job.event");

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
export type Change = { key: string; state?: Control; events: AgentEventRow[] };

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

export function createControl(storage: Storage) {
  const session = createSession(storage);
  const refs = new Map<string, Map<string, EntryId>>();
  const timelines = new Map<string, ConversationId>();

  async function decode(key: string, doc: JsonObject) {
    const timeline = doc.timeline as ConversationId;
    const state = structuredClone(doc.state as JsonObject);
    const catalog = new Map<string, EntryId>();
    const loaded = new Map<number, JsonObject>();
    async function read(id: number, kind: string) {
      if (!timeline) throw new Error("Missing Pi job timeline.");
      if (!loaded.has(id)) {
        const entry = (await storage.entry(timeline, id as EntryId, ctx))?.entry;
        if (!entry || entry.conversationId !== timeline || !JobEvent.is(entry)) throw new Error("Invalid Pi job reference.");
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

  async function load(): Promise<Map<string, Control>> {
    const rows = new Map<string, Control>();
    let cursor: Cursor | undefined;
    do {
      const page = await storage.scanDocuments(
        { scope: { kind: "session" }, kind: JobDoc.definition.kind, at: "current" },
        128,
        cursor,
        ctx,
      );
      for (const record of page.items) {
        const doc = await storage.document(record.id, "current", ctx);
        if (!record.key || !doc || doc.version !== 1) throw new Error("Unsupported Pi job document.");
        rows.set(record.key, await decode(record.key, doc.value));
      }
      cursor = page.next;
    } while (cursor);
    return rows;
  }

  async function events(key: string, after: number): Promise<AgentEventRow[]> {
    const conversationId = timelines.get(key);
    if (!conversationId) return [];
    let cursor: Cursor | undefined;
    const rows: AgentEventRow[] = [];
    do {
      const page = await storage.scanEntries({ conversationId, order: "descending" }, 128, cursor, ctx);
      for (const entry of page.items) {
        if (!JobEvent.is(entry) || entry.conversationId !== conversationId) throw new Error("Invalid Pi job timeline.");
        const { payload, ...event } = entry.data;
        if (event.seq <= after) return rows.reverse();
        rows.push({ ...event, data: JSON.stringify(payload) });
      }
      cursor = page.next;
    } while (cursor);
    return rows.reverse();
  }

  async function commit(changes: Change[]) {
    const saved = await session.commit(async (tx) => {
      const result = [];
      for (const { key, state, events } of changes) {
        if (!state) {
          await tx.retireDoc(JobDoc, key);
          continue;
        }
        const doc = await tx.doc(JobDoc, key, null);
        const timeline = (doc.timeline as ConversationId) ?? (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
        const catalog = new Map(refs.get(key));
        let seq = Number((doc.state as JsonObject | undefined)?.seq ?? 0);
        for (const event of events) {
          if (event.seq !== ++seq) throw new Error("Out of order Pi job event.");
          const { data, ...fields } = event;
          const entry = await tx.appendEntry(JobEvent, timeline, { data: { ...fields, payload: JSON.parse(data) } });
          index(event, entry.id, catalog);
        }
        if (state.seq !== seq) throw new Error("Stale Pi job state.");
        doc.timeline = timeline;
        const { value, used } = compact(state, catalog);
        doc.state = value;
        result.push({ key, timeline, catalog: used });
      }
      return result;
    }, ctx);
    for (const change of changes)
      if (!change.state) {
        timelines.delete(change.key);
        refs.delete(change.key);
      }
    for (const { key, timeline, catalog } of saved) {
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
    references,
    timelines: async (ids: string[]) =>
      new Map(
        ids.flatMap((id) => {
          const timeline = timelines.get(id);
          return timeline ? [[id, timeline] as const] : [];
        }),
      ),
    close: () => session.close(ctx),
  };
}
