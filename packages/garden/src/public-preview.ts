import { createHash } from "node:crypto";
import {
  type ArchiveMaterialItem,
  archiveMaterialsUnit,
  calendarFromHeld,
  cleanManuscript,
  fileCid,
  type Happening,
  heldInCidOrder,
  resolveEventSlug,
  v02FromHeld,
} from "@pol/app-kit/kinds";
import { type CityView, citySeatMaps } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { recordCodeMap, resolveRecordSlug } from "@pol/contract/routes";
import type { PersonStore, Storage } from "@pol/host";
import { Cid, type CityState, decode, type Header, type OfficeTerm, type ValueMap } from "@pol/zu";
import { type Picture, type Preview, pictureOf } from "./preview.ts";

const MAX_PICTURE_BYTES = 3_145_728;
const MAX_ARTICLE_BYTES = 524_288;
const RESERVED_EVENT_SEGMENTS = new Set(["new", "host-apply", "peek"]);

const isMap = (value: unknown): value is ValueMap => value !== null && typeof value === "object" && !Array.isArray(value);
const cleanText = (value: string | undefined, limit: number): string => (value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
const sha256Hex = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");

function bodyOf(store: PersonStore, header: Header): ValueMap | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

export function isPublicPreviewRecordType(type: string): boolean {
  return (
    type.startsWith("ev/") ||
    type.startsWith("arc/") ||
    type === "tape/take" ||
    type === "tape/reel" ||
    type === "space/item" ||
    type === "live/report" ||
    type === "sola/auto" ||
    type === "v02/link" ||
    type === "city/role" ||
    type === "city/invite" ||
    type.startsWith("seat/")
  );
}

interface PublicIndex {
  readonly visibleEvents: readonly Happening[];
  readonly eventCodes: ReadonlyMap<string, string>;
  readonly eventChannels: readonly { readonly id: string; readonly ev: Happening }[];
  readonly eventChannelCodes: ReadonlyMap<string, string>;
  readonly topicChannels: readonly { readonly id: string; readonly rawId: string; readonly title: string }[];
  readonly topicChannelCodes: ReadonlyMap<string, string>;
  readonly blocks: readonly { readonly id: string; readonly item: ArchiveMaterialItem }[];
  readonly blockCodes: ReadonlyMap<string, string>;
  readonly plazaWorks: readonly { readonly id: string; readonly blockId: string; readonly item: ArchiveMaterialItem }[];
  readonly plazaWorkCodes: ReadonlyMap<string, string>;
  readonly materials: readonly ArchiveMaterialItem[];
  readonly eventByRef: ReadonlyMap<string, Happening>;
}

export function buildPublicIndex(storage: Storage, city: string, cityState: CityState, terms: readonly OfficeTerm[]): PublicIndex {
  const unit = archiveMaterialsUnit(city, city, true);
  let state = unit.init();
  for (const store of storage.holders({ to: city })) {
    for (const { cid, header } of store.select({ to: city })) {
      if (!isPublicPreviewRecordType(header.type)) continue;
      const rec: HeldRecord = { cid, header, body: bodyOf(store, header) };
      state = unit.apply(state, rec);
    }
  }
  const holding = (role: "coordinator" | "curator" | "inviter"): string[] =>
    [...cityState.roles].filter(([, roles]) => roles.has(role)).map(([did]) => did);
  const view: CityView = {
    did: city,
    label: "",
    me: undefined,
    resident: false,
    roles: [],
    residents: [...cityState.residents],
    holders: { coordinator: holding("coordinator"), curator: holding("curator"), inviter: holding("inviter") },
    terms,
    ...citySeatMaps(cityState),
    loaded: true,
  };
  const held = heldInCidOrder(state);
  const v02 = v02FromHeld(held, city);
  const happenings = calendarFromHeld(held, view, v02);
  const visibleEvents = happenings.filter((e) => e.standing === "on" && !e.binned && e.body.scope !== "link" && e.body.scope !== "polis");
  const { channels, archiveMaterials } = unit.view(state).resolve(view, { ready: true, happenings }, { publicOnly: true });

  const eventByRef = new Map(visibleEvents.map((e) => [e.ref, e]));
  const eventCodes = recordCodeMap(visibleEvents.map((e) => e.ref));
  const eventChannels = visibleEvents.map((ev) => ({ id: sha256Hex(ev.ref), ev }));
  const eventChannelCodes = recordCodeMap(eventChannels.map((c) => c.id));
  const topicChannels = channels
    .filter((c) => c.kind === "topic" && c.public !== false)
    .map((c) => ({ id: sha256Hex(c.id), rawId: c.id, title: c.title }));
  const topicChannelCodes = recordCodeMap(topicChannels.map((c) => c.id));
  const blocks: { readonly id: string; readonly item: ArchiveMaterialItem }[] = [];
  const seenBlocks = new Set<string>();
  for (const item of archiveMaterials) {
    if (!item.origin) continue;
    const id = sha256Hex(item.origin.blockRef);
    if (seenBlocks.has(id)) continue;
    seenBlocks.add(id);
    blocks.push({ id, item });
  }
  const blockCodes = recordCodeMap(blocks.map((b) => b.id));
  const deckRefCounts = new Map<string, number>();
  for (const item of archiveMaterials) {
    if (
      item.source === "archive" &&
      (item.workKind === "recap" || item.workKind === "article") &&
      item.article?.articles.length &&
      item.article.deckRef
    ) {
      deckRefCounts.set(item.article.deckRef, (deckRefCounts.get(item.article.deckRef) ?? 0) + 1);
    }
  }
  const plazaWorks: { readonly id: string; readonly blockId: string; readonly item: ArchiveMaterialItem }[] = [];
  const seenPlazaWorks = new Set<string>();
  for (const item of archiveMaterials) {
    if (item.source !== "archive") continue;
    const isMedia = item.kind === "image" || item.kind === "video";
    const isWritten = (item.workKind === "recap" || item.workKind === "article") && Boolean(item.article?.articles.length);
    if (!isMedia && !isWritten) continue;
    const deckRef = item.article?.deckRef;
    const useLegacyDeckRef = Boolean(deckRef && (!item.ref.startsWith("work:") || (deckRefCounts.get(deckRef) ?? 0) <= 1));
    const id = isWritten && useLegacyDeckRef && deckRef ? deckRef : item.ref;
    if (seenPlazaWorks.has(id)) continue;
    seenPlazaWorks.add(id);
    plazaWorks.push({ id, blockId: sha256Hex(id), item });
  }
  const plazaWorkCodes = recordCodeMap(plazaWorks.map((w) => w.id));
  return {
    visibleEvents,
    eventCodes,
    eventChannels,
    eventChannelCodes,
    topicChannels,
    topicChannelCodes,
    blocks,
    blockCodes,
    plazaWorks,
    plazaWorkCodes,
    materials: archiveMaterials,
    eventByRef,
  };
}

function itemImageCid(item: ArchiveMaterialItem): string | undefined {
  if (item.posterCid) return item.posterCid;
  if (item.kind === "image") return item.fileCid ?? item.cid;
  return item.article?.cover?.cid ?? item.publication?.figures[0]?.cid ?? item.article?.legacyPublication?.figures[0]?.cid;
}

function firstEventMaterial(index: PublicIndex, eventRef: string): readonly ArchiveMaterialItem[] {
  return index.materials.filter((m) => m.sourceEvent === eventRef || m.eventRef === eventRef);
}

type ReadBlob = (cid: Cid, limit: number) => Promise<Uint8Array | undefined>;

async function loadPictureByCid(cidText: string | undefined, readBlob: ReadBlob): Promise<Picture | undefined> {
  if (!cidText) return undefined;
  try {
    const cid = Cid.parse(cidText);
    return pictureOf(await readBlob(cid, MAX_PICTURE_BYTES));
  } catch {
    return undefined;
  }
}

async function loadManuscriptSummary(
  item: ArchiveMaterialItem,
  readBlob: ReadBlob,
): Promise<{ readonly title?: string; readonly lead?: string } | undefined> {
  const first = item.article?.articles[0] ?? item.deck?.articles[0];
  if (!first) return undefined;
  try {
    const bytes = await readBlob(Cid.parse(first.cid), MAX_ARTICLE_BYTES);
    if (!bytes) return undefined;
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const pages = item.article?.pages ?? item.deck?.pages;
    const manuscript = cleanManuscript(parsed, pages && pages > 0 ? pages : undefined);
    if (!manuscript) return undefined;
    return { ...(manuscript.title ? { title: manuscript.title } : {}), ...(manuscript.lead ? { lead: manuscript.lead } : {}) };
  } catch {
    return undefined;
  }
}

function decodeSegment(raw: string): string | undefined {
  try {
    return decodeURIComponent(raw);
  } catch {
    return undefined;
  }
}

function encodePreviewPath(path: string, version: string): string {
  const encoded = path
    .slice(1)
    .split("/")
    .map((part) => encodeURIComponent(decodeSegment(part) ?? part))
    .join("/");
  return `/.well-known/pol-garden/public-preview/${encoded}?v=${version}`;
}

export async function publicRoutePreview(path: string, index: PublicIndex, readBlob: ReadBlob): Promise<Preview | undefined> {
  if (path.length > 2048 || /%(?:2e|2f|5c)|\\|\/\.\.?(?:\/|$)/i.test(path)) return undefined;
  const rawParts = path.slice(1).split("/").filter(Boolean);
  const parts = rawParts.map(decodeSegment);
  if (parts.some((p) => p === undefined)) return undefined;
  const segments = parts as string[];

  const finish = async (
    title: string,
    description: string,
    article: boolean,
    imageCids: readonly (string | undefined)[],
  ): Promise<Preview | undefined> => {
    const cleanTitle = cleanText(title, 200);
    if (!cleanTitle) return undefined;
    let image: Picture | undefined;
    for (const cid of imageCids) {
      image = await loadPictureByCid(cid, readBlob);
      if (image) break;
    }
    return {
      page: {
        personal: false,
        title: cleanTitle,
        description: cleanText(description, 400),
        article,
        ...(image ? { image: { path: encodePreviewPath(path, image.version), wide: image.wide } } : {}),
      },
      ...(image ? { image } : {}),
    };
  };

  if (segments[0] === "events" && segments.length === 2) {
    const slug = segments[1] ?? "";
    if (!slug || RESERVED_EVENT_SEGMENTS.has(slug)) return undefined;
    const ev = resolveEventSlug(slug, index.visibleEvents, index.eventCodes);
    if (!ev) return undefined;
    const mats = firstEventMaterial(index, ev.ref);
    const cids = [ev.body.coverFile ? fileCid(ev.body.coverFile) : undefined, ...mats.map(itemImageCid)];
    return finish(ev.body.title, ev.body.about || ev.body.place, false, cids);
  }

  if (segments[0] === "archive" && segments[1] === "e" && segments.length === 3) {
    const slug = segments[2] ?? "";
    const match = resolveRecordSlug(
      slug,
      index.eventChannels,
      (c) => c.id,
      (c) => c.ev.body.title,
      index.eventChannelCodes,
    );
    if (!match) return undefined;
    const ev = match.ev;
    const mats = firstEventMaterial(index, ev.ref);
    let lead: string | undefined;
    for (const m of mats) {
      if (m.article?.articles.length || m.deck?.articles.length) {
        lead = (await loadManuscriptSummary(m, readBlob))?.lead;
        if (lead) break;
      }
    }
    const desc = lead || mats.find((m) => m.excerpt)?.excerpt || ev.body.about || ev.body.place;
    const cids = [...mats.map(itemImageCid), ev.body.coverFile ? fileCid(ev.body.coverFile) : undefined];
    return finish(ev.body.title, desc, false, cids);
  }

  if (segments[0] === "archive" && segments[1] === "c" && segments.length === 3) {
    const slug = segments[2] ?? "";
    const topic = resolveRecordSlug(
      slug,
      index.topicChannels,
      (c) => c.id,
      (c) => c.title,
      index.topicChannelCodes,
    );
    if (!topic) return undefined;
    const mats = index.materials.filter((m) => m.channelRef === topic.rawId || m.topicRefs?.includes(topic.rawId));
    return finish(topic.title, mats.find((m) => m.excerpt)?.excerpt ?? "", false, mats.map(itemImageCid));
  }

  const blockSlug =
    segments[0] === "archive" && segments[1] === "b" && segments.length === 3
      ? segments[2]
      : segments[0] === "archive" && segments[1] === "c" && segments[3] === "b" && segments.length === 5
        ? segments[4]
        : undefined;
  if (blockSlug) {
    const match = resolveRecordSlug(
      blockSlug,
      index.blocks,
      (b) => b.id,
      (b) => b.item.title,
      index.blockCodes,
    );
    if (!match) return undefined;
    const item = match.item;
    const manuscript = item.article || item.deck ? await loadManuscriptSummary(item, readBlob) : undefined;
    const evRef = item.sourceEvent ?? item.eventRef;
    const parentEvent = evRef ? index.eventByRef.get(evRef) : undefined;
    const cids = [itemImageCid(item), parentEvent?.body.coverFile ? fileCid(parentEvent.body.coverFile) : undefined];
    return finish(
      manuscript?.title || item.title,
      manuscript?.lead || item.excerpt,
      item.article !== undefined || item.deck !== undefined || item.kind === "text",
      cids,
    );
  }

  if (segments[0] === "plaza" && segments[1] === "work" && segments.length === 3) {
    const workSlug = segments[2] ?? "";
    if (!workSlug) return undefined;
    const workMatch =
      resolveRecordSlug(
        workSlug,
        index.plazaWorks,
        (w) => w.id,
        (w) => w.item.title,
        index.plazaWorkCodes,
      ) ?? index.plazaWorks.find((w) => w.blockId === workSlug || w.item.ref === workSlug);
    const blockMatch = workMatch
      ? undefined
      : resolveRecordSlug(
          workSlug,
          index.blocks,
          (b) => b.id,
          (b) => b.item.title,
          index.blockCodes,
        );
    const item =
      workMatch?.item ??
      blockMatch?.item ??
      resolveRecordSlug(
        workSlug,
        index.materials,
        (m) => m.ref,
        (m) => m.title,
      );
    if (!item) return undefined;
    const manuscript = item.article || item.deck ? await loadManuscriptSummary(item, readBlob) : undefined;
    const evRef = item.sourceEvent ?? item.eventRef;
    const parentEvent = evRef ? index.eventByRef.get(evRef) : undefined;
    const fromImageCids = (item.from ?? item.article?.from ?? []).map((rawRef) => {
      const linked = index.materials.find((m) => m.ref === rawRef && m.kind === "image");
      return linked ? itemImageCid(linked) : undefined;
    });
    const cids = [itemImageCid(item), ...fromImageCids, parentEvent?.body.coverFile ? fileCid(parentEvent.body.coverFile) : undefined];
    return finish(
      manuscript?.title || item.title,
      manuscript?.lead || item.excerpt || parentEvent?.body.title || "",
      item.article !== undefined || item.deck !== undefined || item.kind === "text",
      cids,
    );
  }

  return undefined;
}
