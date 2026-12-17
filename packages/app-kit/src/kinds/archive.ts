import { type CityView, resolveCityDid } from "@pol/contract/city";
import { compareCid } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type BlobRef, isBlobRef, sha256, toHex, utf8 } from "@pol/zu";
import type { AppServices } from "../context.ts";
import { type Item, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { CreatorCredits, creatorFields } from "./creator.ts";
import { ref } from "./events.ts";
import { cutFieldsOf, parseHeld, readV02, type V02Archive, v02FromHeld, v02IdOf } from "./v02.ts";

/**
 * A blob reference (specs/data-model.md "`blob` Type"), as ctx.files.put gives it in `ref`. A record that holds
 * one is what lets the city's host take the file, so a body that names a file by `cid` carries it in `blob` too.
 */
export const blobSchema: Schema<BlobRef> = {
  is: (x): x is BlobRef => {
    if (x === null || typeof x !== "object" || Array.isArray(x)) return false;
    const b = x as Record<string, unknown>;
    return b.$type === "blob" && typeof b.mime === "string" && b.ref !== null && typeof b.ref === "object";
  },
};

export function archiveCreditsOf(body: unknown): CreatorCredits {
  if (!CreatorCredits.is(body)) return {};
  const { creator, creditText } = body;
  return { ...(creator ? { creator } : {}), ...(creditText ? { creditText } : {}) };
}

const ArchiveKeywordList = s.array(s.text(60), 8);
export const ArchiveCatalog = s.object({
  title: s.optional(s.text(120)),
  byline: s.optional(s.array(s.object({ name: s.text(160), roleName: s.text(60) }), 8)),
  keywords: s.optional(ArchiveKeywordList),
  entries: s.array(s.object({ lang: s.text(35), title: s.text(120), summary: s.text(400), keywords: ArchiveKeywordList }), 4),
});
export type ArchiveCatalog = Infer<typeof ArchiveCatalog>;

export function catalogCredits(credits: CreatorCredits, catalog?: ArchiveCatalog): CreatorCredits {
  if (credits.creator || credits.creditText || !catalog?.byline?.length) return credits;
  const unique = new Map(catalog.byline.map(({ name, roleName }) => [JSON.stringify([name, roleName]), { name, roleName }]));
  return { creator: [...unique.values()] };
}

export function archiveCreatorKey(source: string, article = false): string {
  return `creator:${article ? "article:" : ""}${toHex(sha256(utf8(source)))}`;
}

export const ArchiveCredits = record("arc/sharer", s.object({ credits: CreatorCredits }));
export type ArchiveCreditUpdate = Item<{ readonly credits: CreatorCredits }>;

export function archiveCreditUpdates(records: readonly ArchiveCreditUpdate[]) {
  const byKey = new Map<string, ArchiveCreditUpdate[]>();
  for (const record of [...records].sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid))) {
    if (Object.keys(record.body.credits).some((field) => field !== "creator" && field !== "creditText")) continue;
    const rows = byKey.get(record.key);
    if (rows) rows.push(record);
    else byKey.set(record.key, [record]);
  }
  return (
    source: string,
    allowed: (by: string) => boolean,
    article?: Pick<Item<unknown>, "at">,
    fill?: { original: CreatorCredits; hosts: readonly string[] | undefined },
  ) => {
    const rows = byKey.get(archiveCreatorKey(source, article !== undefined));
    if (!rows) return;
    let applied = rows.find((row) => (!article || row.at >= article.at) && allowed(row.by));
    if (fill?.hosts) {
      const current = applied?.body.credits ?? fill.original;
      if (!current.creator && !current.creditText) {
        const after = applied?.at ?? -Infinity;
        const hosts = fill.hosts;
        const added = rows.findLast((row) => row.at > after && row.body.credits.creator?.length && hosts.includes(row.by));
        if (added) applied = added;
      }
    }
    return applied ? { cid: applied.cid, credits: archiveCreditsOf(applied.body.credits) } : undefined;
  };
}

const ChannelBody = s.object({
  title: s.text(80),
  about: s.optional(s.string(400)),
  status: s.optional(s.oneOf("open", "closed")),
  set: s.optional(s.boolean()),
  owner: s.optional(s.text(128)),
});
export type ArchiveChannel = Infer<typeof ChannelBody>;
export const ArchiveChannels = record("arc/channel", ChannelBody);

export const CollectionChange = s.object({
  title: s.optional(s.text(80)),
  about: s.optional(s.string(400)),
  status: s.optional(s.oneOf("open", "closed")),
  removed: s.optional(s.boolean()),
});
type Change = Infer<typeof CollectionChange>;
type ChannelEdit = Item<{ readonly collection?: Change | undefined }>;

const legacyCommunityCollections = new Set([
  "1d76547b4bb4d265890e76032ca3975e8caee903410f6c2c7a374c5bfd8c52f4",
  "0ecb2ebcdb3210fd0383f8660a8785ac56731fe993b3b5a89298ae4ec48b5db7",
]);

export const collectionEditKey = (source: string, field: keyof Change) => `collection:${toHex(sha256(utf8(source)))}:${field}`;

export function resolveArchiveChannels(
  channels: readonly Item<ArchiveChannel>[],
  edits: readonly ChannelEdit[],
  city: string,
  coordinator: (did: string, at: number) => boolean,
) {
  const changes = new Map<string, ChannelEdit[]>();
  for (const edit of edits) {
    if (!edit.body.collection || !edit.key.startsWith("collection:")) continue;
    const group = changes.get(edit.key);
    if (group) group.push(edit);
    else changes.set(edit.key, [edit]);
  }
  for (const group of changes.values()) group.sort((a, b) => b.at - a.at || compareCid(b.cid, a.cid));
  const result: Item<ArchiveChannel & { owner: string }>[] = [];
  for (const channel of channels) {
    const { by, key, body } = channel;
    const source = ref(by, key);
    const legacy = body.owner === undefined && legacyCommunityCollections.has(toHex(sha256(utf8(`${city}\0${source}`))));
    const owner = legacy ? city : (body.owner ?? by);
    if (owner !== by && owner !== city) continue;
    if (by !== city && (owner === city || body.set) && !coordinator(by, channel.at)) continue;
    if ((owner !== city && !body.set) || !changes.size) {
      result.push({ ...channel, body: { ...body, owner } });
      continue;
    }
    let { at, pending } = channel;
    const value = <K extends keyof Change>(field: K) => {
      const edit = changes
        .get(collectionEditKey(source, field))
        ?.find(
          (e) =>
            e.at >= channel.at &&
            e.body.collection?.[field] !== undefined &&
            (owner === city ? e.by === city || coordinator(e.by, e.at) : e.by === owner),
        );
      if (!edit) return;
      const next = edit.body.collection?.[field];
      if (next !== undefined) {
        at = Math.max(at, edit.at);
        pending ||= edit.pending;
      }
      return next;
    };
    if (owner === city && value("removed")) continue;
    const title = value("title") ?? body.title;
    const about = value("about") ?? body.about;
    const status = body.set ? body.status : (value("status") ?? body.status);
    result.push({
      ...channel,
      at,
      pending,
      body: { ...body, title, ...(about !== undefined ? { about } : {}), ...(status ? { status } : {}), owner },
    });
  }
  return result;
}

export const ARCHIVE_TEXT_LIMIT = 300_000;
export const ARCHIVE_RECORD_TEXT_LIMIT = 1024 * 1024;
export const ARCHIVE_TEXT_KINDS = ["text", "transcript", "questions"] as const;
export type ArchiveTextKind = (typeof ARCHIVE_TEXT_KINDS)[number];

export const isArchiveText = (kind: string): kind is ArchiveTextKind => ARCHIVE_TEXT_KINDS.some((k) => k === kind);

export function importedTextKind(title: string): ArchiveTextKind {
  const prefix = title.match(/^([^·]+?)\s*·\s*\S/u)?.[1]?.toLowerCase();
  if (prefix === "转录" || prefix === "转录（中文原文）" || prefix === "transcript") return "transcript";
  if (prefix === "报名提问" || prefix === "sign-up questions") return "questions";
  return "text";
}

const Publication = s.object({
  lead: s.optional(s.string(2000)),
  figures: s.array(
    s.object({ slide: s.int(), cid: s.text(200), type: s.text(80), size: s.int(), w: s.int(), h: s.int(), blob: blobSchema }),
    80,
  ),
});

export type ArchivePublication = Infer<typeof Publication>;

const publicationSchema: Schema<ArchivePublication> = {
  is: (value): value is ArchivePublication =>
    Publication.is(value) &&
    value.figures.every(
      (f) =>
        f.slide > 0 &&
        f.w > 0 &&
        f.h > 0 &&
        f.size > 0 &&
        ["image/png", "image/jpeg", "image/webp"].includes(f.type) &&
        isBlobRef(f.blob) &&
        f.blob.ref.toString() === f.cid &&
        f.blob.size === f.size &&
        f.blob.mime === f.type,
    ),
};

const ItemBody = s.object({
  ...creatorFields,
  kind: s.oneOf("link", "note", "audio", ...ARCHIVE_TEXT_KINDS),
  title: s.text(120),
  url: s.optional(s.string(2000)),
  text: s.optional(s.string(ARCHIVE_RECORD_TEXT_LIMIT)),
  publication: s.optional(publicationSchema),
  event: s.optional(s.string(600)),
  tags: s.optional(s.array(s.string(40), 12)),
  about: s.optional(s.string(1000)),
  desc: s.optional(s.string(400)),
  site: s.optional(s.string(80)),
  pic: s.optional(
    s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) }),
  ),
  private: s.optional(s.boolean()),
  sharer: s.optional(s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) })),
  from: s.optional(s.array(s.string(600), 60)),
});
export type Material = Infer<typeof ItemBody>;

export const Materials = record("arc/item", ItemBody);
export const Hidden = record("arc/hide", s.object({}));

export interface ArchiveItem extends Item<Material> {
  readonly textSource?: string;
  readonly incomplete?: true;
}

export function archiveItems(old: V02Archive, real: readonly Item<Material>[], takes: readonly Item<unknown>[] = []): ArchiveItem[] {
  const recordings = new Set(takes.map((take) => old.here(ref(take.by, take.key))));
  const originals = new Map(old.of(Materials).map((entry) => [v02IdOf(entry.body), entry]));
  return old.with(Materials, real).map((item): ArchiveItem => {
    const { body } = item;
    if (body.kind === "link" || body.kind === "audio") return item;
    const id = v02IdOf(body);
    if (body.kind === "note" && item.key.startsWith("tape-")) {
      const take = old.here(ref(item.by, item.key.slice(5)));
      const duration = body.tags?.includes("录制") && /^时长 \d+(?::\d+)+(?:\s+\d+(?::\d+)+ 重点)*$/u.test(body.text ?? "");
      if (recordings.has(take) || duration) return { ...item, body: { ...body, kind: "audio" } };
    }
    const kind = body.kind === "note" ? (id ? importedTextKind(body.title) : "text") : body.kind;
    const current = kind === body.kind ? item : { ...item, body: { ...body, kind } };
    const prefix = body.text;
    if (!id || !cutFieldsOf(body)?.has("body") || prefix?.length !== 20_000 || !prefix.endsWith("…")) return current;
    const original = originals.get(id);
    const text = original?.body.text;
    if (
      original &&
      original.key === item.key &&
      old.links.did(original.by) === item.by &&
      original.to === item.to &&
      original.body.title === body.title &&
      !original.body.private &&
      isArchiveText(original.body.kind) &&
      !cutFieldsOf(original.body)?.has("body") &&
      text &&
      text.length > prefix.length &&
      text.startsWith(prefix.slice(0, -1))
    ) {
      return { ...current, textSource: original.cid, body: { ...current.body, text } };
    }
    return { ...current, incomplete: true };
  });
}

const FileRef = s.object({
  cid: s.string(200),
  type: s.string(120),
  size: s.int(),
  name: s.optional(s.string(120)),
  blob: s.optional(blobSchema),
});
const PicRef = s.object({ cid: s.string(200), type: s.string(80), size: s.int(), w: s.int(), h: s.int(), blob: s.optional(blobSchema) });

const FileBody = s.object({
  ...creatorFields,
  kind: s.oneOf("image", "file", "video", "audio"),
  title: s.text(120),
  about: s.optional(s.string(1000)),
  file: FileRef,
  w: s.optional(s.int()),
  h: s.optional(s.int()),
  dur: s.optional(s.int()),
  pages: s.optional(s.int()),
  cover: s.optional(PicRef),
  event: s.optional(s.string(600)),
  private: s.optional(s.boolean()),
  sharer: s.optional(s.object({ by: s.optional(s.string(600)), who: s.optional(s.string(40)), url: s.optional(s.string(500)) })),
  from: s.optional(s.array(s.string(600), 60)),
});
export type FileMaterial = Infer<typeof FileBody>;
export const FileMaterials = record("arc/file", FileBody);

const SharerSchema = s.object({
  by: s.optional(s.string(600)),
  who: s.optional(s.string(40)),
  url: s.optional(s.string(500)),
});

const DeckBody = s.object({
  ...creatorFields,
  title: s.text(120),
  pages: s.int(),
  files: s.array(FileRef, 200),
  take: s.optional(s.string(600)),
  cover: s.optional(PicRef),
  event: s.optional(s.string(600)),
  about: s.optional(s.string(1000)),
  private: s.optional(s.boolean()),
  sharer: s.optional(SharerSchema),
  from: s.optional(s.array(s.string(600), 60)),
});
/** Archive Illustrated Deck (`arc/deck`) record body. */
export type DeckMaterial = Infer<typeof DeckBody>;
/** Record descriptor for Illustrated Decks (`arc/deck`). */
export const DeckMaterials = record("arc/deck", DeckBody);

const FlipBody = s.object({
  flips: s.array(s.object({ t: s.int(), page: s.int() }), 2000),
  end: s.int(),
  src: s.optional(s.oneOf("auto", "hand", "live")),
});
/** Archive deck slide-turn synchronization (`arc/flip`) record body. */
export type DeckFlip = Infer<typeof FlipBody>;
/** Record descriptor for deck slide-turn synchronization (`arc/flip`). */
export const DeckFlips = record("arc/flip", FlipBody);

const ArticleBody = s.object({
  ...creatorFields,
  deck: s.string(600),
  lang: s.string(40),
  file: s.string(200),
  size: s.int(),
  blob: s.optional(blobSchema),
});
/** Archive deck edited article (`arc/article`) record body. */
export type DeckArticle = Infer<typeof ArticleBody>;
/** Record descriptor for deck edited articles (`arc/article`). */
export const DeckArticles = record("arc/article", ArticleBody);

/** How an item stands: open, hidden, deleted, or only for its author and the coordinators (mine). */
export const Marks = record("arc/mark", s.object({ to: s.oneOf("open", "hide", "drop", "mine") }));

const withResolvedSharer = <T extends { readonly sharer?: { readonly by?: string; readonly who?: string; readonly url?: string } }>(
  item: Item<T>,
  city: CityView,
): Item<T> => {
  const by = item.body.sharer?.by;
  if (!by) return item;
  const resolved = resolveCityDid(city, by);
  if (resolved === by) return item;
  return { ...item, body: { ...item.body, sharer: { ...item.body.sharer, by: resolved } } };
};

/** Fold the visible archive items synchronously from a held record slice (pure, no store queries). */
export function archiveFromHeld(held: readonly HeldRecord[], city: CityView, v02?: V02Archive): Item<Material>[] {
  const old = v02 ?? v02FromHeld(held, city.did);
  const real = parseHeld(held, Materials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const items = archiveItems(old, real).map((item): Item<Material> => {
    const was = item.body.event;
    const event = was === undefined ? was : old.here(was);
    const updated = event === undefined || event === was ? item : { ...item, body: { ...item.body, event } };
    return withResolvedSharer(updated, city);
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(items.map((item) => [ref(item.by, item.key), item.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    const byAuthor = authors.get(mark.key) === mark.by;
    const byCoordinator = coordinators.has(mark.by) && mark.body.to !== "mine";
    if (byAuthor || byCoordinator) gone.add(mark.key);
  }
  return items.filter((item) => item.archived === true || (item.body.private !== true && !gone.has(ref(item.by, item.key))));
}

/** Fold visible archive files (`arc/file`) synchronously from a held record slice (pure, no store queries). */
export function archiveFilesFromHeld(held: readonly HeldRecord[], city: CityView, v02?: V02Archive): Item<FileMaterial>[] {
  const old = v02 ?? v02FromHeld(held, city.did);
  const real = parseHeld(held, FileMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const files = old.with(FileMaterials, real).map((f): Item<FileMaterial> => {
    const was = f.body.event;
    const event = was === undefined ? was : old.here(was);
    const updated = event === undefined || event === was ? f : { ...f, body: { ...f.body, event } };
    return withResolvedSharer(updated, city);
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(files.map((f) => [ref(f.by, f.key), f.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    if (authors.get(mark.key) === mark.by || (coordinators.has(mark.by) && mark.body.to !== "mine")) gone.add(mark.key);
  }
  return files.filter((f) => f.archived === true || (f.body.private !== true && !gone.has(ref(f.by, f.key))));
}

/** Fold visible Illustrated Decks (`arc/deck`) synchronously from a held record slice (pure, no store queries). */
export function archiveDecksFromHeld(held: readonly HeldRecord[], city: CityView, v02?: V02Archive): Item<DeckMaterial>[] {
  const old = v02 ?? v02FromHeld(held, city.did);
  const real = parseHeld(held, DeckMaterials, city.did);
  const hidden = parseHeld(held, Hidden, city.did);
  const marks = parseHeld(held, Marks, city.did);
  const decks = old.with(DeckMaterials, real).map((d): Item<DeckMaterial> => {
    const wasEvent = d.body.event;
    const event = wasEvent === undefined ? wasEvent : old.here(wasEvent);
    const wasTake = d.body.take;
    const take = wasTake === undefined ? wasTake : old.here(wasTake);
    const updated =
      (event === undefined || event === wasEvent) && (take === undefined || take === wasTake)
        ? d
        : {
            ...d,
            body: {
              ...d.body,
              ...(event !== undefined ? { event } : {}),
              ...(take !== undefined ? { take } : {}),
            },
          };
    return withResolvedSharer(updated, city);
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(decks.map((d) => [ref(d.by, d.key), d.by]));
  const seenMark = new Set<string>();
  const openedByAuthor = new Set<string>();
  for (const mark of marks) {
    const mk = `${mark.by}|${mark.key}`;
    if (seenMark.has(mk)) continue;
    seenMark.add(mk);
    const byAuthor = authors.get(mark.key) === mark.by;
    if (mark.body.to === "open") {
      if (byAuthor) openedByAuthor.add(mark.key);
      continue;
    }
    if (byAuthor || (coordinators.has(mark.by) && mark.body.to !== "mine")) gone.add(mark.key);
  }
  return decks.filter((d) => {
    if (d.archived === true) return true;
    const dRef = ref(d.by, d.key);
    if (gone.has(dRef)) return false;
    return d.body.private !== true || openedByAuthor.has(dRef);
  });
}

/**
 * The archive as people see it: everything added, less what someone in office hid. Newest first. What the city
 * keeps from V0.2 (kinds/v02.ts) is in it until its author adds it again, marked `archived`: nobody hides it, and its
 * event is the ref of where that event is now. `v02` is that archive when the caller has read it already, with the
 * readings of arc/item, following ev/event and arc/item (readV02's `read` and `follow`).
 */
export async function readArchive(store: AppServices["store"], city: CityView, v02?: V02Archive): Promise<Item<Material>[]> {
  const [real, hidden, marks, old] = await Promise.all([
    Materials.list(store, { to: city.did }),
    Hidden.list(store, { to: city.did }),
    Marks.list(store, { to: city.did }),
    v02 ?? readV02(store, city.did, ["arc/item"], ["ev/event", "arc/item"]),
  ]);
  const items = archiveItems(old, real).map((item): Item<Material> => {
    const was = item.body.event;
    const event = was === undefined ? was : old.here(was);
    const updated = event === undefined || event === was ? item : { ...item, body: { ...item.body, event } };
    return withResolvedSharer(updated, city);
  });
  const inOffice = new Set([...city.holders.curator, ...city.holders.coordinator]);
  const coordinators = new Set(city.holders.coordinator);
  const gone = new Set(hidden.filter((h) => inOffice.has(h.by)).map((h) => h.key));
  const authors = new Map(items.map((item) => [ref(item.by, item.key), item.by]));
  for (const mark of marks) {
    if (mark.body.to === "open") continue;
    const byAuthor = authors.get(mark.key) === mark.by;
    const byCoordinator = coordinators.has(mark.by) && mark.body.to !== "mine";
    if (byAuthor || byCoordinator) gone.add(mark.key);
  }
  return items.filter((item) => item.archived === true || (item.body.private !== true && !gone.has(ref(item.by, item.key))));
}

/** An http(s) address, or undefined: the only links a page will draw. */
export function safeUrl(text: string): string | undefined {
  try {
    const url = new URL(text.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}
