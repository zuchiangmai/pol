import {
  type ArchiveChannel,
  ArchiveCredits,
  type ArchiveCreditUpdate,
  type ArchiveItem,
  archiveItems,
  type CityView,
  calendarOf,
  type DecisionBody,
  Decisions,
  EMPTY_PATHS,
  type EventBody,
  Edits as EventEdits,
  type EventRecords,
  Events,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  Hidden,
  HostLists,
  type HostsBody,
  IntakeGrants,
  type Item,
  isReading,
  Joins,
  LINK_TYPE,
  LiveHides,
  type LiveReport,
  LiveReports,
  latest,
  Marks,
  type Material,
  Materials,
  type Paths,
  type PostNoteItem,
  PostNotes,
  type RealRecord,
  type Reel,
  Reels,
  Reviews,
  retractPath,
  Seen,
  type SeenBody,
  type SelfCheckinBody,
  SelfCheckins,
  type SpaceItemBody,
  SpaceItems,
  seasonRefsOf,
  type Take,
  Takes,
  Trash,
  type TrashBody,
  type Unit,
  type V02Archive,
  type V02Held,
  VisitorPolicy,
  v02ArchiveOf,
} from "@pol/app-kit";
import type { ArcMarkTo } from "./model.ts";
import {
  Articles,
  type ArtRecord,
  AutoCollects,
  type AutoRecord,
  Channels,
  Comments,
  Connects,
  type DeckRecord,
  Decks,
  type Edit,
  Edits,
  type FlipRecord,
  Flips,
  type OrderRecord,
  Orders,
  Sharers,
  Translations,
  type TrRecord,
} from "./records.ts";

export interface ArchiveSlice {
  readonly channels: readonly Item<ArchiveChannel>[];
  readonly items: readonly ArchiveItem[];
  readonly files: readonly Item<FileMaterial>[];
  readonly decks: readonly Item<DeckRecord>[];
  readonly flips: readonly Item<FlipRecord>[];
  readonly trs: readonly Item<TrRecord>[];
  readonly arts: readonly Item<ArtRecord>[];
  readonly connects: readonly Item<{ readonly chan: string; readonly to: string; readonly off?: boolean | undefined }>[];
  readonly autos: readonly Item<AutoRecord>[];
  readonly orders: readonly Item<OrderRecord>[];
  readonly edits: readonly Item<Edit>[];
  readonly credits: readonly ArchiveCreditUpdate[];
  readonly sharers: readonly Item<{
    readonly sharer: { readonly by?: string | undefined; readonly who?: string | undefined; readonly url?: string | undefined };
  }>[];
  readonly marks: readonly Item<{ readonly to: ArcMarkTo }>[];
  readonly hides: readonly Item<object>[];
  readonly comments: readonly Item<{ readonly item: string; readonly text: string }>[];
  readonly takes: readonly Take[];
  readonly reels: readonly Reel[];
  readonly spaces: readonly Item<SpaceItemBody>[];
  readonly reports: readonly LiveReport[];
  readonly liveHides: readonly Item<object>[];
  readonly postNotes: readonly PostNoteItem[];
  readonly v02: V02Archive;
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly seasonRefs?: (city: CityView) => ReadonlySet<string>;
}

type ArchiveEntry =
  | { readonly tag: "v02"; readonly held: V02Held }
  | { readonly tag: "channel"; readonly item: ArchiveSlice["channels"][number] }
  | { readonly tag: "item"; readonly item: Item<Material> }
  | { readonly tag: "file"; readonly item: Item<FileMaterial> }
  | { readonly tag: "connect"; readonly item: ArchiveSlice["connects"][number] }
  | { readonly tag: "auto"; readonly item: Item<AutoRecord> }
  | { readonly tag: "order"; readonly item: Item<OrderRecord> }
  | { readonly tag: "edit"; readonly item: Item<Edit> }
  | { readonly tag: "credit"; readonly item: ArchiveCreditUpdate }
  | { readonly tag: "sharer"; readonly item: ArchiveSlice["sharers"][number] }
  | { readonly tag: "mark"; readonly item: Item<{ readonly to: ArcMarkTo }> }
  | { readonly tag: "hide"; readonly item: Item<object> }
  | { readonly tag: "comment"; readonly item: ArchiveSlice["comments"][number] }
  | { readonly tag: "take"; readonly item: Take }
  | { readonly tag: "reel"; readonly item: Reel }
  | { readonly tag: "space"; readonly item: Item<SpaceItemBody> }
  | { readonly tag: "report"; readonly item: LiveReport }
  | { readonly tag: "liveHide"; readonly item: Item<object> }
  | { readonly tag: "postNote"; readonly item: PostNoteItem }
  | { readonly tag: "deck"; readonly item: Item<DeckRecord> }
  | { readonly tag: "flip"; readonly item: Item<FlipRecord> }
  | { readonly tag: "tr"; readonly item: Item<TrRecord> }
  | { readonly tag: "art"; readonly item: Item<ArtRecord> }
  | { readonly tag: "event"; readonly item: Item<EventBody> }
  | { readonly tag: "join"; readonly item: Item<object> }
  | { readonly tag: "seen"; readonly item: Item<SeenBody> }
  | { readonly tag: "checkin"; readonly item: Item<SelfCheckinBody> }
  | { readonly tag: "decision"; readonly item: Item<DecisionBody> }
  | { readonly tag: "review"; readonly item: Item<{ readonly ok: boolean; readonly why?: string }> }
  | { readonly tag: "eventEdit"; readonly item: Item<EventBody> }
  | { readonly tag: "hosts"; readonly item: Item<HostsBody> }
  | { readonly tag: "trash"; readonly item: Item<TrashBody> }
  | { readonly tag: "grant"; readonly item: Item<{ on: boolean; key?: string }> }
  | { readonly tag: "policy"; readonly item: Item<{ allowVisitors: boolean }> };

function isRelevant(type: string): boolean {
  return (
    type.startsWith("arc/") ||
    type.startsWith("ev/") ||
    type.startsWith("tape/") ||
    type === "space/item" ||
    type === "live/report" ||
    type === "live/hide" ||
    type === "post/note" ||
    type === "sola/auto" ||
    type === LINK_TYPE
  );
}

function toV02Held(record: HeldRecord): V02Held {
  const { header, body } = record;
  return {
    cid: record.cid.toString(),
    header: {
      type: header.type,
      by: header.by,
      ...(header.to === undefined ? {} : { to: header.to }),
      key: header.key,
      at: Number(header.at),
    },
    body,
  };
}

function decodeArchiveRecord(record: HeldRecord, city: string): ArchiveEntry | undefined {
  const { by, type, key } = record.header;
  if (by === city && (type === LINK_TYPE || isReading({ by, body: record.body }, city))) {
    return { tag: "v02", held: toV02Held(record) };
  }
  switch (type) {
    case Channels.type: {
      const item = Channels.parse(record);
      return item ? { tag: "channel", item } : undefined;
    }
    case Materials.type: {
      const item = Materials.parse(record);
      return item ? { tag: "item", item } : undefined;
    }
    case FileMaterials.type: {
      const item = FileMaterials.parse(record);
      return item ? { tag: "file", item } : undefined;
    }
    case Connects.type: {
      const item = Connects.parse(record);
      return item ? { tag: "connect", item } : undefined;
    }
    case AutoCollects.type: {
      const item = AutoCollects.parse(record);
      return item ? { tag: "auto", item } : undefined;
    }
    case Orders.type: {
      const item = Orders.parse(record);
      return item ? { tag: "order", item } : undefined;
    }
    case Edits.type: {
      const item = Edits.parse(record);
      return item ? { tag: "edit", item } : undefined;
    }
    case Sharers.type: {
      if (record.header.key.startsWith("creator:")) {
        const item = ArchiveCredits.parse(record);
        return item ? { tag: "credit", item } : undefined;
      }
      const item = Sharers.parse(record);
      return item ? { tag: "sharer", item } : undefined;
    }
    case Marks.type: {
      const item = Marks.parse(record);
      return item ? { tag: "mark", item } : undefined;
    }
    case Hidden.type: {
      const item = Hidden.parse(record);
      return item ? { tag: "hide", item } : undefined;
    }
    case Comments.type: {
      const item = Comments.parse(record);
      return item ? { tag: "comment", item } : undefined;
    }
    case Takes.type: {
      const item = Takes.parse(record);
      return item ? { tag: "take", item } : undefined;
    }
    case Reels.type: {
      const item = Reels.parse(record);
      return item ? { tag: "reel", item } : undefined;
    }
    case SpaceItems.type: {
      const item = SpaceItems.parse(record);
      return item ? { tag: "space", item } : undefined;
    }
    case LiveReports.type: {
      const item = LiveReports.parse(record);
      return item ? { tag: "report", item } : undefined;
    }
    case LiveHides.type: {
      const item = LiveHides.parse(record);
      return item ? { tag: "liveHide", item } : undefined;
    }
    case PostNotes.type: {
      const item = PostNotes.parse(record);
      return item ? { tag: "postNote", item } : undefined;
    }
    case Decks.type: {
      const item = Decks.parse(record);
      return item ? { tag: "deck", item } : undefined;
    }
    case Flips.type: {
      const item = Flips.parse(record);
      return item ? { tag: "flip", item } : undefined;
    }
    case Translations.type: {
      const item = Translations.parse(record);
      return item ? { tag: "tr", item } : undefined;
    }
    case Articles.type: {
      const item = Articles.parse(record);
      return item ? { tag: "art", item } : undefined;
    }
    case Events.type: {
      const item = Events.parse(record);
      return item ? { tag: "event", item } : undefined;
    }
    case Joins.type: {
      const item = Joins.parse(record);
      return item ? { tag: "join", item } : undefined;
    }
    case Seen.type: {
      const item = Seen.parse(record);
      return item ? { tag: "seen", item } : undefined;
    }
    case SelfCheckins.type: {
      const item = SelfCheckins.parse(record);
      return item ? { tag: "checkin", item } : undefined;
    }
    case Decisions.type: {
      const item = Decisions.parse(record);
      return item ? { tag: "decision", item } : undefined;
    }
    case Reviews.type: {
      const item = Reviews.parse(record);
      return item ? { tag: "review", item } : undefined;
    }
    case EventEdits.type: {
      const item = EventEdits.parse(record);
      return item ? { tag: "eventEdit", item } : undefined;
    }
    case HostLists.type: {
      const item = HostLists.parse(record);
      return item ? { tag: "hosts", item } : undefined;
    }
    case Trash.type: {
      const item = Trash.parse(record);
      return item ? { tag: "trash", item } : undefined;
    }
    case IntakeGrants.type: {
      const item = IntakeGrants.parse(record);
      return item ? { tag: "grant", item } : undefined;
    }
    case VisitorPolicy.type: {
      if (key !== "policy") return undefined;
      const item = VisitorPolicy.parse(record);
      return item ? { tag: "policy", item } : undefined;
    }
    default:
      return undefined;
  }
}

export function archiveUnit(city: string): Unit<Paths<ArchiveEntry>, ArchiveSlice> {
  return {
    key: "archive.records",
    reads: [
      { to: city, type: "arc/*" },
      { to: city, type: "ev/*" },
      { to: city, type: "tape/*" },
      { to: city, type: "space/item" },
      { to: city, type: "live/report" },
      { to: city, type: "live/hide" },
      { to: city, type: "post/note" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: LINK_TYPE },
      { to: city, by: city, type: "arc/*" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "tape/*" },
    ],
    settleMs: 32,
    version: 7,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => decodeArchiveRecord(r, city), draft);
    },
    retract: retractPath,
    view(state): ArchiveSlice {
      const sorted = entriesOf(state)
        .slice()
        .sort((a, b) => b.at - a.at || a.rawCid.compare(b.rawCid));
      const v02Held: V02Held[] = [];
      const channels: ArchiveSlice["channels"][number][] = [];
      const rawItems: Item<Material>[] = [];
      const rawFiles: Item<FileMaterial>[] = [];
      const rawDecks: Item<DeckRecord>[] = [];
      const flips: Item<FlipRecord>[] = [];
      const trs: Item<TrRecord>[] = [];
      const arts: Item<ArtRecord>[] = [];
      const connects: ArchiveSlice["connects"][number][] = [];
      const autos: Item<AutoRecord>[] = [];
      const orders: Item<OrderRecord>[] = [];
      const edits: Item<Edit>[] = [];
      const sharers: ArchiveSlice["sharers"][number][] = [];
      const credits: ArchiveCreditUpdate[] = [];
      const marks: Item<{ readonly to: ArcMarkTo }>[] = [];
      const hides: Item<object>[] = [];
      const rawComments: ArchiveSlice["comments"][number][] = [];
      const rawTakes: Take[] = [];
      const rawReels: Reel[] = [];
      const rawSpaces: Item<SpaceItemBody>[] = [];
      const reports: LiveReport[] = [];
      const liveHides: Item<object>[] = [];
      const postNotes: PostNoteItem[] = [];
      const rawEvents: Item<EventBody>[] = [];
      const rawJoins: Item<object>[] = [];
      const seen: Item<SeenBody>[] = [];
      const selfCheckins: Item<SelfCheckinBody>[] = [];
      const rawDecisions: Item<DecisionBody>[] = [];
      const reviews: Item<{ readonly ok: boolean; readonly why?: string }>[] = [];
      const eventEdits: Item<EventBody>[] = [];
      const rawHosts: Item<HostsBody>[] = [];
      const rawTrash: Item<TrashBody>[] = [];
      const grants: Item<{ on: boolean; key?: string }>[] = [];
      const policies: Item<{ allowVisitors: boolean }>[] = [];

      for (const { value } of sorted) {
        switch (value.tag) {
          case "v02":
            v02Held.push(value.held);
            break;
          case "channel":
            channels.push(value.item);
            break;
          case "item":
            rawItems.push(value.item);
            break;
          case "file":
            rawFiles.push(value.item);
            break;
          case "deck":
            rawDecks.push(value.item);
            break;
          case "flip":
            flips.push(value.item);
            break;
          case "tr":
            trs.push(value.item);
            break;
          case "art":
            arts.push(value.item);
            break;
          case "connect":
            connects.push(value.item);
            break;
          case "auto":
            autos.push(value.item);
            break;
          case "order":
            orders.push(value.item);
            break;
          case "edit":
            edits.push(value.item);
            break;
          case "sharer":
            sharers.push(value.item);
            break;
          case "credit":
            credits.push(value.item);
            break;
          case "mark":
            marks.push(value.item);
            break;
          case "hide":
            hides.push(value.item);
            break;
          case "comment":
            rawComments.push(value.item);
            break;
          case "take":
            rawTakes.push(value.item);
            break;
          case "reel":
            rawReels.push(value.item);
            break;
          case "space":
            rawSpaces.push(value.item);
            break;
          case "report":
            reports.push(value.item);
            break;
          case "liveHide":
            liveHides.push(value.item);
            break;
          case "postNote":
            postNotes.push(value.item);
            break;
          case "event":
            rawEvents.push(value.item);
            break;
          case "join":
            rawJoins.push(value.item);
            break;
          case "seen":
            seen.push(value.item);
            break;
          case "checkin":
            selfCheckins.push(value.item);
            break;
          case "decision":
            rawDecisions.push(value.item);
            break;
          case "review":
            reviews.push(value.item);
            break;
          case "eventEdit":
            eventEdits.push(value.item);
            break;
          case "hosts":
            rawHosts.push(value.item);
            break;
          case "trash":
            rawTrash.push(value.item);
            break;
          case "grant":
            grants.push(value.item);
            break;
          case "policy":
            policies.push(value.item);
            break;
        }
      }

      const realByType = new Map<string, readonly RealRecord[]>([
        [Events.type, rawEvents],
        [Materials.type, rawItems],
        [Takes.type, rawTakes],
        [Decks.type, rawDecks],
      ]);
      const v02 = v02ArchiveOf(v02Held, realByType, city);
      const takes = v02.with(Takes, rawTakes);
      const eventRecords: EventRecords = {
        v02,
        events: v02.with(Events, rawEvents),
        joins: v02.with(Joins, rawJoins),
        seen,
        selfCheckins,
        decisions: v02.with(Decisions, rawDecisions),
        reviews,
        edits: eventEdits,
        hosts: v02.with(HostLists, rawHosts),
        trash: v02.with(Trash, rawTrash),
        grants,
        policies,
      };
      return {
        channels,
        items: archiveItems(v02, rawItems, takes),
        files: v02.with(FileMaterials, rawFiles),
        decks: v02.with(Decks, rawDecks),
        flips,
        trs,
        arts,
        connects,
        autos,
        orders,
        edits,
        sharers,
        credits,
        marks,
        hides,
        comments: v02.with(Comments, rawComments),
        takes,
        reels: rawReels,
        spaces: rawSpaces,
        reports,
        liveHides,
        postNotes,
        v02,
        calendar: (view) => calendarOf(view, eventRecords),
        seasonRefs: (view) => seasonRefsOf(view, eventRecords),
      };
    },
  };
}
