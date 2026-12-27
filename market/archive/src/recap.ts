import {
  type ActionOutcome,
  type AgentContribution,
  AgentList,
  type AppServices,
  ARCHIVE_TEXT_LIMIT,
  ArchiveCredits,
  type ArchivePublication,
  type ArchiveTextKind,
  archiveCreatorKey,
  archiveCreditsOf,
  archiveCreditUpdates,
  articleDelivery,
  articleImages,
  type CityView,
  CREATOR_ROLE_LABELS,
  type Creator,
  CreatorList,
  calendarFromHeld,
  classifyCreatorRole,
  cleanManuscript,
  compileManuscript,
  type DeckArticle,
  DeckArticles,
  type DeckMaterial,
  DeckMaterials,
  deliveryProgress,
  detectArticleLang,
  domainCalendarOf,
  type EditionTarget,
  editionProgress,
  eventCredits,
  eventHeldUnit,
  type FileMaterial,
  FileMaterials,
  type Happening,
  hashCommandInput,
  type Infer,
  type Item,
  isArchiveText,
  isCitySelfCredit,
  isCreatorDid,
  isRecapBold,
  isRecapReceipt,
  type Manuscript,
  type ManuscriptPara,
  Materials,
  manuscriptInlineMarkdown,
  manuscriptMarkdown,
  manuscriptSubtitle,
  normalizeArticleLang,
  normalizeManuscriptInline,
  type PublicationBlock,
  probeImageMeta,
  publicationBlocks,
  publicationBody,
  type RecapArticleItem,
  type RecapSource,
  type RecordType,
  recapArticles,
  recapBlockId,
  recapBoldHtml,
  recapDelivery,
  recapLinks,
  recapSource,
  recapSpeakerCredits,
  resolveRecapCredits,
  type Source,
  s,
  translationLang,
  v02FromHeld,
  validEditions,
  withInteraction,
} from "@pol/app-kit";
import { blobRef, utf8 } from "@pol/zu";

const POST_BLOCK_LIMIT = 360;

const deliverableBlobSchema = s.object({
  path: s.string(512),
  cid: s.string(200),
  mime: s.string(120),
  size: s.int(),
  alt: s.optional(s.string(1000)),
});

const archiveDeliverableSchema = s.object({
  id: s.text(200),
  kind: s.oneOf("post_article", "archive_batch", "bulletin_notice", "report", "plugin_actions"),
  title: s.string(500),
  summary: s.string(4000),
  body: s.string(500_000),
  createdAt: s.optional(s.int()),
  blobs: s.optional(s.array(deliverableBlobSchema, 120)),
});

export type ArchiveDeliverableInput = Infer<typeof archiveDeliverableSchema>;
type DeliverableBlobInput = Infer<typeof deliverableBlobSchema>;

const slideFigureSchema = s.object({
  slide: s.int(),
  cid: s.text(200),
  type: s.text(80),
  size: s.int(),
  w: s.int(),
  h: s.int(),
  bytes: s.optional(s.bytes(25 * 1024 * 1024)),
});

export interface ArchiveDeliverableCtx {
  readonly store: AppServices["store"];
  readonly files: AppServices["files"];
  readonly city: AppServices["city"];
  readonly "domain.events"?: Source<unknown> | Readonly<Record<string, Source<unknown>>> | undefined;
}

export const saveRecapArgs = withInteraction(
  s.object({
    lang: s.doc(s.text(35), "Language of the Recap"),
    editedWithAgent: s.optional(
      s.doc(s.boolean(), "Set true only if you edited this Recap with the assistant and want your DID publicly credited as Editor."),
    ),
    source: s.doc(s.text(400_000), "Verified RecapSource JSON payload"),
    deliverableId: s.doc(s.text(200), "Selected Recap deliverable identifier"),
    deliverables: s.doc(s.array(archiveDeliverableSchema, 40), "Reviewed Recap deliverables"),
    title: s.optional(s.doc(s.string(300), "Reviewed Recap headline")),
    lead: s.optional(s.doc(s.string(4000), "Reviewed Recap introduction")),
    speakers: s.optional(s.doc(s.array(s.text(160), 12), "Explicit speaker names or DIDs")),
    agent: s.optional(s.doc(AgentList, "Drafting agent attribution records")),
  }),
  {
    action: "publish",
    previewKind: "editorial",
    submitLabel: "Save to Archive",
    receiptRoute: "{href}",
    receiptLinkLabel: "Open Article",
    editorial: {
      titleField: "title",
      subtitleField: "lead",
      langField: "lang",
    },
    fields: {
      lang: { control: "text", maxLength: 35, label: "Language" },
      title: { control: "text", maxLength: 300, label: "Title" },
      lead: { control: "textarea", maxLength: 4000, label: "Summary" },
      editedWithAgent: { control: "boolean", label: "Credit as Editor" },
      source: { control: "hidden" },
      deliverableId: { control: "hidden" },
      deliverables: { control: "hidden" },
      speakers: { control: "hidden" },
      agent: { control: "hidden" },
    },
  },
);

export const savedRecapResult = s.object({
  id: s.text(64),
  code: s.text(64),
  channelId: s.text(64),
  href: s.text(512),
  created: s.boolean(),
  pending: s.boolean(),
  delivery: articleDelivery,
  articleCreated: s.boolean(),
  lang: s.text(35),
  sections: s.int(),
});

export type SaveRecapInput = Infer<typeof saveRecapArgs>;
export type SaveRecapResult = Infer<typeof savedRecapResult>;

export const inspectArchiveDeliverableArgs = s.object({
  deliverable: s.doc(archiveDeliverableSchema, "Assistant deliverable to inspect for Archive publication"),
});

export const inspectedArchiveDeliverable = s.object({
  inspection: s.object({
    standalone: s.boolean(),
    targetCount: s.int(),
    slidePages: s.array(s.int(), 80),
  }),
});

export type InspectArchiveDeliverableInput = Infer<typeof inspectArchiveDeliverableArgs>;
export type InspectArchiveDeliverableResult = Infer<typeof inspectedArchiveDeliverable>;

export const adoptArchiveDeliverableArgs = s.object({
  prefix: s.doc(s.text(80), "Deterministic target record key prefix"),
  recovering: s.optional(s.doc(s.boolean(), "Reconcile a previously interrupted write without issuing new records")),
  hasPrior: s.optional(s.doc(s.boolean(), "Reconcile against an existing legacy receipt")),
  priorKeys: s.optional(s.doc(s.array(s.text(200), 80), "Expected target keys from an existing receipt")),
  deliverable: s.doc(archiveDeliverableSchema, "Approved assistant deliverable to publish to Archive"),
  slideFigures: s.optional(s.doc(s.array(slideFigureSchema, 80), "Rendered presentation slide figures")),
  agent: s.optional(s.doc(AgentList, "Drafting agent attribution records")),
});

const adoptedKeys = {
  keys: s.array(s.text(200), 80),
  standalone: s.boolean(),
};
const adoption = s.object({
  ...adoptedKeys,
  delivery: s.optional(recapDelivery),
  pending: s.optional(s.boolean()),
});

export const adoptedArchiveDeliverable = {
  ...adoption,
  is: (value: unknown): value is Infer<typeof adoption> =>
    adoption.is(value) && (Object.keys(value).every((key) => Object.hasOwn(adoptedKeys, key)) || isRecapReceipt(value)),
};

export type AdoptArchiveDeliverableInput = Infer<typeof adoptArchiveDeliverableArgs>;
export type AdoptArchiveDeliverableResult = Infer<typeof adoptedArchiveDeliverable>;

interface Publication {
  readonly title: string;
  readonly lead: string;
  readonly lang: string;
  readonly text: string;
  readonly article: Manuscript;
  readonly blocks: readonly PublicationBlock[];
  readonly pages: readonly number[];
}

function reviewWriteOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "outcome_unknown",
      retryable: false,
      messageKey: "Check the destination before trying again.",
    },
  };
}

function writeConflictOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "conflict", retryable: false, messageKey: "The content has changed. Review the updated request." },
  };
}

function invalidPublicationOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: { code: "invalid", retryable: false, messageKey: "Check the manuscript length, headings and slide references before saving." },
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseBodyJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (isPlainRecord(parsed)) return parsed;
    if (Array.isArray(parsed)) return { actions: parsed };
    return undefined;
  } catch {
    return undefined;
  }
}

function parseRecapSourceInput(raw: string): RecapSource | undefined {
  const direct = recapSource(raw);
  if (direct) return direct;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed)) return undefined;
    return recapSource(JSON.stringify({ recap: parsed }));
  } catch {
    return undefined;
  }
}

function timestamp(label: string) {
  if (!/^\d{1,3}(?::[0-5]\d){1,2}$/.test(label)) return;
  return label.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000;
}

type Section = { title: string; slide: number; t: number; paragraphs: ManuscriptPara[] };

interface PromotedSlideFigure {
  readonly slide: number;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption: string;
}

interface CompiledRecap {
  readonly recording: string;
  readonly slides?: string;
  readonly cover?: string;
  readonly manuscript: Manuscript;
  readonly promotedSlides: readonly PromotedSlideFigure[];
}

function compileRecapArticle(source: RecapSource, story: RecapArticleItem, lang: string): CompiledRecap | undefined {
  const recording = source.from[0];
  const slidePicRef = source.pictures.find((p) => p.slide && p.slide > 0)?.ref;
  const slides = slidePicRef ?? (source.presentation || source.presentationFile ? source.from[1] : undefined);
  const title = story.title.trim().replace(/\s+/gu, " ");
  const hasAudioInput = Boolean(source.audio || source.parts?.length);
  if (
    !recording ||
    (hasAudioInput && !source.recordingParts?.length) ||
    (!source.transcript && !source.audio) ||
    !title ||
    title.length > 200
  )
    return;
  const sections: Section[] = [];
  const promotedBySlide = new Map<number, PromotedSlideFigure>();
  let cover: string | undefined;
  let lead = story.lead?.trim().replace(/\s+/gu, " ");
  let time = 0;
  const blobByCid = new Map((story.blobs ?? []).filter((b) => b.mime.startsWith("image/")).map((b) => [b.cid, b]));
  const blobCids = new Set(blobByCid.keys());
  const isSourceUrl = (value: string | undefined) => /^https?:\/\/\S+$/iu.test(value?.trim() ?? "");
  for (const [index, block] of story.blocks.entries()) {
    if (block.kind === "divider") continue;
    const inline = normalizeManuscriptInline(block.text ?? "", block.marks, block.links);
    const text = inline.text;
    if (text && text.length > 4000) return;
    const stamp = block.timeLabel !== undefined ? timestamp(block.timeLabel) : undefined;
    if (block.timeLabel !== undefined && (stamp === undefined || stamp > (source.durationMs ?? Infinity))) return;
    const picture =
      block.kind === "image"
        ? source.pictures.find((p) => p.cid === block.cid && (block.slide === undefined || block.slide === p.slide))
        : undefined;
    const promotedSlide =
      block.kind === "image" && !picture && block.cid && blobCids.has(block.cid) && block.slide !== undefined && block.slide >= 1
        ? block.slide
        : undefined;
    if (block.slide !== undefined && (block.slide < 1 || block.slide > Math.max(2000, source.slideCount ?? 2000))) return;
    if (block.kind === "image" && !picture && promotedSlide === undefined) return;
    if (picture?.slide && (!slides || picture.ref !== slides)) return;
    if (block.cover && picture && !picture.slide) {
      cover = picture.ref;
      continue;
    }
    if (
      !lead &&
      !inline.marks &&
      !inline.links &&
      block.kind === "paragraph" &&
      text &&
      !isSourceUrl(text) &&
      sections.length === 0 &&
      story.blocks
        .slice(index + 1)
        .some((next) => next.kind === "quote" || (next.kind === "paragraph" && Boolean(next.text?.trim()) && !isSourceUrl(next.text)))
    ) {
      lead = text;
      continue;
    }
    let section = sections.at(-1);
    if (block.kind === "heading" && text) {
      if (text.length > 200) return;
      const first = story.blocks.slice(index + 1).find((next) => next.kind !== "image" && next.kind !== "divider");
      const timed = first?.kind === "paragraph" || first?.kind === "quote" ? first : undefined;
      const slide = block.slide ?? timed?.slide;
      const at =
        stamp ??
        (timed?.timeLabel ? timestamp(timed.timeLabel) : undefined) ??
        (slide ? source.flips?.find((f) => f.page === slide)?.t : undefined);
      const before =
        section && sections.length === 1 && section.paragraphs.every((p) => p.kind === "figure") ? sections.pop()?.paragraphs : undefined;
      const isSub = block.level === 3 && Boolean(section);
      if (!isSub && (before || !section || section.paragraphs.some((p) => p.kind !== "figure"))) {
        time = at !== undefined && at >= time ? at : time;
        sections.push({ title: text, slide: slide ?? 0, t: time, paragraphs: before ?? [] });
      } else if (section) {
        section.paragraphs.push({ t: time, kind: "sub", text });
      }
      continue;
    }
    if (!section) {
      time = stamp ?? 0;
      section = { title: lang.startsWith("zh") ? "引言" : "Introduction", slide: block.slide ?? 0, t: time, paragraphs: [] };
      sections.push(section);
    }
    if (stamp !== undefined && stamp >= time) time = stamp;
    if (!section.slide && block.slide) section.slide = block.slide;
    if (picture || promotedSlide !== undefined) {
      const slideNum = picture?.slide ?? promotedSlide;
      if (!section.slide && slideNum) section.slide = slideNum;
      const caption = slideNum ? (block.caption?.trim().replace(/\s+/gu, " ") ?? "") : "";
      if (slideNum) {
        const image = picture ?? (block.cid ? blobByCid.get(block.cid) : undefined);
        const previous = promotedBySlide.get(slideNum);
        if (!image || (previous && previous.cid !== image.cid)) return;
        if (!previous)
          promotedBySlide.set(slideNum, {
            slide: slideNum,
            cid: image.cid,
            mime: image.mime,
            size: Number(image.size ?? block.size ?? 0),
            caption,
          });
        section.paragraphs.push({
          kind: "figure",
          text: caption,
          ...(block.alt ? { alt: block.alt } : {}),
          t: time,
          slide: slideNum,
          cid: image.cid,
          mime: image.mime,
        });
      } else if (picture) {
        section.paragraphs.push({
          kind: "figure",
          text: "",
          ...(block.alt ? { alt: block.alt } : {}),
          t: time,
          photo: recapBlockId(picture.ref),
          cid: picture.cid,
          mime: picture.mime,
        });
      }
    } else if (text) {
      section.paragraphs.push({
        ...inline,
        t: time,
        ...(block.kind === "quote"
          ? { kind: "quote" as const, ...(block.cite ? { cite: block.cite.trim().replace(/\s+/gu, " ") } : {}) }
          : {}),
      });
    }
  }
  if (!lead || !sections.length || sections.some((sec) => !sec.paragraphs.some((p) => p.kind !== "figure"))) return;
  const markdown = manuscriptMarkdown({ title, ...(story.subtitle ? { subtitle: story.subtitle } : {}), lead, sections });
  const check = compileManuscript(markdown);
  if (
    !check ||
    check.sections.length !== sections.length ||
    check.sections.some((sec, i) => sec.paragraphs.length !== sections[i]?.paragraphs.length)
  )
    return;
  return {
    recording,
    ...(slides ? { slides } : {}),
    ...(cover ? { cover } : {}),
    manuscript: {
      ...check,
      sections: check.sections.map((sec, i) => ({
        ...sec,
        paragraphs: sec.paragraphs.map((para, j) => {
          const original = sections[i]?.paragraphs[j];
          return original?.marks || original?.links || original?.kind === "figure" ? original : para;
        }),
      })),
    },
    promotedSlides: [...promotedBySlide.values()].sort((a, b) => a.slide - b.slide),
  };
}

async function resolveEventHappeningFromStore(
  store: AppServices["store"],
  view: CityView,
  cityDid: string,
  eventRef: string,
  sharedEvents?: Source<unknown> | Readonly<Record<string, Source<unknown>>>,
): Promise<Happening | undefined> {
  const shared = domainCalendarOf(sharedEvents);
  const sharedSnap = shared?.getSnapshot();
  if (sharedSnap?.ready) {
    const direct = sharedSnap.happenings.find((h) => h.ref === eventRef);
    if (direct) return direct;
  }
  const unit = eventHeldUnit(cityDid, "archive.recap-events");
  const slices = await Promise.all(unit.reads.map((q) => store.query(q)));
  const held = slices.flat();
  if (!held.length) return undefined;
  const v02 = v02FromHeld(held, cityDid);
  const target = v02.here(eventRef);
  return calendarFromHeld(held, view, v02).find((h) => h.ref === target || h.ref === eventRef);
}

export function buildRecapCreators(opts: {
  readonly view: CityView;
  readonly event?: Happening | undefined;
  readonly deckCreators?: readonly Creator[] | undefined;
  readonly explicitSpeakers?: readonly string[] | undefined;
}): readonly Creator[] {
  const { view, event, deckCreators, explicitSpeakers } = opts;
  const explicit = recapSpeakerCredits(explicitSpeakers, view);
  const performers = event && eventCredits(event.body.agenda ?? [], event.hosts ?? [event.host]).performer;
  const deck = deckCreators?.filter((person) => classifyCreatorRole(person.roleName) === "speaker");
  const resolved = resolveRecapCredits(
    explicit.length ? { creator: explicit } : {},
    deck?.length ? { creator: deck } : undefined,
    performers,
    view,
  );
  return CreatorList.is(resolved.creator) ? resolved.creator : [];
}

async function keepRecapImage(files: AppServices["files"] | undefined, cid: string, size: number) {
  if (!files) return;
  const bytes = await files.read(cid).catch(() => undefined);
  const dims = bytes && probeImageMeta(bytes);
  if (!bytes || !dims || (size > 0 && size !== bytes.length) || blobRef(bytes, dims.type).ref.toString() !== cid) return;
  const kept = await files.put(bytes, dims.type).catch(() => undefined);
  if (!kept || kept.cid !== cid || kept.ref.ref.toString() !== cid || kept.size !== bytes.length) return;
  return { cid, type: dims.type, size: kept.size, blob: kept.ref, w: dims.w, h: dims.h };
}

async function prepareRecapImages(
  compiled: CompiledRecap,
  files: AppServices["files"] | undefined,
  work: string,
  source: RecapSource,
  existingFiles: readonly Item<FileMaterial>[],
) {
  const coverInput = source.pictures.find((p) => p.ref === compiled.cover);
  if (compiled.cover && !coverInput) return;
  const images = new Map<string, NonNullable<DeckArticle["cover"]>>();
  for (const cid of new Set(articleImages(compiled.manuscript, coverInput?.cid))) {
    const picture = source.pictures.find((p) => p.cid === cid);
    const input = picture ?? compiled.promotedSlides.find((s) => s.cid === cid);
    if (!files || !input) return;
    const original = picture && !picture.slide && existingFiles.find((f) => `${f.by}~${f.key}` === picture.ref);
    if (original && (original.body.private || original.body.file.cid !== cid)) return;
    const image = await keepRecapImage(files, cid, input.size);
    if (!image) return;
    images.set(cid, image);
  }
  const figures = [];
  for (const fig of compiled.promotedSlides) {
    const image = images.get(fig.cid);
    if (!image) return;
    const { w, h, ...file } = image;
    const keyBase = `${work}-fig-${fig.slide}`;
    const occupied = existingFiles.some((f) => f.key === keyBase && (f.body.private || f.body.file.cid !== image.cid));
    const key = occupied ? `${work}-${recapBlockId(image.cid).slice(0, 16)}-fig-${fig.slide}` : keyBase;
    const body: FileMaterial = { kind: "image", title: (fig.caption || compiled.manuscript.title || "Figure").slice(0, 120), w, h, file };
    if (!FileMaterials.fits(body)) return;
    figures.push({ key, body });
  }
  const manuscript: Manuscript = {
    ...compiled.manuscript,
    sections: compiled.manuscript.sections.map((s) => ({
      ...s,
      paragraphs: s.paragraphs.map((p) => {
        const image = p.cid && images.get(p.cid);
        return image ? { ...p, w: image.w, h: image.h, mime: image.type } : p;
      }),
    })),
  };
  return { manuscript, figures, cover: coverInput && images.get(coverInput.cid) };
}

async function resolveCompiledRecapMetadata(opts: {
  readonly source: RecapSource;
  readonly compiled: CompiledRecap;
  readonly matchedSlideCount: number | undefined;
  readonly fallbackTitle: string;
  readonly explicitSpeakers: readonly string[] | undefined;
  readonly decks: readonly Item<DeckMaterial>[];
  readonly existingFiles: readonly Item<FileMaterial>[];
  readonly happening: Happening | undefined;
  readonly files: AppServices["files"] | undefined;
  readonly city: CityView;
}) {
  const { source, compiled, matchedSlideCount, decks, existingFiles, happening, files, city } = opts;
  if (compiled.slides && [...decks, ...existingFiles].some((item) => `${item.by}~${item.key}` === compiled.slides && item.body.private))
    return;
  const publicDecks = decks.filter((d) => d.body.private !== true);
  const matchedDeck =
    (compiled.slides ? publicDecks.find((d) => `${d.by}~${d.key}` === compiled.slides) : undefined) ??
    publicDecks.find(
      (d) =>
        d.body.event === source.event &&
        ((d.body.take !== undefined && d.body.take === compiled.recording) ||
          (source.presentation !== undefined && d.body.files[0]?.cid === source.presentation) ||
          (source.presentationFile !== undefined && d.body.files[0]?.cid === source.presentationFile.cid)),
    );

  const publicFiles = existingFiles.filter((f) => f.body.private !== true);
  const matchedSlideFile =
    (compiled.slides ? publicFiles.find((f) => `${f.by}~${f.key}` === compiled.slides)?.body.file : undefined) ??
    (source.presentationFile ? publicFiles.find((f) => f.body.file.cid === source.presentationFile?.cid)?.body.file : undefined) ??
    (source.presentation ? publicFiles.find((f) => f.body.file.cid === source.presentation)?.body.file : undefined);
  const resolvedSlides =
    matchedSlideFile ??
    (source.presentationFile
      ? {
          cid: source.presentationFile.cid,
          type: source.presentationFile.mime,
          size: source.presentationFile.size,
          ...(source.presentationFile.name ? { name: source.presentationFile.name } : {}),
        }
      : matchedDeck?.body.files.length === 1
        ? matchedDeck.body.files[0]
        : undefined);
  const hasSlides =
    Boolean(resolvedSlides) ||
    Boolean(matchedDeck) ||
    Boolean(source.presentation) ||
    source.pictures.some((p) => p.slide !== undefined && p.slide > 0) ||
    compiled.promotedSlides.length > 0;
  const maxReferencedSlide = compiled.manuscript.sections.reduce(
    (max, sec) => Math.max(max, sec.slide, ...sec.paragraphs.map((p) => p.slide ?? 0)),
    0,
  );
  const rawPages = Math.max(matchedSlideCount ?? 0, source.slideCount ?? 0, matchedDeck?.body.pages ?? 0, maxReferencedSlide);
  const resolvedPages = hasSlides && rawPages > 0 ? Math.min(rawPages, 2000) : undefined;

  const creator = buildRecapCreators({
    view: city,
    event: happening,
    deckCreators: matchedDeck?.body.creator,
    explicitSpeakers: opts.explicitSpeakers,
  });

  const work = `recap-${recapBlockId(`${source.event}\0${compiled.recording}`).slice(0, 32)}`;
  const prepared = await prepareRecapImages(compiled, files, work, source, existingFiles);
  if (!prepared) return;
  return {
    work,
    resolvedSlides,
    resolvedPages,
    resolvedCover: prepared.cover,
    creator,
    manuscript: prepared.manuscript,
    figures: prepared.figures,
  };
}

export async function saveArchiveRecap(ctx: ArchiveDeliverableCtx, input: SaveRecapInput): Promise<ActionOutcome<SaveRecapResult>> {
  const initialView = ctx.city.source.getSnapshot();
  const me = initialView.me ?? "";
  const city = initialView.did;
  if (!me || !city || initialView.closed !== undefined || !initialView.holders.coordinator.includes(me)) {
    return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Only coordinators can use Assistant." } };
  }
  const stillCoordinator = () => {
    const cur = ctx.city.source.getSnapshot();
    return cur.me === me && cur.did === city && cur.closed === undefined && cur.holders.coordinator.includes(me);
  };
  const edit = input.editedWithAgent === true;
  if (edit && (!isCreatorDid(me) || isCitySelfCredit({ did: me }, initialView))) return writeConflictOutcome();

  const source = parseRecapSourceInput(input.source);
  if (!source) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Choose a finished event Recap." } };
  }
  const hasAudioInput = Boolean(source.audio || source.parts?.length);
  if ((hasAudioInput && !source.recordingParts?.length) || (!source.transcript && !source.audio)) {
    return {
      ok: false,
      error: { code: "conflict", retryable: false, messageKey: "Refresh the event materials before adding this Recap." },
    };
  }

  const selected = input.deliverables.find((d) => d.id === input.deliverableId);
  if (!selected || selected.kind !== "post_article") return writeConflictOutcome();
  const parsedSelected = parseBodyJson(selected.body);
  const explicitLang =
    typeof parsedSelected?.lang === "string" && parsedSelected.lang.length <= 35 ? normalizeArticleLang(parsedSelected.lang) : undefined;
  const lang = translationLang(input.lang);
  if (explicitLang && translationLang(explicitLang) !== lang) return writeConflictOutcome();

  const articles = recapArticles(input.deliverables, source);
  const matched = articles?.find((a) => a.deliverableId === input.deliverableId);
  if (!articles || !matched) return writeConflictOutcome();

  const parsedPreview = previewPostArticleForArchive(selected);
  if (!parsedPreview) return writeConflictOutcome();
  const effectiveTitle = input.title ?? parsedPreview.title;
  const effectiveLead = input.lead ?? parsedPreview.lead;

  const compiled = compileRecapArticle(source, { ...matched, title: effectiveTitle, lead: effectiveLead }, lang);
  if (!compiled) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Check the Recap, slide numbers and recording times." } };
  }

  const cityView = ctx.city.source.getSnapshot();
  const [decks, existingFiles, existingArticles, happening] = await Promise.all([
    DeckMaterials.list(ctx.store, { to: city }),
    FileMaterials.list(ctx.store, { to: city }),
    DeckArticles.list(ctx.store, { to: city, by: me }),
    resolveEventHappeningFromStore(ctx.store, cityView, city, source.event, ctx["domain.events"]),
  ]);

  const explicitSpeakers = input.speakers ?? extractDeliverableSpeakers(parsedSelected);
  const prepared = await resolveCompiledRecapMetadata({
    source,
    compiled,
    matchedSlideCount: matched.slideCount,
    fallbackTitle: effectiveTitle,
    explicitSpeakers,
    decks,
    existingFiles,
    happening,
    files: ctx.files,
    city: cityView,
  });

  if (!prepared)
    return { ok: false, error: { code: "invalid", retryable: true, messageKey: "Refresh the event materials before adding this Recap." } };
  const { work, resolvedSlides, resolvedPages, resolvedCover, creator, manuscript, figures } = prepared;
  const key = `${work}:${lang}`;
  const existing = existingArticles.find((a) => a.key === key);
  const fromList = [...new Set([...source.from, ...figures.map((fig) => `${me}~${fig.key}`)])];
  if (fromList.length > 60) return invalidPublicationOutcome();
  const kept = await storeArticleJson(ctx.files, lang, manuscript);
  if (!kept) return reviewWriteOutcome();

  const contribution: AgentContribution = input.agent?.[0] ?? { name: "Demos", roleName: "Drafting" };
  const repeated =
    existing?.body.file === kept.cid &&
    existing.body.cover?.cid === resolvedCover?.cid &&
    existing.body.from?.length === fromList.length &&
    existing.body.from.every((ref, i) => ref === fromList[i])
      ? existing
      : undefined;
  let prior = repeated && archiveCreditsOf(repeated.body);
  if (existing && (!repeated || edit)) {
    const ref = `${existing.by}~${existing.key}`;
    const rows = await ArchiveCredits.list(ctx.store, { to: city, key: archiveCreatorKey(ref, true) });
    const update = archiveCreditUpdates(rows)(ref, (by) => by === me || cityView.holders.coordinator.includes(by), existing);
    if (edit && update && !rows.some((row) => row.cid === update.cid && row.by === me)) return writeConflictOutcome();
    const original = archiveCreditsOf(existing.body);
    prior = update?.credits ?? { ...original, ...(!original.creator?.length && creator.length ? { creator: [...creator] } : {}) };
  }
  const contributor = [...(prior?.contributor ?? [])];
  if (edit && !contributor.some((c) => c.did === me && c.roleName === CREATOR_ROLE_LABELS.editor)) {
    contributor.push({ did: me, roleName: CREATOR_ROLE_LABELS.editor });
  }
  const agentCredits = [...(prior?.agent ?? [])];
  const current = agentCredits.findIndex(
    (a) =>
      a.name === contribution.name &&
      a.roleName === contribution.roleName &&
      a.model === contribution.model &&
      a.operator?.did === contribution.operator?.did,
  );
  const savedCredit = agentCredits[current];
  if (!savedCredit) agentCredits.push(edit ? { ...contribution, with: [me] } : contribution);
  else if (edit && !savedCredit.with?.includes(me)) {
    agentCredits[current] = { ...savedCredit, with: [...(savedCredit.with ?? []), me] };
  }
  const articleBody: DeckArticle = {
    kind: "recap",
    work,
    title: (compiled.manuscript.title ?? effectiveTitle).slice(0, 300),
    ...(compiled.manuscript.lead ? { about: compiled.manuscript.lead.slice(0, 1000) } : {}),
    event: source.event,
    from: fromList,
    ...(resolvedSlides ? { slides: resolvedSlides } : {}),
    ...(resolvedPages !== undefined ? { pages: resolvedPages } : {}),
    ...(resolvedCover ? { cover: resolvedCover } : {}),
    ...(prior ?? (creator.length > 0 ? { creator: [...creator] } : {})),
    ...(contributor.length ? { contributor } : {}),
    agent: agentCredits,
    lang,
    file: kept.cid,
    size: kept.size,
    blob: kept.blob,
  };
  if (!DeckArticles.fits(articleBody)) return reviewWriteOutcome();
  if (!stillCoordinator()) return writeConflictOutcome();

  try {
    for (const fig of figures) {
      if (existingFiles.some((item) => item.by === me && item.key === fig.key && item.body.file.cid === fig.body.file.cid)) continue;
      await FileMaterials.put(ctx.store, { key: fig.key, to: city, body: fig.body });
    }
    if (!repeated || edit) await DeckArticles.put(ctx.store, { key, to: city, body: articleBody });
  } catch {
    return reviewWriteOutcome();
  }

  const written = (await ctx.store.query({ type: DeckArticles.type, by: me, key, to: city, limit: 1 }))[0];
  const delivery = await deliveryProgress(
    ctx.files,
    kept.cid,
    articleImages(manuscript, resolvedCover?.cid),
    !written || written.pending === true,
  );
  const created = !repeated;
  const id = recapBlockId(`work:${work}`);
  const code = id.slice(0, 10);
  const saved: SaveRecapResult = {
    id,
    code,
    channelId: recapBlockId(source.event),
    href: `/archive/b/${code}?article=${lang}`,
    created,
    pending: true,
    delivery,
    articleCreated: created,
    lang,
    sections: compiled.manuscript.sections.length,
  };
  if (!savedRecapResult.is(saved) || !stillCoordinator()) return reviewWriteOutcome();
  return { ok: true, data: saved };
}

function extractDeliverableSpeakers(parsed: Record<string, unknown> | undefined): readonly string[] | undefined {
  if (typeof parsed?.speaker === "string" && parsed.speaker.trim()) {
    return [parsed.speaker.trim().slice(0, 160)];
  }
  if (Array.isArray(parsed?.speakers)) {
    const list = parsed.speakers
      .filter((s): s is string => typeof s === "string" && s.trim() !== "")
      .map((s) => s.trim().slice(0, 160))
      .slice(0, 12);
    return list.length > 0 ? list : undefined;
  }
  return undefined;
}

function archiveEntries(body: Record<string, unknown>): readonly unknown[] | undefined {
  if (!("markdown" in body)) return Array.isArray(body.items) ? body.items : undefined;
  if (
    typeof body.markdown !== "string" ||
    !body.markdown.trim() ||
    !Object.entries(body).every(([key, value]) => ["title", "lead", "lang", "markdown"].includes(key) && typeof value === "string")
  )
    return undefined;
  return [{ kind: "text", title: body.title, text: body.markdown }];
}

interface ArchiveBatchPreviewItem {
  readonly itemKind: "link" | ArchiveTextKind;
  readonly title: string;
  readonly url?: string;
  readonly text?: string;
  readonly about?: string;
  readonly desc?: string;
  readonly tags: readonly string[];
}

function previewArchiveBatch(d: ArchiveDeliverableInput) {
  const parsed = parseBodyJson(d.body);
  const items: ArchiveBatchPreviewItem[] = [];
  const rawItems = parsed ? (archiveEntries(parsed) ?? [parsed]) : [];
  for (const entry of rawItems) {
    if (!isPlainRecord(entry)) continue;
    const url = typeof entry.url === "string" && /^https?:\/\//i.test(entry.url.trim()) ? entry.url.trim() : undefined;
    const itemKind =
      typeof entry.kind === "string" && isArchiveText(entry.kind)
        ? entry.kind
        : entry.kind === "link" || url !== undefined
          ? "link"
          : "text";
    const title = (typeof entry.title === "string" && entry.title.trim() ? entry.title.trim() : d.title).slice(0, 120);
    const text = typeof entry.text === "string" && entry.text.trim() ? entry.text : undefined;
    const about = typeof entry.about === "string" && entry.about.trim() ? entry.about.trim() : undefined;
    const desc = typeof entry.desc === "string" && entry.desc.trim() ? entry.desc.trim() : undefined;
    const tags = Array.isArray(entry.tags)
      ? entry.tags
          .filter((t): t is string => typeof t === "string" && t.trim() !== "")
          .map((t) => t.trim().slice(0, 40))
          .slice(0, 12)
      : [];
    items.push({
      itemKind,
      title,
      ...(url ? { url } : {}),
      ...(text ? { text } : {}),
      ...(about ? { about } : {}),
      ...(desc ? { desc } : {}),
      tags,
    });
  }
  if (items.length === 0) {
    items.push({
      itemKind: "text",
      title: d.title.slice(0, 120) || "Untitled Text",
      text: d.body.trim() ? d.body : d.summary,
      tags: [],
    });
  }
  const only = items.length === 1 ? items[0] : undefined;
  return {
    items,
    ...(only?.itemKind === "text" && only.text && !only.url && only.title === d.title.slice(0, 120) ? { manuscript: only.text } : {}),
    ...(typeof parsed?.lead === "string" ? { lead: parsed.lead } : {}),
    ...(typeof parsed?.lang === "string" ? { lang: parsed.lang } : {}),
  };
}

const HTML_ENTITY_TABLE: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
};

function decodeHtmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return HTML_ENTITY_TABLE[code.toLowerCase()] ?? whole;
  });
}

function htmlToPlainText(rawHtml: string): string {
  const stripped = rawHtml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<(?:script|style|iframe|object|embed|svg|math|template|noscript)\b[^>]*\/?>/gi, "")
    .trim();
  if (!stripped) return "";
  const inlineText = (segment: string) => decodeHtmlEntities(segment.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, ""));
  const out: string[] = [];
  const blockRe = /<(ul|ol|p)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let lastIdx = 0;
  for (const m of stripped.matchAll(blockRe)) {
    const idx = m.index ?? 0;
    if (idx > lastIdx) {
      const loose = inlineText(stripped.slice(lastIdx, idx)).trim();
      if (loose) out.push(loose);
    }
    lastIdx = idx + m[0].length;
    const tag = (m[1] ?? "").toLowerCase();
    const inner = m[2] ?? "";
    if (tag === "ul" || tag === "ol") {
      const items: string[] = [];
      let itemIdx = 0;
      for (const li of inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)) {
        const text = inlineText(li[1] ?? "").trim();
        if (text) items.push(`${tag === "ol" ? `${++itemIdx}.` : "-"} ${text}`);
      }
      if (items.length > 0) out.push(items.join("\n"));
    } else {
      const pText = inlineText(inner).trim();
      if (pText) out.push(pText);
    }
  }
  if (lastIdx < stripped.length) {
    const tail = inlineText(stripped.slice(lastIdx)).trim();
    if (tail) out.push(tail);
  }
  return out.join("\n\n");
}

function normalizePreviewBlobPath(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("image:")) return `image:${trimmed.slice(6).trim()}`;
  return trimmed.replace(/^\/workspace\/+/, "").replace(/^(?:\.\/)+/, "");
}

function findBlobRef(raw: Record<string, unknown>, blobs: readonly DeliverableBlobInput[]): DeliverableBlobInput | undefined {
  const media = isPlainRecord(raw.media) ? raw.media : undefined;
  const cid = typeof raw.cid === "string" ? raw.cid.trim() : typeof media?.cid === "string" ? media.cid.trim() : "";
  const rawPath =
    typeof raw.src === "string" && raw.src.trim() !== ""
      ? raw.src.trim()
      : typeof raw.mediaPath === "string" && raw.mediaPath.trim() !== ""
        ? raw.mediaPath.trim()
        : typeof raw.path === "string"
          ? raw.path.trim()
          : "";
  const path = rawPath !== "" ? normalizePreviewBlobPath(rawPath) : "";
  if (cid !== "") {
    const matched = blobs.find((b) => b.cid === cid);
    if (matched) return matched;
    const mime = typeof raw.mime === "string" ? raw.mime : typeof media?.mime === "string" ? media.mime : "image/png";
    const size = typeof raw.size === "number" ? raw.size : typeof media?.size === "number" ? media.size : 0;
    const alt = typeof raw.alt === "string" ? raw.alt : typeof media?.alt === "string" ? media.alt : undefined;
    return { path: path || cid, cid, mime, size, ...(alt ? { alt } : {}) };
  }
  if (path !== "") {
    return blobs.find((b) => {
      const bNorm = normalizePreviewBlobPath(b.path);
      return bNorm === path || (!path.startsWith("image:") && bNorm.endsWith(`/${path}`));
    });
  }
  return undefined;
}

interface ArchivePostArticleBlock {
  readonly kind: "heading" | "paragraph" | "quote" | "image" | "divider";
  readonly text?: string;
  readonly marks?: ManuscriptPara["marks"];
  readonly links?: ManuscriptPara["links"];
  readonly level?: 2 | 3;
  readonly cite?: string;
  readonly caption?: string;
  readonly slide?: number;
  readonly cover?: boolean;
  readonly timeLabel?: string;
  readonly blob?: DeliverableBlobInput;
}

function paragraphsToBlocks(text: string): ArchivePostArticleBlock[] {
  const out: ArchivePostArticleBlock[] = [];
  for (const rawChunk of text.split(/\n{2,}/)) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    if (chunk.startsWith("### ")) out.push({ kind: "heading", level: 3, text: chunk.slice(4).trim() });
    else if (chunk.startsWith("## ")) out.push({ kind: "heading", level: 2, text: chunk.slice(3).trim() });
    else if (chunk.startsWith("# ")) out.push({ kind: "heading", level: 2, text: chunk.slice(2).trim() });
    else if (chunk.startsWith("> ")) out.push({ kind: "quote", text: chunk.replace(/^>\s?/gm, "").trim() });
    else out.push({ kind: "paragraph", text: chunk });
  }
  return out;
}

function markdownToPostBlocks(
  markdown: string,
  blobs: readonly DeliverableBlobInput[],
  usedCids: Set<string>,
  isRecapBody: boolean,
): ArchivePostArticleBlock[] {
  const chunks: string[] = [];
  let cur: string[] = [];
  let inFence = false;
  for (const line of markdown.split(/\r?\n/)) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      cur.push(line);
      continue;
    }
    if (!inFence && line.trim() === "") {
      if (cur.length > 0) {
        chunks.push(cur.join("\n"));
        cur = [];
      }
      continue;
    }
    cur.push(line);
  }
  if (cur.length > 0) chunks.push(cur.join("\n"));

  const out: ArchivePostArticleBlock[] = [];
  for (const rawChunk of chunks) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    if (/^(?:---|\*\*\*|___)\s*$/.test(chunk)) {
      out.push({ kind: "divider" });
      continue;
    }
    const h3 = /^###\s+(.+)$/.exec(chunk);
    if (h3?.[1] && !chunk.includes("\n")) {
      out.push({ kind: "heading", level: 3, text: h3[1].trim() });
      continue;
    }
    const h2 = /^#{1,2}\s+(.+)$/.exec(chunk);
    if (h2?.[1] && !chunk.includes("\n")) {
      out.push({ kind: "heading", level: 2, text: h2[1].trim() });
      continue;
    }
    const imgMatch = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)\s*$/.exec(chunk);
    if (imgMatch) {
      const cleanAlt = (imgMatch[1] ?? "").trim().slice(0, 1000);
      const rawSrc = (imgMatch[2] ?? "").trim();
      const explicitCaption = imgMatch[3]?.trim();
      const cidMatch = /^(?:\/\.well-known\/rasl\/|cid:)([a-z0-9_-]+)$/i.exec(rawSrc);
      const blob = findBlobRef(
        cidMatch?.[1]
          ? { cid: cidMatch[1], ...(cleanAlt ? { alt: cleanAlt } : {}) }
          : { src: rawSrc, ...(cleanAlt ? { alt: cleanAlt } : {}) },
        blobs,
      );
      if (blob) {
        const slideMatch = /(?:^|\/)slide-0*(\d+)\.(?:png|jpe?g|webp)$/i.exec(blob.path);
        const slide = slideMatch?.[1] ? Number(slideMatch[1]) : undefined;
        const validSlide = slide && Number.isSafeInteger(slide) && slide > 0 ? slide : undefined;
        const isRoomPhoto = isRecapBody && !validSlide;
        const caption = isRoomPhoto ? undefined : explicitCaption || (!isRecapBody ? cleanAlt || blob.alt : undefined);
        usedCids.add(blob.cid);
        out.push({
          kind: "image",
          ...(validSlide ? { slide: validSlide } : {}),
          ...(caption ? { caption } : {}),
          blob: cleanAlt ? { ...blob, alt: cleanAlt } : blob,
        });
      }
      continue;
    }
    if (chunk.split("\n").every((l) => /^\s*>\s?/.test(l))) {
      const quoteLines = chunk
        .split("\n")
        .map((l) => l.replace(/^\s*>\s?/, "").trim())
        .filter(Boolean);
      let cite: string | undefined;
      const lastLine = quoteLines[quoteLines.length - 1] ?? "";
      const citeMatch = /^(?:—|--|-)\s+(.+)$/.exec(lastLine);
      if (citeMatch?.[1] && quoteLines.length > 1) {
        cite = citeMatch[1].trim();
        quoteLines.pop();
      }
      const quoteText = quoteLines.join("\n").trim();
      if (quoteText) {
        out.push({ kind: "quote", text: quoteText, ...(cite ? { cite } : {}) });
      }
      continue;
    }
    out.push({ kind: "paragraph", text: chunk });
  }
  return out;
}

function previewPostArticleForArchive(d: ArchiveDeliverableInput) {
  if (d.kind !== "post_article") return undefined;
  const parsed = parseBodyJson(d.body);
  const title = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 300);
  const transcriptSlides =
    parsed?.edition === "manuscript" &&
    parsed.verbatim === true &&
    typeof parsed.slideCount === "number" &&
    Number.isSafeInteger(parsed.slideCount) &&
    parsed.slideCount > 0
      ? parsed.slideCount
      : undefined;
  const isRecapBody = parsed?.workKind === "recap" || Boolean(recapSource(d.body));
  const summary = transcriptSlides || isRecapBody || d.summary.trim() === title.trim() ? "" : d.summary;
  const explicitLead = typeof parsed?.lead === "string" ? parsed.lead.trim() : "";
  const usedSummaryAsLead = !explicitLead && Boolean(summary.trim());
  const subtitle = manuscriptSubtitle(parsed?.subtitle, title, explicitLead);
  const lead = (explicitLead || (summary.trim() === subtitle ? "" : summary)).slice(0, 2000);
  const blocks: ArchivePostArticleBlock[] = [];
  const usedCids = new Set<string>();
  const blobs = d.blobs ?? [];

  if (Array.isArray(parsed?.blocks)) {
    for (const item of parsed.blocks) {
      if (!isPlainRecord(item)) continue;
      const kind = item.kind;
      const timeLabel = typeof item.timeLabel === "string" && /^\d{1,4}:\d\d(?::\d\d)?$/.test(item.timeLabel) ? item.timeLabel : undefined;
      if (kind === "divider") {
        blocks.push({ kind: "divider" });
        continue;
      }
      if (kind === "image") {
        const blob = findBlobRef(item, blobs);
        if (!blob) continue;
        const slide = typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? item.slide : undefined;
        const alt = typeof item.alt === "string" ? item.alt.trim().slice(0, 1000) : "";
        const isRoomPhoto = isRecapBody && !slide;
        const caption = isRoomPhoto
          ? undefined
          : typeof item.caption === "string" && item.caption.trim()
            ? item.caption.trim()
            : isRecapBody
              ? undefined
              : blob.alt;
        usedCids.add(blob.cid);
        blocks.push({
          kind: "image",
          ...(slide ? { slide } : {}),
          ...(typeof item.cover === "boolean" ? { cover: item.cover } : {}),
          ...(timeLabel ? { timeLabel } : {}),
          ...(caption ? { caption } : {}),
          blob: alt ? { ...blob, alt } : blob,
        });
        continue;
      }
      if (kind === "heading" || kind === "paragraph" || kind === "quote") {
        const rawText = typeof item.text === "string" ? item.text : "";
        const marks = kind === "paragraph" && isRecapBold(rawText, item.marks) ? item.marks : undefined;
        const links = kind !== "heading" && recapLinks.is(item.links) ? item.links : undefined;
        const explicitText = marks || links ? rawText : rawText.trim();
        const rawHtml = recapBoldHtml(rawText, marks) ?? (typeof item.html === "string" ? item.html.trim() : undefined);
        const text = explicitText || (rawHtml ? htmlToPlainText(rawHtml) : "");
        if (!text) continue;
        const level = item.level === 3 ? 3 : 2;
        const cite = typeof item.cite === "string" && item.cite.trim() ? item.cite.trim() : undefined;
        blocks.push({
          kind,
          text,
          ...(marks ? { marks } : {}),
          ...(links ? { links } : {}),
          ...(kind === "heading" ? { level } : {}),
          ...(kind === "quote" && cite ? { cite } : {}),
          ...(typeof item.slide === "number" && Number.isSafeInteger(item.slide) && item.slide > 0 ? { slide: item.slide } : {}),
          ...(kind !== "heading" && timeLabel ? { timeLabel } : {}),
        });
      }
    }
  } else if (typeof parsed?.markdown === "string" && parsed.markdown.trim()) {
    blocks.push(...markdownToPostBlocks(parsed.markdown, blobs, usedCids, isRecapBody));
  } else if (typeof parsed?.html === "string" && parsed.html.trim()) {
    const plain = htmlToPlainText(parsed.html);
    if (plain) blocks.push({ kind: "paragraph", text: plain });
  } else if (typeof parsed?.text === "string" && parsed.text.trim()) {
    blocks.push(...paragraphsToBlocks(parsed.text));
  } else if (d.body.trim() && !parsed) {
    blocks.push(...paragraphsToBlocks(d.body));
  }

  if (!Array.isArray(parsed?.blocks) && typeof parsed?.markdown !== "string") {
    for (const blob of blobs) {
      if (!usedCids.has(blob.cid) && blob.mime.startsWith("image/")) {
        blocks.push({
          kind: "image",
          blob,
          ...(blob.alt ? { caption: blob.alt } : {}),
        });
      }
    }
  }

  if (!isRecapBody && blocks.length === 0 && !usedSummaryAsLead && d.summary.trim()) {
    blocks.push({ kind: "paragraph", text: d.summary.trim() });
  }

  let finalLead = lead;
  const firstBlock = blocks[0];
  if (
    !isRecapBody &&
    finalLead.trim() !== "" &&
    firstBlock?.kind === "paragraph" &&
    firstBlock.text !== undefined &&
    firstBlock.text.trim() !== "" &&
    firstBlock.text.trim().replace(/\s+/gu, " ") === finalLead.trim().replace(/\s+/gu, " ")
  ) {
    if (blocks.length === 1 || !explicitLead) finalLead = "";
    else if (!firstBlock.marks && !firstBlock.links && !firstBlock.timeLabel) blocks.shift();
  }

  return {
    title,
    ...(subtitle && subtitle !== finalLead ? { subtitle } : {}),
    lead: finalLead,
    blocks,
  };
}

const figureRef = /!\[[^\n]*?\]\((?:slide|photo):/g;
const chapterCue = /^##\s+.+?\s+@\d{1,3}(?::\d{2}){1,2}(?:\s+#\d+)?\s*$/m;

function publicationFor(draft: ArchiveDeliverableInput): Publication | null | undefined {
  if (draft.kind !== "archive_batch") return;
  const preview = previewArchiveBatch(draft);
  if (!preview.manuscript) return;
  const markdown = preview.manuscript;
  const references = markdown.match(figureRef)?.length ?? 0;
  if (!references && !chapterCue.test(markdown)) return;
  const article = compileManuscript(markdown, { forPublication: true });
  if (!article) return null;
  const title = article.title || draft.title;
  const lead = (article.lead || preview.lead?.trim() || "").replace(/^\[\d{1,3}(?::\d{2}){1,2}\]\s+/, "");
  const blocks = publicationBlocks(article);
  const images = blocks.filter((b) => b.kind === "image");
  const pages = [...new Set(images.flatMap((b) => (b.slide ? [b.slide] : [])))];
  if (
    references !== images.length ||
    images.some((b) => !b.slide || (b.caption?.length ?? 0) > 400) ||
    pages.length > 80 ||
    lead.length > 2000 ||
    blocks.some((b) => (b.html?.length ?? 0) > 12000 || (b.text?.length ?? 0) > 5000)
  )
    return null;
  const lang = detectArticleLang(blocks, lead, preview.lang);
  return { title, lead: lead === title ? "" : lead, lang, article, blocks, text: publicationBody(article), pages };
}

function isSlideImageMime(mime: string): boolean {
  const normalized = mime.trim().toLowerCase();
  return (
    normalized.startsWith("image/") ||
    normalized === "image/svg+xml" ||
    normalized === "image/png" ||
    normalized === "image/jpeg" ||
    normalized === "image/webp"
  );
}

interface StandalonePostArticleSpec {
  readonly workKind: "recap" | "article";
  readonly work?: string;
  readonly eventRef?: string;
  readonly speakers?: readonly string[];
  readonly recapSource?: RecapSource;
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly lang: string;
  readonly coverIndex?: number;
  readonly images: readonly {
    readonly index: number;
    readonly cid: string;
    readonly mime: string;
    readonly size: number;
    readonly caption: string;
    readonly slide?: number;
  }[];
  readonly sections: readonly {
    readonly title: string;
    readonly paragraphs: readonly (
      | {
          readonly kind?: "sub" | "quote";
          readonly text: string;
          readonly marks?: ManuscriptPara["marks"];
          readonly links?: ManuscriptPara["links"];
          readonly cite?: string;
        }
      | { readonly kind: "figure"; readonly text: string; readonly imageIndex: number; readonly alt?: string }
    )[];
  }[];
}

interface StandalonePostArticleBundle {
  readonly workKind: "recap" | "article";
  readonly work?: string;
  readonly isMultiEdition: boolean;
  readonly editions: readonly StandalonePostArticleSpec[];
}

interface SharedPostImage {
  readonly sharedIndex: number;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly caption: string;
  readonly slide?: number;
}

function sanitizeWorkSlug(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw
    .trim()
    .replace(/^work:/i, "")
    .toLowerCase();
  const slug = trimmed
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-_]+$/, "");
  if (slug.length < 2) return undefined;
  return slug.slice(0, 80);
}

function resolveStandaloneWorkId(
  rawWork: string | undefined,
  workKind: "recap" | "article",
  prefix: string,
): { readonly workId: string; readonly hasExplicitWork: boolean } {
  const kindPrefix = workKind === "recap" ? "recap-" : "article-";
  const fallback = `${kindPrefix}${prefix.slice(6)}`;
  const slug = sanitizeWorkSlug(rawWork);
  if (!slug) return { workId: fallback, hasExplicitWork: false };
  const withPrefix = slug.startsWith(kindPrefix) && slug.length > kindPrefix.length ? slug : `${kindPrefix}${slug}`;
  const trimmed = withPrefix.slice(0, 80).replace(/[-_]+$/, "");
  if (!/^[a-z0-9][a-z0-9_-]{1,79}$/.test(trimmed) || trimmed === workKind) {
    return { workId: fallback, hasExplicitWork: false };
  }
  return { workId: trimmed, hasExplicitWork: true };
}

function collectSharedPostImages(editions: readonly StandalonePostArticleSpec[]): SharedPostImage[] {
  const shared: SharedPostImage[] = [];
  const indexByCid = new Map<string, number>();
  for (const ed of editions) {
    for (const img of ed.images) {
      const existingIdx = indexByCid.get(img.cid);
      if (existingIdx !== undefined) {
        const existing = shared[existingIdx];
        if (existing && existing.slide === undefined && img.slide !== undefined) {
          shared[existingIdx] = { ...existing, slide: img.slide };
        }
        continue;
      }
      const nextIdx = shared.length;
      indexByCid.set(img.cid, nextIdx);
      shared.push({
        sharedIndex: nextIdx,
        cid: img.cid,
        mime: img.mime,
        size: img.size,
        caption: img.caption,
        ...(img.slide !== undefined ? { slide: img.slide } : {}),
      });
    }
  }
  return shared;
}

function assignFigureNumbers(images: readonly SharedPostImage[]): Map<string, number> {
  const numByCid = new Map<string, number>();
  const used = new Set<number>();
  for (const img of images) {
    if (img.slide !== undefined && Number.isSafeInteger(img.slide) && img.slide >= 1 && !used.has(img.slide)) {
      numByCid.set(img.cid, img.slide);
      used.add(img.slide);
    }
  }
  for (const img of images) {
    if (numByCid.has(img.cid)) continue;
    let candidate = img.slide !== undefined && Number.isSafeInteger(img.slide) && img.slide >= 1 ? img.slide : img.sharedIndex + 1;
    while (used.has(candidate)) candidate++;
    numByCid.set(img.cid, candidate);
    used.add(candidate);
  }
  return numByCid;
}

function standalonePostArticleOf(deliverable: ArchiveDeliverableInput): StandalonePostArticleSpec | undefined {
  if (deliverable.kind !== "post_article") return undefined;
  const original = parseBodyJson(deliverable.body);
  if (!original || original.edition === "manuscript" || original.verbatim === true) return undefined;
  const preview = previewPostArticleForArchive(deliverable);
  if (!preview || preview.blocks.length > POST_BLOCK_LIMIT) return undefined;
  const embeddedRecap = recapSource(deliverable.body);
  const explicitWorkKind = original.workKind === "recap" || original.workKind === "article" ? original.workKind : undefined;
  const workKind: "recap" | "article" = (explicitWorkKind ?? (embeddedRecap ? "recap" : undefined)) === "recap" ? "recap" : "article";
  const work = sanitizeWorkSlug(original.work);
  const rawEventRef =
    typeof original.eventRef === "string" && original.eventRef.trim()
      ? original.eventRef.trim()
      : typeof original.event === "string" && original.event.trim()
        ? original.event.trim()
        : undefined;
  const eventRef = rawEventRef ?? (workKind !== "article" ? embeddedRecap?.event : undefined);
  const speakers = extractDeliverableSpeakers(original);
  const title = preview.title.trim().replace(/\s+/gu, " ").slice(0, 300);
  if (!title) return undefined;
  let lead = preview.lead.trim().replace(/\s+/gu, " ").slice(0, 4000);
  const explicitLang = typeof original.lang === "string" && original.lang.trim() ? original.lang.trim() : undefined;
  const lang = translationLang(detectArticleLang(preview.blocks, lead, explicitLang));
  const images: { index: number; cid: string; mime: string; size: number; caption: string; slide?: number }[] = [];
  const imageByCid = new Map<string, number>();
  let coverIndex: number | undefined;
  const ensureImage = (blob: DeliverableBlobInput, caption: string, slide?: number): number | undefined => {
    if (!blob.cid || blob.size <= 0) return undefined;
    const validSlide = slide !== undefined && Number.isSafeInteger(slide) && slide >= 1 ? slide : undefined;
    const existing = imageByCid.get(blob.cid);
    if (existing !== undefined) {
      const entry = images[existing];
      if (entry && entry.slide === undefined && validSlide !== undefined) entry.slide = validSlide;
      return existing;
    }
    const mime = (isSlideImageMime(blob.mime) ? blob.mime : "image/png").slice(0, 80);
    const idx = images.length;
    images.push({
      index: idx,
      cid: blob.cid.slice(0, 200),
      mime,
      size: Math.max(1, Math.round(blob.size)),
      caption: (caption || blob.alt || title).slice(0, 120),
      ...(validSlide !== undefined ? { slide: validSlide } : {}),
    });
    imageByCid.set(blob.cid, idx);
    return idx;
  };
  type DraftPara =
    | { kind?: "sub" | "quote"; text: string; marks?: ManuscriptPara["marks"]; links?: ManuscriptPara["links"]; cite?: string }
    | { kind: "figure"; text: string; imageIndex: number; alt?: string };
  const sections: { title: string; paragraphs: DraftPara[] }[] = [];
  const isSourceUrl = (value: string | undefined) => /^https?:\/\/\S+$/iu.test(value?.trim() ?? "");
  for (const [idx, block] of preview.blocks.entries()) {
    if (block.kind === "divider") continue;
    const inline = normalizeManuscriptInline(block.text ?? "", block.marks, block.links);
    const text = inline.text;
    if (text && text.length > 4000) return undefined;
    if (block.kind === "image") {
      if (!block.blob) return undefined;
      const isRoomPhoto = workKind === "recap" && !block.slide;
      const caption = isRoomPhoto ? "" : (block.caption?.trim().replace(/\s+/gu, " ") ?? "");
      const imgIdx = ensureImage(block.blob, caption, block.slide);
      if (imgIdx === undefined) return undefined;
      if (block.cover && coverIndex === undefined) {
        coverIndex = imgIdx;
        continue;
      }
      let section = sections.at(-1);
      if (!section) {
        section = { title: lang.startsWith("zh") ? "引言" : "Introduction", paragraphs: [] };
        sections.push(section);
      }
      section.paragraphs.push({
        kind: "figure",
        text: caption.slice(0, 400),
        ...(block.blob.alt ? { alt: block.blob.alt } : {}),
        imageIndex: imgIdx,
      });
      continue;
    }
    if (
      !lead &&
      !inline.marks &&
      !inline.links &&
      block.kind === "paragraph" &&
      text &&
      !isSourceUrl(text) &&
      sections.length === 0 &&
      preview.blocks
        .slice(idx + 1)
        .some((next) => next.kind === "quote" || (next.kind === "paragraph" && Boolean(next.text?.trim()) && !isSourceUrl(next.text)))
    ) {
      lead = text;
      continue;
    }
    if (block.kind === "heading" && text) {
      if (text.length > 200) return undefined;
      const section = sections.at(-1);
      const before =
        section && sections.length === 1 && section.paragraphs.every((p) => p.kind === "figure") ? sections.pop()?.paragraphs : undefined;
      const isSub = block.level === 3 && Boolean(section);
      if (!isSub && (before || !section || section.paragraphs.some((p) => p.kind !== "figure"))) {
        sections.push({ title: text, paragraphs: before ?? [] });
      } else if (section) {
        section.paragraphs.push({ kind: "sub", text });
      }
      continue;
    }
    if (!text) continue;
    let section = sections.at(-1);
    if (!section) {
      section = { title: lang.startsWith("zh") ? "引言" : "Introduction", paragraphs: [] };
      sections.push(section);
    }
    if (block.kind === "quote") {
      const cite = block.cite?.trim().replace(/\s+/gu, " ").slice(0, 200);
      section.paragraphs.push({ kind: "quote", ...inline, ...(cite ? { cite } : {}) });
    } else {
      section.paragraphs.push(inline);
    }
  }
  if (!sections.length || sections.some((sec) => !sec.paragraphs.some((p) => p.kind !== "figure"))) return undefined;
  void manuscriptInlineMarkdown;
  return {
    workKind,
    ...(work ? { work } : {}),
    ...(eventRef ? { eventRef } : {}),
    ...(speakers?.length ? { speakers } : {}),
    ...(embeddedRecap && workKind !== "article" ? { recapSource: embeddedRecap } : {}),
    title,
    ...(preview.subtitle ? { subtitle: preview.subtitle } : {}),
    lead,
    lang,
    ...(coverIndex !== undefined ? { coverIndex } : {}),
    images,
    sections,
  };
}

function mergeEditionBlobs(topBlobs: readonly DeliverableBlobInput[], rawEditionBlobs: unknown): readonly DeliverableBlobInput[] {
  if (!Array.isArray(rawEditionBlobs) || rawEditionBlobs.length === 0) return topBlobs;
  const merged: DeliverableBlobInput[] = [...topBlobs];
  const seen = new Set(topBlobs.map((b) => `${b.cid}\0${b.path}`));
  for (const item of rawEditionBlobs) {
    if (!deliverableBlobSchema.is(item)) continue;
    const key = `${item.cid}\0${item.path}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}

function standalonePostArticleBundleOf(deliverable: ArchiveDeliverableInput): StandalonePostArticleBundle | undefined {
  if (deliverable.kind !== "post_article") return undefined;
  const original = parseBodyJson(deliverable.body);
  if (!original || original.edition === "manuscript" || original.verbatim === true) return undefined;
  if (!Array.isArray(original.editions)) {
    const single = standalonePostArticleOf(deliverable);
    if (!single || (single.workKind === "recap" && original.editions !== undefined)) return undefined;
    return {
      workKind: single.workKind,
      ...(single.work ? { work: single.work } : {}),
      isMultiEdition: false,
      editions: [single],
    };
  }
  if (original.editions.length === 0 || original.editions.length > 20) return undefined;
  const topWork = sanitizeWorkSlug(original.work);
  const topWorkKind = original.workKind === "recap" || original.workKind === "article" ? original.workKind : undefined;
  const topEventRef =
    typeof original.eventRef === "string" && original.eventRef.trim()
      ? original.eventRef.trim()
      : typeof original.event === "string" && original.event.trim()
        ? original.event.trim()
        : undefined;
  const topSpeakers = extractDeliverableSpeakers(original);
  const topBlobs = deliverable.blobs ?? [];

  const editions: StandalonePostArticleSpec[] = [];
  const seenLangs = new Set<string>();
  let sharedWork = topWork;
  let sharedWorkKind: "recap" | "article" | undefined = topWorkKind;

  for (const [idx, rawEd] of original.editions.entries()) {
    if (!isPlainRecord(rawEd)) return undefined;
    const unwrapped =
      typeof rawEd.body === "string" &&
      !Array.isArray(rawEd.blocks) &&
      typeof rawEd.markdown !== "string" &&
      typeof rawEd.text !== "string" &&
      typeof rawEd.html !== "string"
        ? parseBodyJson(rawEd.body)
        : undefined;
    const edObj: Record<string, unknown> = unwrapped ? { ...rawEd, ...unwrapped } : rawEd;
    const edWork = sanitizeWorkSlug(edObj.work);
    if (edWork) {
      if (sharedWork && sharedWork !== edWork) return undefined;
      sharedWork = edWork;
    }
    const edWorkKind = edObj.workKind === "recap" || edObj.workKind === "article" ? edObj.workKind : undefined;
    if (edWorkKind) {
      if (sharedWorkKind && sharedWorkKind !== edWorkKind) return undefined;
      sharedWorkKind = edWorkKind;
    }
    const edBody: Record<string, unknown> = {
      ...(sharedWorkKind ? { workKind: sharedWorkKind } : {}),
      ...(sharedWork ? { work: sharedWork } : {}),
      ...(topEventRef && edObj.eventRef === undefined && edObj.event === undefined ? { eventRef: topEventRef } : {}),
      ...(topSpeakers && edObj.speakers === undefined && edObj.speaker === undefined ? { speakers: topSpeakers } : {}),
      ...edObj,
    };
    delete edBody.editions;
    delete edBody.body;
    delete edBody.blobs;

    const edTitle = typeof edBody.title === "string" && edBody.title.trim() ? edBody.title.trim() : deliverable.title;
    const edSummary = typeof edBody.summary === "string" ? edBody.summary : "";
    const edBlobs = mergeEditionBlobs(topBlobs, rawEd.blobs ?? unwrapped?.blobs);
    const spec = standalonePostArticleOf({
      id: `${deliverable.id}:${typeof edBody.lang === "string" && edBody.lang.trim() ? edBody.lang.trim() : idx}`,
      kind: "post_article",
      title: edTitle,
      summary: edSummary,
      body: JSON.stringify(edBody),
      ...(deliverable.createdAt !== undefined ? { createdAt: deliverable.createdAt } : {}),
      ...(edBlobs.length > 0 ? { blobs: [...edBlobs] } : {}),
    });
    if (!spec || seenLangs.has(spec.lang)) return undefined;
    seenLangs.add(spec.lang);
    editions.push(spec);
  }

  const workKind: "recap" | "article" = sharedWorkKind ?? editions[0]?.workKind ?? "article";
  const sharedImageCount = collectSharedPostImages(editions).length;
  if (editions.length + sharedImageCount > 80) return undefined;
  return {
    workKind,
    ...(sharedWork ? { work: sharedWork } : {}),
    isMultiEdition: true,
    editions,
  };
}

function prepareTarget<T>(destination: RecordType<T>, body: T, key?: string, extra?: { readonly reusableFileCid?: string | undefined }) {
  return {
    ...(key !== undefined ? { key } : {}),
    ...(extra?.reusableFileCid !== undefined ? { reusableFileCid: extra.reusableFileCid } : {}),
    type: destination.type,
    valid: destination.fits(body),
    digest: hashCommandInput({ body }),
    write: (store: AppServices["store"], recordKey: string, to: string) => destination.put(store, { key: recordKey, to, body }),
  };
}

type PreparedTarget = {
  readonly key?: string;
  readonly recap?: { readonly body: DeckArticle; readonly manuscript: Manuscript };
  readonly reusableFileCid?: string;
  readonly type: string;
  readonly valid: boolean;
  readonly digest: string;
  readonly write: (store: AppServices["store"], recordKey: string, to: string) => Promise<void>;
};

async function storeArticleJson(
  files: AppServices["files"] | undefined,
  lang: string,
  manuscript: Manuscript,
): Promise<{ readonly cid: string; readonly size: number; readonly blob: ReturnType<typeof blobRef> } | undefined> {
  const bytes = utf8(JSON.stringify({ lang, ...manuscript }));
  if (files) {
    const kept = await files.put(bytes, "application/json").catch(() => undefined);
    if (
      !kept ||
      kept.size !== bytes.length ||
      kept.cid !== blobRef(bytes, "application/json").ref.toString() ||
      kept.ref.ref.toString() !== kept.cid
    )
      return undefined;
    return { cid: kept.cid, size: kept.size, blob: kept.ref };
  }
  const ref = blobRef(bytes, "application/json");
  return { cid: ref.ref.toString(), size: bytes.length, blob: ref };
}

async function buildPublicationArticleTargets(opts: {
  readonly publication: Publication;
  readonly figures: ArchivePublication["figures"];
  readonly city: CityView;
  readonly files: AppServices["files"] | undefined;
  readonly me: string;
  readonly prefix: string;
}): Promise<PreparedTarget[] | undefined> {
  const { publication, figures, city, files, me, prefix } = opts;
  const captionBySlide = new Map<number, string>();
  for (const b of publication.blocks) {
    if (b.kind === "image" && b.slide && b.caption && !captionBySlide.has(b.slide)) {
      captionBySlide.set(b.slide, b.caption);
    }
  }
  const figKeyBySlide = new Map<number, string>();
  const figureTargets: PreparedTarget[] = [];
  const fromRefs: string[] = [];
  for (const fig of figures) {
    const figKey = `${prefix}-fig-${fig.slide}`;
    figKeyBySlide.set(fig.slide, figKey);
    fromRefs.push(`${me}~${figKey}`);
    figureTargets.push(
      prepareTarget(
        FileMaterials,
        {
          kind: "image",
          title: (captionBySlide.get(fig.slide) || publication.title).slice(0, 120),
          w: fig.w,
          h: fig.h,
          file: {
            cid: fig.cid,
            type: fig.type,
            size: fig.size,
            blob: fig.blob,
          },
        },
        figKey,
      ),
    );
  }
  const sections = publication.article.sections.map((sec) => ({
    slide: 0,
    t: 0,
    ...(sec.title ? { title: sec.title } : {}),
    paragraphs: sec.paragraphs.map((p): ManuscriptPara => {
      if (p.kind === "figure" && p.slide) {
        const figKey = figKeyBySlide.get(p.slide);
        const rendered = figures.find((fig) => fig.slide === p.slide);
        return {
          t: 0,
          kind: "figure",
          text: p.text,
          ...(p.alt ? { alt: p.alt } : {}),
          ...(figKey ? { photo: recapBlockId(`${me}~${figKey}`) } : { slide: p.slide }),
          ...(rendered ? { cid: rendered.cid, mime: rendered.type, w: rendered.w, h: rendered.h } : {}),
        };
      }
      return {
        t: 0,
        text: p.text,
        ...(p.kind ? { kind: p.kind } : {}),
        ...(p.marks?.length ? { marks: p.marks } : {}),
        ...(p.links?.length ? { links: p.links } : {}),
        ...(p.cite ? { cite: p.cite } : {}),
      };
    }),
  }));
  const cleaned = cleanManuscript({
    title: publication.title.slice(0, 200),
    ...(publication.article.subtitle ? { subtitle: publication.article.subtitle } : {}),
    ...(publication.lead ? { lead: publication.lead } : {}),
    sections,
  });
  if (!cleaned) return undefined;
  const stored = await storeArticleJson(files, publication.lang, cleaned);
  if (!stored) return undefined;
  const firstFig = figures[0];
  const body: DeckArticle = {
    kind: "article",
    work: `article-${prefix.slice(6)}`,
    title: publication.title.slice(0, 300),
    ...(publication.lead ? { about: publication.lead.slice(0, 1000) } : {}),
    ...(fromRefs.length > 0 ? { from: fromRefs } : {}),
    ...(firstFig
      ? {
          cover: {
            cid: firstFig.cid,
            type: firstFig.type,
            size: firstFig.size,
            w: firstFig.w,
            h: firstFig.h,
            blob: firstFig.blob,
          },
        }
      : {}),
    ...(isCreatorDid(me) && !isCitySelfCredit({ did: me }, city) ? { creator: [{ did: me, roleName: CREATOR_ROLE_LABELS.author }] } : {}),
    lang: publication.lang,
    file: stored.cid,
    size: stored.size,
    blob: stored.blob,
  };
  return [prepareTarget(DeckArticles, body, prefix), ...figureTargets];
}

async function buildStandalonePostArticleTargets(opts: {
  readonly bundle: StandalonePostArticleBundle;
  readonly contribution: AgentContribution;
  readonly deliverable: ArchiveDeliverableInput;
  readonly store: AppServices["store"];
  readonly city: CityView;
  readonly files: AppServices["files"] | undefined;
  readonly sharedEvents?: Source<unknown> | Readonly<Record<string, Source<unknown>>> | undefined;
  readonly me: string;
  readonly prefix: string;
}): Promise<{ workId: string; targets: PreparedTarget[] } | undefined> {
  const { bundle, deliverable, store, city, files, sharedEvents, me, prefix } = opts;
  const firstSpec = bundle.editions[0];
  if (!firstSpec) return undefined;
  if (!bundle.isMultiEdition && firstSpec.workKind === "recap" && firstSpec.recapSource) {
    const spec = firstSpec;
    const source = firstSpec.recapSource;
    const articles = recapArticles([deliverable], source);
    const matched = articles?.[0];
    const compiled = matched ? compileRecapArticle(source, { ...matched, title: spec.title, lead: spec.lead }, spec.lang) : undefined;
    if (compiled && matched) {
      const [decks, existingFiles, happening] = await Promise.all([
        DeckMaterials.list(store, { to: city.did }),
        FileMaterials.list(store, { to: city.did }),
        resolveEventHappeningFromStore(store, city, city.did, source.event, sharedEvents),
      ]);
      const prepared = await resolveCompiledRecapMetadata({
        source,
        compiled,
        matchedSlideCount: matched.slideCount,
        fallbackTitle: spec.title,
        explicitSpeakers: spec.speakers,
        decks,
        existingFiles,
        happening,
        files,
        city,
      });
      if (!prepared) return;
      const { work, resolvedSlides, resolvedPages, resolvedCover, creator, manuscript, figures } = prepared;
      const figureTargets = figures.map((fig) => prepareTarget(FileMaterials, fig.body, fig.key));
      const stored = await storeArticleJson(files, spec.lang, manuscript);
      if (!stored) return;
      const fromList = [...new Set([...source.from, ...figures.map((fig) => `${me}~${fig.key}`)])];
      if (fromList.length > 60) return;
      const articleKey = `${work}:${spec.lang}`;
      const body: DeckArticle = {
        kind: "recap",
        work,
        title: (compiled.manuscript.title ?? spec.title).slice(0, 300),
        ...(compiled.manuscript.lead ? { about: compiled.manuscript.lead.slice(0, 1000) } : {}),
        event: source.event,
        from: fromList,
        ...(resolvedSlides ? { slides: resolvedSlides } : {}),
        ...(resolvedPages !== undefined ? { pages: resolvedPages } : {}),
        ...(resolvedCover ? { cover: resolvedCover } : {}),
        ...(creator.length > 0 ? { creator: [...creator] } : {}),
        agent: [opts.contribution],
        lang: spec.lang,
        file: stored.cid,
        size: stored.size,
        blob: stored.blob,
      };
      return {
        workId: work,
        targets: [{ ...prepareTarget(DeckArticles, body, articleKey), recap: { body, manuscript } }, ...figureTargets],
      };
    }
  }

  const isRecap = bundle.workKind === "recap";
  const { workId, hasExplicitWork } = resolveStandaloneWorkId(bundle.work, bundle.workKind, prefix);
  const useLangKey = hasExplicitWork || bundle.isMultiEdition;

  const sharedImages = collectSharedPostImages(bundle.editions);
  const figNumByCid = assignFigureNumbers(sharedImages);
  const imageTargets: PreparedTarget[] = [];
  const preparedImagesByCid = new Map<
    string,
    {
      readonly figKey: string;
      readonly cid: string;
      readonly mime: string;
      readonly dims?: { readonly w: number; readonly h: number };
      readonly cover?: DeckArticle["cover"];
    }
  >();

  for (const img of sharedImages) {
    const figNum = figNumByCid.get(img.cid) ?? img.sharedIndex + 1;
    const figKey = `${workId}-fig-${figNum}`;
    if (isRecap) {
      const image = await keepRecapImage(files, img.cid, img.size);
      if (!image) return;
      const { w, h, ...file } = image;
      preparedImagesByCid.set(img.cid, { figKey, cid: img.cid, mime: image.type, dims: { w, h }, cover: image });
      imageTargets.push(
        prepareTarget(FileMaterials, { kind: "image", title: img.caption || firstSpec.title.slice(0, 120), w, h, file }, figKey, {
          reusableFileCid: hasExplicitWork ? img.cid : undefined,
        }),
      );
      continue;
    }
    const bytes = files ? await files.read(img.cid).catch(() => undefined) : undefined;
    const dims = bytes ? probeImageMeta(bytes) : undefined;
    const ref = bytes ? blobRef(bytes, img.mime) : undefined;
    const size = bytes && bytes.byteLength > 0 ? bytes.byteLength : img.size;
    const cover: DeckArticle["cover"] | undefined =
      dims && ref
        ? {
            cid: img.cid,
            type: img.mime,
            size,
            w: dims.w,
            h: dims.h,
            blob: ref,
          }
        : undefined;
    preparedImagesByCid.set(img.cid, { figKey, cid: img.cid, mime: img.mime, ...(dims ? { dims } : {}), ...(cover ? { cover } : {}) });
    imageTargets.push(
      prepareTarget(
        FileMaterials,
        {
          kind: "image",
          title: img.caption || firstSpec.title.slice(0, 120),
          ...(dims ? { w: dims.w, h: dims.h } : {}),
          file: {
            cid: img.cid,
            type: img.mime,
            size,
            ...(ref ? { blob: ref } : {}),
          },
        },
        figKey,
        { reusableFileCid: hasExplicitWork ? img.cid : undefined },
      ),
    );
  }

  const happeningCache = new Map<string, Happening | undefined>();
  const articleTargets: PreparedTarget[] = [];
  const defaultCoverCid =
    (firstSpec.coverIndex !== undefined ? firstSpec.images[firstSpec.coverIndex]?.cid : undefined) ?? sharedImages[0]?.cid;

  for (const spec of bundle.editions) {
    const sections = spec.sections.map((sec) => ({
      slide: 0,
      t: 0,
      title: sec.title,
      paragraphs: sec.paragraphs.map((p): ManuscriptPara => {
        if (p.kind === "figure") {
          const img = spec.images[p.imageIndex];
          const meta = img ? preparedImagesByCid.get(img.cid) : undefined;
          return {
            t: 0,
            kind: "figure",
            text: p.text,
            ...(p.alt ? { alt: p.alt } : {}),
            ...(meta
              ? {
                  photo: recapBlockId(`${me}~${meta.figKey}`),
                  cid: meta.cid,
                  mime: meta.mime,
                  ...(meta.dims ? { w: meta.dims.w, h: meta.dims.h } : {}),
                }
              : {}),
          };
        }
        return {
          t: 0,
          text: p.text,
          ...(p.kind ? { kind: p.kind } : {}),
          ...(p.marks ? { marks: p.marks } : {}),
          ...(p.links ? { links: p.links } : {}),
          ...(p.cite ? { cite: p.cite } : {}),
        };
      }),
    }));
    const cleaned = cleanManuscript({
      title: spec.title.slice(0, 200),
      ...(spec.subtitle ? { subtitle: spec.subtitle } : {}),
      ...(spec.lead ? { lead: spec.lead } : {}),
      sections,
    });
    if (!cleaned) return undefined;
    const stored = await storeArticleJson(files, spec.lang, cleaned);
    if (!stored) return undefined;

    let happening: Happening | undefined;
    if (isRecap && spec.eventRef) {
      if (happeningCache.has(spec.eventRef)) {
        happening = happeningCache.get(spec.eventRef);
      } else {
        happening = await resolveEventHappeningFromStore(store, city, city.did, spec.eventRef, sharedEvents);
        happeningCache.set(spec.eventRef, happening);
      }
    }
    const creators: readonly Creator[] = isRecap
      ? buildRecapCreators({ view: city, event: happening, explicitSpeakers: spec.speakers })
      : isCreatorDid(me) && !isCitySelfCredit({ did: me }, city)
        ? [{ did: me, roleName: CREATOR_ROLE_LABELS.author }]
        : [];
    const editionFromRefs = [
      ...new Set(
        spec.images
          .map((img) => preparedImagesByCid.get(img.cid)?.figKey)
          .filter((figKey): figKey is string => figKey !== undefined)
          .map((figKey) => `${me}~${figKey}`),
      ),
    ].slice(0, 60);
    const chosenCoverCid =
      (spec.coverIndex !== undefined ? spec.images[spec.coverIndex]?.cid : undefined) ?? spec.images[0]?.cid ?? defaultCoverCid;
    const resolvedCover = chosenCoverCid ? preparedImagesByCid.get(chosenCoverCid)?.cover : undefined;
    const body: DeckArticle = {
      kind: isRecap ? "recap" : "article",
      work: workId,
      title: spec.title,
      ...(spec.lead ? { about: spec.lead.slice(0, 1000) } : {}),
      ...(isRecap && spec.eventRef ? { event: spec.eventRef } : {}),
      ...(editionFromRefs.length > 0 ? { from: editionFromRefs } : {}),
      ...(resolvedCover ? { cover: resolvedCover } : {}),
      ...(creators.length > 0 ? { creator: [...creators] } : {}),
      agent: [opts.contribution],
      lang: spec.lang,
      file: stored.cid,
      size: stored.size,
      blob: stored.blob,
    };
    const articleKey = useLangKey ? `${workId}:${spec.lang}` : prefix;
    const article = prepareTarget(DeckArticles, body, articleKey);
    articleTargets.push(isRecap ? { ...article, recap: { body, manuscript: cleaned } } : article);
  }

  return { workId, targets: [...articleTargets, ...imageTargets] };
}

function recapEditionTargets(
  bundle: StandalonePostArticleBundle,
  workId: string,
  targets: readonly PreparedTarget[],
): EditionTarget[] | undefined {
  const articles = targets.filter((target) => target.type === DeckArticles.type);
  if (articles.length !== bundle.editions.length) return;
  const code = recapBlockId(`work:${workId}`).slice(0, 10);
  const editions: EditionTarget[] = [];
  for (const [index, target] of articles.entries()) {
    if (!target.recap) return;
    const { body, manuscript } = target.recap;
    if (body.kind !== "recap" || body.work !== workId || body.lang !== bundle.editions[index]?.lang) return;
    editions.push({
      lang: body.lang,
      href: `/archive/b/${code}?article=${body.lang}`,
      body: body.file,
      images: articleImages(manuscript, body.cover?.cid),
    });
  }
  return validEditions(editions) ? editions : undefined;
}

function parsePluginActionsText(deliverable: ArchiveDeliverableInput, parsed: Record<string, unknown>): string {
  const rawList = Array.isArray(parsed.actions)
    ? parsed.actions
    : Array.isArray(parsed.items)
      ? parsed.items
      : typeof parsed.app === "string" || typeof parsed.tool === "string" || typeof parsed.name === "string"
        ? [parsed]
        : [];
  const lines: string[] = [];
  for (const item of rawList) {
    if (!isPlainRecord(item)) continue;
    let app = typeof item.app === "string" ? item.app.trim() : "";
    let command = typeof item.command === "string" ? item.command.trim() : "";
    const compound = typeof item.tool === "string" ? item.tool.trim() : typeof item.name === "string" ? item.name.trim() : "";
    if ((!app || !command) && compound.includes(".")) {
      const dot = compound.indexOf(".");
      app = app || compound.slice(0, dot).trim();
      command = command || compound.slice(dot + 1).trim();
    }
    if (!app || !command) continue;
    const rawArgs = item.args ?? item.arguments ?? item.input;
    const argsObj =
      typeof rawArgs === "string"
        ? (() => {
            try {
              const p: unknown = JSON.parse(rawArgs);
              return isPlainRecord(p) ? p : {};
            } catch {
              return {};
            }
          })()
        : isPlainRecord(rawArgs)
          ? rawArgs
          : {};
    lines.push(`${app}.${command} ${JSON.stringify(argsObj)}`);
  }
  void deliverable;
  return lines.join("\n");
}

function buildArchiveMaterialTargets(deliverable: ArchiveDeliverableInput): PreparedTarget[] {
  const original = parseBodyJson(deliverable.body);
  if (!original) return [];
  if (deliverable.kind === "archive_batch") {
    const preview = previewArchiveBatch(deliverable);
    if (archiveEntries(original)?.length !== preview.items.length) return [];
    if (preview.items.some((item) => (item.text?.length ?? 0) > ARCHIVE_TEXT_LIMIT || (item.itemKind === "link" ? !item.url : !item.text)))
      return [];
    return preview.items.map((item) =>
      prepareTarget(Materials, {
        kind: item.itemKind,
        title: item.title,
        ...(item.url ? { url: item.url } : {}),
        ...(item.text ? { text: item.text } : {}),
        ...(item.about ? { about: item.about } : {}),
        ...(item.desc ? { desc: item.desc } : {}),
        ...(item.tags.length ? { tags: [...item.tags] } : {}),
      }),
    );
  }
  if (deliverable.kind === "bulletin_notice") {
    const rawTitle = (typeof original.title === "string" ? original.title.trim() : deliverable.title.trim()).slice(0, 80);
    const previewText = (
      typeof original.text === "string" && original.text.trim() ? original.text.trim() : deliverable.summary.trim()
    ).slice(0, 4000);
    const source = original.text ?? original.markdown;
    if (typeof source !== "string" || !source.trim() || source.trim() !== previewText) return [];
    if (typeof original.title === "string" && original.title.trim() && original.title.trim() !== rawTitle) return [];
    const combined = [rawTitle, previewText].filter(Boolean).join("\n\n");
    if (!combined.trim()) return [];
    return [
      prepareTarget(Materials, {
        kind: "text",
        title: deliverable.title,
        text: combined,
        ...(deliverable.summary ? { about: deliverable.summary } : {}),
      }),
    ];
  }
  if (deliverable.kind === "plugin_actions") {
    const text = parsePluginActionsText(deliverable, original);
    if (!text.trim()) return [];
    return [
      prepareTarget(Materials, {
        kind: "text",
        title: deliverable.title,
        text,
        ...(deliverable.summary ? { about: deliverable.summary } : {}),
      }),
    ];
  }
  const reportTitle = (typeof original.title === "string" && original.title.trim() ? original.title.trim() : deliverable.title).slice(
    0,
    120,
  );
  const reportText =
    typeof original.text === "string" && original.text.trim()
      ? original.text.trim()
      : typeof original.markdown === "string" && original.markdown.trim()
        ? original.markdown.trim()
        : original.garden === true || original.activity
          ? deliverable.summary.trim()
          : "";
  const source = original.text ?? original.markdown;
  if (typeof source !== "string" || !source.trim() || source.trim() !== reportText) return [];
  if (typeof original.title === "string" && original.title.trim() && original.title.trim() !== reportTitle) return [];
  if (!reportText.trim()) return [];
  const tags = Array.isArray(original.tags)
    ? original.tags
        .filter((t): t is string => typeof t === "string" && t.trim() !== "")
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 12)
    : [];
  return [
    prepareTarget(Materials, {
      kind: "text",
      title: deliverable.title,
      text: reportText,
      ...(deliverable.summary ? { about: deliverable.summary } : {}),
      ...(tags.length ? { tags } : {}),
    }),
  ];
}

export function inspectArchiveDeliverable(deliverable: ArchiveDeliverableInput): ActionOutcome<InspectArchiveDeliverableResult> {
  if (deliverable.kind === "post_article") {
    const bundle = standalonePostArticleBundleOf(deliverable);
    if (!bundle) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
    }
    const sharedImageCount = collectSharedPostImages(bundle.editions).length;
    return {
      ok: true,
      data: { inspection: { standalone: true, targetCount: bundle.editions.length + sharedImageCount, slidePages: [] } },
    };
  }
  const originalTargets = buildArchiveMaterialTargets(deliverable);
  if (!originalTargets.length || originalTargets.length > 40 || originalTargets.some((r) => !r.valid)) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }
  const publication = publicationFor(deliverable);
  if (publication === null || (publication && publication.title.length > 300)) {
    return invalidPublicationOutcome();
  }
  if (publication) {
    return {
      ok: true,
      data: { inspection: { standalone: true, targetCount: 1 + publication.pages.length, slidePages: [...publication.pages] } },
    };
  }
  return { ok: true, data: { inspection: { standalone: false, targetCount: originalTargets.length, slidePages: [] } } };
}

export async function adoptArchiveDeliverable(
  ctx: ArchiveDeliverableCtx,
  args: AdoptArchiveDeliverableInput,
): Promise<ActionOutcome<AdoptArchiveDeliverableResult>> {
  const cityView = ctx.city.source.getSnapshot();
  const me = cityView.me ?? "";
  const cityDid = cityView.did;
  if (!me || !cityDid) {
    return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Sign in to use Assistant." } };
  }
  if (cityView.closed !== undefined) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "This city is closed to new records.",
        nextStep: "Save to Post drafts locally instead.",
      },
    };
  }

  const { deliverable, prefix } = args;
  const standaloneBundle = deliverable.kind === "post_article" ? standalonePostArticleBundleOf(deliverable) : undefined;
  if (deliverable.kind === "post_article" && !standaloneBundle) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }
  const originalTargets = standaloneBundle ? [] : buildArchiveMaterialTargets(deliverable);
  if (!standaloneBundle && (!originalTargets.length || originalTargets.length > 40 || originalTargets.some((r) => !r.valid))) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }
  const publication = publicationFor(deliverable);
  if (publication === null || (publication && publication.title.length > 300)) {
    return invalidPublicationOutcome();
  }

  const figures: ArchivePublication["figures"][number][] = [];
  if (publication) {
    for (const fig of args.slideFigures ?? []) {
      const bytes = fig.bytes ?? (await ctx.files.read(fig.cid).catch(() => undefined));
      if (!bytes || !bytes.byteLength) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: true,
            messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
          },
        };
      }
      const ref = blobRef(bytes, fig.type);
      if (ref.ref.toString() !== fig.cid) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: true,
            messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
          },
        };
      }
      const kept = await ctx.files.put(bytes, fig.type).catch(() => undefined);
      if (!kept || kept.cid !== fig.cid || kept.size !== fig.size || figures.some((other) => other.slide === fig.slide)) {
        return invalidPublicationOutcome();
      }
      figures.push({ slide: fig.slide, cid: fig.cid, type: fig.type, size: fig.size, w: fig.w, h: fig.h, blob: kept.ref });
    }
    if (figures.length !== publication.pages.length || publication.pages.some((slide) => !figures.some((fig) => fig.slide === slide))) {
      return {
        ok: false,
        error: {
          code: "invalid",
          retryable: true,
          messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
        },
      };
    }
  }

  const contribution: AgentContribution = args.agent?.[0] ?? { name: "Demos", roleName: "Drafting" };
  let targets: PreparedTarget[] | undefined = originalTargets;
  let editions: EditionTarget[] | undefined;
  if (publication) {
    targets = await buildPublicationArticleTargets({
      publication,
      figures,
      city: cityView,
      files: ctx.files,
      me,
      prefix,
    });
  } else if (standaloneBundle) {
    const prepared = await buildStandalonePostArticleTargets({
      bundle: standaloneBundle,
      contribution,
      deliverable,
      store: ctx.store,
      city: cityView,
      files: ctx.files,
      sharedEvents: ctx["domain.events"],
      me,
      prefix,
    });
    if (!prepared) return invalidPublicationOutcome();
    targets = prepared.targets;
    if (standaloneBundle.workKind === "recap") {
      editions = recapEditionTargets(standaloneBundle, prepared.workId, targets);
      if (!editions) return invalidPublicationOutcome();
    }
  }

  if (!targets || !targets.length || targets.some((r) => !r.valid)) return invalidPublicationOutcome();
  if (args.priorKeys && args.priorKeys.length !== targets.length) return writeConflictOutcome();

  const keys: string[] = [];
  for (const [index, record] of targets.entries()) {
    const recordKey = args.priorKeys?.[index] ?? record.key ?? (targets.length > 1 ? `${prefix}-${index}` : prefix);
    const held = await ctx.store.query({ type: record.type, by: me, key: recordKey, to: cityDid, limit: 2 });
    if (held.length) {
      const heldBody = held[0]?.body;
      const sameDigest = held.length === 1 && hashCommandInput({ body: heldBody }) === record.digest;
      const sameReusableFile =
        !args.recovering &&
        !args.hasPrior &&
        held.length === 1 &&
        record.reusableFileCid !== undefined &&
        record.type === FileMaterials.type &&
        FileMaterials.fits(heldBody) &&
        heldBody.file.cid === record.reusableFileCid;
      if (!sameDigest && !sameReusableFile) return reviewWriteOutcome();
    } else {
      if (args.recovering || args.hasPrior) return reviewWriteOutcome();
      try {
        await record.write(ctx.store, recordKey, cityDid);
      } catch {
        return reviewWriteOutcome();
      }
    }
    keys.push(recordKey);
  }

  if (editions) {
    const { progress } = await editionProgress(ctx.files, editions, true);
    return { ok: true, data: { keys, standalone: true, pending: true, delivery: { ...progress, editions } } };
  }
  return { ok: true, data: { keys, standalone: Boolean(publication || standaloneBundle) } };
}
