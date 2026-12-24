import type { ValueMap } from "@pol/zu";
import type { DemosEventItem, DemosTaskDetail, DemosTurnEntry } from "../src/model.ts";
import {
  isAgentViewPayload,
  legacyEventToEntry,
  legacyGetToView,
  type RemoteAgentGetPayload,
  type RemoteAgentViewPayload,
} from "../src/remote.ts";

export function eventsToEntries(events: readonly DemosEventItem[]): readonly DemosTurnEntry[] {
  const byId = new Map<number, DemosTurnEntry>();
  for (const ev of events) {
    const entry = legacyEventToEntry(ev);
    if (entry) byId.set(entry.entryId, entry);
  }
  return [...byId.values()].sort((a, b) => a.entryId - b.entryId);
}

export function withEntries<T extends Omit<DemosTaskDetail, "entries"> & { readonly entries?: readonly DemosTurnEntry[] | undefined }>(
  task: T,
): Omit<T, "entries"> & { readonly entries?: readonly DemosTurnEntry[] } {
  if (task.entries && task.entries.length > 0) return { ...task, entries: task.entries };
  const { entries: _entries, ...rest } = task;
  if (task.events.length === 0) return rest;
  return { ...rest, entries: eventsToEntries(task.events) };
}

export function viewFromGet(jobId: string, remote: Omit<RemoteAgentGetPayload, "job"> & { readonly job?: string }): RemoteAgentViewPayload {
  return legacyGetToView(jobId, remote);
}

export function adaptAgentView<I extends Record<string, unknown> = ValueMap>(
  handler: (call: string, input: I) => unknown,
): (call: string, input: I) => Promise<ValueMap> {
  return async (call, input) => {
    if (call === "view") {
      const direct = await handler("view", input);
      if (isAgentViewPayload(direct)) return direct as unknown as ValueMap;
      const after = input.fromEntryId !== undefined ? Number(input.fromEntryId) : 0;
      const legacy = await handler("get", { ...input, after } as I);
      if (
        legacy &&
        typeof legacy === "object" &&
        "state" in legacy &&
        "events" in legacy &&
        Array.isArray((legacy as { events?: unknown }).events)
      ) {
        const rec = legacy as Record<string, unknown>;
        const job = typeof rec.job === "string" ? rec.job : String(input.job ?? "");
        const typed = legacy as RemoteAgentGetPayload;
        const events = after > 0 ? typed.events.filter((ev) => Number(ev.seq) > after) : typed.events;
        return legacyGetToView(job, { ...typed, events }) as unknown as ValueMap;
      }
      return (legacy ?? {}) as ValueMap;
    }
    return (await handler(call, input)) as ValueMap;
  };
}
