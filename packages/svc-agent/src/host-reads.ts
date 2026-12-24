import { createHash } from "node:crypto";
import {
  archiveMaterialsUnit,
  defineCommands,
  type Infer,
  isPublicCalendarEvent,
  paginateEventItems,
  recordCodeMap,
  recordingBreaks,
  recordSlug,
  refused,
  resolveCityRef,
  resolveRecordSlug,
  s,
  shortCodeOfId,
  v02FromHeld,
} from "@pol/app-kit";
import { calendarFromHeld, publicEventCommands, publicEventIndex, publicEventReads } from "@pol/app-kit/kinds";
import { CITY_CARD_TYPE } from "@pol/contract/city";
import { foldDraft } from "@pol/contract/projection";
import type { Storage } from "@pol/host";
import { asObject } from "@pol/svc-kit";
import { decode, resolvePath, SEAT_STEP_TYPES } from "@pol/zu";
import type { AgentToolsService } from "./agent.ts";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { classifyStoredRecordScope } from "./record-scope.ts";

export const { commands: hostCommands, ownsRecord: requiresPublicProjection, needsDeviceAccess } = publicEventReads;

const eventTypes = ["ev/event", "ev/edit", "ev/hosts", "ev/review", "ev/trash", "ev/places", "sola/account", "sola/auto", "v02/link"];
const watched = [...eventTypes, CITY_CARD_TYPE, ...SEAT_STEP_TYPES, "city/role", "city/invite"];
const archiveWatched = [
  ...watched,
  "arc/item",
  "arc/file",
  "arc/deck",
  "arc/article",
  "arc/flip",
  "arc/mark",
  "arc/hide",
  "arc/edit",
  "arc/sharer",
  "arc/channel",
  "arc/connect",
  "tape/take",
  "tape/reel",
  "space/item",
  "live/report",
];

function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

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

interface HostEventChannelEntry {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly about: string;
  readonly by: string;
  readonly updated: number;
  readonly href: string;
}

interface HostPublicArchiveProjection {
  readonly version: string;
  readonly eventChannels: readonly HostEventChannelEntry[];
  readonly topicChannels: readonly {
    readonly id: string;
    readonly kind: "channel" | "set";
    readonly title: string;
    readonly about: string;
    readonly by: string;
    readonly updated: number;
    readonly href: string;
  }[];
  readonly materials: ReturnType<ReturnType<typeof archiveMaterialsUnit>["view"]> extends { resolve: (...a: never[]) => infer R }
    ? R extends { archiveMaterials: infer M }
      ? M
      : never
    : never;
  readonly takesByItemId: ReturnType<ReturnType<typeof archiveMaterialsUnit>["view"]> extends { resolve: (...a: never[]) => infer R }
    ? R extends { takesByItemId: infer T }
      ? T
      : never
    : never;
}

function createPublicArchiveReader(storage: Storage, city: string) {
  const versionOf = () => archiveWatched.map((type) => storage.catalog.version(city, type)).join(",");
  let cached: HostPublicArchiveProjection | undefined;
  return async (): Promise<HostPublicArchiveProjection | undefined> => {
    const at = storage.now();
    const before = versionOf();
    if (cached?.version === before) return cached;
    const { reader, queryMany } = createStorageCityReader(storage, city, at);
    let incomplete = false;
    const checked: typeof reader.query = async (query) => {
      const rows = await reader.query(query);
      if (rows.some((row) => row.header.body !== null && row.body === undefined)) incomplete = true;
      return rows;
    };
    const { view } = await loadFoldedCityView(storage, { query: checked, localQuery: checked }, city, city, city);
    if (incomplete || view.closed || !view.loaded) return undefined;
    const unit = archiveMaterialsUnit(city);
    const held = await queryMany(unit.reads);
    if (versionOf() !== before) return undefined;
    let state = unit.init();
    const draft = foldDraft();
    for (const rec of held) state = unit.apply(state, rec, draft);
    const resolved = unit.view(state).resolve(view, undefined, { publicOnly: true });
    const old = v02FromHeld(held, city);
    const here = (value: string) => resolveCityRef(view, old.here(value));
    const calendar = calendarFromHeld(held, view, old);
    const publicEvents = calendar
      .filter((e) => e.standing === "on" && !e.archived && isPublicCalendarEvent(e) && e.body.end > e.body.start)
      .sort((a, b) => b.body.end - a.body.end || a.ref.localeCompare(b.ref));
    const rawEventChans = publicEvents.map((ev) => ({ id: sha256Hex(here(ev.ref)), ref: here(ev.ref), ev }));
    const eventCodes = recordCodeMap(rawEventChans.map((c) => c.id));
    const eventChannels: HostEventChannelEntry[] = rawEventChans.map((c) => {
      const code = eventCodes.get(c.id) ?? shortCodeOfId(c.id);
      return {
        id: c.id,
        ref: c.ref,
        title: c.ev.body.title,
        about: c.ev.body.about ?? "",
        by: c.ev.host,
        updated: c.ev.at,
        href: `/archive/e/${recordSlug(c.ev.body.title, code)}`,
      };
    });
    const rawTopics = resolved.channels.filter((c) => c.kind === "topic" && c.public !== false);
    const topicCodes = recordCodeMap(rawTopics.map((c) => c.id));
    const topicChannels = rawTopics.map((c) => {
      const code = topicCodes.get(c.id) ?? shortCodeOfId(c.id);
      return {
        id: c.id,
        kind: "channel" as const,
        title: c.title,
        about: "",
        by: city,
        updated: c.at,
        href: `/archive/c/${recordSlug(c.title, code)}`,
      };
    });
    cached = {
      version: before,
      eventChannels,
      topicChannels,
      materials: resolved.archiveMaterials,
      takesByItemId: resolved.takesByItemId,
    };
    return cached;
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
const archiveChannelsArgs = s.object({
  kind: s.optional(s.oneOf("channel", "set", "event")),
  query: s.optional(s.string(256)),
  by: s.optional(s.string(128)),
  owner: s.optional(s.text(128)),
  limit: s.optional(s.int()),
  cursor: s.optional(s.string(256)),
});
const archiveChannelSummary = s.object({
  id: s.string(),
  ref: s.string(),
  kind: s.string(),
  title: s.string(),
  about: s.string(),
  by: s.string(),
  href: s.string(),
  count: s.int(),
  updated: s.int(),
});
const archiveChannelsResult = s.object({
  count: s.int(),
  channels: s.array(archiveChannelSummary),
  nextCursor: s.optional(s.string()),
});
const archiveMaterialsArgs = s.object({
  event: s.doc(s.text(600), "Exact event reference from events.list, Archive event ID, or Archive event slug"),
  limit: s.optional(s.int()),
  cursor: s.optional(s.string(256)),
});
const archiveMaterialEntry = s.object({
  kind: s.string(),
  title: s.string(),
  href: s.string(),
  ref: s.string(),
  updated: s.int(),
  recording: s.optional(s.string()),
  audio: s.optional(s.boolean()),
  transcript: s.optional(s.boolean()),
  breaks: s.optional(s.array(s.object({ startMs: s.int(), endMs: s.int() }))),
  hasArticle: s.boolean(),
  incomplete: s.boolean(),
});
const archiveMaterialsResult = s.object({
  event: s.string(),
  title: s.string(),
  href: s.string(),
  count: s.int(),
  nextCursor: s.optional(s.string()),
  items: s.array(archiveMaterialEntry),
});
const archiveIndexArgs = s.object({
  channel: s.optional(s.string(600)),
  event: s.optional(s.string(600)),
  kind: s.optional(s.string(64)),
  query: s.optional(s.string(256)),
  limit: s.optional(s.int()),
  cursor: s.optional(s.string(256)),
});
const archiveIndexEntry = s.object({
  id: s.string(),
  ref: s.string(),
  kind: s.string(),
  workKind: s.string(),
  title: s.string(),
  excerpt: s.string(),
  eventRef: s.optional(s.string()),
  eventTitle: s.optional(s.string()),
  updated: s.int(),
});
const archiveIndexResult = s.object({
  count: s.int(),
  items: s.array(archiveIndexEntry),
  channelId: s.optional(s.string()),
  snapshot: s.text(),
  syncing: s.boolean(),
  hasMore: s.boolean(),
  nextCursor: s.optional(s.text()),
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

function resolveEventChannel(keyRaw: string, eventChannels: readonly HostEventChannelEntry[]): HostEventChannelEntry | undefined {
  const key = keyRaw.trim();
  if (!key) return undefined;
  const direct = eventChannels.find((c) => c.ref === key || c.id === key || c.href === key || c.href.endsWith(`/${key}`));
  if (direct) return direct;
  const slugMatch = /\/archive\/e\/([a-zA-Z0-9_-]+)(?=$|[^a-zA-Z0-9_-])/i.exec(key)?.[1] ?? key;
  const codes = recordCodeMap(eventChannels.map((c) => c.id));
  return resolveRecordSlug(
    slugMatch,
    eventChannels,
    (c) => c.id,
    (c) => c.title,
    codes,
  );
}

function publicArchiveCommands(storage: Storage, city: string) {
  const readProjection = createPublicArchiveReader(storage, city);
  return defineCommands<
    {
      list: Infer<typeof archiveListArgs>;
      show: Infer<typeof archiveShowArgs>;
      channels: Infer<typeof archiveChannelsArgs>;
      materials: Infer<typeof archiveMaterialsArgs>;
      index: Infer<typeof archiveIndexArgs>;
    },
    {
      list: Infer<typeof archiveListResult>;
      show: Infer<typeof archiveShowResult>;
      channels: Infer<typeof archiveChannelsResult>;
      materials: Infer<typeof archiveMaterialsResult>;
      index: Infer<typeof archiveIndexResult>;
    }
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
    channels: {
      doc: "List public Archive channels, collections, and event shelves on Host without a cloud computer.",
      effect: "read",
      args: archiveChannelsArgs,
      ret: archiveChannelsResult,
      async run(args) {
        const snap = await readProjection();
        if (!snap) return refused("unavailable", "Public Archive projection is unavailable.");
        const countsByEvent = new Map<string, number>();
        const countsByTopic = new Map<string, number>();
        for (const m of snap.materials) {
          if (m.eventRef) countsByEvent.set(m.eventRef, (countsByEvent.get(m.eventRef) ?? 0) + 1);
          for (const t of m.topicRefs ?? []) countsByTopic.set(t, (countsByTopic.get(t) ?? 0) + 1);
        }
        let rows = [
          ...snap.eventChannels.map((c) => ({
            id: c.id,
            ref: c.ref,
            kind: "event" as const,
            title: c.title,
            about: c.about,
            by: c.by,
            href: c.href,
            count: countsByEvent.get(c.ref) ?? 0,
            updated: c.updated,
          })),
          ...snap.topicChannels.map((c) => ({
            id: c.id,
            ref: c.id,
            kind: c.kind,
            title: c.title,
            about: c.about,
            by: c.by,
            href: c.href,
            count: countsByTopic.get(c.id) ?? 0,
            updated: c.updated,
          })),
        ];
        if (args.kind !== undefined) rows = rows.filter((r) => r.kind === args.kind);
        const author = args.by?.trim() || args.owner?.trim();
        if (author) rows = rows.filter((r) => r.by === author);
        const needle = args.query?.trim().toLowerCase();
        if (needle) rows = rows.filter((r) => r.title.toLowerCase().includes(needle) || r.about.toLowerCase().includes(needle));
        rows.sort((a, b) => b.updated - a.updated || a.id.localeCompare(b.id));
        const page = paginateEventItems(rows, Math.max(1, Math.min(50, args.limit ?? 20)), args.cursor);
        return {
          ok: true,
          data: {
            count: page.items.length,
            channels: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    },
    materials: {
      doc: "Inspect one public event's recordings, slides, original pictures, and existing articles directly on Host.",
      effect: "read",
      args: archiveMaterialsArgs,
      ret: archiveMaterialsResult,
      async run(args) {
        const snap = await readProjection();
        if (!snap) return refused("unavailable", "Public Archive projection is unavailable.");
        const channel = resolveEventChannel(args.event, snap.eventChannels);
        if (!channel) return refused("not_found", "Event not found.");
        const mats = snap.materials.filter((m) => m.eventRef === channel.ref).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
        const codes = recordCodeMap(mats.map((m) => m.id));
        const page = paginateEventItems(mats, Math.max(1, Math.min(50, args.limit ?? 24)), args.cursor);
        return {
          ok: true,
          data: {
            event: channel.ref,
            title: channel.title,
            href: channel.href,
            count: mats.length,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            items: page.items.map((m) => {
              const take = snap.takesByItemId.get(m.id);
              const parts = take?.body.parts ?? [];
              const breaks = take ? [...recordingBreaks(parts)] : [];
              const code = codes.get(m.id) ?? shortCodeOfId(m.id);
              return {
                kind: m.workKind,
                title: m.title,
                href: `/archive/m/${recordSlug(m.title, code)}`,
                ref: m.ref,
                updated: m.at,
                ...(take ? { recording: m.ref, audio: parts.length > 0, transcript: Boolean(m.tapeTextCid || m.fullText), breaks } : {}),
                hasArticle: m.workKind === "recap" || m.workKind === "article" || Boolean(m.article?.articles.length),
                incomplete: m.reelState === "recording" || breaks.length > 0,
              };
            }),
          },
        };
      },
    },
    index: {
      doc: "Discover visible public Archive materials on Host without bodies.",
      effect: "read",
      args: archiveIndexArgs,
      ret: archiveIndexResult,
      async run(args) {
        const snap = await readProjection();
        if (!snap) return refused("unavailable", "Public Archive projection is unavailable.");
        let list = [...snap.materials];
        const chanKey = args.event?.trim() || args.channel?.trim();
        let resolvedChannelId: string | undefined;
        if (chanKey) {
          const evChan = resolveEventChannel(chanKey, snap.eventChannels);
          if (evChan) {
            resolvedChannelId = evChan.id;
            list = list.filter((m) => m.eventRef === evChan.ref);
          } else {
            resolvedChannelId = chanKey;
            list = list.filter((m) => m.channelRef === chanKey || m.eventRef === chanKey || (m.topicRefs ?? []).includes(chanKey));
          }
        }
        const kindFilter = args.kind?.trim().toLowerCase();
        if (kindFilter) list = list.filter((m) => m.kind.toLowerCase() === kindFilter || m.workKind.toLowerCase() === kindFilter);
        const needle = args.query?.trim().toLowerCase();
        if (needle) {
          list = list.filter((m) =>
            [m.title, m.excerpt, m.eventTitle ?? "", ...m.tags].some((part) => part.toLowerCase().includes(needle)),
          );
        }
        list.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
        const page = paginateEventItems(list, Math.max(1, Math.min(50, args.limit ?? 20)), args.cursor);
        return {
          ok: true,
          data: {
            count: page.items.length,
            items: page.items.map((m) => ({
              id: m.id,
              ref: m.ref,
              kind: m.kind,
              workKind: m.workKind,
              title: m.title,
              excerpt: m.excerpt,
              ...(m.eventRef ? { eventRef: m.eventRef } : {}),
              ...(m.eventTitle ? { eventTitle: m.eventTitle } : {}),
              updated: m.at,
            })),
            ...(resolvedChannelId ? { channelId: resolvedChannelId } : {}),
            snapshot: snap.version,
            syncing: false,
            hasMore: page.nextCursor !== undefined,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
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
