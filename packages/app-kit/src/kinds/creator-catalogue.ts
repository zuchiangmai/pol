import { type CityView, resolveCityDid } from "@pol/contract/city";
import { latest, type Paths, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { recordCodeMap, recordSlug } from "@pol/contract/routes";
import { formatZuUri, isAcceptedDid, isKey, isType, sha256, toHex, utf8 } from "@pol/zu";
import { type Infer, s } from "../schema.ts";
import { type ArticleWorkKind, archiveCreditsOf, DeckArticles } from "./archive.ts";
import {
  CREATOR_ROLE_LABELS,
  type Creator,
  type CreatorCredits,
  classifyCreatorRole,
  creatorFields,
  isCreatorDid,
  isCreditUrl,
  pruneAgentCollaborators,
  validAgentCollaborators,
} from "./creator.ts";
import { calendarFromHeld, type Happening, heldInCidOrder, ref, SourceAccounts } from "./events.ts";
import {
  type ArchiveMaterialItem,
  archiveMaterialsUnit,
  archivePublicAccess,
  type DeckArticleRef,
  type DeckSlideFile,
} from "./materials.ts";
import { type PostNoteItem, PostNotes, postNoteArchiveKey, postNoteTitle } from "./post.ts";
import { recapBlockId } from "./recap.ts";
import { parseHeld, v02FromHeld } from "./v02.ts";

const eventPeople = s.array(s.object({ did: s.optional(s.text()), name: s.optional(s.text()) }));

export const creatorReadingFields = {
  id: s.text(),
  type: s.oneOf("Event", "CreativeWork"),
  name: s.text(),
  ...creatorFields,
  performer: s.optional(eventPeople),
  organizer: s.optional(eventPeople),
  event: s.optional(s.text()),
  isBasedOn: s.optional(s.array(s.text())),
};
const ReadingShape = s.object(creatorReadingFields);
export type CreatorReading = Infer<typeof ReadingShape>;
export const CreatorReading = {
  ...ReadingShape,
  is(value: unknown): value is CreatorReading {
    if (!ReadingShape.is(value)) return false;
    if (value.type === "Event") {
      return (
        !value.creator && !value.translator && validAgentCollaborators(value, [...(value.performer ?? []), ...(value.organizer ?? [])])
      );
    }
    return !value.performer && !value.organizer && validAgentCollaborators(value);
  },
};

export type CreatorWorkKind = "recap" | "article" | "replay" | "work" | "post";

export interface CreatorArticlePhoto {
  readonly key: string;
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly name?: string;
}

export interface CreatorArticleCover {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly w?: number;
  readonly h?: number;
  readonly name?: string;
}

export interface CreatorEntry extends CreatorReading {
  readonly kind: "event" | "work" | "post" | "article";
  readonly workKind?: CreatorWorkKind;
  readonly role: "performer" | "creator" | "related";
  readonly at: number;
  readonly href: string;
  readonly url?: string;
  readonly lang?: string;
  readonly about?: string;
  readonly coverCid?: string;
  readonly cover?: CreatorArticleCover;
}

export type CreatorSource =
  | {
      readonly kind: "event";
      readonly code: string;
      readonly ref: string;
      readonly at: number;
      readonly archived: boolean;
      readonly body: Pick<Happening["body"], "start" | "end" | "tz" | "allDay" | "place" | "about" | "state">;
    }
  | {
      readonly kind: "article";
      readonly workKind: ArticleWorkKind;
      readonly code: string;
      readonly article: Pick<DeckArticleRef, "lang" | "cid" | "size">;
      readonly pages: number;
      readonly about?: string;
      readonly cover?: CreatorArticleCover;
      readonly slides?: DeckSlideFile;
      readonly photos?: readonly CreatorArticlePhoto[];
    };

export interface CreatorCatalogue {
  readonly source: (id: string) => CreatorSource | undefined;
  readonly people: readonly string[];
  readonly read: (id: string) => CreatorReading | undefined;
  readonly profile: (did: string) => readonly CreatorEntry[];
  readonly eventArticles: (eventId: string) => readonly CreatorEntry[];
  readonly subject: (did: string) => string;
}

interface Folded {
  readonly resolve: (city: CityView) => CreatorCatalogue;
}

interface Work extends CreatorCredits {
  readonly id: string;
  readonly kind: "work" | "article" | "post";
  readonly workKind?: CreatorWorkKind;
  readonly name: string;
  readonly at: number;
  readonly block: string;
  readonly event?: string;
  readonly from?: readonly string[];
  readonly url?: string;
  readonly lang?: string;
  readonly about?: string;
  readonly coverCid?: string;
  readonly cover?: CreatorArticleCover;
}

export function workPath(by: string, type: string, key: string): string | undefined {
  if (!isAcceptedDid(by) || !isType(type) || !isKey(key)) return undefined;
  return formatZuUri({ authority: by, type, key });
}

export function eventCredits(
  agenda: readonly { readonly who: string; readonly by?: string; readonly at: number }[],
  hosts: readonly string[],
) {
  const seen = new Set<string>();
  const performer: Creator[] = [];
  for (const part of [...agenda].sort((a, b) => a.at - b.at)) {
    const name = part.who.trim();
    const did = part.by?.startsWith("did:") ? part.by : undefined;
    if ((!did && !name) || (did && seen.has(did))) continue;
    if (did) seen.add(did);
    performer.push({ ...(did ? { did } : {}), ...(name ? { name } : {}) });
  }
  const organizer = [...new Set(hosts)].filter((h) => h.trim()).map((h) => (h.startsWith("did:") ? { did: h } : { name: h }));
  return { ...(performer.length ? { performer } : {}), ...(organizer.length ? { organizer } : {}) };
}

function eventActors(people: readonly Creator[] | undefined) {
  const distinct = new Map<string, Creator>();
  for (const { did, name } of people ?? []) {
    const actor = did && isCreatorDid(did) ? { did, ...(name ? { name } : {}) } : name ? { name } : undefined;
    if (actor) distinct.set(JSON.stringify(actor), actor);
  }
  return [...distinct.values()];
}

function eventContributions({ contributor, agent }: CreatorCredits, actors: readonly Creator[]): CreatorCredits {
  return pruneAgentCollaborators({ ...(contributor ? { contributor } : {}), ...(agent ? { agent } : {}) }, actors);
}

function catalogue(
  city: CityView,
  held: readonly HeldRecord[],
  events: readonly Happening[],
  materials: readonly ArchiveMaterialItem[],
  posts: readonly PostNoteItem[],
  here: (ref: string) => string,
): CreatorCatalogue {
  const visible = new Map(
    events
      .filter((e) => e.standing === "on" && !e.binned && e.body.scope !== "link" && (e.body.scope !== "polis" || city.resident))
      .map((e) => [e.ref, e]),
  );
  const accepts = archivePublicAccess(held, city, events, here);
  const publishers = new Set([city.did, ...city.residents, ...city.holders.coordinator]);
  const sourcesById = new Map<string, CreatorSource>();
  const eventIds = new Map<string, string>();
  const direct = new Map<string, Set<string>>();
  const relatedPostSubjects = new Map<string, Set<string>>();
  const people = new Set<string>();
  const entries = new Map<string, CreatorEntry>();
  const credit = (id: string, creators: readonly Creator[] | undefined, kind?: Work["kind"]) => {
    const dids = new Set<string>();
    const relatedDids = new Set<string>();
    for (const { did, roleName } of creators ?? []) {
      if (!did) continue;
      const subject = resolveCityDid(city, did);
      people.add(did);
      people.add(subject);
      if (kind === "post" && classifyCreatorRole(roleName, "author") === "speaker") {
        relatedDids.add(subject);
      } else {
        dids.add(subject);
      }
    }
    if (dids.size) direct.set(id, dids);
    if (relatedDids.size) relatedPostSubjects.set(id, relatedDids);
  };
  const eventCodes = recordCodeMap(visible.keys());
  for (const ev of visible.values()) {
    const id = workPath(ev.host, "ev/event", ev.key);
    if (!id) continue;
    const { title: name, start: at } = ev.body;
    const facts = eventCredits(ev.body.agenda ?? [], ev.hosts ?? [ev.host]);
    eventIds.set(ev.ref, id);
    const { start, end, tz, allDay, place, about, state } = ev.body;
    sourcesById.set(id, {
      kind: "event",
      ref: ev.ref,
      code: recordSlug(ev.ref, "", eventCodes),
      at: ev.at,
      archived: !!ev.archived,
      body: { start, end, place, about, ...(tz ? { tz } : {}), ...(allDay ? { allDay } : {}), ...(state ? { state } : {}) },
    });
    entries.set(id, {
      id,
      type: "Event",
      kind: "event",
      role: "performer",
      name,
      at,
      ...facts,
      ...eventContributions(ev.body, [...(facts.performer ?? []), ...(facts.organizer ?? [])]),
      href: `/events/${recordSlug(ev.ref, name, eventCodes)}`,
    });
    credit(id, facts.performer);
  }

  const photoByRef = new Map<string, CreatorArticlePhoto>();
  const photosByEvent = new Map<string, CreatorArticlePhoto[]>();
  for (const m of materials) {
    if (m.source !== "archive" || m.kind !== "image") continue;
    const cid = m.fileCid ?? m.cid;
    const type = m.fileMime ?? m.mime;
    const size = m.size ?? 0;
    if (!cid || !type?.startsWith("image/") || size <= 0) continue;
    const key = m.manuscriptPhotoId ?? recapBlockId(m.ref);
    const name = m.title.trim();
    const photo: CreatorArticlePhoto = {
      key,
      cid,
      type,
      size,
      ...(name ? { name } : {}),
    };
    photoByRef.set(here(m.ref), photo);
    if (m.origin) photoByRef.set(ref(m.origin.by, m.origin.key), photo);
    if (m.manuscriptPhotoId && m.sourceEvent) {
      const list = photosByEvent.get(m.sourceEvent);
      if (list) {
        if (!list.some((p) => p.key === key)) list.push(photo);
      } else {
        photosByEvent.set(m.sourceEvent, [photo]);
      }
    }
  }

  const workIds = new Map<string, string>();
  const works: Work[] = [];
  const manuscripts = new Map<
    string,
    {
      readonly workKind: ArticleWorkKind;
      readonly article: DeckArticleRef;
      readonly pages: number;
      readonly about: string | undefined;
      readonly cover: CreatorArticleCover | undefined;
      readonly slides: DeckSlideFile | undefined;
      readonly photos?: readonly CreatorArticlePhoto[];
    }
  >();
  const blockIds = new Map<string, string>();
  const add = (work: Work, aliases: readonly string[]) => {
    for (const alias of aliases) {
      const prior = workIds.get(alias);
      workIds.set(alias, prior === undefined || prior === work.id ? work.id : "");
    }
    if (!blockIds.has(work.block)) blockIds.set(work.block, toHex(sha256(utf8(work.block))));
    workIds.set(work.id, work.id);
    credit(work.id, work.creator, work.kind);
    works.push(work);
  };
  for (const m of materials) {
    if (m.source !== "archive" || !m.origin) continue;
    const { by, type, key, blockRef: block } = m.origin;
    const event = eventIds.get(m.sourceEvent ?? "");
    if (type === DeckArticles.type && m.article) {
      const resolvedPhotos: CreatorArticlePhoto[] = [];
      const seenPhotoKeys = new Set<string>();
      const pushPhoto = (photo: CreatorArticlePhoto | undefined) => {
        if (!photo || seenPhotoKeys.has(photo.key)) return;
        seenPhotoKeys.add(photo.key);
        resolvedPhotos.push(photo);
      };
      for (const raw of m.from ?? m.article.from ?? []) {
        pushPhoto(photoByRef.get(here(raw)));
      }
      if (m.sourceEvent) {
        for (const photo of photosByEvent.get(m.sourceEvent) ?? []) pushPhoto(photo);
      }
      const fromRefs = [...new Set([...(m.article.deckRef ? [m.article.deckRef] : []), ...(m.from ?? m.article.from ?? [])])];
      const workAbout = m.excerpt.trim() || undefined;
      const rawCover = m.article.cover;
      const workCover: CreatorArticleCover | undefined =
        rawCover?.cid && rawCover.type.startsWith("image/") && rawCover.size > 0
          ? {
              cid: rawCover.cid,
              type: rawCover.type,
              size: rawCover.size,
              ...((rawCover.w ?? m.width) ? { w: rawCover.w ?? m.width } : {}),
              ...((rawCover.h ?? m.height) ? { h: rawCover.h ?? m.height } : {}),
              ...(rawCover.name ? { name: rawCover.name } : {}),
            }
          : undefined;
      for (const [idx, a] of m.article.articles.entries()) {
        if (!a.by || !a.key) continue;
        const articleId = workPath(a.by, DeckArticles.type, a.key);
        if (!articleId) continue;
        const fallbackAuthor =
          m.article.kind === "article" &&
          !a.creator?.length &&
          !a.creditText &&
          !a.contributor &&
          !a.translator &&
          !a.agent &&
          !a.creditsCleared &&
          publishers.has(a.by) &&
          a.by !== city.did &&
          isCreatorDid(a.by)
            ? ({ creator: [{ did: a.by, roleName: CREATOR_ROLE_LABELS.author }] } satisfies CreatorCredits)
            : archiveCreditsOf(a);
        manuscripts.set(articleId, {
          workKind: m.article.kind,
          article: a,
          pages: m.article.pages,
          about: workAbout,
          cover: workCover,
          slides: m.article.slides,
          ...(resolvedPhotos.length > 0 ? { photos: resolvedPhotos } : {}),
        });
        const aliases = idx === 0 ? [ref(a.by, a.key), block, m.ref] : [ref(a.by, a.key)];
        add(
          {
            id: articleId,
            block,
            kind: "article",
            workKind: m.article.kind,
            name: m.title,
            at: a.at ?? m.at,
            lang: a.lang,
            ...fallbackAuthor,
            ...(workAbout ? { about: workAbout } : {}),
            ...(workCover ? { coverCid: workCover.cid, cover: workCover } : {}),
            ...(event ? { event } : {}),
            ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
          },
          aliases,
        );
      }
      continue;
    }
    const id = workPath(by, type, key);
    const aliases = [block, m.ref, ref(by, key)];
    if (!id) continue;
    const hasStructuredWork = m.article !== undefined || m.publication !== undefined;
    const entryWorkKind: CreatorWorkKind =
      m.workKind === "replay"
        ? "replay"
        : m.workKind === "recap" && hasStructuredWork
          ? "recap"
          : m.workKind === "article" && hasStructuredWork
            ? "article"
            : "work";
    const itemAbout = hasStructuredWork ? m.excerpt.trim() || undefined : undefined;
    const itemCoverCid = hasStructuredWork ? (m.posterCid ?? m.publication?.figures[0]?.cid) : undefined;
    add(
      {
        id,
        block,
        kind: "work",
        workKind: entryWorkKind,
        name: m.title,
        at: m.at,
        ...archiveCreditsOf(m),
        ...(itemAbout ? { about: itemAbout } : {}),
        ...(itemCoverCid ? { coverCid: itemCoverCid } : {}),
        ...(event ? { event } : {}),
        ...(m.from ? { from: m.from } : {}),
      },
      aliases,
    );
  }
  for (const note of posts) {
    const id = workPath(note.by, PostNotes.type, note.key);
    const url = note.body.receipts?.find((r) => isCreditUrl(r.url))?.url;
    if (!id || !url || note.pending || !publishers.has(note.by)) continue;
    const block = ref(note.by, postNoteArchiveKey(note.key));
    const aliases = [block, ref(note.by, note.key)];
    const origin = note.body.event && here(note.body.event);
    if (blockIds.has(block) || !accepts(note.by, aliases, origin, PostNotes.type)) continue;
    const event = eventIds.get(origin ?? "");
    add(
      {
        id,
        block,
        kind: "post",
        workKind: "post",
        name: postNoteTitle(note.body) || url,
        at: note.at,
        url,
        ...archiveCreditsOf(note.body),
        ...(event ? { event } : {}),
        ...(note.body.from ? { from: note.body.from } : {}),
      },
      aliases,
    );
  }

  const blockCodes = recordCodeMap(blockIds.values());
  for (const { block, from, ...work } of works) {
    const blockId = blockIds.get(block);
    if (!blockId) continue;
    const article = work.kind === "article" ? `?article=${encodeURIComponent(work.lang ?? "")}` : "";
    const source = manuscripts.get(work.id);
    if (source) {
      const { lang, cid, size } = source.article;
      sourcesById.set(work.id, {
        kind: "article",
        workKind: source.workKind,
        code: recordSlug(blockId, "", blockCodes),
        article: { lang, cid, size },
        pages: source.pages,
        ...(source.about ? { about: source.about } : {}),
        ...(source.cover ? { cover: source.cover } : {}),
        ...(source.slides ? { slides: source.slides } : {}),
        ...(source.photos?.length ? { photos: source.photos } : {}),
      });
    }
    const href = `/archive/b/${recordSlug(blockId, work.name, blockCodes)}${article}`;
    const sources = new Set<string>();
    for (const raw of from ?? []) {
      const id = workIds.get(here(raw));
      if (id && id !== work.id) sources.add(id);
    }
    entries.set(work.id, { ...work, type: "CreativeWork", role: "creator", href, ...(sources.size ? { isBasedOn: [...sources] } : {}) });
  }
  const ordered = [...entries.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  const byEvent = new Map<string, CreatorEntry[]>();
  for (const item of ordered) {
    if (item.kind !== "article" || item.workKind === "article") continue;
    const parent = item.isBasedOn?.[0];
    const event = item.event ?? (parent ? entries.get(parent)?.event : undefined);
    if (!event || !entries.has(event)) continue;
    const list = byEvent.get(event);
    if (list) list.push(item);
    else byEvent.set(event, [item]);
  }
  return {
    people: [...people].sort(),
    source: (id) => sourcesById.get(id),
    eventArticles: (eventId) => byEvent.get(eventId) ?? [],
    subject: (did) => resolveCityDid(city, did),
    read(id) {
      const row = entries.get(id);
      if (!row?.name.trim()) return undefined;
      const { type, name, event, isBasedOn } = row;
      if (type === "Event") {
        const performer = eventActors(row.performer);
        const organizer = eventActors(row.organizer);
        return {
          id,
          type,
          name,
          ...(performer.length ? { performer } : {}),
          ...(organizer.length ? { organizer } : {}),
          ...eventContributions(row, [...performer, ...organizer]),
        };
      }
      return { id, type, name, ...archiveCreditsOf(row), ...(event ? { event } : {}), ...(isBasedOn ? { isBasedOn } : {}) };
    },
    profile(did) {
      const subject = resolveCityDid(city, did);
      const matches = (id: string) => direct.get(id)?.has(subject) === true;
      const results: CreatorEntry[] = [];
      for (const item of ordered) {
        if (matches(item.id)) results.push(item);
        else if (
          item.kind === "post" &&
          (relatedPostSubjects.get(item.id)?.has(subject) === true || (item.event && matches(item.event)) || item.isBasedOn?.some(matches))
        ) {
          results.push({ ...item, role: "related" });
        }
      }
      return results;
    },
  };
}

export function creatorCatalogueUnit(city: string, key: string): Unit<Paths<HeldRecord>, Folded> {
  const materials = archiveMaterialsUnit(city, key);
  return {
    ...materials,
    version: 2,
    reads: [...materials.reads, { to: city, type: PostNotes.type }, { to: city, type: SourceAccounts.type }],
    apply(state, record, draft) {
      if (record.header.to === city && (record.header.type === PostNotes.type || record.header.type === SourceAccounts.type)) {
        return latest(state, record, (r) => r, draft);
      }
      return materials.apply(state, record, draft);
    },
    view(state) {
      const held = heldInCidOrder(state);
      const v02 = v02FromHeld(held, city);
      const posts = parseHeld(held, PostNotes, city);
      const sources = materials.view(state);
      return {
        resolve(view) {
          if (view.did !== city)
            return {
              people: [],
              source: () => undefined,
              read: () => undefined,
              profile: () => [],
              eventArticles: () => [],
              subject: (did) => did,
            };
          const happenings = calendarFromHeld(held, view, v02);
          const { archiveMaterials } = sources.resolve(view, { ready: true, happenings }, { publicOnly: true });
          return catalogue(view, held, happenings, archiveMaterials, posts, v02.here);
        },
      };
    },
  };
}
