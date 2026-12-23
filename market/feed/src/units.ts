import {
  archiveMaterialsUnit,
  type CityCardsSnapshot,
  type CityView,
  calendarOf,
  cardsUnit,
  compareCid,
  coordinatorAt,
  EMPTY_PATHS,
  entriesOf,
  eventRecordsOf,
  FEED_POST_TYPE,
  type FeedPostBody,
  FeedPosts,
  type Happening,
  type HeldRecord,
  type Item,
  isReading,
  isValidFeedPostKey,
  latest,
  type Paths,
  retractPath,
  type Unit,
  v02ArchiveOf,
} from "@pol/app-kit";

interface FeedPostsSlice {
  readonly postsFor: (view: CityView) => readonly Item<FeedPostBody>[];
}

export function feedPostsUnit(city: string): Unit<Paths<HeldRecord>, FeedPostsSlice> {
  return {
    key: "feed.records",
    reads: [
      { to: city, type: FEED_POST_TYPE },
      { to: city, by: city, type: FEED_POST_TYPE },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      const { to, type } = record.header;
      if (to !== city || type !== FEED_POST_TYPE) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): FeedPostsSlice {
      const parsed: Item<FeedPostBody>[] = [];
      for (const { value } of entriesOf(state)) {
        const item = FeedPosts.parse(value);
        if (item && isValidFeedPostKey(item.key, item.body.event, item.body.lang)) {
          parsed.push(item);
        }
      }
      return {
        postsFor(view: CityView): readonly Item<FeedPostBody>[] {
          const targetCity = view.did || city;
          const byKey = new Map<string, Item<FeedPostBody>>();
          for (const item of parsed) {
            const authorized = item.by === targetCity || coordinatorAt(view, item.by, item.at);
            if (!authorized) continue;
            const had = byKey.get(item.key);
            if (!had || item.at > had.at || (item.at === had.at && compareCid(item.cid, had.cid) > 0)) {
              byKey.set(item.key, item);
            }
          }
          return [...byKey.values()];
        },
      };
    },
  };
}

interface FeedEventsSlice {
  readonly events: (view: CityView) => readonly Happening[];
}

const isEventType = (type: string): boolean => type.startsWith("ev/") || type === "sola/auto" || type === "v02/link";

export function feedEventsUnit(city: string): Unit<Paths<HeldRecord>, FeedEventsSlice> {
  return {
    key: "feed.events",
    reads: [
      { to: city, type: "ev/*" },
      { to: city, type: "sola/auto" },
      { to: city, by: city, type: "ev/*" },
      { to: city, by: city, type: "v02/link" },
    ],
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, record, draft) {
      if (record.header.to !== city || !isEventType(record.header.type)) return state;
      return latest(state, record, (r) => r, draft);
    },
    retract: retractPath,
    view(state): FeedEventsSlice {
      const all = entriesOf(state).map((e) => e.value);
      const v02Held = all.filter(
        (h) => h.header.by === city && (h.header.type === "v02/link" || isReading({ by: h.header.by, body: h.body }, city)),
      );
      const realByType = new Map<
        string,
        { readonly by: string; readonly key: string; readonly body: Readonly<Record<string, unknown>> | undefined }[]
      >();
      for (const h of all) {
        if (isReading({ by: h.header.by, body: h.body }, city)) continue;
        const list = realByType.get(h.header.type) ?? [];
        list.push({ by: h.header.by, key: h.header.key, body: h.body });
        realByType.set(h.header.type, list);
      }
      const records = eventRecordsOf(all, city, v02ArchiveOf(v02Held, realByType, city));
      return { events: (view) => calendarOf(view, records) };
    },
  };
}

export function feedMaterialsUnit(city: string): ReturnType<typeof archiveMaterialsUnit> {
  return archiveMaterialsUnit(city, "feed.materials", false);
}

export function feedCardsUnit(city: string): Unit<Paths<HeldRecord>, CityCardsSnapshot> {
  return { ...cardsUnit(city), key: `feed.cards:${city}` };
}
