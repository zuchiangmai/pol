import {
  archiveFilesFromHeld,
  archiveFromHeld,
  type CityView,
  calendar,
  Edits,
  EMPTY_PATHS,
  type EventBody,
  Events,
  entriesOf,
  eventHeldUnit,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  HostLists,
  IntakeGrants,
  type Item,
  Joins,
  latest,
  type Material,
  Names,
  Pages,
  type Paths,
  parseHeld,
  Reviews,
  retractPath,
  Seen,
  type SitePage,
  type Take,
  Takes,
  type Unit,
  v02FromHeld,
} from "@pol/app-kit";
import {
  type ArcCommentBody,
  ArcComments,
  type ArcConnectBody,
  ArcConnects,
  type CatBody,
  Cats,
  type DraftBody,
  Drafts,
  type JudgeBody,
  Judges,
  type LegacyPlanBody,
  LiveHides,
  LiveLeans,
  type LiveSayBody,
  LiveSays,
  type MentionBody,
  Mentions,
  Plans,
  type PostNoteBody,
  PostNotes,
  type SeedBody,
  Seeds,
  type WatchBody,
  Watches,
} from "./records.ts";

type SeenItem = ReturnType<typeof Seen.parse> & {};

interface EchoSlice {
  readonly events: readonly Item<EventBody>[];
  readonly joins: readonly Item<object>[];
  readonly seen: readonly SeenItem[];
  readonly hosts: readonly Item<{ readonly hosts: readonly string[] }>[];
  readonly calendar: (city: CityView) => readonly Happening[];
  readonly archive: (city: CityView) => readonly Item<Material>[];
  readonly archiveFiles: (city: CityView) => readonly Item<FileMaterial>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly arcComments: readonly Item<ArcCommentBody>[];
  readonly arcConnects: readonly Item<ArcConnectBody>[];
  readonly liveSays: readonly Item<LiveSayBody>[];
  readonly liveLeans: readonly Item<object>[];
  readonly liveHides: readonly Item<object>[];
  readonly takes: readonly Take[];
  readonly sitePages: readonly Item<SitePage>[];
  readonly gardenNames: readonly Item<object>[];
  readonly postNotes: readonly Item<PostNoteBody>[];
  readonly watches: readonly Item<WatchBody>[];
  readonly drafts: readonly Item<DraftBody>[];
  readonly seeds: readonly Item<SeedBody>[];
  readonly mentions: readonly Item<MentionBody>[];
  readonly judges: readonly Item<JudgeBody>[];
  readonly cats: readonly Item<CatBody>[];
  readonly plans: readonly Item<LegacyPlanBody>[];
}

function isRelevant(type: string): boolean {
  return (
    type.startsWith("ev/") ||
    type.startsWith("arc/") ||
    type.startsWith("live/") ||
    type.startsWith("echo/") ||
    type === "tape/take" ||
    type === "post/note" ||
    type === "site/page" ||
    type === "garden/name" ||
    type === "sola/auto" ||
    type === "v02/link" ||
    type.startsWith("v02-ev/") ||
    type.startsWith("v02-arc/")
  );
}

/** Pure order-invariant fold unit for echo's city records and cross-app backlinks. */
export function echoUnit(city: string): Unit<Paths<HeldRecord>, EchoSlice> {
  return {
    key: "echo.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "live/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "post/note" },
      { to: city, type: "site/page" },
      { to: city, type: "garden/name" },
      { to: city, type: "echo/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/item" },
    ],
    version: 2,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isRelevant(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): EchoSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02 = v02FromHeld(all, city);
      const realEvents = parseHeld(all, Events, city);
      const realJoins = parseHeld(all, Joins, city);
      const seen = parseHeld(all, Seen, city);
      const reviews = parseHeld(all, Reviews, city);
      const edits = parseHeld(all, Edits, city);
      const realHosts = parseHeld(all, HostLists, city);
      const grants = parseHeld(all, IntakeGrants, city);
      const events = v02.with(Events, realEvents);
      const joins = v02.with(Joins, realJoins);
      const hosts = v02.with(HostLists, realHosts);
      return {
        events,
        joins,
        seen,
        hosts,
        calendar: (view) =>
          calendar(view, events, joins, seen, reviews, {
            edits,
            hosts,
            links: v02.links,
            listedBefore: (event) => v02.listedBefore(event),
            grants,
          }),
        archive: (view) => archiveFromHeld(all, view, v02),
        archiveFiles: (view) => archiveFilesFromHeld(all, view),
        files: parseHeld(all, FileMaterials, city),
        arcComments: parseHeld(all, ArcComments, city),
        arcConnects: parseHeld(all, ArcConnects, city),
        liveSays: parseHeld(all, LiveSays, city),
        liveLeans: parseHeld(all, LiveLeans, city),
        liveHides: parseHeld(all, LiveHides, city),
        takes: parseHeld(all, Takes, city),
        sitePages: parseHeld(all, Pages, city),
        gardenNames: parseHeld(all, Names, city),
        postNotes: parseHeld(all, PostNotes, city),
        watches: parseHeld(all, Watches, city),
        drafts: parseHeld(all, Drafts, city),
        seeds: parseHeld(all, Seeds, city),
        mentions: parseHeld(all, Mentions, city),
        judges: parseHeld(all, Judges, city),
        cats: parseHeld(all, Cats, city),
        plans: parseHeld(all, Plans, city),
      };
    },
  };
}

/** The city's event records 传播回声 reads each event's capabilities from (eventCapabilitiesOf), under its own key. */
export function echoEventsUnit(city: string): Unit<Paths<HeldRecord>, readonly HeldRecord[]> {
  return eventHeldUnit(city, "echo.events");
}
