import {
  archiveArticlesFromHeld,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  archivePublicAccess,
  type BadgeDefBody,
  BadgeDefs,
  type BadgeGrantBody,
  BadgeGrants,
  type Card,
  Cards,
  type CityView,
  type CohortDefBody,
  CohortDefs,
  calendarFromHeld,
  type DeckArticle,
  type DeckMaterial,
  EMPTY_PATHS,
  type EventBody,
  Events,
  entriesOf,
  type FileMaterial,
  FileMaterials,
  type Happening,
  type HeldRecord,
  HostLists,
  type Item,
  isCreditUrl,
  Joins,
  latest,
  type Material,
  Names,
  Pages,
  type Paths,
  parseHeld,
  postNoteArchiveKey,
  ref,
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
  Identities,
  type IdentityBody,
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
  readonly archiveDecks: (city: CityView) => readonly Item<DeckMaterial>[];
  readonly archiveArticles: (city: CityView) => readonly Item<DeckArticle>[];
  readonly files: readonly Item<FileMaterial>[];
  readonly arcComments: readonly Item<ArcCommentBody>[];
  readonly arcConnects: readonly Item<ArcConnectBody>[];
  readonly liveSays: readonly Item<LiveSayBody>[];
  readonly liveLeans: readonly Item<object>[];
  readonly liveHides: readonly Item<object>[];
  readonly takes: readonly Take[];
  readonly sitePages: readonly Item<SitePage>[];
  readonly siteCards: readonly Item<Card>[];
  readonly gardenNames: readonly Item<object>[];
  readonly badgeDefs: readonly Item<BadgeDefBody>[];
  readonly badgeGrants: readonly Item<BadgeGrantBody>[];
  readonly cohortDefs: readonly Item<CohortDefBody>[];
  readonly postNotes: readonly Item<PostNoteBody>[];
  readonly visiblePosts: (city: CityView, events: readonly Happening[]) => readonly Item<PostNoteBody>[];
  readonly watches: readonly Item<WatchBody>[];
  readonly identities: readonly Item<IdentityBody>[];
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
    type.startsWith("id/") ||
    type === "tape/take" ||
    type === "post/note" ||
    type === "site/page" ||
    type === "site/card" ||
    type === "garden/name" ||
    type === "sola/auto" ||
    type === "v02/link" ||
    type.startsWith("v02-ev/") ||
    type.startsWith("v02-arc/")
  );
}

export function echoUnit(city: string): Unit<Paths<HeldRecord>, EchoSlice> {
  return {
    key: "echo.records",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "arc/*" },
      { to: city, type: "live/*" },
      { to: city, type: "id/*" },
      { to: city, type: "tape/take" },
      { to: city, type: "post/note" },
      { to: city, type: "site/page" },
      { to: city, type: "site/card" },
      { to: city, type: "garden/name" },
      { to: city, type: "echo/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "v02/link" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "arc/*" },
    ],
    version: 4,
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
      const realHosts = parseHeld(all, HostLists, city);
      const events = v02.with(Events, realEvents);
      const joins = v02.with(Joins, realJoins);
      const hosts = v02.with(HostLists, realHosts);
      const postNotes = parseHeld(all, PostNotes, city);
      return {
        events,
        joins,
        seen,
        hosts,
        calendar: (view) => calendarFromHeld(all, view, v02),
        archive: (view) => archiveFromHeld(all, view, v02),
        archiveFiles: (view) => archiveFilesFromHeld(all, view),
        archiveDecks: (view) => archiveDecksFromHeld(all, view, v02),
        archiveArticles: (view) => archiveArticlesFromHeld(all, view, v02),
        files: parseHeld(all, FileMaterials, city),
        arcComments: parseHeld(all, ArcComments, city),
        arcConnects: parseHeld(all, ArcConnects, city),
        liveSays: parseHeld(all, LiveSays, city),
        liveLeans: parseHeld(all, LiveLeans, city),
        liveHides: parseHeld(all, LiveHides, city),
        takes: parseHeld(all, Takes, city),
        sitePages: parseHeld(all, Pages, city),
        siteCards: v02.with(Cards, parseHeld(all, Cards, city)),
        gardenNames: parseHeld(all, Names, city),
        badgeDefs: parseHeld(all, BadgeDefs, city),
        badgeGrants: parseHeld(all, BadgeGrants, city),
        cohortDefs: parseHeld(all, CohortDefs, city),
        postNotes,
        visiblePosts(view, happenings) {
          const visible = archivePublicAccess(all, view, happenings, v02.here);
          const publicEvents = new Set(
            happenings
              .filter(
                (ev) => ev.standing === "on" && !ev.binned && ev.body.scope !== "link" && (ev.body.scope !== "polis" || view.resident),
              )
              .map((ev) => ev.ref),
          );
          return postNotes.filter(
            ({ by, key, body, pending }) =>
              !pending &&
              body.receipts?.some((r) => isCreditUrl(r.url)) &&
              (!body.event || publicEvents.has(v02.here(body.event))) &&
              visible(by, [ref(by, postNoteArchiveKey(key)), ref(by, key)], body.event, "post/note"),
          );
        },
        watches: parseHeld(all, Watches, city),
        identities: parseHeld(all, Identities, city),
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
