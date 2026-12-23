import {
  type AppContext,
  type ArchiveMaterialItem,
  type CityView,
  CREATOR_ROLE_LABELS,
  type Creator,
  cell,
  coordinatorAt,
  type DomainCalendarSnap,
  deriveKept,
  domainCalendarOf,
  type FeedPerson,
  FeedPosts,
  feedPostId,
  feedRows,
  findFeedPost,
  findMaterialByRef,
  type Happening,
  isDirectoryEvent,
  isSource,
  localReady,
  type PAGE_SERVICES,
  recapSpeakerCredits,
  recordCodeMap,
  recordSlug,
  resolveCityDid,
  type Source,
  selectFeedPostCover,
} from "@pol/app-kit";
import { feedCommands } from "./commands.ts";
import type { FeedModel, FeedView } from "./model.ts";
import { feedCardsUnit, feedEventsUnit, feedMaterialsUnit, feedPostsUnit } from "./units.ts";

type OptionalDomains = "domain.events" | "domain.archive" | "domain.garden";
type Ctx = AppContext<(typeof PAGE_SERVICES)[number], OptionalDomains>;

interface DomainGardenSnap {
  readonly me?: string | undefined;
  readonly handle?: string | undefined;
  readonly published?: boolean | undefined;
  readonly profile?: { readonly name?: string; readonly bio?: string } | undefined;
}

interface DomainArchiveMaterialsSnap {
  readonly materials?: readonly ArchiveMaterialItem[] | undefined;
}

function domainGardenOf(raw: unknown): Source<DomainGardenSnap> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = (raw as { readonly garden?: unknown }).garden;
  return isSource(candidate) ? (candidate as Source<DomainGardenSnap>) : undefined;
}

function domainArchiveMaterialsOf(raw: unknown): Source<DomainArchiveMaterialsSnap> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const candidate = (raw as { readonly eventMaterials?: unknown }).eventMaterials;
  return isSource(candidate) ? (candidate as Source<DomainArchiveMaterialsSnap>) : undefined;
}

const EMPTY: FeedView = { loaded: false, city: null, items: [] };

function publicView(view: CityView): CityView {
  return { ...view, me: undefined, resident: false, roles: [] };
}

export function feedModelOf(ctx: Ctx): FeedModel {
  const city = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource: Source<DomainCalendarSnap> = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const sharedGarden = domainGardenOf(ctx["domain.garden"]);
  const gardenSource: Source<DomainGardenSnap> = sharedGarden ?? cell<DomainGardenSnap>({});
  const sharedArchive = domainArchiveMaterialsOf(ctx["domain.archive"]);
  const archiveDomainSource: Source<DomainArchiveMaterialsSnap> = sharedArchive ?? cell<DomainArchiveMaterialsSnap>({});

  const posts = ctx.projections.register(feedPostsUnit(city));
  const own = sharedCalendar ? undefined : ctx.projections.register(feedEventsUnit(city));
  const ownEvents = own ?? cell({ events: () => [] as readonly Happening[] });
  const ownStatus = own?.status ?? cell({ ready: true });
  const materials = ctx.projections.register(feedMaterialsUnit(city));
  const cards = ctx.projections.register(feedCardsUnit(city));
  void ctx.city.refresh().catch(() => undefined);

  const resolveEventsAndMaterials = (
    here: CityView,
    cal: DomainCalendarSnap,
    evs: { readonly events: (v: CityView) => readonly Happening[] },
    folded: ReturnType<typeof materials.getSnapshot>,
    extArchive: DomainArchiveMaterialsSnap,
  ): { readonly events: readonly Happening[]; readonly materials: readonly ArchiveMaterialItem[] } => {
    const shown = publicView(here);
    const events = sharedCalendar ? cal.happenings : evs.events(shown);
    const resolved = folded.resolve(shown, { ready: true, happenings: events }, { publicOnly: true });
    if (resolved.archiveMaterials.length > 0 || !extArchive.materials?.length) {
      return { events, materials: resolved.archiveMaterials };
    }
    return { events, materials: extArchive.materials.filter((m) => m.source === "archive") };
  };

  const view = deriveKept(
    EMPTY,
    [
      posts,
      posts.status,
      materials,
      materials.status,
      cards,
      cards.status,
      ownEvents,
      ownStatus,
      ctx.city.source,
      calendarSource,
      gardenSource,
      archiveDomainSource,
    ],
    (prev, mine, mineStatus, folded, foldedStatus, people, peopleStatus, evs, evsStatus, here, cal, gardenSnap, extArchive): FeedView => {
      const ready =
        mineStatus.ready && foldedStatus.ready && peopleStatus.ready && evsStatus.ready && (sharedCalendar === undefined || cal.ready);
      if (!ready) return prev;
      const { events, materials: resolvedMaterials } = resolveEventsAndMaterials(here, cal, evs, folded, extArchive);
      const person = (did: string): FeedPerson | undefined => {
        const canonical = resolveCityDid(here, did);
        const card = people.people.get(canonical) ?? people.people.get(did);
        const isGardenSelf = Boolean(gardenSnap.me && resolveCityDid(here, gardenSnap.me) === canonical);
        const handle = card?.handle || (isGardenSelf ? (gardenSnap.handle ?? "") : "");
        const hasGarden = Boolean(card?.hasGarden || (isGardenSelf && gardenSnap.published && handle));
        const name = card?.name || (isGardenSelf ? (gardenSnap.profile?.name ?? "") : "");
        const bio = card?.bio || (isGardenSelf ? (gardenSnap.profile?.bio ?? "") : "");
        if (!card && !handle && !name) return undefined;
        return { name, handle, garden: hasGarden, bio };
      };
      const items = feedRows({
        city: here.did || city,
        cityScope: here,
        posts: mine.postsFor(here),
        materials: resolvedMaterials,
        events,
        person,
        resolveDid: (did) => resolveCityDid(here, did),
        siteOfDid: (did) => {
          const p = person(did);
          return p?.handle ? { did: resolveCityDid(here, did), handle: p.handle, active: Boolean(p.garden) } : undefined;
        },
      });
      return { loaded: true, city: here.did ? { id: here.did, name: here.label } : null, items };
    },
  );

  const awaitReady = async (): Promise<void> => {
    await Promise.all([localReady(posts), localReady(materials), localReady(cards), own ? localReady(own) : undefined]);
  };

  const commands = feedCommands({
    async read(): Promise<FeedView> {
      await awaitReady();
      return view.getSnapshot();
    },
    canPublish(): boolean {
      const here = ctx.city.source.getSnapshot();
      const who = here.me ?? "";
      return who !== "" && (who === here.did || here.roles.includes("coordinator") || coordinatorAt(here, who));
    },
    async hasVisibleEvent(eventRef: string): Promise<{ readonly visible: boolean }> {
      await awaitReady();
      const here = ctx.city.source.getSnapshot();
      const { events } = resolveEventsAndMaterials(
        here,
        calendarSource.getSnapshot(),
        ownEvents.getSnapshot(),
        materials.getSnapshot(),
        archiveDomainSource.getSnapshot(),
      );
      return { visible: events.filter(isDirectoryEvent).some((e) => e.ref === eventRef) };
    },
    async resolveSpeakers(rawSpeakers: readonly string[], recapRef: string, eventRef: string): Promise<readonly Creator[]> {
      await awaitReady();
      const here = ctx.city.source.getSnapshot();
      if (rawSpeakers.length > 0) {
        const peopleMap = cards.getSnapshot().people;
        return recapSpeakerCredits(rawSpeakers, here).map((c) => {
          if (c.did && !c.name) {
            const cardName = peopleMap.get(resolveCityDid(here, c.did))?.name?.trim();
            return cardName ? { ...c, name: cardName, roleName: CREATOR_ROLE_LABELS.speaker } : c;
          }
          return c;
        });
      }
      const { materials: resolvedMaterials } = resolveEventsAndMaterials(
        here,
        calendarSource.getSnapshot(),
        ownEvents.getSnapshot(),
        materials.getSnapshot(),
        archiveDomainSource.getSnapshot(),
      );
      const recapItem =
        findMaterialByRef(resolvedMaterials, recapRef) ??
        resolvedMaterials.find((m) => (m.eventRef === eventRef || m.sourceEvent === eventRef) && m.workKind === "recap");
      return [...(recapItem?.creator ?? []), ...(recapItem?.article?.articles.flatMap((a) => a.creator ?? []) ?? [])];
    },
    async publishPost(input) {
      const here = ctx.city.source.getSnapshot();
      const to = here.did || city;
      const at = ctx.clock.now();
      const { materials: resolvedMaterials } = resolveEventsAndMaterials(
        here,
        calendarSource.getSnapshot(),
        ownEvents.getSnapshot(),
        materials.getSnapshot(),
        archiveDomainSource.getSnapshot(),
      );
      const recapItem = findMaterialByRef(resolvedMaterials, input.recap);
      const eventMaterials = resolvedMaterials.filter((m) => m.eventRef === input.event || m.sourceEvent === input.event);
      const safeCover = input.cover ? (selectFeedPostCover(input.cover, recapItem, eventMaterials) ? input.cover : undefined) : undefined;
      await FeedPosts.put(ctx.store, {
        key: input.key,
        to,
        at,
        body: {
          event: input.event,
          recap: input.recap,
          from: [...input.from],
          title: input.title,
          lead: input.lead,
          body: [...input.body],
          lang: input.lang,
          publishedAt: input.publishedAt ?? at,
          creator: [...input.creator],
          ...(safeCover ? { cover: safeCover } : {}),
        },
      });
      const current = view.getSnapshot();
      const hit = findFeedPost(current.items, input.key);
      const id = feedPostId(to, input.key);
      const codes = recordCodeMap([...current.items.map((i) => i.id), id]);
      const slug = hit?.slug ?? recordSlug(id, input.title, codes);
      return { id, key: input.key, slug, url: `/feed/${slug}`, at };
    },
  });

  return { sources: { feed: view }, commands };
}
