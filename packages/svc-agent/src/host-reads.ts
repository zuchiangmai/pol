import { defineCommands, type Infer, refused, s } from "@pol/app-kit";
import { calendarFromHeld, publicEventCommands, publicEventIndex, publicEventReads } from "@pol/app-kit/kinds";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import type { Storage } from "@pol/host";
import { asObject } from "@pol/svc-kit";
import { decode, resolvePath, SEAT_STEP_TYPES } from "@pol/zu";
import type { AgentToolsService } from "./agent.ts";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { classifyStoredRecordScope } from "./record-scope.ts";

export const { commands: hostCommands, ownsRecord: requiresPublicProjection, needsDeviceAccess } = publicEventReads;

const eventTypes = ["ev/event", "ev/edit", "ev/hosts", "ev/review", "ev/trash", "ev/places", "sola/account", "sola/auto", "v02/link"];
const watched = [...eventTypes, CITY_CARD_TYPE, ...SEAT_STEP_TYPES, "city/role", "city/invite"];
export function createPublicCalendarReader(storage: Storage, city: string) {
  const version = () => watched.map((type) => storage.catalog.version(city, type)).join(",");
  let cached: { version: string; events: ReturnType<typeof publicEventIndex> } | undefined;
  return async () => {
    const at = storage.now();
    const before = version();
    const current = () => version() === before;
    if (cached?.version === before) return { at, events: cached.events, current };
    const { reader, queryMany } = createStorageCityReader(storage, "", at);
    let incomplete = false;
    const checkedQuery: typeof reader.query = async (query) => {
      const rows = await reader.query(query);
      if (rows.some((row) => row.header.body !== null && row.body === undefined)) incomplete = true;
      return rows;
    };
    const { view } = await loadFoldedCityView(storage, { query: checkedQuery, localQuery: checkedQuery }, city, "", city);
    if (incomplete || view.closed || !view.loaded) return;
    const held = await queryMany(eventTypes.map((type) => ({ to: city, type, ...(type === "v02/link" ? { by: city } : {}) })));
    if (held.some((r) => r.body === undefined) || !current()) return;
    const events = publicEventIndex(calendarFromHeld(held, view));
    cached = { version: before, events };
    return { at, events, current };
  };
}

interface PublicArchiveItem {
  readonly id: string;
  readonly by: string;
  readonly key: string;
  readonly kind: string;
  readonly title: string;
  readonly desc: string;
  readonly text: string;
  readonly url: string;
  readonly tags: readonly string[];
  readonly at: number;
}

const archiveListArgs = s.object({
  query: s.optional(s.string(200)),
  kind: s.optional(s.string(40)),
  limit: s.optional(s.int()),
});
const archiveShowArgs = s.object({
  item: s.doc(s.text(512), "Archive item id (authorDid~key) or key."),
});
const archiveSummary = {
  id: s.string(),
  by: s.string(),
  key: s.string(),
  kind: s.string(),
  title: s.string(),
  desc: s.string(),
  url: s.string(),
  tags: s.array(s.string()),
  at: s.int(),
};
const archiveListResult = s.object({
  total: s.int(),
  items: s.array(s.object(archiveSummary)),
});
const archiveShowResult = s.object({
  ...archiveSummary,
  text: s.string(),
});

function listPublicArchiveItems(storage: Storage, city: string): PublicArchiveItem[] {
  const out: PublicArchiveItem[] = [];
  for (const holder of storage.holders({ to: city, type: "arc/item", includePrivate: false })) {
    const keys = new Set<string>();
    for (const row of holder.select({ to: city, type: "arc/item", includePrivate: false })) {
      keys.add(row.header.key);
    }
    for (const key of keys) {
      const top = resolvePath(holder.atPath("arc/item", key), storage.lookup).current[0];
      if (!top || top.header.body === null || top.header.to !== city) continue;
      const bytes = holder.getBody(top.header.body);
      if (!bytes) continue;
      let decoded: unknown;
      try {
        decoded = decode(bytes);
      } catch {
        continue;
      }
      const body = asObject(decoded);
      if (!body) continue;
      const scope = classifyStoredRecordScope(storage, { by: holder.did, type: "arc/item", key, city, body });
      if (scope.readers !== "public") continue;
      const title = typeof body.title === "string" ? body.title : "";
      const text = typeof body.text === "string" ? body.text : "";
      const desc = typeof body.desc === "string" ? body.desc : "";
      const url = typeof body.url === "string" ? body.url : "";
      const kind = typeof body.kind === "string" ? body.kind : "text";
      const tags = Array.isArray(body.tags) ? body.tags.filter((t): t is string => typeof t === "string") : [];
      out.push({
        id: `${holder.did}~${key}`,
        by: holder.did,
        key,
        kind,
        title,
        desc,
        text,
        url,
        tags,
        at: Number(top.header.at),
      });
    }
  }
  return out.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
}

function publicArchiveCommands(storage: Storage, city: string) {
  return defineCommands<
    { list: Infer<typeof archiveListArgs>; show: Infer<typeof archiveShowArgs> },
    { list: Infer<typeof archiveListResult>; show: Infer<typeof archiveShowResult> }
  >({
    list: {
      doc: "List public Archive items (transcripts, notes, links) on Host without a cloud computer. Private items are never returned here; use search_records for your own private Archive items.",
      effect: "read",
      args: archiveListArgs,
      ret: archiveListResult,
      async run(args) {
        const limit = Math.max(1, Math.min(50, args.limit ?? 20));
        const needle = args.query?.trim().toLowerCase() ?? "";
        const kindFilter = args.kind?.trim().toLowerCase() ?? "";
        const rows = listPublicArchiveItems(storage, city).filter((item) => {
          if (kindFilter && item.kind.toLowerCase() !== kindFilter) return false;
          if (!needle) return true;
          return [item.title, item.desc, item.text, item.key, ...item.tags].some((part) => part.toLowerCase().includes(needle));
        });
        return {
          ok: true,
          data: {
            total: rows.length,
            items: rows.slice(0, limit).map(({ text: _text, ...summary }) => summary),
          },
        };
      },
    },
    show: {
      doc: "Read one public Archive item by id (authorDid~key) or key on Host without a cloud computer.",
      effect: "read",
      args: archiveShowArgs,
      ret: archiveShowResult,
      async run(args) {
        const needle = args.item.trim();
        const matches = listPublicArchiveItems(storage, city).filter((item) => item.id === needle || item.key === needle);
        const found = matches.length === 1 ? matches[0] : undefined;
        if (!found) return refused("not_found", "No matching public Archive item. Use archive.list or search_records.");
        return { ok: true, data: found };
      },
    },
  });
}

export function registerPublicReads(service: AgentToolsService, storage: Storage, city: string) {
  const commands = publicEventCommands(createPublicCalendarReader(storage, city));
  for (const [name, command] of Object.entries(commands)) {
    service.register({ plugin: "events", name: `events_${name}`, who: "resident", capability: "records", command, publicRead: true });
  }
  const archive = publicArchiveCommands(storage, city);
  for (const [name, command] of Object.entries(archive)) {
    service.register({ plugin: "archive", name: `archive_${name}`, who: "resident", capability: "records", command, publicRead: true });
  }
}
