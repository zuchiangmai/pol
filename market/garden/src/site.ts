import {
  type ActionOutcome,
  calendarFromHeld,
  cell,
  cleanManuscript,
  createServiceClient,
  derive,
  extractTapeQuotes,
  type Item,
  notYet as kitNotYet,
  localReady,
  Names,
  probeImageMeta,
  readTranscript,
  recordSlug,
  refusal,
  resolveCityDid,
  SITE_NAME,
  SITE_THEME_PAGES,
  type Space,
  seatDid,
  seatKey,
  seatOffice,
  siteEntryPath,
  type TapeQuote,
  translationLang,
} from "@pol/app-kit";
import { type BlobRef, isValueMap, type ValueMap } from "@pol/zu";
import { applyPatches, enablePatches, type Patch, produceWithPatches } from "immer";
import { bytesToDataUrl, dataUrlBytes } from "./bytes.ts";
import { gardenCommands, MEDIA_CONFLICT, STUDIO_CONFLICT } from "./commands.ts";
import { gardenCredits } from "./credits.ts";
import {
  bare,
  blocksText,
  cleanCardLinks,
  draftFrom,
  isMedia,
  LIMIT,
  plain,
  prune,
  type Snapshot,
  snapshot,
  template,
  untouched,
  WORDS,
} from "./draft.ts";
import type { Files } from "./files.ts";
import { hasRetiredBlock, renderSampleHome } from "./live-template.ts";
import { htmlToManuscript, manuscriptToHtml, type ResolvedEditorImage } from "./manuscript-html.ts";
import type {
  Block,
  CardLink,
  Draft,
  Exhibit,
  FileRef,
  Garden,
  GardenModel,
  GardenView,
  GuideMode,
  HostedEventItem,
  HostedSite,
  LoadedArticleEditionDraft,
  Named,
  Opened,
  Page,
  Published,
  PublishResult,
  Shown,
  SiteFile,
  SiteStyle,
  SpaceInfo,
  StudioArticle,
  StudioArticlePublicationOutcome,
  StudioCuration,
  StudioDraft,
  StudioGenerateInput,
  TemplateWords,
  Tree,
  Unpublished,
  Version,
  Where,
} from "./model.ts";
import { type CardRecord, Cards, Curations, Featured, fileRef, Indexes, type IndexRecord, type PageRecord, Pages } from "./records.ts";
import { linkedFiles, previewDocument, publicStudioMedia, studioDependencies } from "./site-assets.ts";
import {
  ALPHA,
  bytesOf,
  type Ctx,
  DRAFT,
  eventDate,
  type FromRead,
  GUIDE_KEYS,
  keptAs,
  keptGarden,
  keptPeople,
  LOCAL,
  MB,
  NO_LINK_PICTURES,
  NO_NAME,
  NO_PLOTS,
  NO_PROOFS,
  plainValue,
  type Read,
  resolveFeaturedHandles,
  STUDIO,
  STUDIO_UNDO_MAX,
  said,
  same,
  TEXT_MAX,
  UNDO_MAX,
} from "./site-helpers.ts";
import {
  articleBaseSlug,
  bakeStaticSite,
  buildStudioAiMessages,
  defaultStudioDraft,
  type FOUNDATION_STYLES,
  isLegacyBakedStudioArticle,
  parseStudioAiResponse,
  resolveStudioArticleSlugs,
  studioFrom,
  styleById,
  transformStaticPageHtml,
  validateStaticHtml,
} from "./static-baker.ts";
import { type GardenSlice, gardenEventsUnit, gardenMaterialsUnit, gardenSlice, gardenUnit, type Person } from "./units.ts";

enablePatches();

export { type Ctx, NO_NAME };

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  json: "application/json",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  ico: "image/x-icon",
  woff2: "font/woff2",
  woff: "font/woff",
  ttf: "font/ttf",
  otf: "font/otf",
  mp4: "video/mp4",
  webm: "video/webm",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  wav: "audio/wav",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  xml: "application/xml",
  pdf: "application/pdf",
  wasm: "application/wasm",
};

const VALID_MIME = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}(\s*;.*)?$/i;
const STUDIO_ASSET_EXT = /\.(?:avif|gif|ico|jpe?g|png|svg|webp|woff2?|ttf|otf|css|m?js|mp4|webm|mp3|ogg|wav)$/i;
const STUDIO_DRAFT_MAX_FILES = 19;

function mimeForFile(path: string, given: string): string {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  if (ext && Object.hasOwn(MIME_BY_EXT, ext)) return MIME_BY_EXT[ext] as string;
  const clean = given.trim();
  if (clean && clean !== "application/octet-stream" && clean.length <= 100 && VALID_MIME.test(clean)) return clean;
  return "application/octet-stream";
}

function normalizeSitePath(raw: string): string | null {
  const cleaned = raw.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!cleaned) return null;
  const parts = cleaned.split("/");
  if (parts.some((p) => p === "" || p === "." || p === "..")) return null;
  return `/${parts.join("/")}`;
}

function studioSource(list: readonly SiteFile[]) {
  const files = new Map<string, SiteFile>();
  for (const file of list) {
    const path = normalizeSitePath(file.path);
    if (path && !files.has(path)) files.set(path, { path, bytes: file.bytes, type: mimeForFile(path, file.type) });
  }
  const entry = siteEntryPath(files.keys());
  const page = entry && files.get(entry);
  const home = page && validateStaticHtml(new TextDecoder().decode(page.bytes)).cleanHtml;
  if (!home?.trim()) throw refusal("The top folder needs an index.html file.");
  return { home, live: entry === "/home.html", assets: [...files.values()].filter(({ path }) => path !== entry && path !== "/index.html") };
}

function refuseRetiredBlock(html: string): void {
  if (hasRetiredBlock(html)) throw refusal("This page’s event and article lists no longer update. Update the lists, then publish.");
}

function eventChoices(overrides: StudioDraft["eventOverrides"]): IndexRecord["events"] {
  const chosen = Object.entries(overrides).flatMap(([ref, { enabled, title, place, date, note }]) => {
    const choice = {
      ...(enabled ? {} : { hidden: true }),
      ...(title?.trim() ? { title: title.trim().slice(0, 200) } : {}),
      ...(place?.trim() ? { place: place.trim().slice(0, 200) } : {}),
      ...(date?.trim() ? { date: date.trim().slice(0, 80) } : {}),
      ...(note?.trim() ? { note: note.trim().slice(0, 200) } : {}),
    };
    return Object.keys(choice).length > 0 ? [[ref, choice] as const] : [];
  });
  return chosen.length > 0 ? Object.fromEntries(chosen) : undefined;
}

function checkedLinks(links: readonly CardLink[]): CardLink[] {
  const clean = cleanCardLinks(links);
  if (clean.length !== links.length) throw refusal("Enter a label and a valid email address or website.");
  return clean;
}

function stripTagsToPlain(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const DEFAULT_TAGLINES = new Set([
  "",
  "在这里记录真实思考、文章、策展与主持的活动。",
  "在这里记录我的近况、随笔、策展与在城邦主持的活动。",
]);

function mediaExtForMime(mime: string): string {
  const clean = mime.toLowerCase();
  if (clean.includes("webp")) return "webp";
  if (clean.includes("jpeg") || clean.includes("jpg")) return "jpg";
  if (clean.includes("gif")) return "gif";
  if (clean.includes("svg")) return "svg";
  if (clean.includes("avif")) return "avif";
  return "png";
}

function extractIntroFallback(cur: StudioDraft, prompt: string): Partial<StudioDraft["profile"]> {
  const text = prompt.trim();
  if (!text) return {};
  const patch: { name?: string; tagline?: string } = {};
  const m = /^(?:我叫|名字是|My name is|我是(?!一[位个名]|做|在|研究|负责))\s*([^\s，,。！!；;\n]{1,24})/i.exec(text);
  if (m?.[1]) patch.name = m[1].trim();
  if (DEFAULT_TAGLINES.has(cur.profile.tagline.trim()) && text.length >= 12 && !/^(?:换成|改成|切换|变成|想要)/.test(text)) {
    const firstSentence = text.split(/\n+/)[0]?.trim().slice(0, 240);
    if (firstSentence) patch.tagline = firstSentence;
  }
  return patch;
}

function pickLocalFallbackStyle(prompt: string, inspireDna?: string): (typeof FOUNDATION_STYLES)[number] {
  const combined = `${prompt} ${inspireDna ?? ""}`;
  if (/海|太阳|日照|昼夜|夜|深色|dark|sea|horizon|ray/i.test(combined)) return styleById("horizon");
  if (/倒计时|细胞|几何|刻度|网格|mono|chrono|ivan/i.test(combined)) return styleById("chrono");
  if (/留白|极简|白|建筑|void|minimal|tank/i.test(combined)) return styleById("void");
  if (/宣纸|水墨|河|古籍|手卷|书脊|茶|东方|folio|andy/i.test(combined)) return styleById("folio");
  return styleById("letter");
}

export function gardenOf(ctx: Ctx, files: Files): GardenModel {
  const newId = (n = 8): string => [...ctx.random.bytes(n)].map((b) => ALPHA[b % 36]).join("");
  const me = (): string => ctx.city.now().me ?? "";

  let read: Read | undefined;
  let fresh = true;
  const known = new Map<string, FileRef>();
  const blobs = new Map<string, BlobRef>();
  let types: ReadonlyMap<string, string> = new Map();
  const typed = (cid: string, type: string): void => {
    if (types.get(cid) !== type) types = new Map(types).set(cid, type);
  };

  const personOf = (did: string): Person =>
    read?.people.get(did) ?? { card: undefined, indexes: [], pages: new Map(), curations: new Map() };
  const headOf = (p: Person): Item<IndexRecord> | undefined => p.indexes.at(-1);
  const cardName = (p: Person): string => p.card?.body.name ?? "";

  const pagesOf = (p: Person, index: Item<IndexRecord>): Record<string, Page> => {
    const out: Record<string, Page> = {};
    const ids = index.body.pages ?? [];
    ids.forEach((id, i) => {
      const versions = p.pages.get(id) ?? [];
      const cid = index.body.cids?.[i];
      const found = versions.find((v) => v.cid === cid) ?? versions.filter((v) => v.at <= index.at).at(-1);
      if (!found) return;
      const body = found.body;
      out[id] = {
        title: body.pageTitle ?? (body.home ? "" : body.title),
        blocks:
          body.blocks ?? body.text.split(/\n{2,}/).map((text) => ({ id: newId(6), type: "paragraph", content: text ? [{ text }] : [] })),
      };
    });
    return out;
  };

  const listedOf = (index: Item<IndexRecord>): Record<string, FileRef> => {
    const out: Record<string, FileRef> = {};
    for (const [path, ref] of Object.entries(index.body.files ?? {})) {
      const f = fileRef(ref);
      if (f) out[path] = f;
    }
    return out;
  };

  const proofsOf = (owner: string): Garden["proofs"] => {
    const city = read?.city;
    const cities = city?.residents.includes(owner) ? [{ id: city.did, name: city.label }] : [];
    return { stamps: [], cities, channels: [], programs: [] };
  };

  const versionOf = (p: Person, owner: string, index: Item<IndexRecord>): Published | Unpublished | null => {
    if (index.body.off) return { id: index.cid, at: index.at, by: owner, off: true, pending: index.pending };
    if (index.body.kind === "static" || index.body.root === undefined) return null;
    const pages = pagesOf(p, index);
    if (!Object.hasOwn(pages, index.body.root)) return null;
    const filesListed = listedOf(index);
    const unsent = index.pending || (owner === me() && Object.values(filesListed).some((f) => read?.waiting.has(f.hash)));
    return {
      id: index.cid,
      at: index.at,
      by: owner,
      plot: "",
      prev: "",
      root: index.body.root,
      pages,
      style: (index.body.style ?? {}) as SiteStyle,
      cites: [],
      files: filesListed,
      name: cardName(p),
      proofs: proofsOf(owner),
      versions: p.indexes.length,
      forks: 1,
      pending: unsent,
    };
  };

  const treeOf = (index: Item<IndexRecord>): Tree => ({
    id: index.cid,
    at: index.at,
    body: { kind: index.body.kind ?? "garden", ...(index.body.off ? { off: true } : {}), files: listedOf(index) },
  });
  const lastOf = (p: Person, kind = ""): Item<IndexRecord> | undefined =>
    p.indexes.filter((i) => !i.body.off && (kind === "" || (i.body.kind ?? "garden") === kind)).at(-1);

  interface SpaceWord {
    readonly space: Space | undefined;
    readonly named: string;
  }
  const spaceCell = cell<SpaceWord>({ space: undefined, named: "" });
  const waitingCell = cell<ReadonlySet<string>>(new Set());
  let askedSpace = false;
  let generation = 0;

  const askSpace = (force = false): void => {
    void ready()
      .then(async (data) => {
        const view = ctx.city.source.getSnapshot();
        const named = view.me === undefined ? "" : (data.names.get(view.me) ?? "");
        const prev = spaceCell.getSnapshot();
        if (!force && !fresh && askedSpace && named === prev.named) return;
        fresh = false;
        askedSpace = true;
        const got = await ctx.garden.mine().catch(() => undefined);
        const now = spaceCell.getSnapshot();
        if (Object.is(got, now.space) && named === now.named) return;
        spaceCell.set({ space: got, named });
        follow(reads.getSnapshot());
      })
      .catch(() => undefined);
  };

  const syncWaiting = async (): Promise<void> => {
    const run = ++generation;
    const data = await ready();
    const view = ctx.city.source.getSnapshot();
    const mine = view.me === undefined ? [] : [...(data.filesOf.get(view.me) ?? [])];
    const states = await Promise.all(mine.map(async (cid) => [cid, await files.state(cid).catch(() => "absent")] as const));
    if (run !== generation) return;
    const nextWaiting = new Set(states.filter(([, state]) => state === "pending").map(([cid]) => cid));
    if (!same(nextWaiting, waitingCell.getSnapshot())) {
      waitingCell.set(nextWaiting);
    }
    follow(reads.getSnapshot());
  };

  const recheck = (): void => {
    void syncWaiting().catch(() => undefined);
    askSpace();
  };

  const load = async (): Promise<void> => {
    await syncWaiting();
    if (fresh) askSpace(true);
    say();
  };

  let words: TemplateWords = WORDS;
  let draft: Draft = template({ name: "", bio: "" }, newId, null, words);
  let kept = false;
  let opened = false;
  let publishing = false;
  let aiBusy = false;
  let past: { d: Draft; where: Where }[] = [];
  let future: { d: Draft; where: Where }[] = [];
  let lastKey = "";
  let lastAt = 0;
  let here: () => Where = () => null;

  let studio: StudioDraft = defaultStudioDraft({ now: ctx.clock.now() });
  let studioKept = false;
  let publishedHome: string | undefined;
  let studioMediaUrls: Readonly<Record<string, string>> = {};
  let uploadedStaticSnapshot: { readonly rev: number; readonly listed: Readonly<Record<string, FileRef>> } | undefined;
  const studioPast: { readonly patches: Patch[]; readonly inversePatches: Patch[] }[] = [];
  let studioFuture: { readonly patches: Patch[]; readonly inversePatches: Patch[] }[] = [];
  let lastStudioKey = "";
  let lastStudioAt = 0;

  let writing: Promise<void> = Promise.resolve();
  const persist = (): Promise<void> => {
    const value = plainValue(draft);
    if (!isValueMap(value)) return writing;
    writing = writing.then(() => ctx.data.write(DRAFT, "draft", value)).catch(() => undefined);
    return writing;
  };

  let studioWriting: Promise<void> = Promise.resolve();
  const persistStudio = (): Promise<void> => {
    const value = plainValue(studio);
    if (!isValueMap(value)) return studioWriting;
    studioWriting = studioWriting.then(() => ctx.data.write(STUDIO, "studio", value)).catch(() => undefined);
    return studioWriting;
  };

  const publishedDraft = (pub: Published, owner: Person): Draft => ({
    v: 2,
    root: pub.root,
    pages: plainValue(pub.pages),
    style: plainValue(pub.style),
    rev: draft.rev + 1,
    pubRev: draft.rev + 1,
    based: pub.id,
    profile: { name: owner.card?.body.name ?? "", bio: owner.card?.body.bio ?? "" },
    card: {
      ...(owner.card?.body.avatar ? { avatar: owner.card.body.avatar } : {}),
      ...(owner.card?.body.links?.length ? { links: owner.card.body.links } : {}),
    },
    meta: { base: { tree: pub.id, ...(owner.card ? { card: owner.card.cid } : {}) } },
  });

  const hydrateStudioFromRecords = (owner: Person): void => {
    if (studioKept) return;
    const card = owner.card?.body;
    const head = headOf(owner);
    const activeStatic = head && !head.body.off && head.body.kind === "static" ? head : undefined;
    const activeFiles = activeStatic ? listedOf(activeStatic) : {};
    const name = card?.name?.trim() || handle() || studio.profile.name;
    const bio = card?.bio?.trim() || studio.profile.tagline;
    const cardAvatar = card?.avatar && "file" in card.avatar ? card.avatar.file : undefined;
    const matchedAvatarPath = cardAvatar
      ? Object.entries(activeFiles).find(([p, ref]) => !/\.html?$/i.test(p) && ref.hash === cardAvatar.hash)?.[0]
      : undefined;
    const avatarPath =
      matchedAvatarPath ??
      (cardAvatar
        ? `/media/avatar-${cardAvatar.hash.replace(/[^A-Za-z0-9_-]/g, "").slice(-16)}.${mediaExtForMime(cardAvatar.mime)}`
        : undefined);
    const storedArticles: StudioArticle[] = [];
    if (activeStatic) {
      const bySlug = new Map<string, { readonly order: number; readonly at: number; readonly article: StudioArticle }>();
      for (const [pageKey, versions] of owner.pages) {
        const latestPage = versions.filter((v) => v.at <= activeStatic.at).at(-1);
        if (!latestPage) continue;
        const body = latestPage.body;
        if (body.home || body.blocks !== undefined || typeof body.html !== "string") continue;
        const slug = articleBaseSlug({ id: pageKey, slug: body.slug ?? "", title: body.pageTitle ?? body.title });
        if (!Object.hasOwn(activeFiles, `/${slug}/index.html`)) continue;
        const prev = bySlug.get(slug);
        if (prev && prev.at > latestPage.at) continue;
        bySlug.set(slug, {
          order: typeof body.order === "number" ? body.order : Number.MAX_SAFE_INTEGER,
          at: latestPage.at,
          article: {
            id: pageKey,
            slug,
            date: body.date ?? new Date(latestPage.at).toISOString().slice(0, 10),
            title: body.pageTitle || body.title || "未命名文章",
            summary: body.summary ?? body.text.slice(0, 140),
            html: body.html,
            enabled: true,
            ...(body.pinned === true ? { pinned: true } : {}),
          },
        });
      }
      storedArticles.push(
        ...[...bySlug.values()].sort((a, b) => a.order - b.order || a.article.id.localeCompare(b.article.id)).map((entry) => entry.article),
      );
    }
    const storedCurations: StudioCuration[] = [...owner.curations.entries()].map(([cidKey, item]) => ({
      id: cidKey,
      title: item.body.title,
      note: item.body.note,
      enabled: item.body.enabled,
      ...(item.body.pinned === true ? { pinned: true } : {}),
      ...(item.body.channelRef ? { channelRef: item.body.channelRef } : {}),
      items: item.body.items,
    }));
    const nextMediaFiles: Record<string, FileRef> = {};
    for (const [path, ref] of Object.entries(activeFiles)) {
      if (/\.html?$/i.test(path) && (publishedHome === undefined || path === "/home.html" || path === "/index.html")) continue;
      nextMediaFiles[path] = ref;
    }
    if (cardAvatar && avatarPath && !nextMediaFiles[avatarPath]) {
      nextMediaFiles[avatarPath] = { hash: cardAvatar.hash, mime: cardAvatar.mime, size: cardAvatar.size };
    }
    const nextProfile = {
      ...studio.profile,
      name,
      tagline: bio,
      ...(avatarPath ? { avatarPath } : {}),
      ...(cardAvatar ? { avatarCid: cardAvatar.hash, avatarMime: cardAvatar.mime, avatarSize: cardAvatar.size } : {}),
    };
    if (
      !same(nextProfile, studio.profile) ||
      !same(nextMediaFiles, studio.mediaFiles) ||
      !same(storedArticles, studio.articles) ||
      !same(storedCurations, studio.curations)
    ) {
      studio = {
        ...studio,
        profile: nextProfile,
        mediaFiles: nextMediaFiles,
        articles: storedArticles,
        curations: storedCurations,
      };
    }
  };

  const openPublishedSite = async (): Promise<void> => {
    await waitForLocalRead();
    if (studioKept) return;
    const head = headOf(personOf(me()));
    if (!head || head.body.off || head.body.kind !== "static") return;
    const listed = listedOf(head);
    const entry = siteEntryPath(Object.keys(listed));
    const hash = entry && listed[entry]?.hash;
    if (!hash || head.cid === publishedHome) return;
    const bytes = (await files.read(hash)) ?? (await files.read(hash));
    if (studioKept) return;
    if (!bytes) throw new Error("Can’t read this file.");
    publishedHome = head.cid;
    studio = {
      ...studio,
      styleId: "imported",
      styleLabel: "自定义上传网页",
      externalHtml: validateStaticHtml(new TextDecoder().decode(bytes)).cleanHtml,
      externalLive: entry === "/home.html",
    };
    uploadedStaticSnapshot = { rev: studio.rev, listed };
    hydrateStudioFromRecords(personOf(me()));
    say();
  };

  const settleDraft = (): void => {
    if (!opened || publishing) return;
    const mine = personOf(me());
    hydrateStudioFromRecords(mine);
    if (studioSlicesOpened) void openPublishedSite().catch(() => undefined);
    const pub = gardenPub();
    if (!kept && pub) {
      draft = publishedDraft(pub, mine);
      kept = true;
      return;
    }
    if (!kept && untouched(draft)) {
      const profile = { name: mine.card?.body.name ?? "", bio: mine.card?.body.bio ?? "" };
      const card = {
        ...(mine.card?.body.avatar ? { avatar: mine.card.body.avatar } : {}),
        ...(mine.card?.body.links?.length ? { links: mine.card.body.links } : {}),
      };
      if (profile.name !== draft.profile.name || profile.bio !== draft.profile.bio || !same(card, draft.card)) {
        const next = template(profile, newId, null, words);
        draft = { ...next, card };
      }
      return;
    }
    if (pub && draft.rev === (draft.pubRev ?? 0) && (pub.id !== draft.based || (mine.card?.cid ?? undefined) !== draft.meta.base.card)) {
      past = [];
      future = [];
      draft = publishedDraft(pub, mine);
      void persist();
    }
  };

  const change = (fn: (d: Draft) => Draft, key = ""): void => {
    const next = fn(draft);
    if (next === draft) return;
    const now = ctx.clock.now();
    if (!key || key !== lastKey || now - lastAt > 1000) keep(past);
    lastKey = key;
    lastAt = now;
    future = [];
    draft = prune({ ...next, rev: draft.rev + 1 });
    kept = true;
    void persist();
    say();
  };
  const keep = (list: { d: Draft; where: Where }[]): void => {
    list.push({ d: draft, where: here() });
    if (list.length > UNDO_MAX) list.shift();
  };
  const restore = (from: typeof past, to: typeof past, onWhere?: (where: Where) => void): boolean => {
    const was = from.pop();
    if (!was) return false;
    keep(to);
    draft = { ...was.d, rev: draft.rev + 1, pubRev: draft.pubRev, based: draft.based };
    lastKey = "";
    onWhere?.(was.where);
    void persist();
    say();
    return true;
  };
  const swapIn = (next: Draft): void => {
    keep(past);
    future = [];
    lastKey = "";
    draft = prune({ ...next, rev: draft.rev + 1, pubRev: draft.pubRev, based: draft.based });
    kept = true;
    void persist();
    say();
  };

  const applyStudioUpdate = (fn: (cur: StudioDraft) => StudioDraft, key = ""): void => {
    const [produced, patches, inversePatches] = produceWithPatches(studio, (draftState) => {
      const updated = fn(draftState as StudioDraft);
      if (updated !== (draftState as StudioDraft)) {
        if (updated.externalHtml === undefined) delete draftState.externalHtml;
        Object.assign(draftState, { ...updated, rev: studio.rev + 1 });
      }
    });
    if (patches.length === 0) return;
    const now = ctx.clock.now();
    const mergeWithLast = key !== "" && key === lastStudioKey && now - lastStudioAt <= 1000 && studioPast.length > 0;
    if (mergeWithLast) {
      const prev = studioPast[studioPast.length - 1];
      if (prev) {
        studioPast[studioPast.length - 1] = {
          patches: [...prev.patches, ...patches],
          inversePatches: [...inversePatches, ...prev.inversePatches],
        };
      }
    } else {
      studioPast.push({ patches, inversePatches });
      if (studioPast.length > STUDIO_UNDO_MAX) studioPast.shift();
    }
    lastStudioKey = key;
    lastStudioAt = now;
    studioFuture = [];
    studio = produced;
    studioKept = true;
    void persistStudio();
    say();
  };

  const restoreStudio = async (patches: Patch[]): Promise<boolean> => {
    const before = studio;
    studio = { ...applyPatches(studio, patches), rev: studio.rev + 1 };
    lastStudioKey = "";
    if (before.mediaFiles !== studio.mediaFiles) {
      studioMediaUrls = {};
      await hydrateStudioMediaUrls();
    }
    void persistStudio();
    say();
    return true;
  };

  const studioUndo = async (): Promise<boolean> => {
    const step = studioPast.pop();
    if (!step) return false;
    studioFuture.push(step);
    return restoreStudio(step.inversePatches);
  };

  const studioRedo = async (): Promise<boolean> => {
    const step = studioFuture.pop();
    if (!step) return false;
    studioPast.push(step);
    return restoreStudio(step.patches);
  };

  let pref: Readonly<Record<string, unknown>> = { open: {} };
  const unguided = new Set<GuideMode>(["editor", "upload"]);
  const guide = cell("editor upload");
  const guided = (): void => guide.set((["editor", "upload"] as const).filter((mode) => unguided.has(mode)).join(" "));

  let looking: ReadonlySet<string> = new Set();
  let derived: FromRead | undefined;

  function gardenPub(): Published | null {
    const p = personOf(me());
    const last = lastOf(p, "garden");
    const site = last ? versionOf(p, me(), last) : null;
    return site && !site.off ? site : null;
  }
  const mySite = (version = ""): Published | Unpublished | null => {
    const p = personOf(me());
    const index = version ? p.indexes.find((i) => i.cid === version) : headOf(p);
    return index ? versionOf(p, me(), index) : null;
  };
  const shownNow = (): Shown => {
    const p = personOf(me());
    const head = headOf(p);
    if (!head) return { kind: "", off: false, hidden: null };
    if (head.body.off) {
      const last = lastOf(p);
      return { kind: "", off: true, hidden: last ? treeOf(last) : null };
    }
    return { kind: head.body.kind ?? "garden", off: false, hidden: null };
  };
  const hostedOf = (index: Item<IndexRecord>): HostedSite => {
    const listed = Object.entries(listedOf(index));
    const pages = index.body.kind === "static" ? listed.filter(([path]) => /\.html?$/.test(path)).length : (index.body.pages?.length ?? 0);
    return { at: index.at, pages, files: listed.length, bytes: listed.reduce((n, [, f]) => n + f.size, 0) };
  };
  const viewOf = (owner: string, shown: Shown): GardenView => {
    const p = personOf(owner);
    const head = headOf(p);
    const card = p.card ? { id: p.card.cid, body: p.card.body } : null;
    const profile = p.card ? { name: p.card.body.name, bio: p.card.body.bio } : {};
    const plots = new Map<string, "garden" | "static">(head && !head.body.off ? [["", head.body.kind ?? "garden"]] : []);
    const status = read === undefined ? "loading" : "ok";
    const on = head && !head.body.off ? head : undefined;
    const hosted = on ? hostedOf(on) : undefined;
    const more = hosted ? { hosted } : {};
    if (owner === me()) {
      const hidden = shown.hidden;
      const site = hidden?.body.kind === "garden" ? mySite(hidden.id) : mySite();
      return { status, owner, site, card, profile, plots, hidden, ...more };
    }
    return { status, owner, site: head ? versionOf(p, owner, head) : null, card, profile, plots, ...more };
  };
  const versionsNow = (): Version[] =>
    personOf(me())
      .indexes.map((index): Version => {
        const kind: "garden" | "static" = index.body.kind === "static" ? "static" : "garden";
        if (kind === "static") {
          const count = Object.keys(index.body.files ?? {}).length;
          return {
            id: index.cid,
            at: index.at,
            kind: "static",
            off: index.body.off === true,
            title: index.body.off ? "" : `HTML 网页${count > 0 ? ` (${count})` : ""}`,
          };
        }
        const site = versionOf(personOf(me()), me(), index);
        const home = site && !site.off ? site.pages[site.root] : undefined;
        const heading = home?.blocks.find((b) => b.type === "heading");
        const title = site && !site.off ? home?.title || plain(heading?.content) || site.name || "花园" : "";
        return { id: index.cid, at: index.at, kind: "garden", off: index.body.off === true, title };
      })
      .reverse()
      .sort((a, b) => b.at - a.at);

  const handleOfOwner = (owner: string): string => {
    if (owner === me() && handle() !== "") return handle();
    return read?.names.get(owner) ?? "";
  };

  const hostedEventsNow = (): HostedEventItem[] => {
    const myDid = me();
    const cityDid = ctx.city.now().did;
    if (!read || !myDid) return [];
    const out: HostedEventItem[] = [];
    for (const h of read.happenings) {
      if (h.body.cancelled) continue;
      const isMine =
        (h.hosts ?? (h.host === cityDid ? [] : [h.host])).includes(myDid) || h.body.agenda?.some(({ by }) => by === myDid) === true;
      if (!isMine) continue;
      const ov = studio.eventOverrides[h.ref];
      const enabled = ov ? ov.enabled : true;
      out.push({
        id: h.ref,
        title: ov?.title?.trim() || h.body.title,
        date: ov?.date?.trim() || eventDate(h.body.start, h.body.tz),
        startMs: h.body.start,
        place: ov?.place?.trim() || h.body.place.trim(),
        note: ov?.note ?? "",
        enabled,
      });
    }
    return out.sort((a, b) => b.startMs - a.startMs);
  };

  const exhibitsNow = (featuredHandles: readonly string[]): Exhibit[] => {
    if (!read) return [];
    const featRank = new Map<string, number>();
    for (const [idx, h] of featuredHandles.entries()) {
      featRank.set(h.toLowerCase(), idx);
    }
    const out: Exhibit[] = [];
    for (const [owner, p] of read.people) {
      const head = headOf(p);
      if (!head || head.body.off) continue;
      const authorHandle = handleOfOwner(owner);
      if (!authorHandle) continue;
      const lower = authorHandle.toLowerCase();
      const featured = featRank.has(lower);
      const kind: "garden" | "static" = head.body.kind === "static" ? "static" : "garden";
      const resident = read.city.residents.includes(owner);
      const name = p.card?.body.name || authorHandle;
      const bio = p.card?.body.bio || "";
      const avatar = p.card?.body.avatar;
      const coverFocal = head.body.coverFocal;
      const coverSnap = head.body.coverSnap;
      const styleDna = head.body.styleDna;
      if (kind === "static") {
        const staticPaths = Object.keys(head.body.files ?? {}).map((k) => (k.startsWith("/") ? k : `/${k}`));
        out.push({
          owner,
          handle: authorHandle,
          name,
          bio,
          ...(avatar ? { avatar } : {}),
          kind: "static",
          at: head.at,
          site: null,
          uploadSrc: `/.well-known/pol-garden/site/${encodeURIComponent(authorHandle)}/`,
          resident,
          ...(featured ? { featured: true } : {}),
          ...(coverFocal ? { coverFocal } : {}),
          ...(coverSnap ? { coverSnap } : {}),
          ...(styleDna ? { styleDna } : {}),
          ...(staticPaths.length > 0 ? { staticPaths } : {}),
        });
        continue;
      }
      const site = versionOf(p, owner, head);
      if (!site || site.off) continue;
      out.push({
        owner,
        handle: authorHandle,
        name,
        bio,
        ...(avatar ? { avatar } : {}),
        kind: "garden",
        at: head.at,
        site,
        resident,
        ...(featured ? { featured: true } : {}),
        ...(coverFocal ? { coverFocal } : {}),
        ...(coverSnap ? { coverSnap } : {}),
        ...(styleDna ? { styleDna } : {}),
      });
    }
    return out.sort((a, b) => {
      const ra = featRank.get(a.handle.toLowerCase());
      const rb = featRank.get(b.handle.toLowerCase());
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return b.at - a.at || a.handle.localeCompare(b.handle);
    });
  };

  let lastStudioForRead: StudioDraft | undefined;
  const fromRead = (): FromRead => {
    if (derived && derived.read === read && lastStudioForRead === studio) return derived;
    lastStudioForRead = studio;
    const shown = shownNow();
    const owners = new Set([me(), ...(read?.people.keys() ?? [])]);
    const p = personOf(me());
    const last = lastOf(p, "static");
    const featuredHandles = read ? resolveFeaturedHandles(read.featuredRecords, read.city) : [];
    const was = derived;
    derived = {
      read,
      shown: keptAs(was?.shown, shown),
      pub: keptAs(was?.pub, gardenPub()),
      mine: keptAs(was?.mine, mySite()),
      versions: keptAs(was?.versions, versionsNow()),
      uploads: keptAs(
        was?.uploads,
        p.indexes
          .filter((i) => i.body.kind === "static" && !i.body.off)
          .map(treeOf)
          .reverse(),
      ),
      lastUpload: keptAs(was?.lastUpload, last ? treeOf(last) : null),
      sent: keptAs(was?.sent, new Set(p.indexes.map((i) => i.cid))),
      proofs: keptAs(was?.proofs, read ? proofsOf(me()) : NO_PROOFS),
      people: keptPeople(was?.people, new Map([...owners].filter((did) => did !== "").map((did) => [did, viewOf(did, shown)]))),
      featuredHandles: keptAs(was?.featuredHandles, featuredHandles),
      hostedEvents: keptAs(was?.hostedEvents, hostedEventsNow()),
      exhibits: keptAs(was?.exhibits, exhibitsNow(featuredHandles)),
    };
    return derived;
  };

  const space = (): Space | undefined => read?.space;
  const spaceInfo = (): SpaceInfo | null => {
    const s = space();
    return s ? { used: s.used, quota: s.quota, resident: s.resident } : null;
  };
  const handle = (): string => space()?.name || read?.named || "";
  const hosted = (): boolean => true;
  const canFeature = (): boolean => {
    const roles = ctx.city.now().roles;
    return roles.includes("coordinator") || roles.includes("curator");
  };
  const aiClient = createServiceClient(ctx, "svc.ai");
  const agentClient = createServiceClient(ctx, "svc.demos");
  const linkClient = createServiceClient(ctx, "svc.link");
  const aiAvailable = (): boolean => agentClient.status().ready || aiClient.status().ready;
  ctx.effect(() => {
    const stops = [aiClient.source.subscribe(say), agentClient.source.subscribe(say), linkClient.source.subscribe(say)];
    return () => {
      for (const stop of stops) stop();
    };
  }, "garden.services");

  const cardToSign = (overrideName?: string, overrideBio?: string): CardRecord => {
    const p = personOf(me());
    const had = p.card?.body;
    const home = draft.pages[draft.root];
    const heading = home?.blocks.find((b) => b.type === "heading" && b.props?.level === 1 && plain(b.content).trim() !== "");
    const name = (overrideName?.trim() || draft.profile.name.trim() || plain(heading?.content).trim() || had?.name || handle()).slice(
      0,
      40,
    );
    const bio = (
      overrideBio !== undefined ? overrideBio.trim() : kept ? draft.profile.bio.trim() : draft.profile.bio.trim() || had?.bio || ""
    ).slice(0, 400);
    const avatar = (draft.card.avatar ?? had?.avatar) as CardRecord["avatar"];
    const links = draft.card.links !== undefined ? cleanCardLinks(draft.card.links) : (had?.links ?? []);
    const keptCard = {
      ...(had?.direction !== undefined ? { direction: had.direction } : {}),
      ...(had?.blocks !== undefined ? { blocks: had.blocks } : {}),
    };
    return { name, bio, links, ...(avatar ? { avatar } : {}), ...keptCard };
  };
  const cardChanged = (overrideName?: string, overrideBio?: string): boolean => {
    const had = personOf(me()).card?.body;
    const next = cardToSign(overrideName, overrideBio);
    if (next.name.trim() === "") return false;
    return (
      had === undefined ||
      JSON.stringify([had.name, had.bio, had.avatar ?? null, had.links ?? []]) !==
        JSON.stringify([next.name, next.bio, next.avatar ?? null, next.links ?? []])
    );
  };

  let lastSpace: SpaceInfo | null = null;
  const build = (): Garden => {
    const r = fromRead();
    const sp = spaceInfo();
    if (
      lastSpace === null ||
      sp === null ||
      lastSpace.used !== sp.used ||
      lastSpace.quota !== sp.quota ||
      lastSpace.resident !== sp.resident
    ) {
      lastSpace = sp;
    }
    return {
      me: me(),
      short: me(),
      read: read !== undefined && opened,
      ...(records.status.getSnapshot().syncing ? { syncing: true } : {}),
      handle: handle(),
      hosted: hosted(),
      space: lastSpace,
      busy: publishing,
      aiBusy,
      aiAvailable: aiAvailable(),
      canFeature: canFeature(),
      featuredHandles: r.featuredHandles,
      hostedEvents: r.hostedEvents,
      archiveMaterials: read?.archiveMaterials ?? [],
      privateMaterials: read?.privateMaterials ?? [],
      hiddenMaterials: read?.hiddenMaterials ?? [],
      materialChannels: read?.materialChannels ?? [],
      studioCanUndo: studioPast.length > 0,
      studioCanRedo: studioFuture.length > 0,
      studioMediaUrls,
      shown: r.shown,
      pub: r.pub,
      mine: r.mine,
      versions: r.versions,
      uploads: r.uploads,
      lastUpload: r.lastUpload,
      cardChanged: cardChanged(),
      sent: r.sent,
      proofs: r.proofs,
      people: r.people,
      exhibits: r.exhibits,
      types,
      looking,
      canLook: canLook(),
      pref,
    };
  };

  const cityDid = ctx.city.now().did;
  const records = ctx.projections.register(gardenUnit(cityDid));
  let built: { readonly from: unknown; readonly terms: unknown; readonly holders: unknown; readonly slice: GardenSlice } | undefined;
  const slice = derive([records, ctx.city.source], (from, view): GardenSlice => {
    if (built && built.from === from && built.terms === view.terms && built.holders === view.holders.coordinator) return built.slice;
    const next = { from, terms: view.terms, holders: view.holders.coordinator, slice: gardenSlice(from, cityDid, seatOffice(view)) };
    built = next;
    return next.slice;
  });
  const credits = gardenCredits(ctx, cityDid, slice);
  const ready = async (): Promise<GardenSlice> => {
    await localReady(records);
    return slice.getSnapshot();
  };
  interface StudioWorld {
    readonly eventRecords: readonly import("@pol/app-kit").HeldRecord[];
    readonly matFolded: import("@pol/app-kit").ArchiveMaterialsFolded | undefined;
  }
  const studioWorldCell = cell<StudioWorld>({ eventRecords: [], matFolded: undefined });
  let studioSlicesOpened = false;
  let studioSlicesReady: Promise<void> | undefined;

  const ensureStudioSlices = (): Promise<void> => {
    if (studioSlicesOpened && studioSlicesReady) return studioSlicesReady;
    studioSlicesOpened = true;
    const eventsSlice = ctx.projections.register(gardenEventsUnit(cityDid));
    const materialsSlice = ctx.projections.register(gardenMaterialsUnit(cityDid));
    const syncStudioWorld = (): void => {
      if (!eventsSlice.status.getSnapshot().ready || !materialsSlice.status.getSnapshot().ready) return;
      studioWorldCell.set({
        eventRecords: eventsSlice.getSnapshot(),
        matFolded: materialsSlice.getSnapshot(),
      });
    };
    const offEv = eventsSlice.subscribe(syncStudioWorld);
    const offEvSt = eventsSlice.status.subscribe(syncStudioWorld);
    const offMat = materialsSlice.subscribe(syncStudioWorld);
    const offMatSt = materialsSlice.status.subscribe(syncStudioWorld);
    ctx.effect(
      () => () => {
        offEv();
        offEvSt();
        offMat();
        offMatSt();
      },
      "garden.studio.slices",
    );
    syncStudioWorld();
    studioSlicesReady = Promise.all([localReady(eventsSlice), localReady(materialsSlice)]).then(() => {
      syncStudioWorld();
    });
    return studioSlicesReady;
  };

  void ctx.city.refresh().catch(() => undefined);

  const reads = derive(
    [slice, records.status, studioWorldCell, ctx.city.source, spaceCell, waitingCell],
    (data, status, studioWorld, view, sp, waiting): Read | undefined => {
      if (!status.ready) return read;
      for (const [cid, type] of data.types) typed(cid, type);
      for (const [cid, blob] of data.blobs) blobs.set(cid, blob);
      const happenings = studioWorld.matFolded && view.did ? calendarFromHeld(studioWorld.eventRecords, view) : [];
      const resolvedMat = studioWorld.matFolded ? studioWorld.matFolded.resolve(view) : undefined;
      return {
        city: view,
        people: data.people,
        names: data.names,
        featuredRecords: data.featuredRecords,
        happenings,
        archiveMaterials: resolvedMat?.archiveMaterials ?? [],
        privateMaterials: resolvedMat?.ownPrivateMaterials ?? [],
        hiddenMaterials: resolvedMat?.ownHiddenMaterials ?? [],
        materialChannels: resolvedMat?.channels ?? [],
        takesByItemId: resolvedMat?.takesByItemId ?? new Map(),
        space: sp.space,
        named: view.me === undefined ? "" : (data.names.get(view.me) ?? ""),
        waiting,
      };
    },
  );
  let settledFor: Read | undefined;
  const follow = (next: Read | undefined): void => {
    read = next;
    if (!opened || read === undefined || read === settledFor) return;
    settledFor = read;
    settleDraft();
  };
  const local = cell(0);
  const drafts = derive([reads, local], (next): Draft => {
    follow(next);
    return draft;
  });
  const studios = derive([reads, local], (next): StudioDraft => {
    follow(next);
    return studio;
  });
  let lastGarden: Garden | undefined;
  const garden = derive([reads, local], (next): Garden => {
    follow(next);
    lastGarden = lastGarden === undefined ? build() : keptGarden(lastGarden, build());
    return lastGarden;
  });
  function say(): void {
    local.set(local.getSnapshot() + 1);
  }

  const loaded = (async () => {
    try {
      const [drafted, studioSaved, localSaved] = await Promise.all([ctx.data.read(DRAFT), ctx.data.read(STUDIO), ctx.data.read(LOCAL)]);
      const stored = draftFrom(drafted.find((d) => d.key === "draft")?.value);
      if (stored && !kept) {
        draft = stored;
        kept = !untouched(stored);
      }
      const storedStudio = studioFrom(studioSaved.find((d) => d.key === "studio")?.value);
      if (storedStudio && !studioKept) {
        studio = storedStudio;
        studioKept = storedStudio.rev > 0 || storedStudio.pubRev !== null;
      }
      for (const { key, value } of localSaved) {
        if (key === "pref") pref = { ...pref, ...value };
        if (key === GUIDE_KEYS.editor) unguided.delete("editor");
        if (key === GUIDE_KEYS.upload) unguided.delete("upload");
      }
      guided();
    } catch {}
    opened = true;
  })();

  const opening = (async () => {
    await loaded;
    askSpace(true);
    await syncWaiting().catch(() => undefined);
    say();
  })();

  const stopRecords = slice.subscribe(recheck);
  ctx.effect(() => stopRecords, "garden.site");
  ctx.effect(
    () =>
      files.watch((cid) => {
        if (waitingCell.getSnapshot().has(cid)) void syncWaiting().catch(() => undefined);
      }),
    "garden.files",
  );

  const keepPicture = async (src: string, out: Record<string, FileRef>): Promise<string> => {
    const got = dataUrlBytes(src);
    if (!got) throw new Error("Can’t read this image.");
    const keptPic = remember(await files.keep(got.bytes, got.type));
    out[`/media/${keptPic.hash}`] = keptPic;
    return keptPic.hash;
  };
  function remember(keptFile: { readonly cid: string; readonly size: number; readonly type: string; readonly blob: BlobRef }): FileRef {
    const ref = { hash: keptFile.cid, mime: keptFile.type, size: keptFile.size };
    known.set(keptFile.cid, ref);
    blobs.set(keptFile.cid, keptFile.blob);
    typed(keptFile.cid, keptFile.type);
    return ref;
  }
  const filesBody = (listed: Readonly<Record<string, FileRef>>): Record<string, unknown> =>
    Object.fromEntries(
      Object.entries(listed).map(([path, f]) => {
        const blob = blobs.get(f.hash);
        return [path, { hash: f.hash, mime: f.mime, size: f.size, ...(blob ? { blob } : {}) }];
      }),
    );
  type SiteFileIn = { readonly path: string; readonly bytes: Uint8Array; readonly mime: string };
  const siteOf = (list: readonly SiteFile[]): { readonly clean: SiteFileIn[]; readonly totalBytes: number } => {
    const clean: SiteFileIn[] = [];
    let totalBytes = 0;
    for (const f of list) {
      const path = normalizeSitePath(f.path);
      if (!path) continue;
      totalBytes += f.bytes.byteLength;
      clean.push({ path, bytes: f.bytes, mime: mimeForFile(path, f.type) });
    }
    if (!siteEntryPath(clean.map((f) => f.path))) throw refusal("The top folder needs an index.html file.");
    for (const { path, bytes } of clean) if (/^\/[^/]+\.html?$/i.test(path)) refuseRetiredBlock(new TextDecoder().decode(bytes));
    return { clean, totalBytes };
  };
  const keepAll = async (clean: readonly SiteFileIn[]): Promise<Record<string, FileRef>> => {
    const listed: Record<string, FileRef> = {};
    for (const f of clean) listed[f.path] = remember(await files.keep(f.bytes, f.mime));
    return listed;
  };
  const cardBody = (overrideName?: string, overrideBio?: string): CardRecord => {
    const card = plainValue(cardToSign(overrideName, overrideBio));
    const avatar = card.avatar;
    if (!avatar || !("file" in avatar)) return card;
    const blob = blobs.get(avatar.file.hash);
    return blob ? { ...card, avatar: { file: { ...avatar.file, blob } } } : card;
  };

  const withMedia = async (snap: Snapshot, listed: Record<string, FileRef>): Promise<{ snap: Snapshot; swap: Map<string, string> }> => {
    const swap = new Map<string, string>();
    const was = gardenPub()?.files ?? {};
    const media = async (src: string): Promise<string> => {
      const had = swap.get(src);
      if (had !== undefined) return had;
      const cid = await keepPicture(src, listed);
      swap.set(src, cid);
      return cid;
    };
    const named = (cid: unknown): void => {
      if (!isMedia(cid)) return;
      const ref = known.get(cid) ?? Object.values(was).find((f) => f.hash === cid);
      if (ref) listed[`/media/${cid}`] = ref;
    };
    const pages = [];
    for (const page of snap.pages) {
      const blocks: Block[] = [];
      for (const b of page.blocks) {
        const props = (b.props ?? {}) as Record<string, unknown>;
        if ((b.type === "image" || b.type === "bookmark") && typeof props.src === "string") {
          const cid = await media(props.src);
          const pic = { media: cid, w: props.w, h: props.h };
          blocks.push({
            ...b,
            props:
              b.type === "image"
                ? { ...pic, caption: props.caption, ...(props.orig ? { orig: props.orig } : {}) }
                : { ...bare(props), ...pic },
          });
        } else blocks.push(b);
        named(props.media);
        named(props.orig);
      }
      pages.push({ ...page, blocks });
    }
    let style = snap.style;
    if (style?.cover?.src) {
      const cid = await media(style.cover.src);
      style = { ...style, cover: { media: cid, w: style.cover.w, h: style.cover.h } };
    }
    named(style?.cover?.media);
    return { snap: { root: snap.root, pages, ...(style ? { style } : {}) }, swap };
  };

  const sign = async (snap: Snapshot, listed: Record<string, FileRef>): Promise<string> => {
    const city = ctx.city.now().did;
    const p = personOf(me());
    const name = cardToSign().name;
    const ids = snap.pages.map((page) => page.id);
    const titleOf = (id: string): string => snap.pages.find((page) => page.id === id)?.title || "未命名";
    for (const [i, page] of snap.pages.entries()) {
      const home = page.id === snap.root;
      const body: PageRecord = {
        title: (page.title.trim() || (home ? name : "未命名")).slice(0, 120),
        text: blocksText(page.blocks, titleOf).slice(0, 20_000),
        order: i,
        blocks: plainValue(page.blocks),
        pageTitle: page.title,
        ...(home ? { home: true } : {}),
      };
      await Pages.put(ctx.store, { key: page.id, to: city, body });
    }
    const head = headOf(p);
    for (const id of head?.body.pages ?? []) if (!ids.includes(id)) await Pages.remove(ctx.store, { key: id, to: city });
    const now = await Pages.list(ctx.store, { to: city, by: me() });
    const cids = ids.map((id) => now.find((page) => page.key === id)?.cid ?? "");
    await Indexes.put(ctx.store, {
      key: "site",
      to: city,
      body: {
        kind: "garden",
        root: snap.root,
        pages: ids,
        cids,
        style: plainValue((snap.style ?? {}) as Record<string, unknown>),
        files: filesBody(listed),
      },
    });
    const index = await Indexes.list(ctx.store, { to: city, by: me(), key: "site" });
    return index[0]?.cid ?? "";
  };

  const passOn = (err: unknown): Error => {
    const quota = space()?.quota;
    if (/\bfull\b/.test(said(err)))
      return refusal("Not enough storage. This server gives you {mb} MB.", { mb: Math.floor((quota ?? 0) / MB) });
    return err instanceof Error ? err : new Error(said(err));
  };

  const publish = async (): Promise<PublishResult> => {
    if (publishing) return { status: "refused", reason: "busy" };
    if (handle() === "") throw new Error(NO_NAME);
    publishing = true;
    say();
    try {
      const rev = draft.rev;
      const snap = snapshot(draft, () => newId(6));
      const wordsCount = bytesOf({
        root: snap.root,
        pages: snap.pages.map((page) => ({ ...page, blocks: page.blocks.filter((b) => b.type !== "image") })),
      });
      if (wordsCount > TEXT_MAX)
        throw refusal("Too much text ({kb} KB). Split it into pages and publish again.", { kb: Math.round(wordsCount / 1000) });
      const room = space();
      if (room && room.used + bytesOf(snap) > room.quota)
        throw refusal("Not enough storage. This server gives you {mb} MB.", { mb: Math.floor(room.quota / MB) });
      const listed: Record<string, FileRef> = {};
      const { snap: signed, swap } = await withMedia(snap, listed);
      let id: string;
      try {
        id = await sign(signed, listed);
        if (cardChanged()) await Cards.put(ctx.store, { key: "card", to: ctx.city.now().did, body: cardBody() });
      } catch (err) {
        throw passOn(err);
      }
      const swapped = (props: Record<string, unknown>): Record<string, unknown> => {
        const cid = typeof props.src === "string" ? swap.get(props.src) : undefined;
        if (cid === undefined) return props;
        const { src: _src, ...rest } = props;
        return { ...rest, media: cid };
      };
      const pages = Object.fromEntries(
        Object.entries(draft.pages).map(([pid, page]) => [
          pid,
          { ...page, blocks: page.blocks.map((b) => (b.props ? { ...b, props: swapped(b.props as Record<string, unknown>) } : b)) },
        ]),
      );
      const rawCover = draft.style.cover;
      let cover: SiteStyle["cover"] = rawCover;
      if (rawCover && typeof rawCover.src === "string") {
        const cid = swap.get(rawCover.src);
        if (cid !== undefined) {
          const { src: _src, ...rest } = rawCover;
          cover = { ...rest, media: cid };
        }
      }
      const card = personOf(me()).card;
      draft = {
        ...draft,
        pages,
        style: { ...draft.style, ...(cover ? { cover } : {}) },
        pubRev: rev,
        based: id,
        meta: { base: { tree: id, ...(card ? { card: card.cid } : {}) } },
      };
      kept = true;
      await persist();
      await load();
      return { status: "done" };
    } finally {
      publishing = false;
      say();
    }
  };

  const hydrateStudioMediaUrls = async (): Promise<void> => {
    const media = studio.mediaFiles;
    const entries = Object.entries(media);
    if (entries.length === 0) return;
    let changed = false;
    const next: Record<string, string> = { ...studioMediaUrls };
    for (const [path, ref] of entries) {
      if (next[path] || !ref.mime.startsWith("image/")) continue;
      const bytes = await ctx.files.read(ref.hash).catch(() => undefined);
      if (bytes) {
        next[path] = bytesToDataUrl(bytes, ref.mime);
        changed = true;
      }
    }
    if (changed && media === studio.mediaFiles) {
      studioMediaUrls = next;
      say();
    }
  };

  const keepStudioMedia = async (
    bytes: Uint8Array,
    mime: string,
  ): Promise<{ readonly path: string; readonly cid: string; readonly size: number }> => {
    await loaded;
    const cleanMime = mime || "image/png";
    const keptRef = remember(await files.keep(bytes, cleanMime));
    const ext = mediaExtForMime(cleanMime);
    const shortHash = keptRef.hash.replace(/[^A-Za-z0-9_-]/g, "").slice(-24) || newId(8);
    const path = `/media/${shortHash}.${ext}`;
    if (cleanMime.startsWith("image/")) {
      studioMediaUrls = { ...studioMediaUrls, [path]: bytesToDataUrl(bytes, cleanMime) };
    }
    applyStudioUpdate(
      (cur) => ({
        ...cur,
        mediaFiles: { ...cur.mediaFiles, [path]: keptRef },
      }),
      `media:${path}`,
    );
    return { path, cid: keptRef.hash, size: keptRef.size };
  };

  const extractBotText = (messages: readonly { readonly role: string; readonly blocksJson: string }[]): string => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.role !== "bot") continue;
      try {
        const blocks = JSON.parse(m.blocksJson) as readonly { readonly kind?: string; readonly text?: string }[];
        const texts = blocks.filter((b) => b.kind === "text" && typeof b.text === "string").map((b) => b.text ?? "");
        if (texts.length > 0) return texts.join("\n").trim();
      } catch {}
    }
    return "";
  };

  const runGardenAgent = async (
    agent: NonNullable<Ctx["svc.demos"]>,
    messages: readonly { readonly role: string; readonly content: string }[],
  ): Promise<string> => {
    const combined = messages.map((m) => `[${m.role}]\n${m.content}`).join("\n\n");
    const sent = await agent.call("threads-send", { text: combined, title: "Garden design" });
    const threadId = sent.threadId;
    for (let attempt = 0; attempt < 240; attempt++) {
      const snap = await agent.call("threads-get", { threadId, limit: 1 });
      if (snap.thread.state === "idle") return extractBotText(snap.messages);
      if (snap.thread.state === "failed") throw new Error(snap.thread.error ?? "agent thread failed");
      if (snap.thread.state === "stopped") throw new Error("agent thread stopped");
      if (snap.thread.state === "waiting_input") {
        await agent.call("threads-stop", { threadId }).catch(() => {});
        throw new Error("garden design generation cannot wait for interactive approval");
      }
      if (ctx.clock.pause) await ctx.clock.pause(400);
      else await Promise.resolve();
    }
    await agent.call("threads-stop", { threadId }).catch(() => {});
    throw new Error("agent thread timed out");
  };

  const checkStudio = (rev: number, owner: string) => {
    if (rev !== studio.rev || owner !== me()) throw refusal(STUDIO_CONFLICT);
  };

  const generateStudioSite = async (input: StudioGenerateInput): Promise<void> => {
    await openPublishedSite();
    const prompt = input.prompt.trim();
    if (studio.externalHtml) throw refusal("Open this webpage in Assistant to make changes.");
    if (!prompt && !input.inspireDna) throw refusal("Couldn’t update this design.");
    const { rev } = studio;
    const owner = me();
    const now = ctx.clock.now();
    const userText = prompt || (input.inspireAuthor ? `参考 @${input.inspireAuthor} 的排版氛围更新我的主页设计` : "更新主页设计风格");
    const agent = agentClient.bridge();
    const ai = aiClient.bridge();
    if (!agent && !ai) {
      const picked = pickLocalFallbackStyle(userText, input.inspireDna);
      const dnaToKeep = input.inspireDna?.trim() || picked.dna;
      applyStudioUpdate((cur) => {
        const introPatch = extractIntroFallback(cur, prompt);
        const updatedIntro = Boolean(introPatch.name || introPatch.tagline);
        return {
          ...cur,
          profile: { ...cur.profile, ...introPatch },
          styleId: picked.id,
          styleLabel: picked.label,
          styleDna: dnaToKeep,
          bg: picked.bg,
          ink: picked.ink,
          accent: picked.accent,
          homeTemplate: picked.homeTemplate,
          postTemplate: picked.postTemplate,
          turns: [
            ...cur.turns,
            { id: newId(6), role: "user", text: userText, at: now },
            {
              id: newId(6),
              role: "ai",
              text: updatedIntro
                ? `已帮你填入个人介绍，并换上「${picked.label}」设计风格。右侧任何文字点一下就能直接修改。`
                : `已换上「${picked.label}」设计风格。当前未连接城邦 AI，你也可以直接在右侧点击文字修改内容。`,
              at: now + 1,
              canUndo: true,
            },
          ],
        };
      }, `ai:${now}`);
      return;
    }

    aiBusy = true;
    say();
    try {
      const messages = buildStudioAiMessages(studio, {
        prompt: userText,
        ...(input.inspireDna ? { inspireDna: input.inspireDna } : {}),
        ...(input.materialsText ? { materialsText: input.materialsText } : {}),
      });
      const rawText = agent
        ? await runGardenAgent(agent, messages)
        : ai
          ? (
              await ai.call("chat", {
                messages: [...messages],
                json: true,
                max: 12_000,
              })
            ).text
          : "";
      checkStudio(rev, owner);
      const parsed = parseStudioAiResponse(rawText);
      if (!parsed) throw refusal("Couldn’t update this design.");
      applyStudioUpdate((cur) => {
        const canFillName = cur.profile.name === "我的花园" || cur.profile.name.trim() === "";
        const canFillTagline = DEFAULT_TAGLINES.has(cur.profile.tagline.trim());
        const nextProfile = {
          ...cur.profile,
          ...(canFillName && parsed.suggestedName ? { name: parsed.suggestedName } : {}),
          ...(cur.profile.kicker === "" && parsed.suggestedKicker ? { kicker: parsed.suggestedKicker } : {}),
          ...(canFillTagline && parsed.suggestedTagline ? { tagline: parsed.suggestedTagline } : {}),
        };
        return {
          ...cur,
          profile: nextProfile,
          textOverrides: {},
          styleId: "custom",
          styleLabel: parsed.styleLabel,
          styleDna: parsed.styleDna,
          bg: parsed.bg,
          ink: parsed.ink,
          accent: parsed.accent,
          homeTemplate: parsed.homeTemplate,
          postTemplate: parsed.postTemplate ?? cur.postTemplate,
          turns: [
            ...cur.turns,
            { id: newId(6), role: "user", text: userText, at: now },
            { id: newId(6), role: "ai", text: parsed.summaryReply, at: now + 1, canUndo: true },
          ],
        };
      }, `ai:${now}`);
    } finally {
      aiBusy = false;
      say();
    }
  };

  const themePagesOf = async ({ externalHtml, externalLive, mediaFiles }: StudioDraft) => {
    const pages: { readonly path: string; readonly ref: FileRef; readonly html: string }[] = [];
    if (externalHtml === undefined || !externalLive) return pages;
    for (const path of SITE_THEME_PAGES) {
      const ref = mediaFiles[path];
      if (!ref) continue;
      const bytes = await files.read(ref.hash);
      if (!bytes) throw new Error("Can’t read this file.");
      pages.push({ path, ref, html: new TextDecoder().decode(bytes) });
    }
    return pages;
  };
  const bakeStudio = () => bakeStaticSite(studio, hostedEventsNow(), personOf(me()).card?.body.links ?? [], { now: ctx.clock.now() });

  const publishStudioSite = async (): Promise<PublishResult> => {
    if (publishing) return { status: "refused", reason: "busy" };
    await waitForLocalRead();
    if (handle() === "") throw new Error(NO_NAME);
    await ensureStudioSlices();
    await openPublishedSite();
    publishing = true;
    say();
    try {
      const p = personOf(me());
      const passthroughListed = uploadedStaticSnapshot?.rev === studio.rev ? uploadedStaticSnapshot.listed : undefined;
      const baked = bakeStudio();
      for (const { path, bytes } of baked.files)
        if (path === "/home.html" || path === "/index.html") refuseRetiredBlock(new TextDecoder().decode(bytes));
      const events = eventChoices(studio.eventOverrides);
      const allFiles: { readonly path: string; readonly bytes: Uint8Array; readonly mime: string }[] = [];
      const htmlPages: { readonly entryDir: string; readonly html: string }[] = [];
      let totalBytes = 0;
      const dec = new TextDecoder();
      for (const f of baked.files) {
        const path = normalizeSitePath(f.path);
        if (!path) continue;
        if (passthroughListed && Object.hasOwn(passthroughListed, path)) continue;
        totalBytes += f.bytes.byteLength;
        allFiles.push({ path, bytes: f.bytes, mime: mimeForFile(path, f.type) });
        if (/\.html?$/i.test(path)) {
          htmlPages.push({
            entryDir: path.slice(0, path.lastIndexOf("/") + 1) || "/",
            html: dec.decode(f.bytes),
          });
        }
      }
      const room = space();
      if (room && room.used + totalBytes > room.quota) {
        throw refusal("Not enough storage. This server gives you {mb} MB.", { mb: Math.floor(room.quota / MB) });
      }
      const theme = passthroughListed ? [] : await themePagesOf(studio);
      htmlPages.push(...theme.map(({ html }) => ({ entryDir: "/", html })));
      const publicMedia = passthroughListed ? {} : await publicStudioMedia(studio, htmlPages, (cid) => files.read(cid));
      for (const { path, ref } of theme) publicMedia[path] = ref;
      const listed: Record<string, FileRef> = { ...publicMedia, ...(passthroughListed ?? {}) };
      for (const f of allFiles) {
        const keptRef = remember(await files.keep(f.bytes, f.mime));
        listed[f.path] = keptRef;
      }
      const city = ctx.city.now().did;
      const resolvedSlugs = resolveStudioArticleSlugs(studio.articles);
      const activeStudioPageKeys = new Set<string>();
      try {
        for (const [idx, art] of studio.articles.entries()) {
          if (!isLegacyBakedStudioArticle(art)) continue;
          const baseKey = /^[A-Za-z0-9._:~-]{1,64}$/.test(art.id) ? art.id : `art-${idx + 1}`;
          const pageKey = activeStudioPageKeys.has(baseKey) ? `${baseKey.slice(0, 56)}-${idx + 1}` : baseKey;
          activeStudioPageKeys.add(pageKey);
          const resolvedSlug = resolvedSlugs[idx]?.slug ?? articleBaseSlug(art);
          await Pages.put(ctx.store, {
            key: pageKey,
            to: city,
            body: {
              title: art.title.slice(0, 120) || "未命名文章",
              pageTitle: art.title.slice(0, 200),
              text: stripTagsToPlain(art.html).slice(0, 20_000),
              order: idx + 1,
              slug: resolvedSlug,
              summary: art.summary.slice(0, 400),
              html: art.html.slice(0, 80_000),
              date: art.date.slice(0, 32),
              ...(art.pinned === true ? { pinned: true } : {}),
            },
          });
        }
        const nativePageKeys = new Set(lastOf(p, "garden")?.body.pages ?? []);
        const existingPages = await Pages.list(ctx.store, { to: city, by: me() });
        for (const existing of existingPages) {
          if (activeStudioPageKeys.has(existing.key) || nativePageKeys.has(existing.key)) continue;
          if (existing.body.home || existing.body.blocks !== undefined || existing.body.html === undefined) continue;
          await Pages.remove(ctx.store, { key: existing.key, to: city });
        }
        for (const [idx, cur] of studio.curations.entries()) {
          const curKey = /^[A-Za-z0-9._:~-]{1,64}$/.test(cur.id) ? cur.id : `cur-${idx + 1}`;
          await Curations.put(ctx.store, {
            key: curKey,
            to: city,
            body: {
              title: cur.title.slice(0, 120) || "精选策展",
              note: cur.note.slice(0, 600),
              enabled: cur.enabled,
              order: idx,
              ...(cur.pinned === true ? { pinned: true } : {}),
              ...(cur.channelRef ? { channelRef: cur.channelRef } : {}),
              items: cur.items.slice(0, 50),
            },
          });
        }
        await Indexes.put(ctx.store, {
          key: "site",
          to: city,
          body: {
            kind: "static",
            files: filesBody(listed),
            ...(events ? { events } : {}),
            coverFocal: studio.coverFocal,
            coverSnap: baked.coverSnap,
            styleDna: studio.styleDna.slice(0, 300),
          },
        });
        const baseCard = cardBody(studio.profile.name, studio.profile.tagline);
        const avatarRef = studio.profile.avatarPath ? studio.mediaFiles[studio.profile.avatarPath] : undefined;
        const avatarCid = avatarRef?.hash ?? studio.profile.avatarCid;
        const avatarBlob = avatarCid ? blobs.get(avatarCid) : undefined;
        const nextAvatar: CardRecord["avatar"] = avatarCid
          ? {
              file: {
                hash: avatarCid,
                mime: avatarRef?.mime ?? studio.profile.avatarMime ?? "image/png",
                size: avatarRef?.size ?? studio.profile.avatarSize ?? 0,
                ...(avatarBlob ? { blob: avatarBlob } : {}),
              },
            }
          : baseCard.avatar;
        const nextCardBody: CardRecord = {
          ...baseCard,
          links: p.card?.body.links ?? [],
          ...(nextAvatar ? { avatar: nextAvatar } : {}),
        };
        const hadCard = p.card?.body;
        if (
          nextCardBody.name.trim() !== "" &&
          (hadCard === undefined ||
            JSON.stringify([hadCard.name, hadCard.bio, hadCard.avatar ?? null, hadCard.links ?? []]) !==
              JSON.stringify([nextCardBody.name, nextCardBody.bio, nextCardBody.avatar ?? null, nextCardBody.links ?? []]))
        ) {
          await Cards.put(ctx.store, {
            key: "card",
            to: city,
            body: plainValue(nextCardBody),
          });
        }
      } catch (err) {
        throw passOn(err);
      }
      studio = { ...studio, pubRev: studio.rev };
      studioKept = true;
      await persistStudio();
      fresh = true;
      await load();
      return { status: "done" };
    } finally {
      publishing = false;
      say();
    }
  };

  const studioDraft = async (includeFiles: boolean, seat?: string) => {
    const rawTarget = seat?.trim() ?? "";
    if (rawTarget !== "") await waitForLocalRead();
    const target = rawTarget !== "" && !(await isOwnSeat(rawTarget)) ? rawTarget : "";
    if (target !== "") {
      const cid = resolveSeatCid(target);
      const owner = seatDid(cid);
      const seatHandle = slice.getSnapshot().seats?.seat(cid)?.name ?? "";
      const head = headOf(personOf(owner));
      if (!head || head.body.off || head.body.kind !== "static") {
        throw refusal("This reserved visa doesn’t have a published webpage yet.");
      }
      if (!includeFiles) {
        return { owner, rev: 0, ...(seatHandle ? { handle: seatHandle } : {}), files: [] };
      }
      const listed = listedOf(head);
      const media: Record<string, FileRef> = {};
      const refs = new Map<string, FileRef>();
      for (const [rawPath, ref] of Object.entries(listed)) {
        const path = normalizeSitePath(rawPath);
        if (!path) continue;
        if (/\.html?$/i.test(path)) refs.set(path, ref);
        else if (STUDIO_ASSET_EXT.test(path)) media[path] = ref;
      }
      const entry = siteEntryPath(refs.keys());
      if (!entry) {
        throw refusal("This reserved visa doesn’t have a published webpage yet.");
      }
      const readWithRetry = async (hash: string): Promise<Uint8Array | undefined> => (await files.read(hash)) ?? (await files.read(hash));
      const pages: SiteFile[] = [];
      for (const path of entry === "/home.html" ? SITE_THEME_PAGES : [entry]) {
        const ref = refs.get(path);
        if (!ref) continue;
        const bytes = await readWithRetry(ref.hash);
        if (!bytes) throw new Error("Can’t read this file.");
        pages.push({ path, bytes, type: "text/html" });
      }
      const assetEntries = Object.entries(media);
      let selected: readonly SiteFile[];
      if (assetEntries.length + pages.length <= STUDIO_DRAFT_MAX_FILES) {
        const list = [...pages];
        for (const [path, ref] of assetEntries) {
          const bytes = await readWithRetry(ref.hash);
          if (!bytes) throw new Error("Can’t read this file.");
          list.push({ path, bytes, type: mimeForFile(path, ref.mime) });
        }
        selected = list;
      } else {
        const linked = await linkedFiles(
          pages.map(({ path, bytes }) => ({ path, html: new TextDecoder().decode(bytes) })),
          media,
          readWithRetry,
        );
        selected = linked.slice(0, STUDIO_DRAFT_MAX_FILES);
      }
      return { owner, rev: 0, ...(seatHandle ? { handle: seatHandle } : {}), files: selected };
    }
    const owner = me();
    if (includeFiles) {
      await ensureStudioSlices();
      await openPublishedSite();
    }
    const { rev } = studio;
    checkStudio(rev, owner);
    const selected: SiteFile[] = [];
    if (includeFiles) {
      const [home] = bakeStudio().files;
      const pages = [...(home ? [{ path: home.path, html: new TextDecoder().decode(home.bytes) }] : []), ...(await themePagesOf(studio))];
      selected.push(...(await linkedFiles(pages, studio.mediaFiles, (cid) => files.read(cid))));
    }
    checkStudio(rev, owner);
    return { owner, rev, files: selected };
  };

  const previewStudio = (list: readonly SiteFile[]): string => {
    const { home, live, assets } = studioSource(list);
    const html = transformStaticPageHtml(live ? renderSampleHome(home, ctx.clock.now()) : home, {}, { preview: false, subpage: false });
    return previewDocument(html, assets);
  };

  const importStudioFiles = async (list: readonly SiteFile[], expectedRev = studio.rev, expectedOwner = me()): Promise<number> => {
    checkStudio(expectedRev, expectedOwner);
    const { home, live, assets } = studioSource(list);
    const mediaFiles = studioDependencies(studio);
    const nextUrls = Object.fromEntries(Object.entries(studioMediaUrls).filter(([path]) => mediaFiles[path]));
    for (const f of assets) {
      const keptFile = await files.keep(f.bytes, f.type);
      checkStudio(expectedRev, expectedOwner);
      const retained = mediaFiles[f.path];
      if (retained && retained.hash !== keptFile.cid) throw refusal(MEDIA_CONFLICT);
      mediaFiles[f.path] = remember(keptFile);
      if (f.type.startsWith("image/")) {
        nextUrls[f.path] = bytesToDataUrl(f.bytes, f.type);
      }
    }
    studioMediaUrls = nextUrls;
    const now = ctx.clock.now();
    applyStudioUpdate((cur) => ({
      ...cur,
      styleId: "imported",
      styleLabel: "自定义上传网页",
      externalHtml: home,
      externalLive: live,
      textOverrides: {},
      mediaFiles,
      turns: [
        ...cur.turns,
        {
          id: newId(6),
          role: "ai",
          text: `已导入你的网页文件（共 ${assets.length + 1} 个文件）。右侧文字点一下就能直接修改，确认无误即可点右上角发布。`,
          at: now,
          canUndo: true,
        },
      ],
    }));
    const { rev } = studio;
    await studioWriting;
    return rev;
  };

  const setFeatured = async (handles: readonly string[]): Promise<void> => {
    if (!canFeature()) throw refusal("Only coordinators or curators can feature gardens");
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const h of handles) {
      const lower = h.trim().replace(/^@/, "").toLowerCase();
      if (!SITE_NAME.test(lower) || seen.has(lower)) continue;
      seen.add(lower);
      clean.push(lower);
      if (clean.length >= 100) break;
    }
    await Featured.put(ctx.store, {
      key: "_config",
      to: ctx.city.now().did,
      body: { handles: clean },
    });
    await load();
  };

  const loadTapeQuotes = async (itemId: string): Promise<readonly TapeQuote[]> => {
    await ensureStudioSlices();
    follow(reads.getSnapshot());
    const take = read?.takesByItemId.get(itemId);
    if (!take) return [];
    let transcript: ReturnType<typeof readTranscript>;
    if (take.body.text?.file) {
      const bytes = await ctx.files.read(take.body.text.file).catch(() => undefined);
      if (bytes) transcript = readTranscript(bytes);
    }
    return extractTapeQuotes(take, transcript);
  };

  const unpublish = async (plot = ""): Promise<boolean> => {
    if (plot !== "") throw kitNotYet(NO_PLOTS);
    const p = personOf(me());
    const head = headOf(p);
    if (!head || head.body.off) return false;
    const city = ctx.city.now().did;
    await Indexes.put(ctx.store, { key: "site", to: city, body: { kind: head.body.kind ?? "garden", off: true } });
    for (const id of head.body.pages ?? []) await Pages.remove(ctx.store, { key: id, to: city });
    await load();
    return true;
  };

  const reshow = async (id: string): Promise<void> => {
    const p = personOf(me());
    const index = p.indexes.find((i) => i.cid === id);
    if (!index || index.body.off) return;
    if (index.body.kind === "static") {
      const listed = listedOf(index);
      const city = ctx.city.now().did;
      await Indexes.put(ctx.store, {
        key: "site",
        to: city,
        body: {
          kind: "static",
          files: filesBody(listed),
          ...(index.body.events ? { events: index.body.events } : {}),
          ...(index.body.coverFocal ? { coverFocal: index.body.coverFocal } : {}),
          ...(index.body.coverSnap ? { coverSnap: index.body.coverSnap } : {}),
          ...(index.body.styleDna ? { styleDna: index.body.styleDna } : {}),
        },
      });
      await load();
      return;
    }
    const site = versionOf(p, me(), index);
    if (!site || site.off) return;
    const listed: Record<string, FileRef> = { ...site.files };
    const newIdOf = await sign(
      {
        root: site.root,
        pages: Object.keys(site.pages)
          .filter((pid) => (index?.body.pages ?? []).includes(pid))
          .sort((a, b) => (index?.body.pages ?? []).indexOf(a) - (index?.body.pages ?? []).indexOf(b))
          .map((pid) => ({ id: pid, ...(site.pages[pid] as Page) })),
        style: site.style,
      },
      listed,
    );
    if (draft.based === id) {
      draft = { ...draft, based: newIdOf, meta: { ...draft.meta, base: { ...draft.meta.base, tree: newIdOf } } };
      await persist();
    }
    await load();
  };

  const resolve = async (name: string): Promise<Named> => {
    const local = await credits.owner(name);
    if (local) return { kind: "person", id: local };
    if (!SITE_NAME.test(name)) return { kind: "", id: "" };
    if (name !== "" && name === handle()) return { kind: "person", id: me() };
    try {
      const did = await ctx.garden.find(name);
      return did === undefined ? { kind: "", id: "" } : { kind: "person", id: resolveCityDid(ctx.city.source.getSnapshot(), did) };
    } catch {
      return { kind: "offline", id: "" };
    }
  };

  function canLook(): boolean {
    return ctx.city.now().resident && linkClient.status().ready;
  }
  const look = (id: string, on: boolean): void => {
    const next = new Set(looking);
    if (on) next.add(id);
    else next.delete(id);
    looking = next;
  };
  const patchBlock = (id: string, url: string, fn: (b: Block) => Block): void =>
    change((d) => {
      const pid = Object.keys(d.pages).find((k) => d.pages[k]?.blocks.some((b) => b.id === id && b.props?.url === url));
      const page = pid === undefined ? undefined : d.pages[pid];
      if (pid === undefined || !page) return d;
      return { ...d, pages: { ...d.pages, [pid]: { ...page, blocks: page.blocks.map((b) => (b.id === id ? fn(b) : b)) } } };
    });

  const waitForLocalRead = async (): Promise<void> => {
    await Promise.all([loaded, localReady(records)]);
    follow(reads.getSnapshot());
  };

  const openFromOwner = (owner: string, lower: string, versionId?: string): Opened => {
    const p = personOf(owner);
    const chosen = versionId ? p.indexes.find((i) => i.cid === versionId) : headOf(p);
    if (chosen && !chosen.body.off && chosen.body.kind === "static") {
      const paths = Object.keys(chosen.body.files ?? {}).map((k) => (k.startsWith("/") ? k : `/${k}`));
      const bio = p.card?.body.bio?.trim();
      return {
        owner,
        site: null,
        upload: {
          src: `/.well-known/pol-garden/site/${encodeURIComponent(lower)}/`,
          name: cardName(p),
          ...(bio ? { bio } : {}),
          ...(paths.length > 0 ? { paths } : {}),
          ...(chosen.body.coverSnap ? { coverSnap: chosen.body.coverSnap } : {}),
          ...(chosen.body.styleDna ? { styleDna: chosen.body.styleDna } : {}),
        },
      };
    }
    return { owner, site: chosen ? versionOf(p, owner, chosen) : null };
  };

  const open = async (name: string, versionId?: string): Promise<Opened> => {
    const lower = name.toLowerCase();
    await waitForLocalRead();
    const localOwner = await credits.owner(lower);
    if (localOwner !== undefined) return openFromOwner(localOwner, handleOfOwner(localOwner) || lower, versionId);
    if (!SITE_NAME.test(lower)) return { owner: undefined, site: null };
    let owner: string | undefined;
    try {
      owner = await ctx.garden.find(lower);
    } catch (err) {
      await opening;
      owner = await credits.owner(lower);
      if (owner === undefined) throw err;
    }
    if (owner === undefined) return { owner: undefined, site: null };
    await opening;
    const current = (await credits.owner(lower)) ?? resolveCityDid(ctx.city.source.getSnapshot(), owner);
    return openFromOwner(current, handleOfOwner(current) || lower, versionId);
  };

  const takeName = async (name: string): Promise<void> => {
    if (!SITE_NAME.test(name)) throw new Error("Site names can use only lowercase letters, numbers and hyphens.");
    await Names.put(ctx.store, { key: name, to: ctx.city.now().did, body: {}, confirmed: true });
    fresh = true;
    await load();
  };

  const fillCard = async (id: string, url: string, again = false): Promise<void> => {
    const link = linkClient.bridge();
    if (looking.has(id) || !canLook() || !link) return;
    look(id, true);
    say();
    try {
      const got = await link.call("card", { url });
      const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
      const title = str(got.title, LIMIT.title);
      const desc = str(got.desc, LIMIT.desc);
      const site = str(got.site, LIMIT.site);
      patchBlock(id, url, (b) => {
        const props = (b.props ?? {}) as Record<string, unknown>;
        return {
          ...b,
          props: {
            ...props,
            title: typeof props.title === "string" && props.title !== "" ? props.title : title,
            ...(desc ? { desc } : {}),
            ...(site ? { site } : {}),
          },
        };
      });
    } catch (err) {
      if (again) throw err;
    } finally {
      look(id, false);
      say();
    }
  };

  const uploadSite = async (list: readonly SiteFile[], plot = ""): Promise<void> => {
    if (plot !== "") throw kitNotYet(NO_PLOTS);
    await waitForLocalRead();
    if (handle() === "") throw new Error(NO_NAME);
    if (publishing) return;
    const { clean, totalBytes } = siteOf(list);
    const room = space();
    if (room && room.used + totalBytes > room.quota) {
      throw refusal("Not enough storage. This server gives you {mb} MB.", { mb: Math.floor(room.quota / MB) });
    }
    publishing = true;
    say();
    try {
      const listed = await keepAll(clean);
      const events = eventChoices(studio.eventOverrides);
      const city = ctx.city.now().did;
      try {
        await Indexes.put(ctx.store, {
          key: "site",
          to: city,
          body: { kind: "static", files: filesBody(listed), ...(events ? { events } : {}) },
        });
        if (cardChanged()) await Cards.put(ctx.store, { key: "card", to: city, body: cardBody() });
      } catch (err) {
        throw passOn(err);
      }
      let source: Pick<ReturnType<typeof studioSource>, "home" | "live"> | undefined;
      try {
        source = studioSource(list);
      } catch {
        const entry = siteEntryPath(Object.keys(listed));
        const homeRef = entry && listed[entry];
        const homeBytes = homeRef ? await files.read(homeRef.hash) : undefined;
        if (homeBytes) source = { home: new TextDecoder().decode(homeBytes), live: entry === "/home.html" };
      }
      if (source) {
        const nextMediaFiles: Record<string, FileRef> = { ...studioDependencies(studio) };
        for (const [path, ref] of Object.entries(listed)) {
          if (path === "/index.html" || (source.live && path === "/home.html")) continue;
          nextMediaFiles[path] = ref;
        }
        studioMediaUrls = Object.fromEntries(
          Object.entries(studioMediaUrls).filter(([path]) => nextMediaFiles[path]?.hash === studio.mediaFiles[path]?.hash),
        );
        const latestCard = cardBody();
        const nextRev = studio.rev + 1;
        studio = {
          ...studio,
          profile: {
            ...studio.profile,
            ...(latestCard.name.trim() !== "" ? { name: latestCard.name.trim() } : {}),
            ...(latestCard.bio.trim() !== "" ? { tagline: latestCard.bio.trim() } : {}),
          },
          styleId: "imported",
          styleLabel: "自定义上传网页",
          externalHtml: source.home,
          externalLive: source.live,
          textOverrides: {},
          mediaFiles: nextMediaFiles,
          articles: studio.articles.filter(
            (art) => !isLegacyBakedStudioArticle(art) || Object.hasOwn(listed, `/${articleBaseSlug(art)}/index.html`),
          ),
          rev: nextRev,
          pubRev: nextRev,
        };
        studioKept = true;
        uploadedStaticSnapshot = { rev: nextRev, listed };
        await persistStudio();
      }
      fresh = true;
      await load();
    } finally {
      publishing = false;
      say();
    }
  };

  const isOwnSeat = async (raw: string): Promise<boolean> => {
    const selfDid = me();
    if (!selfDid) return false;
    const trimmed = raw.trim();
    if (!trimmed) return false;
    const stripped = (
      trimmed.startsWith("did:seat:")
        ? trimmed.slice("did:seat:".length)
        : trimmed.startsWith("visa:")
          ? trimmed.slice("visa:".length)
          : trimmed
    )
      .replace(/^@+/, "")
      .trim();
    if (!stripped) return false;
    if (stripped === selfDid) return true;
    const lower = stripped.toLowerCase();
    const ownHandle = (handle() || handleOfOwner(selfDid)).trim().replace(/^@+/, "").toLowerCase();
    if (ownHandle !== "" && lower === ownHandle) return true;
    if ((await credits.owner(lower)) === selfDid) return true;
    const byCid = slice.getSnapshot().seats?.seat(stripped);
    if (byCid?.name) {
      const seatName = byCid.name.toLowerCase();
      if (ownHandle !== "" && seatName === ownHandle) return true;
      if ((await credits.owner(seatName)) === selfDid) return true;
    }
    return false;
  };

  const resolveSeatCid = (raw: string): string => {
    const trimmed = raw.trim();
    const stripped = trimmed.startsWith("did:seat:")
      ? trimmed.slice("did:seat:".length)
      : trimmed.startsWith("visa:")
        ? trimmed.slice("visa:".length)
        : trimmed;
    const seats = slice.getSnapshot().seats;
    const now = ctx.clock.now();
    const byCid = seats?.seat(stripped);
    if (byCid) {
      if (byCid.claim || now > byCid.until) throw refusal("Reserved visa is no longer open.");
      return byCid.cid;
    }
    const cleanHandle = stripped.replace(/^@+/, "").toLowerCase();
    const byName = cleanHandle ? seats?.named(cleanHandle) : undefined;
    if (byName) {
      if (byName.claim || now > byName.until) throw refusal("Reserved visa is no longer open.");
      return byName.cid;
    }
    if (!trimmed.startsWith("@") && /^b[a-z2-7]{20,}$/.test(stripped)) return stripped;
    throw refusal("Reserved visa not found.");
  };

  const seatSite = async (seat: string, list: readonly SiteFile[]): Promise<void> => {
    await waitForLocalRead();
    const cid = resolveSeatCid(seat);
    if (publishing) return;
    const { clean } = siteOf(list);
    publishing = true;
    say();
    try {
      const listed = await keepAll(clean);
      const events = headOf(personOf(seatDid(cid)))?.body.events;
      const city = ctx.city.now().did;
      try {
        await Indexes.put(ctx.store, {
          key: seatKey(cid, "site"),
          to: city,
          body: { kind: "static", files: filesBody(listed), ...(events ? { events } : {}) },
        });
      } catch (err) {
        throw passOn(err);
      }
      await load();
    } finally {
      publishing = false;
      say();
    }
  };

  const detectImageMime = (bytes: Uint8Array): string | undefined => {
    if (bytes.byteLength >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return "image/png";
    if (bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    if (
      bytes.byteLength >= 12 &&
      bytes[0] === 0x52 &&
      bytes[1] === 0x49 &&
      bytes[2] === 0x46 &&
      bytes[3] === 0x46 &&
      bytes[8] === 0x57 &&
      bytes[9] === 0x45 &&
      bytes[10] === 0x42 &&
      bytes[11] === 0x50
    )
      return "image/webp";
    if (bytes.byteLength >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
    return undefined;
  };

  const decodeDataUrlImage = (raw: string): { readonly bytes: Uint8Array; readonly mime: string } => {
    const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw.trim());
    if (!match?.[1] || !match[2]) throw refusal("Avatar data URL must be a base64-encoded image.");
    const mime = match[1].toLowerCase();
    const cleaned = match[2].replace(/\s+/g, "");
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (bytes.byteLength === 0 || bytes.byteLength > 5_000_000) throw refusal("Avatar image must be between 1 byte and 5 MB.");
    return { bytes, mime };
  };

  type ResolvedCardAvatar =
    | { readonly kind: "keep" }
    | { readonly kind: "clear" }
    | {
        readonly kind: "set";
        readonly ref: FileRef;
        readonly recordAvatar: NonNullable<CardRecord["avatar"]>;
      };

  const resolveCardAvatar = async (input: {
    readonly avatar?: Uint8Array;
    readonly avatarMime?: string;
    readonly avatarCid?: string;
    readonly avatarDataUrl?: string;
    readonly clearAvatar?: boolean;
  }): Promise<ResolvedCardAvatar> => {
    if (input.clearAvatar === true) return { kind: "clear" };
    if (input.avatar !== undefined) {
      if (input.avatar.byteLength === 0) throw refusal("Avatar image is empty.");
      const mime = (input.avatarMime?.trim().toLowerCase() || detectImageMime(input.avatar) || "").trim();
      if (!mime.startsWith("image/")) throw refusal("Avatar must be a PNG, JPEG, WebP, or GIF image.");
      const ref = remember(await files.keep(input.avatar, mime));
      const blob = blobs.get(ref.hash);
      return {
        kind: "set",
        ref,
        recordAvatar: { file: { hash: ref.hash, mime: ref.mime, size: ref.size, ...(blob ? { blob } : {}) } },
      };
    }
    if (input.avatarDataUrl !== undefined && input.avatarDataUrl.trim() !== "") {
      const { bytes, mime } = decodeDataUrlImage(input.avatarDataUrl);
      const ref = remember(await files.keep(bytes, mime));
      const blob = blobs.get(ref.hash);
      return {
        kind: "set",
        ref,
        recordAvatar: { file: { hash: ref.hash, mime: ref.mime, size: ref.size, ...(blob ? { blob } : {}) } },
      };
    }
    if (input.avatarCid !== undefined && input.avatarCid.trim() !== "") {
      const cid = input.avatarCid.trim();
      const bytes = await files.read(cid);
      if (!bytes || bytes.byteLength === 0) throw refusal("Avatar blob CID was not found.");
      const knownRef = known.get(cid);
      const mime = (input.avatarMime?.trim().toLowerCase() || knownRef?.mime || detectImageMime(bytes) || "").trim();
      if (!mime.startsWith("image/")) throw refusal("Avatar blob must be an image.");
      const ref = remember(await files.keep(bytes, mime));
      const blob = blobs.get(ref.hash);
      return {
        kind: "set",
        ref,
        recordAvatar: { file: { hash: ref.hash, mime: ref.mime, size: ref.size, ...(blob ? { blob } : {}) } },
      };
    }
    return { kind: "keep" };
  };

  const seatCard = async (
    seat: string,
    patch: {
      readonly name?: string;
      readonly bio?: string;
      readonly links?: readonly CardLink[];
      readonly avatar?: Uint8Array;
      readonly avatarMime?: string;
      readonly avatarCid?: string;
      readonly avatarDataUrl?: string;
      readonly clearAvatar?: boolean;
    },
  ): Promise<{
    readonly owner: string;
    readonly name: string;
    readonly bio: string;
    readonly linksCount: number;
    readonly avatarCid?: string;
  }> => {
    const cid = resolveSeatCid(seat);
    const owner = seatDid(cid);
    const had = personOf(owner).card?.body;
    const nextName = patch.name !== undefined ? patch.name.trim().slice(0, 40) : (had?.name ?? "");
    const nextBio = patch.bio !== undefined ? patch.bio.trim().slice(0, 400) : (had?.bio ?? "");
    const nextLinks = patch.links !== undefined ? checkedLinks(patch.links) : (had?.links ?? []);
    const avatarAction = await resolveCardAvatar(patch);
    const { avatar: prevAvatar, ...hadWithoutAvatar } = had ?? {};
    const nextAvatar = avatarAction.kind === "set" ? avatarAction.recordAvatar : avatarAction.kind === "clear" ? undefined : prevAvatar;
    try {
      await Cards.put(ctx.store, {
        key: seatKey(cid, "card"),
        to: ctx.city.now().did,
        body: {
          ...hadWithoutAvatar,
          name: nextName,
          bio: nextBio,
          links: nextLinks,
          ...(nextAvatar ? { avatar: nextAvatar } : {}),
        },
      });
    } catch (err) {
      throw passOn(err);
    }
    await load();
    return {
      owner,
      name: nextName,
      bio: nextBio,
      linksCount: nextLinks.length,
      ...(avatarAction.kind === "set" ? { avatarCid: avatarAction.ref.hash } : {}),
    };
  };

  const showForm = async (kind: "garden" | "static"): Promise<void> => {
    const last = lastOf(personOf(me()), kind);
    if (last) await reshow(last.cid);
  };

  const publishingArticleLocks = new Set<string>();

  const commands = gardenCommands({
    async reading(id) {
      await waitForLocalRead();
      return credits.read(id);
    },
    async credits(target) {
      await waitForLocalRead();
      return credits.profile(target);
    },
    async readState() {
      await waitForLocalRead();
      return { garden: garden.getSnapshot(), draft: drafts.getSnapshot() };
    },
    newId,
    async setDraftPage(input) {
      await waitForLocalRead();
      const targetId = input.pageId && Object.hasOwn(draft.pages, input.pageId) ? input.pageId : input.pageId || draft.root;
      const existing = draft.pages[targetId];
      const title = input.title !== undefined ? input.title.slice(0, LIMIT.title) : (existing?.title ?? "");
      change((d) => {
        const nextPages = { ...d.pages, [targetId]: { title, blocks: input.blocks } };
        if (targetId !== d.root && !Object.hasOwn(d.pages, targetId)) {
          const rootPage = d.pages[d.root];
          if (rootPage) {
            nextPages[d.root] = {
              ...rootPage,
              blocks: [...rootPage.blocks, { id: newId(6), type: "pageLink", props: { pageId: targetId } }],
            };
          }
        }
        return { ...d, pages: nextPages };
      });
      await writing;
      return { pageId: targetId, title, blockCount: input.blocks.length, rev: draft.rev };
    },
    async swapDraft(next) {
      await waitForLocalRead();
      swapIn(next);
      await writing;
    },
    async setCard(input) {
      await waitForLocalRead();
      const targetSeat = input.seat?.trim() ?? "";
      if (targetSeat !== "" && !(await isOwnSeat(targetSeat))) {
        return seatCard(targetSeat, {
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.bio !== undefined ? { bio: input.bio } : {}),
          ...(input.links !== undefined ? { links: input.links } : {}),
          ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
          ...(input.avatarMime !== undefined ? { avatarMime: input.avatarMime } : {}),
          ...(input.avatarCid !== undefined ? { avatarCid: input.avatarCid } : {}),
          ...(input.avatarDataUrl !== undefined ? { avatarDataUrl: input.avatarDataUrl } : {}),
          ...(input.clearAvatar !== undefined ? { clearAvatar: input.clearAvatar } : {}),
        });
      }
      const links = input.links === undefined ? undefined : checkedLinks(input.links);
      const avatarAction = await resolveCardAvatar(input);
      change((d) => {
        const nextCard = { ...d.card, ...(links !== undefined ? { links } : {}) };
        if (avatarAction.kind === "set") {
          nextCard.avatar = { file: { hash: avatarAction.ref.hash, mime: avatarAction.ref.mime, size: avatarAction.ref.size } };
        } else if (avatarAction.kind === "clear") {
          delete nextCard.avatar;
        }
        return {
          ...d,
          profile: {
            name: input.name !== undefined ? input.name.trim().slice(0, 40) : d.profile.name,
            bio: input.bio !== undefined ? input.bio.trim().slice(0, 400) : d.profile.bio,
          },
          card: nextCard,
        };
      });
      await writing;
      const baseBody = cardBody(input.name, input.bio);
      const { avatar: _cleared, ...bodyWithoutAvatar } = baseBody;
      const body: CardRecord =
        avatarAction.kind === "clear"
          ? bodyWithoutAvatar
          : avatarAction.kind === "set"
            ? { ...bodyWithoutAvatar, avatar: avatarAction.recordAvatar }
            : baseBody;
      const nextStudioProfile = {
        ...studio.profile,
        ...(input.name !== undefined ? { name: body.name } : body.name ? { name: body.name } : {}),
        ...(input.bio !== undefined ? { tagline: body.bio } : {}),
      };
      if (avatarAction.kind === "set") {
        nextStudioProfile.avatarCid = avatarAction.ref.hash;
        nextStudioProfile.avatarMime = avatarAction.ref.mime;
        nextStudioProfile.avatarSize = avatarAction.ref.size;
      } else if (avatarAction.kind === "clear") {
        delete nextStudioProfile.avatarPath;
        delete nextStudioProfile.avatarCid;
        delete nextStudioProfile.avatarMime;
        delete nextStudioProfile.avatarSize;
      }
      studio = {
        ...studio,
        profile: nextStudioProfile,
        ...(links !== undefined ? { links } : {}),
      };
      await persistStudio();
      if (body.name.trim() !== "") {
        await Cards.put(ctx.store, { key: "card", to: ctx.city.now().did, body });
        await load();
      }
      return {
        owner: me(),
        name: body.name,
        bio: body.bio,
        linksCount: body.links.length,
        ...(avatarAction.kind === "set" ? { avatarCid: avatarAction.ref.hash } : {}),
      };
    },
    takeName,
    publish: (mode) => (mode === "studio" ? publishStudioSite() : publish()),
    unpublish: async (plot) => ({ unpublished: await unpublish(plot) }),
    reshow,
    showForm,
    isOwnSeat,
    uploadSite,
    seatSite,
    async setStudioLinks(links) {
      if (studio.externalHtml) throw refusal("Open this webpage in Assistant to make changes.");
      const next = checkedLinks(links);
      applyStudioUpdate((cur) => ({ ...cur, links: next }));
      await studioWriting;
      return studio.rev;
    },
    studioDraft,
    previewStudio,
    importStudioFiles,
    setFeatured,
    async keepFile(bytes, mime, isStudio) {
      if (isStudio === true) {
        const stored = await keepStudioMedia(bytes, mime);
        return { cid: stored.cid, size: stored.size, mime, path: stored.path };
      }
      const ref = remember(await files.keep(bytes, mime));
      return { cid: ref.hash, size: ref.size, mime: ref.mime };
    },
    readFile: (cid) => files.read(cid),
    open,
    resolve,
    fillCard,
    generateStudioSite,
    loadTapeQuotes,
    publishArticle: async (input): Promise<ActionOutcome<StudioArticlePublicationOutcome>> => {
      await waitForLocalRead();
      await ensureStudioSlices();
      follow(reads.getSnapshot());

      const gSnap = garden.getSnapshot();
      if (!gSnap.handle || !gSnap.shown.kind || gSnap.shown.off) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: false,
            messageKey: "Publish your Garden site before publishing articles.",
            nextStep: "Set up your @handle and publish your site first. Your article draft stays saved privately on this device.",
          },
        };
      }
      if (!ctx.commandBus) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: false,
            messageKey: "Archive publishing service is unavailable.",
            nextStep: "Enable the Archive app on this device and retry garden.publishArticle.",
          },
        };
      }

      const matchedDraft = input.articleId ? studio.articles.find((a) => a.id === input.articleId) : undefined;
      if (input.articleId && !matchedDraft) {
        return {
          ok: false,
          error: {
            code: "not_found",
            field: "articleId",
            retryable: false,
            messageKey: "Article draft not found.",
            nextStep: "Check the Studio article draft ID and retry garden.publishArticle.",
          },
        };
      }

      const rawWork = (
        input.work?.trim() ||
        matchedDraft?.workId?.trim() ||
        (matchedDraft ? `article-${matchedDraft.id.replace(/[^A-Za-z0-9._-]/g, "-")}` : "")
      ).replace(/^work:/, "");
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{1,119}$/.test(rawWork)) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "work",
            retryable: false,
            messageKey: "Enter a valid article work ID.",
            nextStep: "Pass a stable work ID like article-my-post and retry garden.publishArticle.",
          },
        };
      }

      const requestedLang = (input.lang ?? matchedDraft?.lang ?? "en").trim();
      const lang = requestedLang === "" ? "en" : translationLang(requestedLang);
      const lockKey = `${rawWork}:${lang}`;
      if (publishingArticleLocks.has(lockKey)) {
        return {
          ok: false,
          error: {
            code: "conflict",
            retryable: false,
            messageKey: "This article is already being published.",
            nextStep: "Wait for the current publish request to finish.",
          },
        };
      }

      publishingArticleLocks.add(lockKey);
      try {
        const editionDraft = matchedDraft?.editions?.[lang];
        const useActiveDraftFields = !matchedDraft || (matchedDraft.lang ?? "en") === lang || !editionDraft;
        const rawTitle = input.title ?? (useActiveDraftFields ? matchedDraft?.title : editionDraft?.title) ?? "";
        const rawSummary = input.summary ?? (useActiveDraftFields ? matchedDraft?.summary : editionDraft?.summary) ?? "";
        const rawHtml = input.html ?? (useActiveDraftFields ? matchedDraft?.html : editionDraft?.html) ?? "";
        const rawCoverPath = input.coverPath ?? matchedDraft?.coverPath;

        const workRef = `work:${rawWork}`;
        const existingItem =
          gSnap.archiveMaterials.find((m) => m.ref === workRef || m.article?.workKey === workRef) ??
          (gSnap.hiddenMaterials ?? []).find((m) => m.ref === workRef || m.article?.workKey === workRef) ??
          gSnap.privateMaterials.find((m) => m.ref === workRef || m.article?.workKey === workRef);
        const existingPhotos = existingItem?.article?.photos ?? [];

        const dataUrlToPath = new Map<string, string>();
        for (const [p, u] of Object.entries(gSnap.studioMediaUrls)) {
          if (u) dataUrlToPath.set(u, p);
        }

        const preloadedImages = new Map<string, ResolvedEditorImage>();
        for (const [mediaPath, refVal] of Object.entries(studio.mediaFiles)) {
          const bytes = await files.read(refVal.hash).catch(() => undefined);
          if (!bytes || !refVal.mime.startsWith("image/")) continue;
          const dims = probeImageMeta(bytes);
          const info: ResolvedEditorImage = {
            cid: refVal.hash,
            mime: dims?.type ?? refVal.mime,
            size: bytes.byteLength,
            bytes,
            ...(dims ? { w: dims.w, h: dims.h } : {}),
          };
          preloadedImages.set(mediaPath, info);
          if (mediaPath.startsWith("/")) preloadedImages.set(`.${mediaPath}`, info);
        }
        for (const ph of existingPhotos) {
          const bytes = await files.read(ph.cid).catch(() => undefined);
          const dims = bytes ? probeImageMeta(bytes) : undefined;
          const info: ResolvedEditorImage = {
            cid: ph.cid,
            mime: dims?.type ?? ph.type,
            size: bytes?.byteLength ?? ph.size,
            ...(bytes ? { bytes } : {}),
            ...(dims ? { w: dims.w, h: dims.h } : {}),
            photo: ph.key,
            ...(ph.name ? { title: ph.name } : {}),
          };
          preloadedImages.set(`/.well-known/rasl/${ph.cid}`, info);
          preloadedImages.set(ph.cid, info);
        }

        const resolveEditorImage = (rawSrc: string): ResolvedEditorImage | undefined => {
          const cleanSrc = (dataUrlToPath.get(rawSrc) ?? rawSrc).split(/[?#]/, 1)[0]?.trim() ?? "";
          if (!cleanSrc) return undefined;
          const direct = preloadedImages.get(cleanSrc);
          if (direct) return direct;
          const normalized = cleanSrc.startsWith("./") ? cleanSrc.slice(1) : cleanSrc.startsWith("../") ? cleanSrc.slice(2) : cleanSrc;
          const byNormalized = preloadedImages.get(normalized);
          if (byNormalized) return byNormalized;
          const raslMatch = /^\/\.well-known\/rasl\/([A-Za-z0-9_-]+)$/.exec(normalized);
          if (raslMatch?.[1]) return preloadedImages.get(raslMatch[1]);
          return undefined;
        };

        const converted = htmlToManuscript({
          title: rawTitle,
          ...(input.subtitle !== undefined ? { subtitle: input.subtitle } : {}),
          summary: rawSummary,
          html: rawHtml,
          resolveImage: resolveEditorImage,
        });
        if (!converted.ok) {
          const problem = converted.problems[0] ?? "This article contains unsupported formatting.";
          return {
            ok: false,
            error: {
              code: "invalid",
              field: "html",
              retryable: false,
              messageKey: problem,
              nextStep: "Update the highlighted formatting in Studio and retry garden.publishArticle.",
            },
          };
        }

        let coverPayload:
          | { readonly cid?: string; readonly bytes?: Uint8Array; readonly type?: string; readonly w?: number; readonly h?: number }
          | undefined;
        if (rawCoverPath) {
          const resolvedCover = resolveEditorImage(rawCoverPath);
          if (!resolvedCover) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "coverPath",
                retryable: false,
                messageKey: "Cover image could not be found in Studio media.",
                nextStep: "Re-upload the cover image and retry garden.publishArticle.",
              },
            };
          }
          coverPayload = {
            cid: resolvedCover.cid,
            ...(resolvedCover.bytes ? { bytes: resolvedCover.bytes } : {}),
            type: resolvedCover.mime,
            ...(resolvedCover.w ? { w: resolvedCover.w } : {}),
            ...(resolvedCover.h ? { h: resolvedCover.h } : {}),
          };
        }

        const archiveRes = await ctx.commandBus.invoke("archive", "publishArticle", {
          work: rawWork,
          lang,
          title: converted.manuscript.title ?? rawTitle.trim(),
          ...(converted.manuscript.subtitle ? { subtitle: converted.manuscript.subtitle } : {}),
          about: converted.manuscript.lead ?? "",
          manuscript: JSON.stringify(converted.manuscript),
          ...(converted.figures.length > 0
            ? {
                figures: converted.figures.map((f) => ({
                  photo: f.photo,
                  cid: f.cid,
                  ...(f.bytes ? { bytes: f.bytes } : {}),
                  type: f.type,
                  ...(f.title ? { title: f.title } : {}),
                  ...(f.w ? { w: f.w } : {}),
                  ...(f.h ? { h: f.h } : {}),
                })),
              }
            : {}),
          ...(coverPayload ? { cover: coverPayload } : {}),
        });
        if (!archiveRes.ok) {
          return archiveRes as ActionOutcome<never>;
        }
        const arcData = archiveRes.data as {
          readonly id: string;
          readonly code: string;
          readonly work: string;
          readonly lang: string;
          readonly created: boolean;
          readonly pending: boolean;
          readonly publishedAt: number;
          readonly updatedAt: number;
          readonly href: string;
        };

        fresh = true;
        await load();
        const latestGarden = garden.getSnapshot();
        const activeHandle = latestGarden.handle || gSnap.handle;
        const ownerDid = me();
        const readable =
          ownerDid && activeHandle
            ? await credits.readPublicationArticle(ownerDid, activeHandle, arcData.code, lang)
            : ({ status: "not_found" } as const);
        const isPubliclyReadable = readable.status === "ok" && !arcData.pending;
        const slug =
          readable.status === "ok" ? readable.articleSlug : recordSlug(arcData.id, converted.manuscript.title ?? rawTitle.trim());
        const url = isPubliclyReadable ? `/@${activeHandle}/${slug}` : "";

        if (matchedDraft) {
          const targetId = matchedDraft.id;
          applyStudioUpdate((cur) => ({
            ...cur,
            articles: cur.articles.map((a) => {
              if (a.id !== targetId) return a;
              const nextRev = cur.rev + 1;
              const prevEditions = a.editions ?? {};
              return {
                ...a,
                workId: rawWork,
                publishedRev: nextRev,
                lastPublishedSlug: slug,
                lastPublishedAt: arcData.updatedAt,
                editions: {
                  ...prevEditions,
                  [lang]: {
                    title: rawTitle,
                    summary: rawSummary,
                    html: rawHtml,
                    publishedRev: nextRev,
                  },
                },
              };
            }),
          }));
          await studioWriting;
        }

        return {
          ok: true,
          data: {
            workId: rawWork,
            ...(matchedDraft ? { articleId: matchedDraft.id } : {}),
            lang: arcData.lang,
            code: arcData.code,
            slug,
            url,
            archiveHref: arcData.href,
            status: isPubliclyReadable ? "published" : "verifying",
            created: arcData.created,
            publishedAt: arcData.publishedAt,
            updatedAt: arcData.updatedAt,
          },
        };
      } finally {
        publishingArticleLocks.delete(lockKey);
      }
    },
    unpublishArticle: async (work) => {
      await waitForLocalRead();
      if (!ctx.commandBus) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: false,
            messageKey: "Archive publishing service is unavailable.",
            nextStep: "Enable the Archive app on this device and retry garden.unpublishArticle.",
          },
        };
      }
      const rawWork = work.trim().replace(/^work:/, "");
      if (!rawWork) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "work",
            retryable: false,
            messageKey: "Enter a valid article work ID.",
            nextStep: "Pass the standalone article work ID and retry garden.unpublishArticle.",
          },
        };
      }
      const res = await ctx.commandBus.invoke("archive", "remove", {
        id: `work:${rawWork}`,
        mode: "hide",
      });
      if (!res.ok) return res as ActionOutcome<never>;
      fresh = true;
      await load();
      return { ok: true, data: { workId: rawWork, hidden: true } };
    },
    republishArticle: async (work) => {
      await waitForLocalRead();
      const gSnap = garden.getSnapshot();
      if (!gSnap.handle || !gSnap.shown.kind || gSnap.shown.off) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: false,
            messageKey: "Publish your Garden site before publishing articles.",
            nextStep: "Publish your Garden site first, then retry garden.republishArticle.",
          },
        };
      }
      if (!ctx.commandBus) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: false,
            messageKey: "Archive publishing service is unavailable.",
            nextStep: "Enable the Archive app on this device and retry garden.republishArticle.",
          },
        };
      }
      const rawWork = work.trim().replace(/^work:/, "");
      if (!rawWork) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "work",
            retryable: false,
            messageKey: "Enter a valid article work ID.",
            nextStep: "Pass the standalone article work ID and retry garden.republishArticle.",
          },
        };
      }
      const res = await ctx.commandBus.invoke("archive", "remove", {
        id: `work:${rawWork}`,
        mode: "open",
      });
      if (!res.ok) return res as ActionOutcome<never>;
      const removedData = res.data as { readonly id?: string };
      fresh = true;
      await load();
      const latestGarden = garden.getSnapshot();
      const activeHandle = latestGarden.handle || gSnap.handle;
      const ownerDid = me();
      const shortCode = (removedData.id ?? "").slice(0, 10);
      const directory = ownerDid ? await credits.readPublicationDirectory(ownerDid) : undefined;
      const matchedRow = directory?.items.find(
        (it) => it.workRef === `work:${rawWork}` || (shortCode !== "" && it.articleSlug.endsWith(shortCode)),
      );
      const readable =
        ownerDid && activeHandle && matchedRow
          ? await credits.readPublicationArticle(ownerDid, activeHandle, matchedRow.articleSlug)
          : ({ status: "not_found" } as const);
      const isReadable = readable.status === "ok";
      return {
        ok: true,
        data: {
          workId: rawWork,
          hidden: false,
          status: isReadable ? "published" : "verifying",
          ...(readable.status === "ok" ? { slug: readable.articleSlug, url: `/@${activeHandle}/${readable.articleSlug}` } : {}),
        },
      };
    },
    loadArticleEdition: async (work, requestedLang): Promise<ActionOutcome<LoadedArticleEditionDraft>> => {
      await waitForLocalRead();
      await ensureStudioSlices();
      follow(reads.getSnapshot());
      say();
      const rawWork = work.trim().replace(/^work:/, "");
      const workRef = `work:${rawWork}`;
      const gSnap = garden.getSnapshot();
      const item =
        gSnap.archiveMaterials.find((m) => m.ref === workRef || m.article?.workKey === workRef) ??
        (gSnap.hiddenMaterials ?? []).find((m) => m.ref === workRef || m.article?.workKey === workRef) ??
        gSnap.privateMaterials.find((m) => m.ref === workRef || m.article?.workKey === workRef);
      if (!item?.article || item.article.articles.length === 0) {
        return {
          ok: false,
          error: {
            code: "not_found",
            field: "work",
            retryable: false,
            messageKey: "Article not found.",
            nextStep: "Check the work ID and retry garden.loadArticleEdition.",
          },
        };
      }
      const editions = item.article.articles;
      const availableLanguages = editions.map((e) => (e.lang.trim() === "" ? "en" : translationLang(e.lang.trim())));
      const normReq = requestedLang?.trim() ? translationLang(requestedLang.trim()) : undefined;
      const chosen =
        (normReq ? editions.find((e) => (e.lang.trim() === "" ? "en" : translationLang(e.lang.trim())) === normReq) : undefined) ??
        editions.find((e) => e.cid === item.fileCid) ??
        editions.find((e) => (e.lang.trim() === "" ? "en" : translationLang(e.lang.trim())) === "en") ??
        editions[0];
      if (!chosen) {
        return {
          ok: false,
          error: {
            code: "not_found",
            field: "lang",
            retryable: false,
            messageKey: "Article edition not found.",
            nextStep: "Choose one of the available edition languages.",
          },
        };
      }
      const bytes = await files.read(chosen.cid).catch(() => undefined);
      if (!bytes) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: true,
            messageKey: "Article content is still syncing.",
            nextStep: "Wait for file sync to finish and retry garden.loadArticleEdition.",
          },
        };
      }
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(new TextDecoder().decode(bytes));
      } catch {
        parsedJson = undefined;
      }
      const manuscript = cleanManuscript(parsedJson, 0);
      if (!manuscript) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: false,
            messageKey: "Stored article manuscript could not be read.",
            nextStep: "Republish the article from its original draft.",
          },
        };
      }
      const photos = item.article.photos ?? [];
      const converted = manuscriptToHtml(manuscript, (p) => {
        const cid = p.cid ?? (p.photo ? photos.find((ph) => ph.key === p.photo)?.cid : undefined);
        return cid ? `/.well-known/rasl/${cid}` : undefined;
      });
      const chosenLang = chosen.lang.trim() === "" ? "en" : translationLang(chosen.lang.trim());
      return {
        ok: true,
        data: {
          workId: rawWork,
          lang: chosenLang,
          availableLanguages,
          hidden: Boolean(item.article.hidden || item.source === "private"),
          title: converted.title || chosen.title || item.title,
          ...(converted.subtitle ? { subtitle: converted.subtitle } : {}),
          summary: converted.summary || chosen.about || "",
          html: converted.html || "<p></p>",
        },
      };
    },
  });

  return {
    sources: { draft: drafts, studio: studios, garden, guide, creditRevision: credits.revision },
    watchPortfolio: credits.watchPortfolio,
    readPublicationDirectory: credits.readPublicationDirectory,
    readPublicationArticle: credits.readPublicationArticle,
    commands,
    async change(fn, key) {
      change(fn, key);
    },
    async setHere(fn) {
      here = fn ?? (() => null);
    },
    undo: async (onWhere) => restore(past, future, onWhere),
    redo: async (onWhere) => restore(future, past, onWhere),
    async swapIn(next) {
      const got = draftFrom(next);
      if (!got) throw new Error("Can’t read this file.");
      swapIn(got);
    },
    async clearDraft() {
      const last = gardenPub();
      const mine = personOf(me());
      swapIn(
        last
          ? publishedDraft(last, mine)
          : template({ name: mine.card?.body.name ?? "", bio: mine.card?.body.bio ?? "" }, newId, null, words),
      );
    },
    async useVersion(id) {
      const old = mySite(id);
      if (!old || old.off) return false;
      swapIn({ ...publishedDraft(old, personOf(me())), pubRev: draft.pubRev, based: draft.based });
      return true;
    },
    async takeTheirs() {
      const pub = gardenPub();
      if (!pub) return;
      keep(past);
      future = [];
      lastKey = "";
      draft = publishedDraft(pub, personOf(me()));
      void persist();
      say();
    },
    async templateWords(next) {
      if (next.doing === words.doing && next.about === words.about) return;
      words = { doing: next.doing, about: next.about };
      if (kept || !untouched(draft)) return;
      draft = template(draft.profile, newId, null, words);
      say();
    },
    async setPref(key, value) {
      pref = { ...pref, [key]: value };
      say();
      await ctx.data.write(LOCAL, "pref", plainValue(pref) as ValueMap);
    },
    async startGuide() {
      unguided.add("editor");
      unguided.add("upload");
      guided();
    },
    async finishGuide(mode) {
      await ctx.data.write(LOCAL, GUIDE_KEYS[mode], { seen: true });
      unguided.delete(mode);
      guided();
    },

    async openStudio() {
      await waitForLocalRead();
      await ensureStudioSlices();
      await openPublishedSite().catch(() => undefined);
      await hydrateStudioMediaUrls();
      say();
    },
    async changeStudio(fn, key) {
      if (!opened) await loaded;
      applyStudioUpdate(fn, key);
    },
    studioUndo,
    studioRedo,

    load,
    async send() {
      await load();
      return true;
    },
    async imageFrom() {
      throw kitNotYet(NO_LINK_PICTURES);
    },
  };
}
