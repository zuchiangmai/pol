import {
  blobSchema,
  EMPTY_PATHS,
  entriesOf,
  eventHeldUnit,
  type HeldRecord,
  type Infer,
  type Item,
  isReading,
  latest,
  type Paths,
  record,
  retractPath,
  s,
  type Unit,
} from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import {
  grantKey,
  parseSocialEntity,
  parseSocialGrant,
  SOCIAL_ENTITY_TYPE,
  SOCIAL_GRANT_TYPE,
  type SocialEntityVersion,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import type { ExternalReceipt, MediaAttachment, MediaOrigin, PublishedNote, SocialGrantEntry } from "./model.ts";

const MediaItemBody = s.object({
  cid: s.string(200),
  mime: s.string(80),
  alt: s.optional(s.string(1000)),
  origin: s.optional(s.oneOf("archive", "pod", "local")),
  fromRef: s.optional(s.string(600)),
  posterCid: s.optional(s.string(200)),
  posterMime: s.optional(s.string(80)),
  durationMs: s.optional(s.int()),
  width: s.optional(s.int()),
  height: s.optional(s.int()),
  size: s.optional(s.int()),
  blob: s.optional(blobSchema),
});

const ReceiptBody = s.object({
  platform: s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads"),
  id: s.string(300),
  url: s.string(2000),
  handle: s.optional(s.string(200)),
  owner: s.optional(s.oneOf("me", "city", "delegated")),
  holder: s.optional(s.string(256)),
});

const GrantBody = s.object({
  platform: s.oneOf("bsky", "farcaster", "x", "ins", "fb", "threads"),
  holder: s.string(256),
  account: s.string(256),
  handle: s.optional(s.string(200)),
  name: s.optional(s.string(500)),
  shared: s.boolean(),
  members: s.optional(s.array(s.string(256), 100)),
  roles: s.optional(s.array(s.oneOf("coordinator", "curator"), 4)),
});

export const Grants = record(SOCIAL_GRANT_TYPE, GrantBody);

const NoteBody = s.object({
  text: s.optional(s.string(20_000)),
  segments: s.array(s.string(5000), 25),
  media: s.optional(s.array(MediaItemBody, 20)),
  receipts: s.optional(s.array(ReceiptBody, 10)),
  event: s.optional(s.string(600)),
  from: s.optional(s.array(s.string(600), 40)),
});

type NoteRecord = Infer<typeof NoteBody>;
export const Notes = record("post/note", NoteBody);

function toPublishedNote(item: Item<NoteRecord>): PublishedNote {
  const media: MediaAttachment[] = (item.body.media ?? []).map((m) => ({
    cid: m.cid,
    mime: m.mime,
    ...(m.alt !== undefined ? { alt: m.alt } : {}),
    ...(m.origin !== undefined ? { origin: m.origin as MediaOrigin } : {}),
    ...(m.fromRef !== undefined ? { fromRef: m.fromRef } : {}),
    ...(m.posterCid !== undefined ? { posterCid: m.posterCid } : {}),
    ...(m.posterMime !== undefined ? { posterMime: m.posterMime } : {}),
    ...(m.durationMs !== undefined ? { durationMs: m.durationMs } : {}),
    ...(m.width !== undefined ? { width: m.width } : {}),
    ...(m.height !== undefined ? { height: m.height } : {}),
    ...(m.size !== undefined ? { size: m.size } : {}),
  }));
  const receipts: ExternalReceipt[] = (item.body.receipts ?? []).map((r) => ({
    platform: r.platform as SocialPlatform,
    id: r.id,
    url: r.url,
    ...(r.handle !== undefined ? { handle: r.handle } : {}),
    ...(r.owner === "me" || r.owner === "city" || r.owner === "delegated" ? { owner: r.owner } : {}),
    ...(r.owner === "delegated" && r.holder !== undefined ? { holder: r.holder } : {}),
  }));
  return {
    key: item.key,
    cid: item.cid,
    by: item.by,
    at: item.at,
    pending: item.pending,
    segments: item.body.segments,
    media,
    receipts,
    ...(item.body.event !== undefined ? { event: item.body.event } : {}),
    ...(item.body.from !== undefined && item.body.from.length > 0 ? { from: item.body.from } : {}),
  };
}

/** Pure order-invariant fold over `post/note` records in `city`. */
export function postNotesUnit(city: string): Unit<Paths<HeldRecord>, readonly PublishedNote[]> {
  return {
    key: "post.notes",
    reads: [{ to: city, type: "post/note" }],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "post/note") return state;
      if (isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const notes: PublishedNote[] = [];
      for (const entry of entriesOf(state)) {
        const parsed = Notes.parse(entry.value);
        if (parsed) notes.push(toPublishedNote(parsed));
      }
      return notes.sort((a, b) => b.at - a.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    },
  };
}

type NoteKeyState = "live" | "removed";

/**
 * Pure order-invariant fold over every `post/note` version in `city`, removals included: which keys each author
 * holds, and which they took down. A tombstone stays the winner of its path (`latest`), so read-back can tell a
 * receipt the person removed from one never written, and neither brings it back nor writes it again.
 */
export function postNoteKeysUnit(city: string): Unit<Paths<true>, Readonly<Record<string, NoteKeyState>>> {
  return {
    key: "post.note-keys",
    reads: [{ to: city, type: "post/note", all: true }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== "post/note") return state;
      if (rec.body !== undefined && isReading({ by: rec.header.by, body: rec.body }, city)) return state;
      return latest(state, rec, () => true, draft);
    },
    retract: retractPath,
    view(state) {
      const out: Record<string, NoteKeyState> = {};
      for (const entry of state.values()) out[noteKeyOf(entry.by, entry.key)] = entry.value === undefined ? "removed" : "live";
      return out;
    },
  };
}

/** The name `postNoteKeysUnit` gives an author's key. */
export function noteKeyOf(by: string, key: string): string {
  return `${by}\u0000${key}`;
}

/** Pure order-invariant fold over active `social/grant` records in `city`. */
export function socialGrantsUnit(city: string): Unit<Paths<HeldRecord>, readonly SocialGrantEntry[]> {
  return {
    key: "post.social-grants",
    reads: [{ to: city, type: SOCIAL_GRANT_TYPE }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== SOCIAL_GRANT_TYPE) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const grants: SocialGrantEntry[] = [];
      for (const entry of entriesOf(state)) {
        const parsedRecord = Grants.parse(entry.value);
        if (!parsedRecord) continue;
        const parsed = parseSocialGrant(parsedRecord.body as Readonly<Record<string, unknown>>);
        if (!parsed || parsedRecord.key !== grantKey(parsed.platform, parsed.holder, parsed.account)) continue;
        grants.push({
          key: parsedRecord.key,
          cid: parsedRecord.cid,
          by: parsedRecord.by,
          at: parsedRecord.at,
          pending: parsedRecord.pending,
          platform: parsed.platform,
          holder: parsed.holder,
          account: parsed.account,
          ...(parsed.handle !== undefined ? { handle: parsed.handle } : {}),
          ...(parsed.name !== undefined ? { name: parsed.name } : {}),
          shared: parsed.shared,
          members: parsed.members,
          roles: parsed.roles,
        });
      }
      return grants.sort(
        (a, b) => b.at - a.at || (a.cid < b.cid ? 1 : a.cid > b.cid ? -1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
      );
    },
  };
}

/** Pure order-invariant fold over `social/entity` records in `city`: every signed version, resolved against the city's coordinators later. */
export function socialEntitiesUnit(city: string): Unit<Paths<HeldRecord>, readonly SocialEntityVersion[]> {
  return {
    key: "post.social-entities",
    reads: [{ to: city, type: SOCIAL_ENTITY_TYPE }],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || rec.header.type !== SOCIAL_ENTITY_TYPE) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state) {
      const out: SocialEntityVersion[] = [];
      for (const entry of entriesOf(state)) {
        const { body } = entry.value;
        if (!body || typeof body !== "object" || Array.isArray(body) || body instanceof Uint8Array) continue;
        const entity = parseSocialEntity(body as Readonly<Record<string, unknown>>);
        if (entity) out.push({ key: entry.key, by: entry.by, at: entry.at, cid: entry.cid, pending: entry.pending, entity });
      }
      return out.sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    },
  };
}

/** Validates raw `social/grant` records against current city membership and resolves newest grant per account. */
export function resolveSocialGrants(entries: readonly SocialGrantEntry[], city: CityView): readonly SocialGrantEntry[] {
  if (!city.did) return [];
  const winners = new Map<string, SocialGrantEntry>();
  for (const entry of entries) {
    const signerValid =
      entry.holder === city.did
        ? city.holders.coordinator.includes(entry.by)
        : entry.by === entry.holder && city.residents.includes(entry.by);
    if (!signerValid) continue;
    const id = `${entry.platform}\u0000${entry.holder}\u0000${entry.account}`;
    const prev = winners.get(id);
    if (!prev || entry.at > prev.at || (entry.at === prev.at && entry.cid > prev.cid)) {
      winners.set(id, entry);
    }
  }
  return [...winners.values()].filter((g) => g.shared && (g.members.length > 0 || g.roles.length > 0));
}

/** The city's event records 发布 reads its events from (calendarFromHeld), under its own key. */
export function postEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "post.events");
}
