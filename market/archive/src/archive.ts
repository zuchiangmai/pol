import {
  type AppContext,
  ARCHIVE_TEXT_LIMIT,
  ArchiveCredits,
  archiveCreatorKey,
  archiveCreditsOf,
  articleImages,
  articleWorkGroupKey,
  CreatorCredits,
  cell,
  cleanManuscript,
  collectionEditKey,
  compileManuscript,
  coordinatorAt,
  createServiceClient,
  deliveryProgress,
  derive,
  detectCameraContainer,
  extractCameraPhotoJpeg,
  FileMaterials,
  fillTranscriptGaps,
  inferPresentationSlides,
  isArchiveText,
  isCameraPhotoFileLike,
  isManuscript,
  type LivePackFile,
  type LiveReport,
  localReady,
  type Manuscript,
  Marks,
  type Material,
  Materials,
  newKey,
  type PAGE_SERVICES,
  presentationFile,
  presentationLink,
  probeImageMeta,
  publicationBody,
  readLivePack,
  readTranscript,
  readTranslation,
  reviewersOf,
  type SpeechToken,
  segsOfTokens,
  TAPE_FILE_TYPE,
  type Take,
  type TakeBody,
  type TakePart,
  Takes,
  type TranscriptFile,
  type TranscriptSeg,
  type TranslationFile,
  transcriptBytes,
  transcriptGaps,
  translationBytes,
  translationLang,
} from "@pol/app-kit";
import { type ArticleFile, articleBytes, type LinkedArticle, readArticle, restoreFigureMetadata } from "./article.ts";
import { readingEditions } from "./article-languages.ts";
import { cleanName } from "./byline.ts";
import { readCaptions } from "./captions.ts";
import { CATALOG_TEXT, type CatalogSource, catalogLanguages } from "./catalog.ts";
import { type CatalogTarget, catalogQueue, retryableCatalogError } from "./catalog-jobs.ts";
import { archiveCommands, type PublishArticleInput, type PublishArticleResult } from "./commands.ts";
import { type Composition, type CompositionResult, composeChanged, composeConflict, composeInvalid, composition } from "./composition.ts";
import { recordingEditions } from "./editions.ts";
import { type ArchiveFiles, filesOf, type KeptFile } from "./files.ts";
import { draftFlips, evenFlips } from "./flip-align.ts";
import {
  type CityNow,
  canAdd,
  canAddCreator,
  canCreditArticle,
  canEditArticle,
  canFlip,
  canShare,
  cleanFlipSet,
  cleanSharer,
  fold,
  homes,
  idOf,
  isBlockOwner,
  linkTitle,
  markable,
  mayAuto,
  mayDropChan,
  mayOrder,
  mayRename,
  mayTalk,
  pairedArticleBlockOf,
  type Records,
  type TapeMemo,
  visible,
  type World,
  zoneName,
} from "./fold.ts";
import {
  type ArcBlock,
  type ArcCard,
  type ArcChan,
  type ArcDest,
  type Archive,
  type ArchiveModel,
  type ArchivePref,
  type ArcMarkTo,
  type ArcNewItem,
  type ArcSharer,
  AUTO_EVENTS,
  AUTO_TAG_LENGTH,
  AUTO_TAGS,
  type Block,
  type Chan,
  EDITION_WAIT_MS,
  type EditionResult,
  isCommunityCollection,
  isSlidePreview,
  ORDER_MAX,
  PREVIEW_PAGES,
  type TranscriptMode,
} from "./model.ts";
import {
  type AdoptArchiveDeliverableInput,
  adoptArchiveDeliverable,
  inspectArchiveDeliverable,
  type SaveRecapInput,
  saveArchiveRecap,
} from "./recap.ts";
import {
  Articles,
  AutoCollects,
  Channels,
  Comments,
  Connects,
  Decks,
  type Edit,
  Edits,
  Flips,
  Orders,
  Prefs,
  Sharers,
  STT_KEY,
  type SttJob,
  type TranscriptHistory,
  Translations,
} from "./records.ts";
import { type ArchiveServices, servicesOf } from "./services.ts";
import { manuscriptSources } from "./sources.ts";
import { matchingTranslations, transcriptStamp } from "./transcript-edit.ts";
import { type ArchiveSlice, archiveUnit } from "./units.ts";
import { firstUploads } from "./uploads.ts";

export type Ctx = AppContext<
  (typeof PAGE_SERVICES)[number] | "data" | "files",
  "svc.ai" | "svc.eventinbox" | "svc.link" | "svc.stt" | "svc.shot" | "domain.services" | "domain.events"
>;

const EMPTY_WORLD: World = {
  chans: new Map(),
  blocks: new Map(),
  conns: new Map(),
  comments: new Map(),
  cities: new Map(),
  events: new Map(),
  city: { did: "", label: "", residents: [], coordinators: [] },
  byRef: new Map(),
  tapes: new Map(),
  reports: new Map(),
};

const EMPTY: Archive = {
  read: false,
  me: "",
  here: null,
  residents: [],
  chans: new Map(),
  blocks: new Map(),
  conns: new Map(),
  comments: new Map(),
  cities: new Map(),
  tapes: new Map(),
  reports: new Map(),
  dests: [],
  ai: "",
  cards: false,
};

const MAX_FILE_BYTES = 200 * 1024 * 1024;

export { sentenceBatches } from "./editions.ts";

const VIDEO_TYPES = new Set(["video/mp4", "video/webm", "video/quicktime"]);
const AUDIO_MIME_BY_EXT: Readonly<Record<string, string>> = {
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  wav: "audio/wav",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  webm: "audio/webm",
  flac: "audio/flac",
};
const AUDIO_TYPES = new Set([
  "audio/mpeg",
  "audio/mp3",
  "audio/mp4",
  "audio/x-m4a",
  "audio/m4a",
  "audio/aac",
  "audio/wav",
  "audio/wave",
  "audio/x-wav",
  "audio/ogg",
  "audio/opus",
  "audio/webm",
  "audio/flac",
]);

function normalizeVideoMime(raw: string | undefined): string {
  const essence = (raw?.split(";")[0] ?? "").trim().toLowerCase();
  if (essence === "video/x-m4v") return "video/mp4";
  return VIDEO_TYPES.has(essence) ? essence : "";
}

function normalizeAudioMime(raw: string | undefined, name: string | undefined): string {
  const essence = (raw?.split(";")[0] ?? "").trim().toLowerCase();
  if (AUDIO_TYPES.has(essence)) {
    if (essence === "audio/mp3") return "audio/mpeg";
    if (essence === "audio/x-m4a" || essence === "audio/m4a") return "audio/mp4";
    if (essence === "audio/wave" || essence === "audio/x-wav") return "audio/wav";
    if (essence === "audio/opus") return "audio/ogg";
    return essence;
  }
  const ext = /\.([a-z0-9]+)$/i.exec(name ?? "")?.[1]?.toLowerCase() ?? "";
  return AUDIO_MIME_BY_EXT[ext] ?? "";
}

const NO = {
  add: "You can’t add items here.",
  set: "Only coordinators can change this.",
  mark: "You don’t have permission.",
  edit: "Only the author can edit this.",
  talk: "You can’t comment here.",
  empty: "Write something first.",
  gone: "Item not found",
  made: "Couldn’t generate. Try again.",
} as const;

const STT = {
  off: "Transcription isn’t turned on in this city.",
  had: "This recording already has a transcript.",
  mute: "This recording has no audio to transcribe.",
  unsent: "The audio hasn’t reached the city yet. Try again later.",
  failed: "Transcription failed. Try again.",
  slow: "Transcription took too long. Try again.",
  silent: "No speech was heard in this recording.",
  stopped: "Transcription stopped.",
  captions: "This file has no timed captions. Choose an SRT or WebVTT file.",
  busy: "This recording is being transcribed. Try again when it’s done.",
  changed: "The recording changed. Try again.",
  unreadable: "Couldn’t open the previous transcript. Try again.",
  incomplete: "The new transcript missed part of the recording. The previous transcript is unchanged.",
  undo: "There’s no previous transcript on this device.",
} as const;
const STT_SAID = new Set<string>(Object.values(STT));
const STT_POLL_MS = 3000;
const STT_POLLS = 2400;
const STT_SEND_WAITS = 600;
const STT_START_TRIES = 4;
const EDITION_ATTEMPTS = 2;
const EDITION_RETRY_MS = 3000;

const tokensOf = (raw: readonly unknown[]): SpeechToken[] =>
  raw.flatMap((x) => {
    if (x === null || typeof x !== "object") return [];
    const { text, start, end, speaker } = x as Record<string, unknown>;
    if (typeof text !== "string" || typeof start !== "number" || typeof end !== "number") return [];
    return [typeof speaker === "string" ? { text, start, end, speaker } : { text, start, end }];
  });

type Clean<T> = {
  [K in keyof T as undefined extends T[K] ? never : K]: T[K];
} & {
  [K in keyof T as undefined extends T[K] ? K : never]?: Exclude<T[K], undefined>;
};
const clean = <T extends object>(body: T): Clean<T> =>
  Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined)) as Clean<T>;

function same(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!b.has(k) || !same(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set) {
    if (!(b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (a instanceof Uint8Array || b instanceof Map || b instanceof Set) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.hasOwn(b, k) && same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

function keptMap<K, V>(was: ReadonlyMap<K, V>, next: ReadonlyMap<K, V>): ReadonlyMap<K, V> {
  let changed = was.size !== next.size;
  const out = new Map<K, V>();
  for (const [k, v] of next) {
    const old = was.get(k);
    if (old !== undefined && same(old, v)) out.set(k, old);
    else {
      out.set(k, v);
      changed = true;
    }
  }
  return changed ? out : was;
}

function kept(was: Archive, next: Archive): Archive {
  const keep = <T>(a: T, b: T): T => (same(a, b) ? a : b);
  const archive: Archive = {
    read: next.read,
    ...(next.syncing ? { syncing: true } : {}),
    me: next.me,
    here: keep(was.here, next.here),
    residents: keep(was.residents, next.residents),
    ...(next.seatDids ? { seatDids: keep(was.seatDids ?? {}, next.seatDids) } : {}),
    chans: keptMap(was.chans, next.chans),
    blocks: keptMap(was.blocks, next.blocks),
    conns: keptMap(was.conns, next.conns),
    comments: keptMap(was.comments, next.comments),
    cities: keptMap(was.cities, next.cities),
    tapes: keptMap(was.tapes, next.tapes),
    reports: keptMap(was.reports ?? new Map(), next.reports ?? new Map()),
    dests: keep(was.dests, next.dests),
    ai: next.ai,
    cards: next.cards,
    ...(next.transcribe ? { transcribe: true } : {}),
    ...(next.editionRetries ? { editionRetries: keep(was.editionRetries ?? next.editionRetries, next.editionRetries) } : {}),
    ...(next.undoTranscript ? { undoTranscript: keep(was.undoTranscript ?? next.undoTranscript, next.undoTranscript) } : {}),
    ...(next.stt
      ? {
          stt: was.stt !== undefined && same(was.stt, next.stt) ? was.stt : next.stt,
        }
      : {}),
  };
  return Object.keys(archive).length === Object.keys(was).length &&
    (Object.keys(archive) as (keyof Archive)[]).every((k) => archive[k] === was[k])
    ? was
    : archive;
}

function archiveFrom(w: World, me: string, here: Archive["here"], services: { readonly ai: boolean; readonly cards: boolean }): Archive {
  const resident = w.city.residents.includes(me);
  const fileOk = (c: ArcChan): boolean => {
    if ((c.city === "" && !(c.kind === "event" && resident)) || !canAdd(w, c, me)) return false;
    if (c.kind !== "event") return resident;
    return resident || (c.ev ? (c.ev.hosts ?? [c.ev.host]).includes(me) : false) || !!c.ev?.going.has(me) || !!c.ev?.here.has(me);
  };
  const chans = new Map<string, Chan>();
  for (const c of w.chans.values())
    chans.set(c.id, {
      ...c,
      may: {
        add: canAdd(w, c, me),
        file: fileOk(c),
        ...(mayAuto(w, c, me) ? { auto: true } : {}),
        ...(mayOrder(w, c, me) ? { order: true } : {}),
        ...(mayDropChan(w, c, me) ? { drop: true } : {}),
      },
    });
  const blocks = new Map<string, Block>();
  for (const b of w.blocks.values()) {
    const inCity =
      b.reel !== undefined ||
      homes(w, b).length > 0 ||
      b.in.some((k) => !k.auto && w.chans.get(k.chan)?.city !== "") ||
      ((b.kind === "recap" || b.kind === "article") &&
        (b.by === w.city.did || w.city.residents.includes(b.by) || w.city.coordinators.includes(b.by)));
    const may = {
      see: visible(w, b, me),
      talk: mayTalk(w, b, me),
      share: canShare(w, b, me),
      ...(canAddCreator(w, b, me) ? { addCreator: true as const } : {}),
      ...(b.articleCredits
        ? { creditArticle: [...b.articleCredits.values()].filter((a) => canCreditArticle(w, b, me, a.by)).map((a) => a.lang) }
        : {}),
      ...(mayRename(w, b, me) ? { name: true } : {}),
      ...(b.kind === "deck" ? { flip: canFlip(w, b, me) } : {}),
      open: markable(w, b, me, "open"),
      hide: markable(w, b, me, "hide"),
      drop: markable(w, b, me, "drop"),
      mine: markable(w, b, me, "mine"),
    };
    blocks.set(b.id, { ...b, may, inCity });
  }
  const city = w.city.did;
  const offered = (c: Chan): boolean =>
    c.kind === "event"
      ? !!c.ev && c.ev.scope !== "link" && (c.ev.review === "" || c.ev.review === "ok") && c.ev.state !== "cancelled" && c.city === city
      : c.city === city || c.by === me;
  const all = [...chans.values()].filter((c) => c.may.add);
  const evs = all.filter((c) => c.kind === "event").sort((a, b) => (b.ev?.start ?? 0) - (a.ev?.start ?? 0));
  const tops = all.filter((c) => c.kind !== "event").sort((a, b) => b.updated - a.updated);
  const dests: ArcDest[] = [...evs, ...tops].map((c) => ({
    id: c.id,
    kind: c.kind === "event" ? "event" : "topic",
    title: c.title,
    ...(c.kind === "event" && c.ev ? { start: c.ev.start, tz: c.ev.tz } : {}),
    files: c.may.file,
    open: offered(c),
  }));
  return {
    read: true,
    me,
    here,
    residents: w.city.residents,
    ...(w.city.seatDids ? { seatDids: w.city.seatDids } : {}),
    chans,
    blocks,
    conns: w.conns,
    comments: w.comments,
    cities: w.cities,
    tapes: w.tapes,
    reports: w.reports,
    dests,
    ai: services.ai && here?.member ? here.id : "",
    cards: services.cards,
  };
}

export function archiveOf(ctx: Ctx, files: ArchiveFiles = filesOf(ctx.files), customServices?: ArchiveServices): ArchiveModel {
  const aiClient = createServiceClient(ctx, "svc.ai");
  const linkClient = createServiceClient(ctx, "svc.link", { requiresAuth: false });
  const shotClient = createServiceClient(ctx, "svc.shot", { requiresAuth: false });
  const sttClient = createServiceClient(ctx, "svc.stt");
  const services: ArchiveServices =
    customServices ??
    servicesOf(
      {
        get "svc.ai"() {
          return aiClient.bridge();
        },
        get "svc.link"() {
          return linkClient.bridge();
        },
        get "svc.stt"() {
          return sttClient.bridge();
        },
        get "svc.shot"() {
          return shotClient.bridge();
        },
      },
      () => ctx.city.now(),
      (ms) => ctx.clock.pause?.(ms) ?? Promise.resolve(),
    );
  const pref = cell<ArchivePref>({});
  let world: World = EMPTY_WORLD;
  let lastArchive: Archive = EMPTY;
  const transcripts = new Map<string, TranscriptFile>();
  const translations = new Map<string, TranslationFile>();
  const articles = new Map<string, ArticleFile>();
  const packs = new Map<string, LivePackFile>();
  const linkCaches = new Map<string, { readonly text: string; readonly author?: string }>();
  const breath = (ms?: number): Promise<void> => ctx.clock.pause?.(ms) ?? Promise.resolve();

  const parseLinkCacheBytes = (bytes: Uint8Array): { readonly text: string; readonly author?: string } | null => {
    try {
      const raw: unknown = JSON.parse(new TextDecoder("utf-8").decode(bytes));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
      const map = Object.fromEntries(Object.entries(raw));
      const text = typeof map.text === "string" ? map.text.trim() : "";
      if (!text) return null;
      const author = typeof map.author === "string" && map.author.trim() !== "" ? map.author.trim() : undefined;
      return { text, ...(author ? { author } : {}) };
    } catch {
      return null;
    }
  };

  const readBytes = (cid: string) => files.read(cid).catch(() => undefined);
  const backgroundReads = new Map<string, ReturnType<typeof readBytes>>();
  const waitingReads: (() => void)[] = [];
  let activeReads = 0;
  let disposed = false;
  const readInBackground = (cid: string, read = readBytes) => {
    const existing = backgroundReads.get(cid);
    if (existing) return existing;
    const task = (async () => {
      if (activeReads === 2) await new Promise<void>((resume) => waitingReads.push(resume));
      else activeReads++;
      return disposed ? undefined : read(cid);
    })().finally(() => {
      backgroundReads.delete(cid);
      const next = waitingReads.shift();
      if (next) next();
      else activeReads--;
    });
    backgroundReads.set(cid, task);
    return task;
  };

  const readLinkCacheFiles = async (cids: readonly string[], read = readBytes): Promise<boolean> => {
    const wanted = [...new Set(cids.filter((cid) => cid !== "" && !linkCaches.has(cid)))];
    let loaded = false;
    await Promise.all(
      wanted.map(async (cid) => {
        const bytes = await read(cid);
        if (bytes === undefined) return;
        await breath();
        const parsed = parseLinkCacheBytes(bytes);
        if (parsed) {
          linkCaches.set(cid, parsed);
          loaded = true;
        }
      }),
    );
    return loaded;
  };

  const tapeMemo: TapeMemo = new Map();
  const fileExtras = cell<{
    readonly waiting: ReadonlySet<string>;
    readonly revision: number;
  }>({ waiting: new Set(), revision: 0 });
  const readReportFiles = async (reports: readonly LiveReport[], read = readBytes): Promise<boolean> => {
    const cids = [...new Set(reports.map((r) => r.body.pack.file).filter((cid) => cid !== "" && !packs.has(cid)))];
    let loaded = false;
    await Promise.all(
      cids.map(async (cid) => {
        const bytes = await read(cid);
        if (bytes === undefined) return;
        await breath();
        const pack = readLivePack(bytes);
        if (pack) {
          packs.set(cid, pack);
          loaded = true;
        }
      }),
    );
    return loaded;
  };
  const readTapeFiles = async (takes: readonly Take[], trs: ArchiveSlice["trs"], read = readBytes, lang?: string): Promise<boolean> => {
    const wanted: { cid: string; kind: "text" | "translation" }[] = [];
    const seen = new Set<string>();
    const want = (cid: string, kind: "text" | "translation"): void => {
      if (cid === "" || seen.has(cid)) return;
      if (kind === "text" && transcripts.has(cid)) return;
      if (kind === "translation" && translations.has(cid)) return;
      seen.add(cid);
      wanted.push({ cid, kind });
    };
    for (const t of takes) {
      if (t.body.text) want(t.body.text.file, "text");
      for (const x of t.body.translations ?? []) if (lang === undefined || translationLang(x.lang) === lang) want(x.file, "translation");
    }
    const takeIds = new Set(takes.map((t) => `${t.by}~${t.key}`));
    const { v02 } = slice.getSnapshot();
    for (const tr of trs) {
      if (
        takeIds.has(v02.here(tr.body.take)) &&
        (lang === undefined || tr.body.lang.trim() === "" || translationLang(tr.body.lang) === lang)
      )
        want(tr.body.file, "translation");
    }
    let loaded = false;
    await Promise.all(
      wanted.map(async ({ cid, kind }) => {
        const bytes = await read(cid);
        if (bytes === undefined) return;
        await breath();
        if (kind === "text") {
          const file = readTranscript(bytes);
          if (file) {
            transcripts.set(cid, file);
            loaded = true;
          }
        } else {
          const file = readTranslation(bytes);
          if (file) {
            translations.set(cid, file);
            loaded = true;
          }
        }
      }),
    );
    return loaded;
  };

  const unpublished = new Set<string>();
  type EditionRequest = { viewer: string; city: string; id: string; key: string };
  const missedEditions = new Map<string, EditionRequest>();
  const canReadEdition = (block: Block) =>
    block.may.see && !block.supersededBy && (block.by === me() || (!block.private && block.state === "open"));
  const currentEdition = ({ viewer, city, id, key }: EditionRequest, cid: string): boolean => {
    if (disposed || viewer !== me() || city !== to()) return false;
    const block = archive.getSnapshot().blocks.get(id);
    const credit = block?.articleCredits?.get(key);
    return !!block && canReadEdition(block) && (credit?.file === cid || !!credit?.candidateFiles?.includes(cid));
  };
  const publishEdition = (cid: string) => {
    if (disposed || !unpublished.has(cid)) return;
    const prev = fileExtras.getSnapshot();
    fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
  };
  const readArticleFile = async (cid: string, read = readBytes, request?: EditionRequest): Promise<EditionResult> => {
    if (articles.has(cid)) return "ready";
    const bytes = await read(cid);
    if (bytes === undefined) return "unavailable";
    await breath();
    if (disposed || (request && !currentEdition(request, cid))) return "stale";
    if (articles.has(cid)) return "ready";
    const file = readArticle(bytes);
    if (!file) return "invalid";
    articles.set(cid, file);
    unpublished.add(cid);
    if (missedEditions.delete(cid)) publishEdition(cid);
    return "ready";
  };
  const readArticleFiles = async (arts: ArchiveSlice["arts"], read = readBytes): Promise<boolean> => {
    const cids = [...new Set(arts.map((a) => a.body.file).filter((cid) => cid !== "" && !articles.has(cid)))];
    const results = await Promise.all(cids.map((cid) => readArticleFile(cid, read)));
    return results.includes("ready");
  };

  const recoverEdition = async (cid: string) => {
    const request = missedEditions.get(cid);
    if (!request || (await files.state(cid)) === "absent" || missedEditions.get(cid) !== request) return;
    missedEditions.delete(cid);
    if (!currentEdition(request, cid)) return;
    if ((await readArticleFile(cid, readBytes, request)) === "unavailable" && currentEdition(request, cid))
      missedEditions.set(cid, request);
    publishEdition(cid);
  };

  let generation = 0;
  const liveArticleRecords = (data: ArchiveSlice): ArchiveSlice["arts"] => {
    const deckOwnerByRef = new Map<string, string>();
    for (const d of data.decks) deckOwnerByRef.set(`${d.by}~${d.key}`, d.by);
    const coordinators = new Set(ctx.city.source.getSnapshot().holders.coordinator);
    const droppedKeys = new Set<string>();
    const sortedMarks = [...data.marks].sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
    for (const m of sortedMarks) {
      const resolved = data.v02.here(m.key);
      const owner = deckOwnerByRef.get(resolved);
      const authorized = owner === m.by || m.by === resolved.split("~")[0] || coordinators.has(m.by);
      if (!authorized || m.body.to === "mine") continue;
      if (m.body.to === "drop") {
        droppedKeys.add(resolved);
        droppedKeys.add(m.key);
      } else {
        droppedKeys.delete(resolved);
        droppedKeys.delete(m.key);
      }
    }
    return data.arts.filter((a) => {
      const aRef = `${a.by}~${a.key}`;
      const groupKey = articleWorkGroupKey(a, data.v02.here);
      if (droppedKeys.has(aRef) || droppedKeys.has(groupKey)) return false;
      const hasExplicitWork = Boolean(a.body.work?.trim());
      const rawDeck = a.body.deck?.trim();
      if (!hasExplicitWork && rawDeck) {
        const resolvedDeck = data.v02.here(rawDeck);
        if (!deckOwnerByRef.has(resolvedDeck) || droppedKeys.has(resolvedDeck)) return false;
      }
      return true;
    });
  };
  const syncFiles = async (remoteArticles = true, read = readBytes): Promise<void> => {
    const run = ++generation;
    const data: ArchiveSlice = slice.getSnapshot();
    const local = async (cid: string) => ((await files.state(cid).catch(() => "absent")) === "absent" ? undefined : read(cid));
    const [loadedTape, loadedReport, loadedArticle, loadedLinkCache] = await Promise.all([
      readTapeFiles(data.takes, data.trs, local),
      readReportFiles(data.reports, local),
      readArticleFiles(remoteArticles ? liveArticleRecords(data) : data.arts, remoteArticles ? read : local),
      readLinkCacheFiles(
        data.edits.map((e) => e.body.cache?.file ?? "").filter((cid) => cid !== ""),
        local,
      ),
    ]);
    const who = ctx.city.source.getSnapshot().me ?? "";
    const prevWaiting = fileExtras.getSnapshot().waiting;
    const cids = new Set<string>(prevWaiting);
    if (who !== "") {
      for (const i of data.items) {
        if (i.by !== who) continue;
        if (i.body.pic) cids.add(i.body.pic.cid);
        if (i.body.kind === "text") for (const f of i.body.publication?.figures ?? []) cids.add(f.cid);
      }
      for (const f of data.files) {
        if (f.by !== who) continue;
        cids.add(f.body.file.cid);
        if (f.body.cover) cids.add(f.body.cover.cid);
      }
      for (const d of data.decks) {
        if (d.by !== who) continue;
        for (const f of d.body.files) cids.add(f.cid);
        if (d.body.cover) cids.add(d.body.cover.cid);
      }
      for (const tr of data.trs) if (tr.by === who) cids.add(tr.body.file);
      for (const a of data.arts) if (a.by === who) cids.add(a.body.file);
      for (const e of data.edits) {
        if (e.by !== who) continue;
        if (e.body.pic) cids.add(e.body.pic.cid);
        for (const p of e.body.pics ?? []) cids.add(p.cid);
        if (e.body.cache) cids.add(e.body.cache.file);
      }
      for (const r of data.reports) if (r.by === who && r.body.pack.file) cids.add(r.body.pack.file);
      for (const n of data.postNotes) {
        if (n.by !== who) continue;
        for (const m of n.body.media ?? []) {
          if (m.cid) cids.add(m.cid);
          if (m.posterCid) cids.add(m.posterCid);
        }
      }
      for (const rl of data.reels) {
        if (rl.by !== who) continue;
        for (const p of rl.body.parts) cids.add(p.file);
      }
    }
    const states =
      cids.size > 0 ? await Promise.all([...cids].map(async (cid) => [cid, await files.state(cid).catch(() => "absent")] as const)) : [];
    const nextWaiting = new Set(states.filter(([, state]) => state === "pending").map(([cid]) => cid));
    const prev = fileExtras.getSnapshot();
    const waiting = run === generation ? nextWaiting : prev.waiting;
    if (loadedTape || loadedReport || loadedArticle || loadedLinkCache || !same(prev.waiting, waiting)) {
      fileExtras.set({ waiting, revision: prev.revision + 1 });
    }
  };

  const cityDid = ctx.city.now().did;
  const uploads = ctx.projections.register(firstUploads(cityDid));
  const slice = ctx.projections.register(archiveUnit(cityDid));
  void ctx.city.refresh().catch(() => undefined);

  const sttState = cell<ReadonlyMap<string, string>>(new Map());
  const history = cell<ReadonlyMap<string, TranscriptHistory>>(new Map());
  const pausedEditions = cell<ReadonlyMap<string, SttJob>>(new Map());
  const inputs = [
    slice,
    slice.status,
    ctx.city.source,
    fileExtras,
    sttState,
    history,
    pausedEditions,
    uploads,
    aiClient.source,
    linkClient.source,
    shotClient.source,
    sttClient.source,
  ] as const;
  const archive = derive(inputs, (data, status, view, extras, stt, saved, paused, times, aiAccess, linkAccess, shotAccess): Archive => {
    if (!status.ready) return lastArchive;
    unpublished.clear();
    const city: CityNow = {
      did: view.did,
      label: view.label,
      residents: view.residents,
      ...(view.seatDids ? { seatDids: view.seatDids } : {}),
      coordinators: view.holders.coordinator,
      reviewers: [...reviewersOf(view)],
    };
    const tapes = { takes: data.takes, transcripts, translations };
    const reports = {
      reports: data.reports,
      packs,
      liveHides: data.liveHides,
    };
    const records: Records = {
      channels: data.channels,
      items: data.items,
      files: data.files,
      decks: data.decks,
      flips: data.flips,
      trs: data.trs,
      arts: data.arts,
      articles,
      connects: data.connects,
      autos: data.autos,
      orders: data.orders,
      edits: data.edits,
      sharers: data.sharers,
      credits: data.credits,
      marks: data.marks,
      hides: data.hides,
      comments: data.comments,
      calendar: data.calendar(view),
      ...(data.seasonRefs ? { seasons: data.seasonRefs(view) } : {}),
      reels: data.reels,
      spaces: data.spaces,
      tapes,
      reports,
      postNotes: data.postNotes,
      linkCaches,
    };
    world = fold(city, records, {
      uploads: times,
      waiting: (cid) => extras.waiting.has(cid),
      tz: zoneName(ctx.clock.zone()),
      here: data.v02.here,
      coordinatorAt: (by, at) => coordinatorAt(view, by, at),
      who: (did) => data.v02.links.did(did),
      tapes: tapeMemo,
    });
    const here =
      view.did === ""
        ? null
        : {
            id: view.did,
            name: view.label,
            member: view.resident,
            steward: view.roles.includes("coordinator"),
          };
    const undo = new Set<string>();
    const checked = new Set<string>();
    const retries = new Map<string, readonly string[]>();
    if (saved.size || paused.size) {
      for (const take of data.takes) {
        if (take.by !== view.me || take.archived) continue;
        const key = `${take.by}~${take.key}`;
        const job = paused.get(key);
        if (job?.editions?.length && job.source === transcriptStamp(take.body)) {
          const tape = world.tapes.get(key);
          const missing = job.editions
            .map((entry) => entry.lang)
            .filter((lang) => !tape?.segs.length || tape.segs.some((line) => !tape.langs.get(lang)?.get(line.t)?.text.trim()));
          if (missing.length) retries.set(key, missing);
        }
        const row = saved.get(key);
        if (!row || row.city !== view.did) continue;
        const active = transcriptStamp(take.body);
        if (row.versions.some((v) => v.active === active)) undo.add(key);
        if (row.checked.includes(active)) checked.add(key);
      }
    }
    const next: Archive = {
      ...archiveFrom(world, view.me ?? "", here, {
        ai: aiAccess.ready,
        cards: linkAccess.ready || shotAccess.ready,
      }),
      ...(status.syncing ? { syncing: true } : {}),
      ...(services.transcribing() ? { transcribe: true } : {}),
      ...(undo.size ? { undoTranscript: undo } : {}),
      ...(checked.size ? { checkedTranscript: checked } : {}),
      ...(retries.size ? { editionRetries: retries } : {}),
      ...(stt.size > 0 ? { stt } : {}),
    };
    lastArchive = kept(lastArchive, next);
    return lastArchive;
  });

  const me = (): string => ctx.city.source.getSnapshot().me ?? "";
  const to = (): string => ctx.city.source.getSnapshot().did;
  const load = async (remoteArticles = true): Promise<void> => {
    await localReady(slice);
    await syncFiles(remoteArticles);
    archive.getSnapshot();
  };

  const readPref = async (): Promise<void> => {
    const keptPref = await Prefs.list(ctx.data);
    const saved = new Map<string, TranscriptHistory>();
    for (const { value } of keptPref) if (value.history?.city === cityDid) saved.set(value.history.take, value.history);
    history.set(saved);
    const mine = keptPref.find((x) => x.key === "pref")?.value;
    pref.set(clean({ space: mine?.space, tidy: mine?.tidy, tr: mine?.tr }));
  };

  let viewers = 0;
  const triggerSync = (): void => void syncFiles(false, readInBackground).catch(() => undefined);
  const loadingTranscripts = cell(false);
  const visibleArchive = derive(
    [archive, loadingTranscripts] as const,
    (snap, loading): Archive => (loading ? { ...snap, loadingTranscripts: true } : snap),
  );
  const archiveSource: ArchiveModel["sources"]["archive"] = {
    getSnapshot: () => visibleArchive.getSnapshot(),
    subscribe(listener) {
      const stop = visibleArchive.subscribe(listener);
      if (++viewers === 1) triggerSync();
      let watching = true;
      return () => {
        if (!watching) return;
        watching = false;
        viewers--;
        stop();
      };
    },
  };
  const stopRecords = slice.subscribe(() => {
    if (missedEditions.size > 0) {
      const live = new Set(slice.getSnapshot().arts.map((a) => a.body.file));
      for (const cid of missedEditions.keys()) if (!live.has(cid)) missedEditions.delete(cid);
    }
    triggerSync();
  });
  ctx.effect(
    () => () => {
      disposed = true;
      stopRecords();
    },
    "archive.world",
  );
  ctx.effect(
    () =>
      files.watch((cid) => {
        if (missedEditions.has(cid)) void recoverEdition(cid).catch(() => undefined);
        if (fileExtras.getSnapshot().waiting.has(cid)) triggerSync();
      }),
    "archive.files",
  );
  void localReady(slice).then(triggerSync, () => undefined);
  const preferencesReady = localReady(slice)
    .then(readPref)
    .catch(() => undefined);

  const currentWorld = (): World => {
    archive.getSnapshot();
    return world;
  };
  const chanOf = (id: string): ArcChan => {
    const c = currentWorld().chans.get(id);
    if (!c) throw new Error(NO.gone);
    return c;
  };
  const blockOf = (id: string): ArcBlock => {
    const b = currentWorld().blocks.get(id);
    if (!b) throw new Error(NO.gone);
    return b;
  };
  const sourceRefs = (ids?: readonly string[]): string[] | undefined => {
    if (!ids?.length) return;
    const w = currentWorld();
    const articles = ids.some((id) => id.includes("~")) ? manuscriptSources(w.blocks.values()) : undefined;
    const refs = new Set<string>();
    for (const id of ids) {
      const source = w.blocks.get(id);
      const b = source ?? articles?.get(id)?.block;
      if (b && visible(w, b, me())) refs.add(source?.ref ?? id);
    }
    return refs.size ? [...refs].slice(0, 60) : undefined;
  };
  const resident = (who: string): boolean => currentWorld().city.residents.includes(who);
  const fileOk = (chanId: string): boolean => {
    const w = currentWorld();
    const c = w.chans.get(chanId);
    const who = me();
    if (!c || (c.city === "" && !(c.kind === "event" && resident(who))) || !canAdd(w, c, who)) return false;
    if (c.kind !== "event") return resident(who);
    return resident(who) || (c.ev ? (c.ev.hosts ?? [c.ev.host]).includes(who) : false) || !!c.ev?.going.has(who) || !!c.ev?.here.has(who);
  };

  const place = async (c: ArcChan, targetRef: string, off = false): Promise<void> => {
    const key = `${idOf(c.ref).slice(0, 24)}${idOf(targetRef).slice(0, 24)}`;
    await Connects.put(ctx.store, {
      key,
      to: to(),
      body: clean({ chan: c.ref, to: targetRef, off: off ? true : undefined }),
    });
  };
  const sharerOf = (sharer: ArcSharer | null | undefined): Material["sharer"] => {
    const s = cleanSharer(sharer);
    if (!s) return undefined;
    return "by" in s ? { by: s.by } : clean({ who: s.who, url: s.url });
  };
  const keepPicture = async (p: ArcNewItem["picture"]): Promise<(KeptFile & { w: number; h: number }) | undefined> => {
    if (!p) return undefined;
    const kept = await files.keep(p.bytes, p.type);
    return {
      cid: kept.cid,
      type: kept.type,
      size: kept.size,
      blob: kept.blob,
      w: p.w,
      h: p.h,
    };
  };
  const myTake = (takeId: string): Take => {
    const who = me();
    const take = slice.getSnapshot().takes.find((x) => `${x.by}~${x.key}` === takeId);
    if (!take) throw new Error(NO.gone);
    if (who === "" || take.by !== who || take.archived === true || cityDid !== to() || ctx.city.now().closed !== undefined)
      throw new Error(NO.mark);
    return take;
  };
  const publicTake = (id: string): boolean => {
    const w = currentWorld();
    const tape = w.tapes.get(id);
    if (!tape || tape.reel) return false;
    let found = false;
    for (const b of w.blocks.values()) {
      if (b.take !== id || (b.kind !== "audio" && b.by !== tape.by)) continue;
      if (b.archived || !visible(w, b, "")) return false;
      found = true;
    }
    return found;
  };
  const sttRuns = new Map<string, { mode: TranscriptMode | undefined; automatic: boolean; done: Promise<void> }>();
  let stopped = false;
  ctx.effect(
    () => () => {
      stopped = true;
    },
    "archive.stt",
  );
  const currentTake = (take: Take): void => {
    if (stopped) throw new Error(STT.stopped);
    const id = `${take.by}~${take.key}`;
    if (myTake(id).cid !== take.cid) throw new Error(STT.changed);
    if (sttRuns.get(id)?.automatic && !publicTake(id)) throw new Error(STT.stopped);
  };
  const previousText = async (take: Take): Promise<TranscriptFile | undefined> => {
    if (!take.body.text) return;
    await readTapeFiles([take], []);
    currentTake(take);
    const file = transcripts.get(take.body.text.file);
    if (!file || take.body.translations?.some((tr) => !translations.has(tr.file))) throw new Error(STT.unreadable);
    return file;
  };
  const writeText = async (take: Take, body: TakeBody, scanned = false): Promise<void> => {
    await preferencesReady;
    currentTake(take);
    const id = `${take.by}~${take.key}`;
    const active = transcriptStamp(body);
    const source = transcriptStamp(take.body);
    const old = history.getSnapshot().get(id);
    const checked = [...(old?.checked ?? [])];
    if (scanned && !checked.includes(active)) checked.unshift(active);
    const versions = [...(old?.versions ?? [])];
    const { text, translations: langs, speakers } = take.body;
    if (text && source !== active) {
      const previous = versions.find((v) => v.active === source);
      versions.length = 0;
      versions.push(clean({ active, text, translations: langs, speakers }));
      if (previous) versions.push(previous);
    }
    if (scanned || versions.length) {
      const row = { city: cityDid, take: id, versions, checked: checked.slice(0, 2) };
      await Prefs.put(ctx.data, `transcript-${idOf(`${cityDid}/${id}`)}`, { history: row });
      currentTake(take);
      history.set(new Map(history.getSnapshot()).set(id, row));
    }
    if (active === source) return;
    await Takes.put(ctx.store, { key: take.key, to: take.to ?? to(), body });
    await load(false);
  };
  const keepText = async (
    take: Take,
    prior: TranscriptFile | undefined,
    file: TranscriptFile,
    speakers?: TakeBody["speakers"],
    scanned = false,
  ): Promise<void> => {
    currentTake(take);
    const langs = prior ? await matchingTranslations({ body: take.body, before: prior, after: file, files, translations }) : undefined;
    currentTake(take);
    const kept = await files.keep(transcriptBytes(file), TAPE_FILE_TYPE);
    transcripts.set(kept.cid, file);
    await writeText(
      take,
      clean({ ...take.body, text: { file: kept.cid, size: kept.size, blob: kept.blob }, speakers, translations: langs }),
      scanned,
    );
  };
  const previousTake = async (take: Take): Promise<Take> => {
    await preferencesReady;
    const active = transcriptStamp(take.body);
    const row = history
      .getSnapshot()
      .get(`${take.by}~${take.key}`)
      ?.versions.find((v) => v.active === active);
    if (!row) throw new Error(STT.undo);
    const body = clean({ ...take.body, text: row.text, translations: row.translations, speakers: row.speakers });
    return { ...take, body };
  };
  const importing = new Set<string>();
  const setStt = (takeId: string, said: string | undefined): void => {
    const next = new Map(sttState.getSnapshot());
    if (said === undefined) next.delete(takeId);
    else next.set(takeId, said);
    sttState.set(next);
  };
  const sttJobs = async (): Promise<SttJob[]> => [...((await Prefs.list(ctx.data)).find((x) => x.key === STT_KEY)?.value.stt ?? [])];
  const showPausedEditions = (jobs: readonly SttJob[]) => {
    const paused = new Map<string, SttJob>();
    for (const job of jobs) {
      if (job.paused && job.editionCity === cityDid && job.editions?.length) paused.set(job.take, job);
    }
    if (!same(pausedEditions.getSnapshot(), paused)) pausedEditions.set(paused);
  };
  let jobsWrite: Promise<void> = Promise.resolve();
  const keepJobs = (takeId: string, jobs: readonly SttJob[], finishedEdition?: string): Promise<void> => {
    jobsWrite = jobsWrite
      .catch(() => undefined)
      .then(async () => {
        const current = await sttJobs();
        const others = current.filter(
          (x) => x.take !== takeId || (finishedEdition !== undefined && (x.editionCity !== cityDid || x.source !== finishedEdition)),
        );
        if (finishedEdition !== undefined && others.length === current.length) return;
        const stt = [...others, ...jobs].slice(-2000);
        await Prefs.put(ctx.data, STT_KEY, { stt });
        showPausedEditions(stt);
      });
    return jobsWrite;
  };
  const wait = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0 && !stopped; left -= 1000) {
      if (ctx.clock.pause) await ctx.clock.pause(Math.min(1000, left));
      else await new Promise<void>((resolve) => queueMicrotask(resolve));
    }
    if (stopped) throw new Error(STT.stopped);
  };
  const startPart = async (take: Take, part: TakePart): Promise<string> => {
    const blob = part.blob;
    if (!blob) throw new Error(STT.unsent);
    for (let i = 0; ; i++) {
      const st = await files.state(part.file).catch(() => "absent" as const);
      if (st === "refused") throw new Error(STT.unsent);
      if (st !== "pending") break;
      currentTake(take);
      if (i >= STT_SEND_WAITS) throw new Error(STT.unsent);
      await wait(STT_POLL_MS);
    }
    for (let i = 1; ; i++) {
      currentTake(take);
      try {
        return await services.transcribe(blob);
      } catch (err) {
        if (i >= STT_START_TRIES) throw err;
        await wait(STT_POLL_MS * 5);
      }
    }
  };
  const finishJob = async (take: Take, job: string, part: TakePart): Promise<TranscriptSeg[]> => {
    let misses = 0;
    for (let polls = 0; polls < STT_POLLS; polls++) {
      currentTake(take);
      const got = await services.transcript(job).then(
        (x) => {
          misses = 0;
          return x;
        },
        (err: unknown) => {
          if (++misses >= STT_START_TRIES) throw err;
          return undefined;
        },
      );
      if (got?.done === true) {
        if (got.failed !== undefined) throw new Error(STT.failed);
        const tokens = tokensOf(got.tokens ?? []);
        if (tokens.length > 0) return segsOfTokens(tokens, part.t0);
        const text = (got.text ?? "").trim();
        return text === "" ? [] : [{ t: part.t0, d: part.dur, sp: "1", text: text.slice(0, 4000) }];
      }
      await wait(STT_POLL_MS);
    }
    throw new Error(STT.slow);
  };
  const prepareEditions = async (job: SttJob) => {
    const { take: takeId, source } = job;
    if (!source || job.editionCity !== cityDid) return;
    let remaining: NonNullable<SttJob["editions"]> = job.editions ?? (["en", "zh-Hans"] as const).map((lang) => ({ lang, attempts: 0 }));
    const current = () => !stopped && publicTake(takeId) && transcriptStamp(myTake(takeId).body) === source;
    try {
      for (const { lang, attempts } of remaining) {
        for (let count = Math.max(0, attempts); count < EDITION_ATTEMPTS; count++) {
          if (!current() || !services.policy(cityDid).on) return;
          remaining = remaining.map((row) => (row.lang === lang ? { lang, attempts: count + 1 } : row));
          await keepJobs(takeId, [{ ...job, editions: remaining }], source);
          if (!current()) return;
          try {
            const result = await editions.translate(takeId, lang);
            if (result.done === result.total) {
              remaining = remaining.filter((row) => row.lang !== lang);
              break;
            }
          } catch (error) {
            if (!retryableCatalogError(error)) return;
          }
          if (count + 1 < EDITION_ATTEMPTS) await wait(EDITION_RETRY_MS);
        }
      }
    } finally {
      if (!stopped && takeId.startsWith(`${me()}~`) && cityDid === to()) {
        const pending = current() && remaining.length ? [{ ...job, editions: remaining, paused: true }] : [];
        await keepJobs(takeId, pending, source);
      }
    }
  };
  const transcribe = (
    takeId: string,
    had: readonly SttJob[],
    mode: TranscriptMode | undefined,
    trigger: "manual" | "upload" | "linked" | "resume",
  ): Promise<void> => {
    const running = sttRuns.get(takeId);
    if (running) return running.mode === mode ? running.done : Promise.reject(new Error(STT.busy));
    if (importing.has(takeId)) return Promise.reject(new Error(STT.busy));
    const automatic = trigger !== "manual";
    if (automatic && !publicTake(takeId)) {
      const pending = had.filter((job) => job.take === takeId);
      return pending.length
        ? keepJobs(
            takeId,
            pending.map((job) => ({ ...job, paused: true })),
          )
        : Promise.resolve();
    }
    setStt(takeId, "");
    const completed: SttJob[] = [];
    let pending: SttJob | undefined;
    const run = async (): Promise<void> => {
      const take = myTake(takeId);
      if (mode === "restore") {
        const previous = await previousTake(take);
        await previousText(previous);
        return writeText(take, previous.body);
      }
      if (!mode && take.body.text) throw new Error(STT.had);
      const parts = [...(take.body.parts ?? [])].sort((a, b) => a.t0 - b.t0 || a.n - b.n);
      if (parts.length === 0) throw new Error(STT.mute);
      const prior = await previousText(take);
      const end = parts.reduce((max, p) => Math.max(max, p.t0 + p.dur), 0);
      const gaps = prior && (mode === "fill" || mode === "retry") ? transcriptGaps(prior.segs, end) : undefined;
      const source = transcriptStamp(take.body);
      await preferencesReady;
      if (gaps && mode === "fill" && history.getSnapshot().get(takeId)?.checked.includes(source)) return;
      const jobs = (had.length ? had : await sttJobs()).filter(
        (x) => x.take === takeId && x.mode === mode && (x.source === source || (!mode && !x.source)),
      );
      const segs: TranscriptSeg[] = [];
      for (const part of parts) {
        if (gaps && !gaps.some((gap) => gap.startMs < part.t0 + part.dur && gap.endMs > part.t0)) continue;
        currentTake(take);
        const saved = jobs.find((x) => x.n === part.n);
        const job = saved?.job ?? (await startPart(take, part));
        const entry = {
          take: takeId,
          n: part.n,
          job,
          ...(mode ? { mode, source } : {}),
          ...(trigger === "upload" && services.policy(cityDid).on ? { editionCity: cityDid } : {}),
        };
        if (!saved) await keepJobs(takeId, [...completed, entry]);
        pending = entry;
        const lines = await finishJob(take, job, part);
        currentTake(take);
        completed.push(entry);
        pending = undefined;
        for (const line of lines) segs.push(gaps && take.body.speakers?.length ? { ...line, sp: "" } : line);
      }
      if (gaps && prior) {
        const filled = fillTranscriptGaps(prior.segs, segs, gaps);
        if (filled.length > prior.segs.length) await keepText(take, prior, { ...prior, segs: filled }, take.body.speakers, true);
        else if (gaps.length > 0) await writeText(take, take.body, true);
        return;
      }
      if (segs.length === 0) {
        completed.length = 0;
        throw new Error(STT.silent);
      }
      if (
        prior &&
        transcriptGaps(segs, end).some((gap) => prior.segs.some((line) => line.t >= gap.startMs && line.t < gap.endMs && line.text.trim()))
      ) {
        completed.length = 0;
        throw new Error(STT.incomplete);
      }
      await keepText(take, prior, { segs }, prior ? undefined : take.body.speakers, true);
    };
    const done = run().then(
      async () => {
        sttRuns.delete(takeId);
        setStt(takeId, undefined);
        for (const b of currentWorld().blocks.values()) {
          if (b.kind === "deck" && b.take === takeId && (!b.flip || b.flip.src === "auto")) {
            void alignReplayFlips(b.id, true).catch(() => undefined);
          }
        }
        const first = completed[0];
        if (first?.editionCity === cityDid && !stopped && services.policy(cityDid).on) {
          const source = transcriptStamp(myTake(takeId).body);
          const job = { ...first, source };
          void keepJobs(takeId, [job])
            .then(() => prepareEditions(job))
            .catch(() => undefined);
        } else await keepJobs(takeId, []).catch(() => undefined);
      },
      async (err: unknown) => {
        sttRuns.delete(takeId);
        if (stopped) throw err;
        if (pending && automatic && err instanceof Error && err.message === STT.stopped) completed.push(pending);
        setStt(takeId, err instanceof Error && STT_SAID.has(err.message) ? err.message : STT.failed);
        await keepJobs(
          takeId,
          completed.map((job) => ({ ...job, paused: true })),
        ).catch(() => undefined);
        throw err;
      },
    );
    sttRuns.set(takeId, { mode, automatic, done });
    return done;
  };
  const fillLinkedTake = (event: string | undefined, ref?: string) => {
    if (stopped || !services.transcribing() || (!event && !ref)) return;
    const candidates = slice.getSnapshot().takes.filter((t) => !t.archived && (ref ? `${t.by}~${t.key}` === ref : t.body.event === event));
    const take = candidates[0];
    if (
      candidates.length !== 1 ||
      !take ||
      take.by !== me() ||
      !take.body.end ||
      take.body.end > ctx.clock.now() ||
      !take.body.parts?.length
    )
      return;
    if (event && take.body.event && take.body.event !== event) return;
    const id = `${take.by}~${take.key}`;
    if (sttRuns.has(id) || importing.has(id)) return;
    void transcribe(id, [], take.body.text ? "fill" : undefined, "linked").catch(() => undefined);
  };
  const resumeStt = async (): Promise<void> => {
    await localReady(slice);
    const jobs = await sttJobs();
    showPausedEditions(jobs);
    for (const takeId of new Set(jobs.map((x) => x.take))) {
      const saved = jobs.find((x) => x.take === takeId);
      if (!saved || saved.paused || !takeId.startsWith(`${me()}~`)) continue;
      if (saved.editionCity && saved.editionCity !== cityDid) continue;
      if (saved.editionCity && saved.source) {
        void prepareEditions(saved).catch(() => undefined);
        continue;
      }
      if (!services.transcribing()) continue;
      let ok = false;
      try {
        const take = myTake(takeId);
        ok = saved.mode ? saved.source === transcriptStamp(take.body) : !take.body.text;
      } catch {
        ok = false;
      }
      if (ok) void transcribe(takeId, jobs, saved.mode, saved.editionCity === cityDid ? "upload" : "resume").catch(() => undefined);
      else await keepJobs(takeId, []);
    }
  };
  void resumeStt().catch(() => undefined);

  let fillDisposed = false;
  ctx.effect(
    () => () => {
      fillDisposed = true;
    },
    "archive.fill",
  );
  const fillingCards = new Map<string, Promise<Error | undefined>>();

  const loadLinkCaches = async (cids?: readonly string[]): Promise<void> => {
    const targetCids =
      cids ??
      slice
        .getSnapshot()
        .edits.map((e) => e.body.cache?.file ?? "")
        .filter((cid) => cid !== "");
    if (targetCids.length === 0) return;
    if (await readLinkCacheFiles(targetCids)) {
      const prev = fileExtras.getSnapshot();
      fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
    }
  };
  const myEdit = async (ref: string): Promise<Edit> => {
    const mine = await Edits.list(ctx.store, { to: to(), by: me(), key: ref });
    return mine[0]?.body ?? {};
  };

  let editing = Promise.resolve();
  const writeEdit = (ref: string, merge: (was: Edit) => Edit | undefined): Promise<void> => {
    const author = me();
    const city = to();
    const next = editing.then(async () => {
      const was = await myEdit(ref);
      if (fillDisposed || me() !== author || to() !== city) return;
      const body = merge(was);
      if (!body) return;
      await Edits.put(ctx.store, { key: ref, to: city, body });
      await load();
    });
    editing = next.catch(() => undefined);
    return next;
  };

  const retrieveCard = async (b: ArcBlock, city: string): Promise<Error | undefined> => {
    const stopped = () => fillDisposed || me() !== b.by || to() !== city || currentWorld().blocks.get(b.id)?.state === "drop";
    let linkHost = "";
    try {
      linkHost = new URL(b.url).hostname
        .toLowerCase()
        .replace(/^www\./, "")
        .replace(/^m\./, "");
    } catch {
      return;
    }
    const linkOnlySocial = linkHost === "instagram.com" || linkHost === "facebook.com" || linkHost === "fb.watch";
    const initialWas = await myEdit(b.ref);
    const wantText = b.desc === "" && b.site === "";
    const wantCache = !linkOnlySocial && !initialWas.cache && b.body === "";
    const wantPic = !linkOnlySocial && b.pic === "" && initialWas.bare !== true && !initialWas.pic;
    if (!wantText && !wantCache && !wantPic) return;
    if (stopped()) return;
    let retry: Error | undefined;
    const card = await services.card(b.url, !linkOnlySocial).catch((error) => {
      if (retryableCatalogError(error)) retry = error;
      return null;
    });
    if (stopped()) return;
    const firstServerPic = wantPic && card?.pictures && card.pictures.length > 0 ? card.pictures[0] : undefined;
    if (card) {
      const auto = b.title === "" || b.title === linkTitle(b.url);
      await writeEdit(b.ref, (was) => {
        const keepPics = !linkOnlySocial && was.bare !== true && card.pictures && card.pictures.length > 0 ? card.pictures : was.pics;
        const keepPic = !linkOnlySocial && was.bare !== true ? (was.pic ?? firstServerPic) : was.pic;
        const keepBody = !linkOnlySocial && b.body === "" && !was.body && card.text ? card.text.slice(0, 20_000) : was.body;
        const keepCache = !linkOnlySocial && !was.cache && card.cache ? card.cache : was.cache;
        const body: Edit = clean({
          ...was,
          desc: b.desc === "" ? card.desc?.slice(0, 400) : was.desc,
          site: b.site === "" ? card.site?.slice(0, 80) : was.site,
          title: card.title && auto && !was.title && card.title !== b.title ? card.title.slice(0, 120) : was.title,
          body: keepBody,
          cache: keepCache,
          pic: keepPic,
          pics: keepPics,
        });
        const changed =
          body.desc !== was.desc ||
          body.site !== was.site ||
          body.title !== was.title ||
          body.body !== was.body ||
          body.cache?.file !== was.cache?.file ||
          body.pic?.cid !== was.pic?.cid ||
          (body.pics?.length ?? 0) !== (was.pics?.length ?? 0);
        return changed ? body : undefined;
      });
    }
    if (wantPic && !firstServerPic && !stopped() && services.shot) {
      const shotPic = await services.shot(b.url, stopped).catch(() => null);
      const latestBlock = currentWorld().blocks.get(b.id);
      if (shotPic && !stopped() && latestBlock?.pic === "") {
        await writeEdit(b.ref, (was) => (was.bare === true || was.pic ? undefined : { ...was, pic: shotPic }));
      }
    }
    return retry;
  };

  const fillCard = async (id: string): Promise<Error | undefined> => {
    const b = currentWorld().blocks.get(id);
    if (b?.kind !== "link" || b.by !== me() || b.state === "drop") return;
    const running = fillingCards.get(b.ref);
    if (running) return running;
    const work = retrieveCard(b, to()).finally(() => fillingCards.delete(b.ref));
    fillingCards.set(b.ref, work);
    return work;
  };

  const sameAccount = (job: CatalogTarget) => job.city === to() && job.by === me();
  const catalogTarget = (job: CatalogTarget) => {
    if (fillDisposed || !sameAccount(job) || pref.getSnapshot().tidy === false || ctx.city.now().closed !== undefined) return;
    const b = currentWorld().blocks.get(job.id);
    if (!b || b.by !== job.by || b.private || b.state !== "open" || b.waiting || b.archived) return;
    if ((b.kind === "file" || b.kind === "link" || isArchiveText(b.kind) || b.kind === "image") && services.policy(job.city).on) return b;
  };
  const catalogJobs = catalogQueue({
    data: ctx.data,
    ready: Promise.all([preferencesReady, localReady(slice)]).then(() => undefined),
    active: sameAccount,
    state(job) {
      const block = catalogTarget(job);
      return !block ? "cancel" : block.pending ? "waiting" : "ready";
    },
    pause: ctx.clock.pause ? breath : undefined,
    async run(job) {
      const initial = catalogTarget(job);
      if (!initial) return;
      if (initial.kind === "image") {
        const photo = job.input.photo;
        if (!photo) return;
        const names = [...new Set(photo.names.map((n) => cleanName(n)).filter(Boolean))];
        const byline = names.map((name) => ({ name, roleName: "摄影" }));
        const keywords = [...new Set(photo.keywords.map((s) => s.trim()).filter(Boolean))];
        if (!byline.length && !keywords.length) return;
        await writeEdit(initial.ref, (was) => {
          const current = catalogTarget(job);
          if (!current || was.catalog) return;
          const apply = byline.length && !current.creator && !current.creditText;
          if (!apply && !keywords.length) return;
          return { ...was, catalog: { entries: [], ...(apply ? { byline } : {}), ...(keywords.length ? { keywords } : {}) } };
        });
        return;
      }
      const retry = initial.kind === "link" && !initial.catalog ? await fillCard(job.id).catch(() => undefined) : undefined;
      const b = catalogTarget(job);
      if (!b || (b.kind !== "file" && b.kind !== "link" && !isArchiveText(b.kind))) return;
      const text =
        b.kind === "file"
          ? job.input.text
          : isArchiveText(b.kind)
            ? b.body.slice(0, CATALOG_TEXT)
            : [b.cachedText || b.body, b.desc].filter(Boolean).join("\n").slice(0, CATALOG_TEXT);
      if (!text?.trim()) {
        if (retry) throw retry;
        return;
      }
      const source: CatalogSource = {
        kind: b.kind === "file" || b.kind === "link" ? b.kind : "text",
        title: b.title,
        lang: job.input.lang,
        text,
      };
      const first = b.catalog ?? (await services.catalog(source));
      if (!first || !catalogTarget(job)) return;
      const languages = catalogLanguages(source.lang).filter((lang) => !first.entries.some((entry) => entry.lang === lang));
      if (b.catalog && (!languages.length || first.entries.length >= 4)) return;
      let incomplete: Error | undefined;
      const more =
        languages.length && first.entries.length
          ? await services.catalog({ ...source, languages }).catch((error) => {
              if (retryableCatalogError(error)) incomplete = error;
              return undefined;
            })
          : undefined;
      const added = more?.entries.filter((entry) => languages.includes(entry.lang)) ?? [];
      if (b.catalog && !added.length) {
        if (incomplete) throw incomplete;
        return;
      }
      const catalog = { ...first, entries: [...first.entries, ...added].slice(0, 4) };
      if (!catalogTarget(job)) return;
      await writeEdit(b.ref, (was) => {
        const current = catalogTarget(job);
        if (!current || ((isArchiveText(current.kind) || current.kind === "link") && current.body !== b.body)) return;
        if (was.catalog) {
          const existing = was.catalog.entries;
          const fresh = added.filter((entry) => !existing.some((other) => entry.lang === other.lang));
          if (!fresh.length || existing.length >= 4) return;
          return { ...was, catalog: { ...was.catalog, entries: [...existing, ...fresh].slice(0, 4) } };
        }
        const rename =
          !job.input.keepTitle && !was.title && current.title === job.title && (b.kind === "file" || b.title === linkTitle(b.url));
        return {
          ...was,
          ...(rename && catalog.title ? { title: catalog.title } : {}),
          catalog: {
            entries: catalog.entries,
            ...(rename && catalog.title ? { title: catalog.title } : {}),
            ...(!current.creator && !current.creditText && catalog.byline?.length ? { byline: catalog.byline } : {}),
          },
        };
      });
      if (incomplete) throw incomplete;
    },
  });
  ctx.effect(() => {
    const stops = [
      slice.subscribe(catalogJobs.wake),
      fileExtras.subscribe(catalogJobs.wake),
      pref.subscribe(catalogJobs.wake),
      aiClient.source.subscribe(catalogJobs.wake),
    ];
    return () => {
      catalogJobs.dispose();
      for (const stop of stops) stop();
    };
  }, "archive.catalog");

  const articleWrites = new Set<string>();
  const withArticleWrite = async <T>(id: string, lang: string, write: () => Promise<T>) => {
    const target = `${id}-${translationLang(lang).toLowerCase()}`;
    if (articleWrites.has(target)) throw new Error(composeConflict);
    articleWrites.add(target);
    try {
      return await write();
    } finally {
      articleWrites.delete(target);
    }
  };
  const matchesArticleTarget = (a: ArchiveSlice["arts"][number], target: string, here: (raw: string) => string): boolean =>
    (a.body.deck !== undefined && here(a.body.deck) === target) || articleWorkGroupKey(a, here) === target || `${a.by}~${a.key}` === target;

  const persistArticle = async (blockId: string, lang: string, kept: LinkedArticle, file: KeptFile, credits?: CreatorCredits) => {
    const w = currentWorld();
    const b = blockOf(blockId);
    if (b.kind !== "deck" && b.kind !== "recap" && b.kind !== "article") throw new Error(NO.gone);
    const artHolder = pairedArticleBlockOf(w.blocks, b);
    const isStandaloneOriginal = b.kind === "article" && !b.deckRef && !b.event;
    if (!canEditArticle(w, b, me()) && (isStandaloneOriginal || artHolder?.articleCredits?.has(lang) || !w.city.residents.includes(me())))
      throw new Error(NO.mark);
    articles.set(file.cid, { lang, ...kept });
    const deckRef = b.kind === "deck" ? b.ref : b.deckRef;
    const previous = artHolder?.articleCredits?.get(lang);
    const workName = b.ref.startsWith("work:") ? b.ref.slice(5) : undefined;
    const standalone = Boolean(workName) || !deckRef;
    const key =
      deckRef && !workName
        ? `${idOf(deckRef).slice(0, 32)}-${lang || "orig"}`
        : previous && previous.by === me()
          ? previous.key
          : workName
            ? `${workName}:${lang || "orig"}`
            : `${b.id.slice(0, 32)}:${lang || "orig"}`;
    const eventChan = b.event ? w.chans.get(b.event) : undefined;
    const slideFile = standalone && b.files?.[0] ? b.files[0] : undefined;
    const data = slice.getSnapshot();
    const previousRecord = standalone && previous ? data.arts.find((a) => a.by === previous.by && a.key === previous.key) : undefined;
    const previousBody = previousRecord?.body;
    const previousLead = artHolder?.articles?.get(lang)?.lead;
    const about =
      standalone && (b.kind === "recap" || b.kind === "article")
        ? previousBody?.about && previousBody.about !== previousLead?.slice(0, 1000)
          ? previousBody.about
          : kept.lead?.slice(0, 1000)
        : standalone && b.body
          ? b.body
          : undefined;
    const publishedAt =
      b.kind === "article"
        ? previousBody?.publishedAt && previousBody.publishedAt > 0
          ? Math.min(previousRecord?.at ?? previousBody.publishedAt, previousBody.publishedAt)
          : (previousRecord?.at ?? ctx.clock.now())
        : undefined;
    const existingCover =
      standalone && b.pic
        ? data.arts.find((a) => matchesArticleTarget(a, b.ref, data.v02.here) && a.body.cover?.cid === b.pic)?.body.cover
        : undefined;
    const existingFrom = standalone
      ? data.arts.find((a) => matchesArticleTarget(a, b.ref, data.v02.here) && a.body.from?.length)?.body.from
      : undefined;
    const byline = archiveCreditsOf(credits ?? previous?.declaredCredits ?? previous);
    const cleared = previous?.creditsCleared && !Object.keys(byline).length;
    const at = cleared ? ctx.clock.now() : undefined;
    if (at !== undefined) {
      await ArchiveCredits.put(ctx.store, {
        key: archiveCreatorKey(me() + "~" + key, true),
        to: to(),
        at,
        body: { credits: {} },
      });
    }
    await Articles.put(ctx.store, {
      key,
      to: to(),
      ...(at !== undefined ? { at } : {}),
      body: clean({
        deck: deckRef,
        kind: b.kind === "article" ? ("article" as const) : standalone && b.kind === "recap" ? ("recap" as const) : undefined,
        work: workName,
        title: standalone ? (kept.title ?? b.title) : undefined,
        about,
        event: standalone && eventChan?.kind === "event" ? eventChan.ref : undefined,
        from: previousBody?.from ?? existingFrom,
        slides: slideFile
          ? { cid: slideFile.file, type: slideFile.type, size: slideFile.size, ...(slideFile.name ? { name: slideFile.name } : {}) }
          : undefined,
        pages: standalone && b.pages !== undefined ? b.pages : undefined,
        cover: existingCover,
        publishedAt,
        lang,
        ...byline,
        file: file.cid,
        size: file.size,
        blob: file.blob,
      }),
    });
    await load(false);
  };

  const saveArticle = (blockId: string, asked: string, article: Manuscript, credits?: CreatorCredits, check?: () => void) =>
    withArticleWrite(blockId, asked, async () => {
      const w = currentWorld();
      const b = blockOf(blockId);
      if (b.kind !== "deck" && b.kind !== "recap" && b.kind !== "article") throw new Error(NO.gone);
      const artHolder = pairedArticleBlockOf(w.blocks, b);
      const lang = asked === "" ? "" : translationLang(asked);
      const isStandaloneOriginal = b.kind === "article" && !b.deckRef && !b.event;
      const may =
        canEditArticle(w, b, me()) || (!isStandaloneOriginal && !artHolder?.articleCredits?.has(lang) && w.city.residents.includes(me()));
      if (!may) throw new Error(NO.mark);
      const manuscript = cleanManuscript(article, b.pages ?? 0);
      if (!manuscript) throw new Error(NO.made);
      const supplement = artHolder?.articles?.get(lang)?.supplement;
      const kept: LinkedArticle =
        supplement && supplement.source === w.tapes.get(b.take)?.source ? { ...manuscript, supplement } : manuscript;
      const file = await files.keep(articleBytes(lang, kept), TAPE_FILE_TYPE);
      check?.();
      await persistArticle(blockId, lang, kept, file, credits);
    });

  const editions = recordingEditions({
    services,
    city: cityDid,
    active: () => !stopped && cityDid === to() && ctx.city.now().closed === undefined,
    read: () => archive.getSnapshot(),
    saveArticle,
    async loadTranscript(id, lang) {
      const data = slice.getSnapshot();
      const take = data.takes.find((t) => `${t.by}~${t.key}` === id);
      if (!take?.body.text) throw new Error(NO.gone);
      const extra = data.trs.filter(
        (tr) => data.v02.here(tr.body.take) === id && (tr.body.lang.trim() === "" || translationLang(tr.body.lang) === lang),
      );
      if (await readTapeFiles([take], extra, readBytes, lang)) {
        const prev = fileExtras.getSnapshot();
        fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
      }
      const missing = take.body.translations?.some((tr) => translationLang(tr.lang) === lang && !translations.has(tr.file));
      if (missing || extra.some((tr) => !translations.has(tr.body.file))) throw new Error(STT.unreadable);
    },
    async saveTranscript(take, file, check) {
      const kept = await files.keep(translationBytes(file), TAPE_FILE_TYPE);
      check();
      translations.set(kept.cid, file);
      await Translations.put(ctx.store, {
        key: `${idOf(take).slice(0, 32)}-${file.lang}`,
        to: to(),
        body: { take, lang: file.lang, file: kept.cid, size: kept.size, blob: kept.blob },
      });
      await load(false);
    },
  });

  const loadTapes = async (takeIds?: readonly string[]): Promise<void> => {
    await localReady(slice);
    const data = slice.getSnapshot();
    const ids = new Set(takeIds);
    const articleTargets = new Set<string>();
    if (takeIds) {
      const blocks = archive.getSnapshot().blocks;
      for (const id of takeIds) {
        const block = blocks.get(id);
        if (!block?.may.see || (block.kind !== "deck" && block.kind !== "recap" && block.kind !== "article")) continue;
        articleTargets.add(block.ref);
        if (block.deckRef) articleTargets.add(block.deckRef);
        if (block.kind === "deck") {
          articleTargets.add(`deck:${block.ref}`);
          const paired = block.pairedRecapId ? blocks.get(block.pairedRecapId) : undefined;
          if (paired) articleTargets.add(paired.ref);
        }
        if (block.take) ids.add(block.take);
      }
    }
    const wanted = takeIds ? data.takes.filter((t) => ids.has(`${t.by}~${t.key}`)) : data.takes;
    const manuscripts = takeIds
      ? data.arts.filter((a) => [...articleTargets].some((target) => matchesArticleTarget(a, target, data.v02.here)))
      : data.arts;
    const [tape, article] = await Promise.all([
      wanted.length > 0 ? readTapeFiles(wanted, data.trs) : Promise.resolve(false),
      readArticleFiles(manuscripts),
    ]);
    if (tape || article) {
      const prev = fileExtras.getSnapshot();
      fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
    }
  };

  const pendingTranscripts = new Set<string>();
  const loadSearchTranscripts = (ids: ReadonlySet<string>): void => {
    for (const take of slice.getSnapshot().takes) {
      const cid = take.body.text?.file;
      if (!cid || transcripts.has(cid) || pendingTranscripts.has(cid) || !ids.has(`${take.by}~${take.key}`)) continue;
      pendingTranscripts.add(cid);
      loadingTranscripts.set(true);
      void readTapeFiles([take], [], readInBackground, "")
        .then((loaded) => {
          if (disposed || !loaded) return;
          const prev = fileExtras.getSnapshot();
          fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
        })
        .catch(() => undefined)
        .finally(() => {
          pendingTranscripts.delete(cid);
          if (!disposed && !pendingTranscripts.size) loadingTranscripts.set(false);
        });
    }
  };

  const editionReads = new Map<string, ReturnType<typeof readBytes>>();
  const readSelected = (cid: string) => {
    const active = editionReads.get(cid);
    if (active) return active;
    const remote = readBytes(cid);
    const until = ctx.clock.now() + EDITION_WAIT_MS;
    let done = false;
    const timeout = async () => {
      while (!done && !disposed && ctx.clock.pause) {
        const left = until - ctx.clock.now();
        if (left <= 0) break;
        await ctx.clock.pause(Math.min(left, 1000));
      }
      return undefined;
    };
    const task = (ctx.clock.pause ? Promise.race([remote, timeout()]) : remote).finally(() => {
      done = true;
      editionReads.delete(cid);
    });
    editionReads.set(cid, task);
    return task;
  };
  const previewBytes = (cid: string) => readInBackground(cid, readSelected);
  const readEdition = async (block: Block, key: string, read: typeof readBytes): Promise<EditionResult> => {
    if (disposed) return "stale";
    if (!canReadEdition(block)) return "forbidden";
    const credit = block.articleCredits?.get(key);
    if (!credit?.file) return "missing";
    if (credit.pending || block.waiting) return "unavailable";
    const viewer = me();
    const city = to();
    const request = { viewer, city, id: block.id, key };
    const cids = new Set([credit.file, ...(credit.candidateFiles ?? [])]);
    const results = await Promise.all(
      [...cids].map(async (cid) => {
        const result = await readArticleFile(cid, read, request);
        if (!currentEdition(request, cid)) return "stale";
        if (result === "unavailable") {
          missedEditions.set(cid, request);
          void recoverEdition(cid).catch(() => undefined);
        } else publishEdition(cid);
        return result;
      }),
    );
    if (disposed || viewer !== me() || city !== to()) return "stale";
    const latest = archive.getSnapshot().blocks.get(block.id);
    if (!latest || !canReadEdition(latest)) return "forbidden";
    if (!cids.has(latest.articleCredits?.get(key)?.file ?? "")) return "stale";
    const body = latest.articles?.get(key);
    if (body && isManuscript(body)) return "ready";
    return results.includes("unavailable") ? "unavailable" : "invalid";
  };
  const loadEdition = async (blockId: string, language: string): Promise<EditionResult> => {
    await localReady(slice);
    const block = archive.getSnapshot().blocks.get(blockId);
    if (!block || (block.kind !== "recap" && block.kind !== "article")) return "missing";
    return readEdition(block, language, readSelected);
  };
  const loadArticles = async (blockIds: readonly string[], edition?: string): Promise<void> => {
    if (disposed || blockIds.length === 0) return;
    await localReady(slice);
    const blocks = archive.getSnapshot().blocks;
    await Promise.all(
      [...new Set(blockIds)].map(async (id) => {
        const block = blocks.get(id);
        if (!block || (block.kind !== "recap" && block.kind !== "article")) return;
        const key = edition ?? readingEditions(block, cityDid).values().next().value;
        if (key !== undefined) await readEdition(block, key, previewBytes);
      }),
    );
  };

  const loadReports = async (reportIds?: readonly string[]): Promise<void> => {
    const all = slice.getSnapshot().reports;
    const wanted = reportIds === undefined ? all : all.filter((r) => reportIds.includes(`${r.by}~${r.key}`));
    if (wanted.length === 0) return;
    if (await readReportFiles(wanted)) {
      const prev = fileExtras.getSnapshot();
      fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
    }
  };

  const alignReplayFlips = async (blockId: string, upgradeAuto = false): Promise<void> => {
    if (stopped || cityDid !== to() || ctx.city.now().closed !== undefined) return;
    let w = currentWorld();
    let b = w.blocks.get(blockId);
    if (!b || b.kind !== "deck" || !canFlip(w, b, me())) return;
    if (b.flip && !(upgradeAuto && b.flip.src === "auto")) return;
    if (!b.take) return;
    let tp = w.tapes.get(b.take);
    if (tp?.text && !tp.segs.length) {
      await loadTapes([b.take]);
      w = currentWorld();
      b = w.blocks.get(blockId);
      tp = b?.take ? w.tapes.get(b.take) : undefined;
    }
    if (!b || !tp || (b.flip && !(upgradeAuto && b.flip.src === "auto"))) return;
    if (!tp.segs.length && sttRuns.has(tp.id)) return;
    const slideFile = b.files?.[0];
    const slideBytes = slideFile?.file ? await files.read(slideFile.file).catch(() => undefined) : undefined;
    const inferred = slideBytes ? inferPresentationSlides(slideBytes, slideFile) : undefined;
    const pages = b.pages || inferred?.pages || 0;
    if (pages < 1) return;
    if (tp.segs.length > 0) {
      const texts =
        inferred && inferred.texts.length === pages ? inferred.texts : Array.from({ length: pages }, (_, i) => inferred?.texts[i] ?? "");
      const hasSlideText = texts.some((entry) => entry.trim() !== "");
      const matched = hasSlideText ? draftFlips(texts, tp.segs, tp) : null;
      const lastSeg = tp.segs.at(-1);
      const totalEnd = Math.max(tp.dur, matched?.end ?? 0, (lastSeg?.t ?? 0) + Math.max(1000, lastSeg?.d ?? 0));
      const flipSet = (matched ? cleanFlipSet(matched.flips, pages, totalEnd, "auto") : undefined) ?? evenFlips(pages, totalEnd);
      if (!flipSet) return;
      const cleaned = cleanFlipSet(flipSet.flips, pages, flipSet.end, "auto");
      if (!cleaned) return;
      await Flips.put(ctx.store, {
        key: b.ref,
        to: to(),
        body: { flips: [...cleaned.flips], end: cleaned.end, src: "auto" },
      });
      await load(false);
    } else if (tp.dur > 0 && !b.flip) {
      const fallback = evenFlips(pages, tp.dur);
      if (!fallback) return;
      const cleaned = cleanFlipSet(fallback.flips, pages, fallback.end, "auto");
      if (!cleaned) return;
      await Flips.put(ctx.store, {
        key: b.ref,
        to: to(),
        body: { flips: [...cleaned.flips], end: cleaned.end, src: "auto" },
      });
      await load(false);
    }
  };

  let composing = Promise.resolve();
  const composeArticle = (input: Composition): Promise<CompositionResult> => {
    const author = me();
    const run = async (): Promise<CompositionResult> => {
      let inferredPages = input.inferredPages;
      if (!inferredPages) {
        const slideBlock = currentWorld().blocks.get(input.slides);
        const slideFile = slideBlock?.files?.[0];
        if (slideBlock && !slideBlock.pages && slideFile?.file) {
          const bytes = await files.read(slideFile.file).catch(() => undefined);
          inferredPages = bytes ? inferPresentationSlides(bytes, slideFile)?.pages : undefined;
        }
      }
      const resolvedInput = inferredPages ? { ...input, inferredPages } : input;
      const inspect = () => {
        if (
          stopped ||
          author !== me() ||
          !author ||
          cityDid !== to() ||
          ctx.city.now().closed !== undefined ||
          !fileOk(resolvedInput.channel)
        )
          throw new Error(NO.add);
        const plan = composition(currentWorld(), slice.getSnapshot(), resolvedInput, ctx.city.source.getSnapshot(), author);
        if (!publicTake(plan.tape.id)) throw new Error(NO.add);
        return plan;
      };
      let initial = inspect();
      if (initial.tape.text && !initial.tape.segs.length) {
        await loadTapes([initial.tape.id]);
        initial = inspect();
        if (input.article && !initial.tape.segs.length) throw new Error(composeChanged);
      }
      const { id, body, key, lang, arts } = initial;
      const check = () => {
        const latest = inspect();
        if (
          latest.id !== id ||
          latest.slides.revision !== initial.slides.revision ||
          latest.tape.revision !== initial.tape.revision ||
          latest.arts.length
        )
          throw new Error(composeChanged);
      };
      const tape = initial.tape;
      const gaps = input.captions?.length ? transcriptGaps(tape.segs, tape.dur) : [];
      const missing = gaps.length && input.captions ? fillTranscriptGaps([], input.captions, gaps) : [];
      if (input.article && !tape.segs.length && !missing.length) throw new Error(composeInvalid);
      const article: LinkedArticle | undefined =
        input.article && tape.source && missing.length
          ? { ...input.article, supplement: { source: tape.source, segs: missing } }
          : input.article;
      const result = {
        id,
        created: !!body,
        articleCreated: false,
        pending: initial.pending,
        lang,
        sections: article?.sections.length ?? 0,
      };
      if (article && arts.length) {
        const existingArt = initial.existing ? pairedArticleBlockOf(currentWorld().blocks, initial.existing) : undefined;
        if (arts.length !== 1 || !initial.existing || !existingArt?.articleCredits?.has(lang)) throw new Error(composeConflict);
        await readArticleFiles(arts);
        const prior = arts[0];
        const current = inspect();
        if (
          !prior ||
          current.arts.length !== 1 ||
          current.arts[0]?.cid !== prior.cid ||
          (input.credits && !same(archiveCreditsOf(prior.body), input.credits)) ||
          !same(articles.get(prior.body.file), { lang, ...article })
        )
          throw new Error(composeConflict);
        return { ...result, pending: current.pending || (await files.state(prior.body.file)) === "pending" };
      }
      return withArticleWrite(id, lang, async () => {
        const file = article ? await files.keep(articleBytes(lang, article), TAPE_FILE_TYPE) : undefined;
        check();
        if (body) {
          await Decks.put(ctx.store, { key, to: cityDid, body });
          await load(false);
          if (!article) fillLinkedTake(initial.tape.event, initial.tape.id);
        }
        if (!article || !file) return { ...result, pending: inspect().pending };
        check();
        await persistArticle(id, lang, article, file, input.credits);
        const final = inspect();
        const finalArt = final.existing ? pairedArticleBlockOf(currentWorld().blocks, final.existing) : undefined;
        const saved = finalArt?.articles?.get(lang);
        if (
          !saved ||
          !same(cleanManuscript(saved), input.article) ||
          !same(saved.supplement, article.supplement) ||
          final.arts.length !== 1 ||
          final.arts[0]?.body.file !== file.cid
        )
          throw new Error(composeChanged);
        return { ...result, articleCreated: true, pending: final.pending || (await files.state(file.cid)) === "pending" };
      });
    };
    const result = composing.then(run);
    composing = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const publishArticle = async (input: PublishArticleInput): Promise<PublishArticleResult> => {
    const rawWork = input.work.trim().replace(/^work:/, "");
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,119}$/.test(rawWork)) throw new Error(composeInvalid);
    const lang = input.lang.trim() === "" ? "en" : translationLang(input.lang.trim());
    const workRef = `work:${rawWork}`;
    const blockId = idOf(workRef);
    return withArticleWrite(blockId, lang, async () => {
      const author = me();
      if (stopped || !author || cityDid !== to() || ctx.city.now().closed !== undefined) throw new Error(NO.mark);
      await localReady(slice);
      if (!archive.getSnapshot().read) await load(false);
      const w = currentWorld();
      const existingBlock = w.blocks.get(blockId);
      if (existingBlock) {
        if (existingBlock.kind !== "article" || existingBlock.deckRef || existingBlock.event) throw new Error(composeInvalid);
        if (!canEditArticle(w, existingBlock, author)) throw new Error(NO.mark);
      } else if (!w.city.residents.includes(author) && !w.city.coordinators.includes(author)) {
        throw new Error(NO.mark);
      }

      const targetChan = input.channel ? chanOf(input.channel) : undefined;
      if (targetChan && !fileOk(targetChan.id)) throw new Error(NO.add);

      const existingOwnFiles = await FileMaterials.list(ctx.store, { to: to(), by: author });
      const resolvedFigures = new Map<
        string,
        { readonly photo: string; readonly cid: string; readonly mime: string; readonly w?: number; readonly h?: number }
      >();
      const newFromRefs: string[] = [];

      for (const fig of input.figures ?? []) {
        let keptFig: KeptFile | undefined;
        let mime: string | undefined;
        let wDim: number | undefined = fig.w && fig.w > 0 ? Math.round(fig.w) : undefined;
        let hDim: number | undefined = fig.h && fig.h > 0 ? Math.round(fig.h) : undefined;

        if (fig.bytes && fig.bytes.byteLength > 0) {
          if (fig.bytes.byteLength > 25 * 1024 * 1024) throw new Error("This file is over the 200 MB limit.");
          const probed = probeImageMeta(fig.bytes);
          mime = probed?.type ?? (fig.type?.startsWith("image/") ? fig.type : undefined);
          wDim = wDim ?? probed?.w;
          hDim = hDim ?? probed?.h;
          if (!mime) throw new Error("Can’t read this file.");
          keptFig = await files.keep(fig.bytes, mime);
        } else if (fig.cid) {
          const prior = existingOwnFiles.find((f) => f.body.file.cid === fig.cid);
          const localBytes = await files.read(fig.cid).catch(() => undefined);
          const probed = localBytes ? probeImageMeta(localBytes) : undefined;
          mime =
            probed?.type ??
            (fig.type?.startsWith("image/") ? fig.type : undefined) ??
            (prior?.body.file.type.startsWith("image/") ? prior.body.file.type : undefined);
          wDim = wDim ?? probed?.w ?? prior?.body.w;
          hDim = hDim ?? probed?.h ?? prior?.body.h;
          if (!mime) throw new Error("Can’t read this file.");
          if (localBytes) {
            keptFig = await files.keep(localBytes, mime);
          } else if (prior) {
            keptFig = {
              cid: prior.body.file.cid,
              type: mime,
              size: prior.body.file.size,
              blob: prior.body.file.blob,
            } as KeptFile;
          } else {
            throw new Error("Can’t read this file.");
          }
        }
        if (!keptFig || !mime || (fig.cid && keptFig.cid !== fig.cid)) throw new Error("Can’t read this file.");

        const cidTag = keptFig.cid.replace(/[^A-Za-z0-9]/g, "").slice(-12) || idOf(keptFig.cid).slice(0, 12);
        const figKey = `${rawWork.slice(0, 36)}-${cidTag}-img-1`;
        const alreadyStored = existingOwnFiles.some((f) => f.key === figKey && f.body.file.cid === keptFig.cid);
        if (!alreadyStored) {
          const figTitle = (fig.title || input.title || input.manuscript.title || "Figure").trim().slice(0, 120) || "Figure";
          const figBody = clean({
            kind: "image" as const,
            title: figTitle,
            w: wDim,
            h: hDim,
            file: clean({
              cid: keptFig.cid,
              type: mime,
              size: keptFig.size,
              blob: keptFig.blob,
            }),
          });
          await FileMaterials.put(ctx.store, { key: figKey, to: to(), body: figBody });
          existingOwnFiles.push({
            by: author,
            key: figKey,
            to: to(),
            at: ctx.clock.now(),
            cid: keptFig.cid,
            pending: false,
            body: figBody,
          } as (typeof existingOwnFiles)[number]);
        }
        const fRef = `${author}~${figKey}`;
        if (!newFromRefs.includes(fRef)) newFromRefs.push(fRef);
        const photoKey = idOf(fRef);
        const meta = clean({ photo: photoKey, cid: keptFig.cid, mime, w: wDim, h: hDim });
        if (fig.photo) resolvedFigures.set(fig.photo, meta);
        resolvedFigures.set(photoKey, meta);
        resolvedFigures.set(keptFig.cid, meta);
      }

      const enrichedSections = input.manuscript.sections.map((sec) => ({
        ...sec,
        paragraphs: sec.paragraphs.map((p) => {
          if (p.kind !== "figure") return p;
          const matched = (p.photo ? resolvedFigures.get(p.photo) : undefined) ?? (p.cid ? resolvedFigures.get(p.cid) : undefined);
          if (!matched) return p;
          return {
            ...p,
            photo: matched.photo,
            cid: matched.cid,
            mime: matched.mime,
            ...(matched.w ? { w: matched.w } : {}),
            ...(matched.h ? { h: matched.h } : {}),
          };
        }),
      }));

      const loadedHolder = existingBlock ? pairedArticleBlockOf(currentWorld().blocks, existingBlock) : undefined;
      const sourceEdition =
        loadedHolder?.articles?.get(lang) ??
        loadedHolder?.articles?.get("en") ??
        loadedHolder?.articles?.get("") ??
        (loadedHolder?.articles ? [...loadedHolder.articles.values()][0] : undefined);
      const withRestoredFigures = restoreFigureMetadata(
        {
          ...input.manuscript,
          ...(input.title ? { title: input.title } : {}),
          ...(input.subtitle ? { subtitle: input.subtitle } : {}),
          sections: enrichedSections,
        },
        sourceEdition,
      );
      const cleaned = cleanManuscript(withRestoredFigures, 0);
      if (!cleaned) throw new Error(composeInvalid);
      if (cleaned.sections.some((section) => section.paragraphs.some((p) => p.kind === "figure" && !p.cid))) {
        throw new Error("Can’t read this file.");
      }

      const data = slice.getSnapshot();
      const ownArts = await Articles.list(ctx.store, { to: to(), by: author });
      const previousCredit = loadedHolder?.articleCredits?.get(lang);
      const key = previousCredit && previousCredit.by === author ? previousCredit.key : `${rawWork}:${lang}`;
      const previousRecord = ownArts.find((a) => a.key === key) ?? data.arts.find((a) => a.by === author && a.key === key);
      const created = !previousRecord;

      const groupArts = [
        ...ownArts.filter((a) => articleWorkGroupKey(a, data.v02.here) === workRef),
        ...data.arts.filter((a) => matchesArticleTarget(a, workRef, data.v02.here)),
      ];
      const existingFrom = groupArts.flatMap((a) => a.body.from ?? []);
      const mergedFrom = [...new Set([...newFromRefs, ...existingFrom])].slice(0, 60);

      let resolvedCover = previousRecord?.body.cover ?? groupArts.map((a) => a.body.cover).find((c) => c !== undefined);
      if (input.cover === null) {
        resolvedCover = undefined;
      } else if (input.cover) {
        if (input.cover.bytes && input.cover.bytes.byteLength > 0) {
          const probed = probeImageMeta(input.cover.bytes);
          const picType = probed?.type ?? (input.cover.type?.startsWith("image/") ? input.cover.type : undefined);
          const picW = (input.cover.w && input.cover.w > 0 ? Math.round(input.cover.w) : undefined) ?? probed?.w;
          const picH = (input.cover.h && input.cover.h > 0 ? Math.round(input.cover.h) : undefined) ?? probed?.h;
          if (!picType || !picW || !picH) throw new Error("Can’t read this file.");
          const keptCover = await keepPicture({ bytes: input.cover.bytes, type: picType, w: picW, h: picH });
          if (!keptCover || (input.cover.cid && keptCover.cid !== input.cover.cid)) throw new Error("Can’t read this file.");
          resolvedCover = keptCover;
        } else if (input.cover.cid) {
          const matchingExisting = groupArts.map((a) => a.body.cover).find((c) => c?.cid === input.cover?.cid);
          if (matchingExisting) {
            resolvedCover = matchingExisting;
          } else {
            const coverBytes = await files.read(input.cover.cid).catch(() => undefined);
            const probed = coverBytes ? probeImageMeta(coverBytes) : undefined;
            const picType = probed?.type ?? (input.cover.type?.startsWith("image/") ? input.cover.type : undefined);
            const picW = (input.cover.w && input.cover.w > 0 ? Math.round(input.cover.w) : undefined) ?? probed?.w;
            const picH = (input.cover.h && input.cover.h > 0 ? Math.round(input.cover.h) : undefined) ?? probed?.h;
            if (!coverBytes || !picType || !picW || !picH) throw new Error("Can’t read this file.");
            const keptCover = await keepPicture({ bytes: coverBytes, type: picType, w: picW, h: picH });
            if (!keptCover) throw new Error("Can’t read this file.");
            resolvedCover = keptCover;
          }
        }
      }

      const explicitCredits = archiveCreditsOf(input);
      const hasExplicitCredits = Object.keys(explicitCredits).length > 0;
      const inheritedCredits = previousRecord ? archiveCreditsOf(previousCredit?.declaredCredits ?? previousRecord.body) : undefined;
      const defaultAuthorCredit = { creator: [{ did: author, roleName: "Author" }] };
      const byline = hasExplicitCredits
        ? explicitCredits
        : previousCredit?.creditsCleared
          ? {}
          : inheritedCredits && Object.keys(inheritedCredits).length > 0
            ? inheritedCredits
            : CreatorCredits.is(defaultAuthorCredit)
              ? defaultAuthorCredit
              : {};

      const manuscriptFile = await files.keep(articleBytes(lang, cleaned), TAPE_FILE_TYPE);
      articles.set(manuscriptFile.cid, { lang, ...cleaned });

      const nowAt = ctx.clock.now();
      const publishedAt = previousRecord
        ? previousRecord.body.publishedAt && previousRecord.body.publishedAt > 0
          ? Math.min(previousRecord.at, previousRecord.body.publishedAt)
          : previousRecord.at
        : nowAt;
      const resolvedTitle = (input.title?.trim() || cleaned.title || existingBlock?.title || "Article").slice(0, 300);
      const resolvedAbout =
        input.about !== undefined ? input.about.trim().slice(0, 1000) || undefined : cleaned.lead ? cleaned.lead.slice(0, 1000) : undefined;

      const nextBody = clean({
        kind: "article" as const,
        work: rawWork,
        title: resolvedTitle,
        about: resolvedAbout,
        from: mergedFrom.length > 0 ? mergedFrom : undefined,
        cover: resolvedCover,
        publishedAt,
        lang,
        ...byline,
        file: manuscriptFile.cid,
        size: manuscriptFile.size,
        blob: manuscriptFile.blob,
      });

      const unchanged = previousRecord !== undefined && same(previousRecord.body, nextBody);
      if (!unchanged) {
        await Articles.put(ctx.store, {
          key,
          to: to(),
          body: nextBody,
        });
      }
      if (targetChan) await place(targetChan, workRef);
      await load(false);

      const latestWorld = currentWorld();
      const updatedBlock = latestWorld.blocks.get(blockId);
      const code = blockId.slice(0, 10);
      const delivery = await deliveryProgress(
        files,
        manuscriptFile.cid,
        articleImages(cleaned, resolvedCover?.cid),
        !updatedBlock || updatedBlock.pending,
      );
      const updatedAt = unchanged ? (previousRecord?.at ?? nowAt) : nowAt;
      return {
        id: blockId,
        code,
        work: rawWork,
        lang,
        file: manuscriptFile.cid,
        created,
        pending: delivery.state !== "verifying" && delivery.state !== "verified",
        delivery,
        publishedAt,
        updatedAt,
        sections: cleaned.sections.length,
        href: `/archive/b/${code}?article=${encodeURIComponent(lang)}`,
      };
    });
  };

  const commands = archiveCommands({
    guestInbox: () => {
      const directory = ctx["domain.services"]?.getSnapshot();
      if (directory && (directory.phase === "offline" || directory.active.eventinbox !== "city")) return;
      return ctx["svc.eventinbox"];
    },
    composeArticle,
    publishArticle,
    saveRecap: (input: SaveRecapInput) => saveArchiveRecap(ctx, input),
    inspectDeliverable: (deliverable) => inspectArchiveDeliverable(deliverable),
    adoptDeliverable: (input: AdoptArchiveDeliverableInput) => adoptArchiveDeliverable(ctx, input),
    async readArchive(target) {
      await localReady(slice);
      if (target === undefined) await syncFiles();
      if (!target || target === "index") return archive.getSnapshot();
      const data = slice.getSnapshot();
      let loaded = false;
      if ("deck" in target) {
        const block = archive.getSnapshot().blocks.get(idOf(target.deck));
        if (block) await readEdition(block, target.lang, readSelected);
      } else if ("take" in target) {
        const matching = data.takes.filter((t) => `${t.by}~${t.key}` === target.take);
        loaded = await readTapeFiles(matching, data.trs, readBytes, target.lang);
        if (target.articleRef) {
          const articleTarget = target.articleRef;
          const related = data.arts.filter((a) => matchesArticleTarget(a, articleTarget, data.v02.here));
          loaded = (await readArticleFiles(related)) || loaded;
        }
      } else {
        loaded = await readLinkCacheFiles([target.link]);
      }
      if (loaded) {
        const prev = fileExtras.getSnapshot();
        fileExtras.set({ waiting: prev.waiting, revision: prev.revision + 1 });
      }
      return archive.getSnapshot();
    },

    async setPref(key, value) {
      const was = pref.getSnapshot();
      const asked = key === "space" ? value : was.space;
      const tidy = key === "tidy" ? value : was.tidy;
      const tr = key === "tr" ? value : was.tr;
      const space: ArchivePref["space"] = asked === "me" || asked === "city" ? asked : undefined;
      const next: ArchivePref = clean({
        space,
        tidy: typeof tidy === "boolean" ? tidy : undefined,
        tr: typeof tr === "string" && tr.length <= 35 ? tr : undefined,
      });
      pref.set(next);
      await Prefs.put(ctx.data, "pref", next);
    },

    async newChannel(title, set = false, owner = me(), credits) {
      const view = ctx.city.now();
      if (!owner || (owner !== view.me && owner !== view.did)) throw new Error(NO.mark);
      if ((set || owner === view.did) && !view.roles.includes("coordinator")) throw new Error(NO.set);
      const name = title.trim().slice(0, 80);
      if (name === "") throw new Error("Enter a name.");
      const key = `${owner === view.did ? "city-" : ""}${newKey(ctx.clock.now(), name)}`;
      await Channels.put(ctx.store, {
        key,
        to: to(),
        body: { ...credits, title: name, owner, about: "", ...(set ? { set: true } : { status: "open" as const }) },
      });
      await load();
      return idOf(`${me()}~${key}`);
    },

    async addItem(chanId, it, priv = false, sharer = null) {
      const c = chanOf(chanId);
      if (!canAdd(world, c, me())) throw new Error(NO.add);
      const now = ctx.clock.now();
      const event = c.kind === "event" ? c.ref : undefined;
      const common = {
        ...archiveCreditsOf(it),
        private: priv ? true : undefined,
        sharer: sharerOf(sharer),
        event,
        from: sourceRefs(it.from),
      };
      let key: string;
      let autoTranscribeTake = "";
      if (it.kind === "audio") {
        if (!fileOk(chanId)) throw new Error("Only images can be added here.");
        if (!it.bytes || it.bytes.byteLength === 0) throw new Error("Can’t read this file.");
        if (it.bytes.byteLength > MAX_FILE_BYTES) throw new Error("This file is over the 200 MB limit.");
        const audioMime = normalizeAudioMime(it.type, it.name);
        if (!audioMime) throw new Error("Audio file is invalid or exceeds the 200 MB limit.");
        const keptAudio = await files.keep(it.bytes, audioMime);
        const title = (it.title ?? "").trim().slice(0, 80) || (it.name ?? "").replace(/\.[^.]+$/, "").slice(0, 80) || "Recording";
        const durMs = it.dur !== undefined && Number.isFinite(it.dur) && it.dur > 0 ? Math.max(1000, Math.round(it.dur)) : 60_000;
        const takeKey = newKey(now, `${title}\u0000${keptAudio.cid}`);
        await Takes.put(ctx.store, {
          key: takeKey,
          to: to(),
          body: clean({
            event: event ?? "",
            title,
            start: now,
            end: now + durMs,
            mime: audioMime.slice(0, 60),
            parts: [
              {
                n: 0,
                file: keptAudio.cid,
                size: keptAudio.size,
                t0: 0,
                dur: durMs,
                mime: audioMime.slice(0, 60),
                lv: "5".repeat(Math.min(3600, Math.max(1, Math.round(durMs / 1000)))),
                blob: keptAudio.blob,
              },
            ],
          }),
        });
        autoTranscribeTake = `${me()}~${takeKey}`;
        key = `tape-${takeKey}`;
        await Materials.put(ctx.store, {
          key,
          to: to(),
          body: clean({ kind: "audio" as const, title, text: "", ...common }),
        });
      } else if (it.kind === "image" || it.kind === "video" || it.kind === "file") {
        if ((it.kind === "file" || it.kind === "video") && !fileOk(chanId)) throw new Error("Only images can be added here.");
        let bytes: Uint8Array | undefined;
        let type: string;
        let imgW: number | undefined;
        let imgH: number | undefined;
        if (it.kind === "image") {
          const rawImage = it.picture?.bytes ?? it.bytes;
          if (!rawImage || rawImage.byteLength === 0) throw new Error("Can’t read this file.");
          const extracted = extractCameraPhotoJpeg(rawImage);
          const rawKind = detectCameraContainer(rawImage);
          const rawMime = it.picture?.type ?? it.type;
          const isCameraContainer =
            rawKind === "cr3" ||
            rawKind === "cr2" ||
            rawKind === "crw" ||
            rawKind === "tiff-raw" ||
            rawKind === "heif" ||
            (rawKind === undefined &&
              isCameraPhotoFileLike({
                ...(rawMime !== undefined ? { type: rawMime } : {}),
                ...(it.name !== undefined ? { name: it.name } : {}),
              }));
          if (!extracted && isCameraContainer) throw new Error("Can’t read this file.");
          const probed = extracted ?? probeImageMeta(rawImage);
          bytes = extracted ? extracted.bytes : rawImage;
          type = extracted
            ? extracted.type
            : (it.picture?.type ?? probed?.type ?? (it.type?.startsWith("image/") ? it.type : "image/jpeg"));
          imgW = extracted ? extracted.w : (it.picture?.w ?? it.w ?? probed?.w);
          imgH = extracted ? extracted.h : (it.picture?.h ?? it.h ?? probed?.h);
        } else {
          bytes = it.bytes;
          type = it.kind === "video" ? normalizeVideoMime(it.type) : (it.type ?? "application/pdf");
        }
        if (!bytes || bytes.byteLength === 0) throw new Error("Can’t read this file.");
        if (bytes.byteLength > MAX_FILE_BYTES) throw new Error("This file is over the 200 MB limit.");
        if (!type) throw new Error("Only images, videos, PDF and PPTX are supported.");
        const kept = await files.keep(bytes, type);
        const cover = it.kind === "file" || it.kind === "video" ? await keepPicture(it.picture).catch(() => undefined) : undefined;
        const title =
          (it.title ?? "").trim().slice(0, 60) ||
          (it.name ?? "").replace(/\.[^.]+$/, "").slice(0, 60) ||
          (it.kind === "image" ? "图片" : it.kind === "video" ? "视频" : "文件");
        const dur = it.kind === "video" && it.dur !== undefined && Number.isFinite(it.dur) && it.dur > 0 ? Math.round(it.dur) : undefined;
        const w = it.kind === "image" ? imgW : it.kind === "video" ? (it.w ?? cover?.w) : undefined;
        const h = it.kind === "image" ? imgH : it.kind === "video" ? (it.h ?? cover?.h) : undefined;
        key = newKey(now, `${title}\u0000${kept.cid}`);
        await FileMaterials.put(ctx.store, {
          key,
          to: to(),
          body: clean({
            kind: it.kind,
            title,
            file: clean({
              cid: kept.cid,
              type: kept.type,
              size: kept.size,
              name: it.name?.slice(0, 120),
              blob: kept.blob,
            }),
            w,
            h,
            dur,
            pages: it.kind === "file" ? it.pages : undefined,
            cover,
            ...common,
          }),
        });
      } else if (it.kind === "link") {
        const url = (it.url ?? "").trim();
        if (!/^https?:\/\/\S+$/i.test(url)) throw new Error("Enter a valid link, like https://example.com.");
        const pic = await keepPicture(it.picture).catch(() => undefined);
        const title = (it.title ?? "").trim().slice(0, 120) || linkTitle(url);
        key = newKey(now, url);
        await Materials.put(ctx.store, {
          key,
          to: to(),
          body: clean({
            kind: "link" as const,
            title,
            url,
            desc: it.desc?.slice(0, 400) || undefined,
            site: it.site?.slice(0, 80) || undefined,
            pic,
            about: it.tr?.slice(0, 1000) || undefined,
            ...common,
          }),
        });
      } else {
        const text = String(it.body || it.title || "");
        if (!text.trim()) throw new Error(NO.empty);
        if (text.length > ARCHIVE_TEXT_LIMIT) throw new Error("This text is too long. Shorten it and try again.");
        const title = ((it.title ?? "").trim() || (text.trimStart().split("\n", 1)[0] ?? "")).slice(0, 60).trim() || text.slice(0, 60);
        key = newKey(now, text);
        await Materials.put(ctx.store, {
          key,
          to: to(),
          body: clean({
            kind: isArchiveText(it.kind) ? it.kind : "text",
            title,
            text,
            ...common,
          }),
        });
      }
      const ref = `${me()}~${key}`;
      if (!event) await place(c, ref);
      await load(false);
      if (!priv && autoTranscribeTake !== "" && services.transcribing())
        void transcribe(autoTranscribeTake, [], undefined, "upload").catch(() => undefined);
      else if (
        !priv &&
        event &&
        ((it.kind === "link" && presentationLink(it.url ?? "")) ||
          (it.kind === "file" && presentationFile(it) && presentationFile(it) !== "pdf"))
      )
        fillLinkedTake(event);
      const id = idOf(ref);
      if (!priv && it.kind === "file" && it.previewPages?.length && presentationFile(it) === "pptx") {
        const pics: NonNullable<Edit["pics"]>[number][] = [];
        for (const page of it.previewPages.slice(0, Math.min(PREVIEW_PAGES, Math.max(0, it.pages ?? 0)))) {
          if (!isSlidePreview(page)) break;
          const kept = await keepPicture(page).catch(() => undefined);
          if (!kept) break;
          pics.push(kept);
        }
        if (pics.length) {
          await writeEdit(ref, (was) => {
            const block = currentWorld().blocks.get(id);
            if (!block || block.by !== me() || block.private || block.state !== "open") return;
            return { ...was, pics };
          }).catch(() => undefined);
        }
      }
      if (
        it.tidy &&
        !priv &&
        (it.kind === "file" || it.kind === "link" || isArchiveText(it.kind) || (it.kind === "image" && it.tidy.photo)) &&
        services.policy(to()).on
      ) {
        await preferencesReady;
        const input = clean({
          lang: it.tidy.lang,
          text: it.kind === "file" ? it.tidy.text : undefined,
          keepTitle: it.tidy.keepTitle,
          photo: it.kind === "image" ? it.tidy.photo : undefined,
        });
        const job = { id, city: to(), by: me(), title: currentWorld().blocks.get(id)?.title ?? "", input };
        if (catalogTarget(job)) await catalogJobs.add(job);
      }
      return id;
    },

    async addDeck(chanId, deck, priv = false, sharer = null) {
      const c = chanOf(chanId);
      if (!canAdd(world, c, me())) throw new Error(NO.add);
      if (!fileOk(chanId)) throw new Error("Only images can be added here.");
      if (!deck.bytes || deck.bytes.byteLength === 0) throw new Error("Can’t read this file.");
      if (deck.bytes.byteLength > MAX_FILE_BYTES) throw new Error("This file is over the 200 MB limit.");
      const now = ctx.clock.now();
      const event = c.kind === "event" ? c.ref : undefined;
      const title = (deck.title || deck.name.replace(/\.[^.]+$/, "")).trim().slice(0, 120) || "Replay";
      const keptDoc = await files.keep(deck.bytes, deck.type);
      const cover = await keepPicture(deck.picture).catch(() => undefined);
      let takeRef = deck.take?.trim() ?? "";
      let audioTake = "";
      const rawAudioParts: readonly {
        readonly bytes: Uint8Array;
        readonly mime: string;
        readonly dur: number;
        readonly lv?: string;
      }[] = deck.audioParts && deck.audioParts.length > 0 ? deck.audioParts : deck.audio ? [deck.audio] : [];
      if (!takeRef && rawAudioParts.length > 0) {
        for (const p of rawAudioParts) {
          if (p.bytes.byteLength === 0 || p.bytes.byteLength > MAX_FILE_BYTES) {
            throw new Error("Audio file is invalid or exceeds the 200 MB limit.");
          }
        }
        const firstMime = ((rawAudioParts[0]?.mime ?? "audio/mpeg").split(";")[0] ?? "audio/mpeg").trim().toLowerCase() || "audio/mpeg";
        const parts: TakePart[] = [];
        let totalDurMs = 0;
        for (let n = 0; n < rawAudioParts.length; n++) {
          const p = rawAudioParts[n];
          if (!p) continue;
          const partMime = (p.mime.split(";")[0] ?? firstMime).trim().toLowerCase() || firstMime;
          const keptAudio = await files.keep(p.bytes, partMime);
          const durMs = Math.max(1000, Math.round(p.dur || 0));
          const lv =
            typeof p.lv === "string" && p.lv.length > 0
              ? p.lv.slice(0, 3600)
              : "5".repeat(Math.min(3600, Math.max(1, Math.round(durMs / 1000))));
          parts.push({
            n: parts.length,
            file: keptAudio.cid,
            size: keptAudio.size,
            t0: totalDurMs,
            dur: durMs,
            mime: partMime.slice(0, 60),
            lv,
            blob: keptAudio.blob,
          });
          totalDurMs += durMs;
        }
        const takeKey = newKey(now, title);
        await Takes.put(ctx.store, {
          key: takeKey,
          to: to(),
          body: clean({
            event: event ?? "",
            title: title.slice(0, 80),
            start: now,
            end: now + totalDurMs,
            mime: firstMime.slice(0, 60),
            parts,
          }),
        });
        takeRef = `${me()}~${takeKey}`;
        audioTake = takeRef;
      }
      const key = newKey(now, title);
      await Decks.put(ctx.store, {
        key,
        to: to(),
        body: clean({
          title,
          pages: Math.max(1, Math.min(Math.round(deck.pages || 1), 2000)),
          files: [
            clean({
              cid: keptDoc.cid,
              type: keptDoc.type,
              size: keptDoc.size,
              name: deck.name.slice(0, 120),
              blob: keptDoc.blob,
            }),
          ],
          take: takeRef || undefined,
          cover,
          event,
          private: priv ? true : undefined,
          sharer: sharerOf(sharer),
          ...archiveCreditsOf(deck),
          from: sourceRefs(deck.from),
        }),
      });
      const deckRef = `${me()}~${key}`;
      if (deck.flips && deck.flips.length > 0 && deck.end !== undefined) {
        const cleaned = cleanFlipSet(deck.flips, deck.pages, deck.end, "hand");
        if (cleaned) {
          await Flips.put(ctx.store, {
            key: deckRef,
            to: to(),
            body: {
              flips: [...cleaned.flips],
              end: cleaned.end,
              src: cleaned.src,
            },
          });
        }
      }
      if (!event) await place(c, deckRef);
      await load(false);
      if (!priv && audioTake !== "" && services.transcribing()) void transcribe(audioTake, [], undefined, "upload").catch(() => undefined);
      else if (!priv) fillLinkedTake(event, takeRef);
      return idOf(deckRef);
    },

    async saveFlips(blockId, flips, end) {
      const b = blockOf(blockId);
      if (!canFlip(world, b, me())) throw new Error(NO.mark);
      const cleaned = cleanFlipSet(flips, b.pages ?? 0, end, "hand");
      if (!cleaned) throw new Error("Invalid page turns.");
      await Flips.put(ctx.store, {
        key: b.ref,
        to: to(),
        body: { flips: [...cleaned.flips], end: cleaned.end, src: "hand" },
      });
      await load();
    },

    alignReplayFlips,

    async setCollectionCredits(id, credits) {
      const c = chanOf(id);
      if (!mayDropChan(world, c, me())) throw new Error(NO.edit);
      if (isCommunityCollection(c) || c.kind === "set") {
        await Edits.put(ctx.store, { key: collectionEditKey(c.ref, "credits"), to: to(), body: { collection: { credits } } });
      } else {
        const mine = (await Channels.list(ctx.store, { to: to(), by: me() })).find((x) => `${x.by}~${x.key}` === c.ref);
        if (!mine) throw new Error(NO.gone);
        const { creator, creditText, agent, contributor, ...channel } = mine.body;
        await Channels.put(ctx.store, { key: mine.key, to: to(), body: { ...channel, ...credits } });
      }
      await load();
    },
    async setCredits(id, credits, lang) {
      const w = currentWorld();
      const b = blockOf(id);
      if (!visible(w, b, me()) || b.kind === "post") throw new Error(NO.mark);
      const artHolder = (lang !== undefined ? pairedArticleBlockOf(w.blocks, b) : undefined) ?? b;
      const article = lang !== undefined ? artHolder.articleCredits?.get(lang) : undefined;
      if (lang !== undefined && !article) throw new Error(NO.gone);
      const allowed = article
        ? canCreditArticle(w, artHolder, me(), article.by)
        : canShare(w, b, me()) || (credits.creator?.length && canAddCreator(w, b, me()));
      if (!allowed) throw new Error(NO.mark);
      await ArchiveCredits.put(ctx.store, {
        key: article ? archiveCreatorKey(`${article.by}~${article.key}`, true) : archiveCreatorKey(b.ref),
        to: to(),
        body: { credits },
      });
      await load();
    },
    saveArticle,
    async translateTake(id, lang, stop, part, sourceLang) {
      const result = await editions.translate(id, lang, stop, part, sourceLang);
      const job = pausedEditions.getSnapshot().get(id);
      if (part !== "article" && result.done === result.total && job?.source && job.editions && id.startsWith(`${me()}~`)) {
        const remaining = job.editions.filter((row) => row.lang !== translationLang(lang));
        if (remaining.length !== job.editions.length)
          await keepJobs(id, remaining.length ? [{ ...job, editions: remaining }] : [], job.source);
      }
      return result;
    },

    async transcriptVersions(takeId) {
      const take = myTake(takeId);
      const previous = await previousText(await previousTake(take));
      const current = await previousText(take);
      if (!previous || !current) throw new Error(STT.unreadable);
      return { previous, current };
    },

    async transcribeTake(takeId, mode) {
      const take = myTake(takeId);
      if (!mode && take.body.text !== undefined) throw new Error(STT.had);
      if (mode !== "restore" && !services.transcribing()) throw new Error(STT.off);
      await transcribe(takeId, [], mode, "manual");
    },

    async importTranscript(takeId, captions) {
      const take = myTake(takeId);
      const read = readCaptions(captions);
      if (!read) throw new Error(STT.captions);
      if (sttRuns.has(takeId) || importing.has(takeId)) throw new Error(STT.busy);
      importing.add(takeId);
      try {
        await keepText(take, await previousText(take), { segs: read.segs }, read.speakers.length ? read.speakers : undefined);
        setStt(takeId, undefined);
        return read.segs.length;
      } finally {
        importing.delete(takeId);
      }
    },

    async connect(chanId, targetId, on) {
      const c = chanOf(chanId);
      const target = world.blocks.get(targetId) ?? world.chans.get(targetId);
      if (!target) throw new Error(NO.gone);
      if (on) {
        if (!canAdd(world, c, me())) throw new Error(NO.add);
        if (!world.blocks.has(targetId) && c.kind !== "set") throw new Error(NO.add);
        await place(c, target.ref);
      } else {
        const was = world.conns.get(`${chanId}|${targetId}`);
        if (!was) return;
        const mayTake = (!was.auto && was.by === me()) || (c.kind === "event" ? c.by === me() : mayAuto(world, c, me()));
        if (!mayTake) throw new Error(NO.mark);
        await place(c, target.ref, true);
      }
      await load();
    },

    async autoCollect(chanId, events, tags) {
      const c = chanOf(chanId);
      if (!mayAuto(world, c, me())) throw new Error(NO.mark);
      const refs = [...new Set(events.map((id) => world.chans.get(id)).flatMap((x) => (x?.kind === "event" ? [x.ref] : [])))].slice(
        0,
        AUTO_EVENTS,
      );
      const named = new Map<string, string>();
      for (const raw of tags) {
        const tag = raw.trim().replace(/^#+/, "").trim().slice(0, AUTO_TAG_LENGTH);
        if (tag !== "" && !named.has(tag.toLowerCase())) named.set(tag.toLowerCase(), tag);
      }
      await AutoCollects.put(ctx.store, {
        key: c.ref,
        to: to(),
        body: { events: refs, tags: [...named.values()].slice(0, AUTO_TAGS) },
      });
      await load();
    },

    async reorder(chanId, id, before) {
      const c = chanOf(chanId);
      if (!mayOrder(world, c, me())) throw new Error(NO.mark);
      const ids = c.list.flatMap((x) => {
        const y = x.block ?? x.sub;
        return y === undefined ? [] : [y];
      });
      if (!ids.includes(id)) throw new Error(NO.gone);
      if (id === before) return;
      const rest = ids.filter((x) => x !== id);
      const at = before === null ? -1 : rest.indexOf(before);
      if (before !== null && at < 0) throw new Error(NO.gone);
      rest.splice(at < 0 ? rest.length : at, 0, id);
      const refs = rest.flatMap((x) => {
        const ref = (world.blocks.get(x) ?? world.chans.get(x))?.ref;
        return ref === undefined ? [] : [ref];
      });
      await Orders.put(ctx.store, {
        key: c.ref,
        to: to(),
        body: { items: refs.slice(0, ORDER_MAX) },
      });
      await load();
    },

    async edit(kind, id, key, value) {
      if (kind === "c") {
        const c = chanOf(id);
        if (!mayDropChan(world, c, me())) throw new Error(NO.edit);
        let change: NonNullable<Edit["collection"]>;
        if (key === "title" && typeof value === "string" && value.trim() !== "") change = { title: value.trim().slice(0, 80) };
        else if (key === "about" && typeof value === "string") change = { about: value.slice(0, 400) };
        else if (key === "status" && (value === "open" || value === "closed") && c.kind !== "set") change = { status: value };
        else return;
        if (isCommunityCollection(c) || c.kind === "set") {
          await Edits.put(ctx.store, { key: collectionEditKey(c.ref, key), to: to(), body: { collection: change } });
        } else {
          const mine = (await Channels.list(ctx.store, { to: to(), by: me() })).find((x) => `${x.by}~${x.key}` === c.ref);
          if (!mine) throw new Error(NO.gone);
          await Channels.put(ctx.store, { key: mine.key, to: to(), body: clean({ ...mine.body, ...change }) });
        }
        await load();
        return;
      }
      const b = blockOf(id);
      if (key === "sharer") {
        if (!canShare(world, b, me())) throw new Error(NO.mark);
        const s = cleanSharer(value);
        await Sharers.put(ctx.store, {
          key: b.ref,
          to: to(),
          body: {
            sharer: s ? ("by" in s ? { by: s.by } : clean({ who: s.who, url: s.url })) : {},
          },
        });
        await load();
        return;
      }
      const ownsBlock = isBlockOwner(world, b, me());
      if (!ownsBlock && !((key === "title" || ((key === "cover" || key === "docRole") && !b.private)) && mayRename(world, b, me())))
        throw new Error(NO.edit);
      if (key === "docRole") {
        if (b.kind !== "file" || (value !== "slides" && value !== "file")) throw new Error(NO.edit);
        await writeEdit(b.ref, (was) => ({ ...was, docRole: value }));
        return;
      }
      if (key === "cover") {
        if (b.kind !== "video" && b.kind !== "file" && b.kind !== "deck" && b.kind !== "recap" && b.kind !== "article" && b.kind !== "link")
          throw new Error(NO.edit);
        if (value === null) {
          if (!ownsBlock) throw new Error(NO.edit);
          if (b.kind === "video" || b.kind === "file") {
            const [mine] = (await FileMaterials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
            if (mine) {
              const { cover: _cover, ...rest } = mine.body;
              await FileMaterials.put(ctx.store, { key: mine.key, to: to(), body: clean(rest) });
            }
          } else if (b.kind === "deck") {
            const [mine] = (await Decks.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
            if (mine) {
              const { cover: _cover, ...rest } = mine.body;
              await Decks.put(ctx.store, { key: mine.key, to: to(), body: clean(rest) });
            }
          } else if (b.kind === "recap" || b.kind === "article") {
            const here = slice.getSnapshot().v02.here;
            const mine = (await Articles.list(ctx.store, { to: to(), by: me() })).filter(
              (x) => matchesArticleTarget(x, b.ref, here) && x.body.cover !== undefined,
            );
            for (const art of mine) {
              const { cover: _cover, ...rest } = art.body;
              await Articles.put(ctx.store, { key: art.key, to: to(), body: clean(rest) });
            }
          }
          await writeEdit(b.ref, (was) => {
            if (b.kind !== "link" && b.kind !== "recap" && b.kind !== "article" && !was.pic) return undefined;
            const { pic: _pic, ...rest } = was;
            return clean({ ...rest, bare: true });
          });
          await load();
          return;
        }
        const raw = value as { bytes?: unknown; type?: unknown; w?: unknown; h?: unknown } | null | undefined;
        if (!raw || !(raw.bytes instanceof Uint8Array) || raw.bytes.byteLength === 0) throw new Error("Can’t read this file.");
        if (raw.bytes.byteLength > 2 * 1024 * 1024) throw new Error("This file is over the 200 MB limit.");
        const probed = probeImageMeta(raw.bytes);
        const rawType = typeof raw.type === "string" && raw.type.startsWith("image/") ? raw.type : undefined;
        const picType = probed?.type ?? rawType;
        const picW = typeof raw.w === "number" && raw.w > 0 ? Math.round(raw.w) : probed?.w;
        const picH = typeof raw.h === "number" && raw.h > 0 ? Math.round(raw.h) : probed?.h;
        if (!picType || !picW || !picH) throw new Error("Can’t read this file.");
        const keptCover = await keepPicture({ bytes: raw.bytes, type: picType, w: picW, h: picH });
        if (!keptCover) throw new Error("Can’t read this file.");
        if (b.by === me() && (b.kind === "video" || b.kind === "file")) {
          const [mine] = (await FileMaterials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
          if (mine) {
            await FileMaterials.put(ctx.store, {
              key: mine.key,
              to: to(),
              body: clean({
                ...mine.body,
                cover: keptCover,
                w: mine.body.w ?? (b.kind === "video" ? keptCover.w : undefined),
                h: mine.body.h ?? (b.kind === "video" ? keptCover.h : undefined),
              }),
            });
            await writeEdit(b.ref, (was) => {
              if (!was.pic && !was.bare) return undefined;
              const { pic: _pic, bare: _bare, ...rest } = was;
              return clean(rest);
            });
            await load(false);
            return;
          }
        } else if (b.by === me() && b.kind === "deck") {
          const [mine] = (await Decks.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
          if (mine) {
            await Decks.put(ctx.store, {
              key: mine.key,
              to: to(),
              body: clean({ ...mine.body, cover: keptCover }),
            });
            await writeEdit(b.ref, (was) => {
              if (!was.pic && !was.bare) return undefined;
              const { pic: _pic, bare: _bare, ...rest } = was;
              return clean(rest);
            });
            await load(false);
            return;
          }
        }
        await writeEdit(b.ref, (was) => {
          const { bare: _bare, ...rest } = was;
          return clean({ ...rest, pic: keptCover });
        });
        return;
      }
      if (key === "keywords") {
        if (
          !b.catalog ||
          b.private ||
          b.archived ||
          b.state !== "open" ||
          !Array.isArray(value) ||
          value.length > 8 ||
          value.some((v) => typeof v !== "string" || v.length > 60 || !v.trim())
        )
          throw new Error(NO.edit);
        const keywords = [...new Set(value.map((v) => String(v).trim()))];
        await writeEdit(b.ref, (was) => (was.catalog ? { ...was, catalog: { ...was.catalog, keywords } } : undefined));
        return;
      }
      if (typeof value !== "string" || (key !== "title" && key !== "body")) return;
      if (key === "body" && value.length > ARCHIVE_TEXT_LIMIT) throw new Error("This text is too long. Shorten it and try again.");
      let next = key === "title" ? value.trim().slice(0, 120) : value;
      if (key === "body" && b.publication) {
        const article = compileManuscript(value, { forPublication: true });
        const slides = new Set(b.publication.figures.map((f) => f.slide));
        if (
          !article ||
          article.title ||
          article.lead ||
          article.sections.some((s) => s.paragraphs.some((p) => p.kind === "figure" && !slides.has(p.slide ?? 0)))
        ) {
          throw new Error(composeInvalid);
        }
        next = publicationBody(article);
        if (next.length > ARCHIVE_TEXT_LIMIT) throw new Error("This text is too long. Shorten it and try again.");
      }
      await writeEdit(b.ref, (was) => ({
        ...was,
        [key]: next,
      }));
    },

    async dropChannel(id) {
      const c = chanOf(id);
      if (!mayDropChan(world, c, me())) throw new Error(NO.mark);
      if (isCommunityCollection(c)) {
        await Edits.put(ctx.store, { key: collectionEditKey(c.ref, "removed"), to: to(), body: { collection: { removed: true } } });
        await load();
        return;
      }
      const mine = (await Channels.list(ctx.store, { to: to(), by: me() })).find((x) => `${x.by}~${x.key}` === c.ref);
      if (!mine) throw new Error(NO.gone);
      await Channels.remove(ctx.store, { key: mine.key, to: to() });
      await load();
    },

    async comment(id, text) {
      const b = blockOf(id);
      const said = text.trim();
      if (said === "") throw new Error(NO.empty);
      if (!mayTalk(world, b, me())) throw new Error(NO.talk);
      await Comments.put(ctx.store, {
        key: newKey(ctx.clock.now(), said),
        to: to(),
        body: { item: b.ref, text: said.slice(0, 2000) },
      });
      await load();
    },

    async mark(id, what: ArcMarkTo) {
      const b = blockOf(id);
      if (!markable(world, b, me(), what)) throw new Error(NO.mark);
      if (what === "drop" && isBlockOwner(world, b, me())) {
        const [item] = (await Materials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
        if (item) await Materials.remove(ctx.store, { key: item.key, to: to() });
        else {
          const [file] = (await FileMaterials.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
          if (file) await FileMaterials.remove(ctx.store, { key: file.key, to: to() });
          else {
            const [deck] = (await Decks.list(ctx.store, { to: to(), by: me() })).filter((x) => `${x.by}~${x.key}` === b.ref);
            if (deck) await Decks.remove(ctx.store, { key: deck.key, to: to() });
            else if (b.kind === "recap" || b.kind === "article") {
              const here = slice.getSnapshot().v02.here;
              const arts = (await Articles.list(ctx.store, { to: to(), by: me() })).filter(
                (x) => articleWorkGroupKey(x, here) === b.ref || `${x.by}~${x.key}` === b.ref,
              );
              for (const art of arts) await Articles.remove(ctx.store, { key: art.key, to: to() });
            }
          }
        }
      }
      await Marks.put(ctx.store, { key: b.ref, to: to(), body: { to: what } });
      await load();
    },

    async fillCard(id) {
      await fillCard(id);
    },
    async card(url): Promise<ArcCard | null> {
      const got = await services.card(url).catch(() => null);
      if (!got) return null;
      return clean({ title: got.title, desc: got.desc, site: got.site, image: got.image });
    },
    readFile: (cid) => files.read(cid),
    loadTapes,
    loadSearchTranscripts,
    loadReports,
    design: (payload) => services.design(payload),
  });

  return {
    sources: { archive: archiveSource, pref, translateProgress: editions.progress },
    commands,
    loadTapes,
    loadEdition,
    loadArticles,
    loadReports,
    loadLinkCaches,
  };
}
