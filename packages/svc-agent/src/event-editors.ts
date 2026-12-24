import { groupBy, isAccountHost, parseAssistantRoster, resolveCityDid } from "@pol/app-kit";
import type { EventEntry } from "@pol/svc-kit/archive-materials";
import { type EditorialScan, recapCandidates, recapVersion } from "./recap-sources.ts";
import type { AgentStore } from "./store.ts";

export type { EventEntry };

export interface EditorialEvent {
  readonly event: string;
  readonly title: string;
  readonly end: number;
  readonly owner?: string;
  readonly items: readonly EventEntry[];
}

export async function editorialEvents(opts: EditorialScan & { readonly event?: string }): Promise<readonly EditorialEvent[]> {
  return (await editorialBatch(opts))?.events ?? [];
}

export async function editorialBatch(opts: EditorialScan & { readonly event?: string }) {
  const snapshot = await recapCandidates({ ...opts, cityEditorial: true, manual: false, review: true, delay: 0 }, { event: opts.event });
  if (!snapshot || snapshot.version !== recapVersion(opts.storage, opts.city)) return;
  const { view, here, events, items } = snapshot;
  const byEvent = groupBy(items, (item) => item.ref);
  const coordinators = new Set(view.holders.coordinator);
  const rows = events
    .filter((row) => !opts.event || here(row.ref) === opts.event)
    .map(({ ref, host, hosts, body }) => {
      const event = here(ref);
      const eligible = new Set<string>();
      for (const entry of hosts ?? [host]) {
        if (!isAccountHost(entry)) continue;
        const did = resolveCityDid(view, entry);
        if (did !== opts.city && (opts.is?.(did, "coordinator") ?? coordinators.has(did))) eligible.add(did);
      }
      const owner = eligible.size === 1 ? eligible.values().next().value : undefined;
      return { event, title: body.title, end: body.end, ...(owner ? { owner } : {}), items: byEvent.get(event) ?? [] };
    });
  return { events: rows, prepare: snapshot.prepare };
}

export function primaryEditor(store: AgentStore, city: string, owner: string): string | undefined {
  if (owner === city || !isAccountHost(owner)) return;
  const roster = parseAssistantRoster(store.rosters.read({ city, owner }).state);
  if (!roster) return;
  const main = roster.main || "demos";
  const bot = roster.bots.find((entry) => entry.id === main);
  if (bot?.removed || (!bot && main !== "demos")) return;
  if (!roster.main && roster.bots.some((entry) => !entry.removed && entry.id !== "demos")) return;
  return main;
}
