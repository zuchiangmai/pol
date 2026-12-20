import {
  type ActionOutcome,
  type AgentContribution,
  type AppServices,
  ArchiveCredits,
  archiveCreatorKey,
  archiveCreditsOf,
  archiveCreditUpdates,
  type CityView,
  CREATOR_ROLE_LABELS,
  type Creator,
  CreatorList,
  calendarFromHeld,
  classifyCreatorRole,
  compileManuscript,
  type DeckArticle,
  DeckArticles,
  DeckMaterials,
  domainCalendarOf,
  eventCredits,
  FileMaterials,
  type Happening,
  type Infer,
  isCitySelfCredit,
  isCreatorDid,
  type Manuscript,
  type ManuscriptPara,
  manuscriptMarkdown,
  type RecapArticleItem,
  type RecapEdition,
  type RecapSource,
  readRecapEdition,
  recapArticles,
  recapBlockId,
  recapSource,
  resolveCityDid,
  s,
  translationLang,
  v02FromHeld,
} from "@pol/app-kit";
import { blobRef, utf8 } from "@pol/zu";
import { recordPluginActionReceipt } from "./adopt.ts";
import { coordinatorForbiddenOutcome, type DemosCtx } from "./bus.ts";
import {
  type DemosDeliverable,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  parseBodyJson,
  previewDeliverable,
  resolveBotConnectedPlugins,
} from "./model.ts";
import { reviewWrite, writeConflict } from "./operations.ts";
import { imageDimensions } from "./publication.ts";
import { demosEventsUnit } from "./units.ts";

export const archiveRecapArgs = s.object({
  job: s.doc(s.text(120), "Completed event-writing task"),
  deliverableId: s.doc(s.text(120), "The reviewed Recap in that task, not the transcript"),
  lang: s.doc(s.text(35), "Language of the Recap"),
  editedWithAgent: s.optional(
    s.doc(s.boolean(), "Set true only if you edited this Recap with the assistant and want your DID publicly credited as Editor."),
  ),
});
export const archivedRecap = s.object({
  id: s.text(64),
  code: s.text(64),
  channelId: s.text(64),
  href: s.text(512),
  created: s.boolean(),
  pending: s.boolean(),
  articleCreated: s.boolean(),
  lang: s.text(35),
  sections: s.int(),
});
export type ArchiveRecapInput = Infer<typeof archiveRecapArgs>;
export type ArchiveRecapResult = Infer<typeof archivedRecap>;

function timestamp(label: string) {
  if (!/^\d{1,3}(?::[0-5]\d){1,2}$/.test(label)) return;
  return label.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000;
}

function spokenLines(manuscript: RecapEdition) {
  if (!manuscript.verbatim) return;
  const times = manuscript.cueTimes;
  let i = 0;
  const lines: { t: number; d: number; sp: string; text: string }[] = [];
  for (const block of manuscript.blocks) {
    if (block.kind !== "paragraph" || !block.text) continue;
    for (const row of block.text.split("\n")) {
      const match = /^\[([0-9:]+)\](?: \(#\d+\))? (?:(.{1,200}?) · )?(.+)$/.exec(row);
      const last = lines.at(-1);
      if (!match) {
        if (!last) return;
        last.text += row;
        continue;
      }
      const clock = timestamp(match[1] ?? "");
      const t = times ? times[i++] : clock;
      const d = times ? times[i++] : 0;
      if (
        clock === undefined ||
        t === undefined ||
        d === undefined ||
        d < 0 ||
        Math.floor(t / 1000) * 1000 !== clock ||
        (last && t < last.t)
      )
        return;
      const text = match[3]?.trim();
      if (!text) return;
      if (last && last.t === t) last.text += ` ${text}`;
      else lines.push({ t, d, sp: match[2] ?? "", text });
    }
  }
  return lines.length && (!times || i === times.length) ? lines : undefined;
}

function articleCaptions(articles: readonly RecapArticleItem[], maxMs: number | undefined) {
  const withCaptions = articles.find((a) => a.captions?.length);
  if (!withCaptions?.captions?.length) return;
  let prev = 0;
  const out: { t: number; d: number; sp: string; text: string }[] = [];
  for (const line of withCaptions.captions) {
    if (line.t < prev || (maxMs !== undefined && line.t > maxMs)) return null;
    const d = line.d ?? 0;
    if (d < 0 || !line.text.trim()) return null;
    prev = line.t;
    out.push({ t: line.t, d, sp: line.sp ?? "", text: line.text.trim() });
  }
  return out;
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
  readonly photos: readonly { readonly id: string; readonly cid: string }[];
  readonly promotedSlides: readonly PromotedSlideFigure[];
}

export function compileRecapArticle(source: RecapSource, story: RecapArticleItem, lang: string): CompiledRecap | undefined {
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
  const photos = new Map<string, string>();
  const promotedBySlide = new Map<number, PromotedSlideFigure>();
  let cover: string | undefined;
  let lead = story.lead?.trim().replace(/\s+/gu, " ");
  let time = 0;
  const blobByCid = new Map((story.blobs ?? []).filter((b) => b.mime.startsWith("image/")).map((b) => [b.cid, b]));
  const blobCids = new Set(blobByCid.keys());
  const isSourceUrl = (value: string | undefined) => /^https?:\/\/\S+$/iu.test(value?.trim() ?? "");
  for (const [index, block] of story.blocks.entries()) {
    if (block.kind === "divider") continue;
    const text = block.text?.trim().replace(/\s+/gu, " ");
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
    if (picture && !picture.slide) {
      photos.set(recapBlockId(picture.ref), picture.cid);
      if (block.cover) {
        cover = picture.ref;
        continue;
      }
    }
    if (
      !lead &&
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
        if (promotedSlide !== undefined && block.cid && !promotedBySlide.has(slideNum)) {
          const matchedBlob = blobByCid.get(block.cid);
          if (matchedBlob) {
            promotedBySlide.set(slideNum, {
              slide: slideNum,
              cid: block.cid,
              mime: matchedBlob.mime,
              size: Number(matchedBlob.size ?? block.size ?? 0),
              caption,
            });
          }
        }
        section.paragraphs.push({
          kind: "figure",
          text: caption,
          t: time,
          slide: slideNum,
        });
      } else if (picture) {
        section.paragraphs.push({
          kind: "figure",
          text: "",
          t: time,
          photo: recapBlockId(picture.ref),
        });
      }
    } else if (text) {
      section.paragraphs.push({
        text,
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
    manuscript: check,
    photos: [...photos].map(([id, cid]) => ({ id, cid })),
    promotedSlides: [...promotedBySlide.values()].sort((a, b) => a.slide - b.slide),
  };
}

export async function resolveEventHappeningFromStore(
  store: AppServices["store"],
  view: CityView,
  cityDid: string,
  eventRef: string,
  sharedEvents?: DemosCtx["domain.events"],
): Promise<Happening | undefined> {
  const shared = domainCalendarOf(sharedEvents);
  const sharedSnap = shared?.getSnapshot();
  if (sharedSnap?.ready) {
    const direct = sharedSnap.happenings.find((h) => h.ref === eventRef);
    if (direct) return direct;
  }
  const unit = demosEventsUnit(cityDid);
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
  const out: Creator[] = [];
  const seen = new Set<string>();
  const add = (person: Creator) => {
    const cleanDid = person.did && isCreatorDid(person.did) ? person.did : undefined;
    const cleanName = person.name?.trim().slice(0, 160);
    if (!cleanDid && !cleanName) return;
    if (isCitySelfCredit({ ...(cleanDid ? { did: cleanDid } : {}), ...(cleanName ? { name: cleanName } : {}) }, view)) return;
    const roleName = person.roleName ?? CREATOR_ROLE_LABELS.speaker;
    const subjectKey = cleanDid ? `${resolveCityDid(view, cleanDid)}\0${roleName}` : `name:${cleanName}\0${roleName}`;
    if (seen.has(subjectKey)) return;
    const entry: Creator = {
      ...(cleanDid ? { did: cleanDid } : {}),
      ...(cleanName ? { name: cleanName } : {}),
      roleName,
    };
    seen.add(subjectKey);
    out.push(entry);
  };
  if (event) {
    const performers = eventCredits(event.body.agenda ?? [], event.hosts ?? [event.host]).performer ?? [];
    for (const performer of performers) {
      add({ ...performer, roleName: CREATOR_ROLE_LABELS.speaker });
    }
  }
  if (!out.length && deckCreators?.length) {
    for (const c of deckCreators) {
      if (classifyCreatorRole(c.roleName) === "speaker") {
        add({ ...c, roleName: CREATOR_ROLE_LABELS.speaker });
      }
    }
  }
  if (!out.length && explicitSpeakers?.length) {
    for (const name of explicitSpeakers) {
      add({ name, roleName: CREATOR_ROLE_LABELS.speaker });
    }
  }
  return CreatorList.is(out) ? out : [];
}

export function draftAgentCredit(
  task: { readonly owner?: string; readonly events: readonly { readonly kind: string; readonly data: string }[] },
  draft: Pick<DemosDeliverable, "id" | "title" | "summary" | "body"> & { readonly kind: string },
  city: string,
): AgentContribution {
  const credit = { name: "Demos", roleName: "Drafting" };
  for (const event of task.events) {
    if (event.kind !== "deliverable") continue;
    const item = parseBodyJson(event.data);
    if (
      !item ||
      item.id !== draft.id ||
      item.kind !== draft.kind ||
      item.body !== draft.body ||
      item.title !== draft.title ||
      item.summary !== draft.summary
    )
      continue;
    const model = typeof item.model === "string" ? item.model.trim() : "";
    const owner = task.owner;
    return {
      ...credit,
      ...(model && model.length <= 512 ? { model } : {}),
      ...(owner && item.botOwner === owner && isCreatorDid(owner)
        ? { operator: { did: owner, type: owner === city ? "Organization" : "Person" } }
        : {}),
    };
  }
  return credit;
}

export async function archiveVerifiedRecap(opts: {
  ctx: DemosCtx;
  input: ArchiveRecapInput;
  snapshot: () => DemosSnapshot;
  task: () => DemosTaskDetail | undefined;
  onLocalReceipt: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<ArchiveRecapResult>> {
  const { ctx, input } = opts;
  if (!archiveRecapArgs.is(input) || Object.keys(input).some((key) => !Object.hasOwn(archiveRecapArgs.shape ?? {}, key))) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Choose a finished event Recap." } };
  }
  const task = opts.task();
  const agent = ctx["svc.agent"];
  const { city, me } = opts.snapshot();
  if (!city || !task || task.job !== input.job || task.owner !== me || task.state !== "done") return writeConflict();
  const edit = input.editedWithAgent === true;
  if (edit && (!isCreatorDid(me) || isCitySelfCredit({ did: me }, ctx.city.source.getSnapshot()))) return writeConflict();
  const allowed = (allowCityScope = false) => {
    const state = opts.snapshot();
    const bot = state.bots.find((b) => b.id === task.bot);
    return (
      state.canManageCity &&
      !state.cityClosed &&
      state.me === me &&
      state.city === city &&
      (task.scope === "self" || allowCityScope) &&
      !!bot &&
      (bot.scope === "self" || allowCityScope) &&
      resolveBotConnectedPlugins(bot, state.plugins, state.disabledPlugins).includes("archive")
    );
  };
  if (!allowed(true)) return coordinatorForbiddenOutcome();
  if (!agent) return { ok: false, error: { code: "unavailable", retryable: true, messageKey: "Connect to the city to add this Recap." } };
  const remote = await agent.call("get", { job: input.job, after: 0 }).catch(() => undefined);
  if (!remote) return { ok: false, error: { code: "offline", retryable: true, messageKey: "Connect to the city to add this Recap." } };
  if (
    !allowed(remote.profile === "assistant") ||
    opts.task() !== task ||
    remote.bot !== task.bot ||
    remote.job !== task.job ||
    remote.owner !== me ||
    (remote.profile !== "writing" && remote.profile !== "assistant") ||
    remote.state !== "done"
  )
    return writeConflict();
  const items = remote.deliverables ?? [];
  const draft = items.find((i) => i.id === input.deliverableId);
  const trigger = remote.events.findLast((e) => e.kind === "routine");
  const done = remote.events.findLast((e) => e.kind === "done");
  let source: RecapSource | undefined;
  if (remote.profile === "writing") {
    if (
      !trigger ||
      !done ||
      done.seq <= trigger.seq ||
      parseBodyJson(done.data)?.verified !== true ||
      task.events.findLast((e) => e.kind === "routine")?.data !== trigger.data
    )
      return writeConflict();
    source = recapSource(trigger.data);
  } else {
    if (!done || trigger || !draft || parseBodyJson(draft.body)?.workKind === "article") return writeConflict();
    source = recapSource(draft.body);
  }
  const candidateItems = remote.profile === "writing" ? items : draft ? [draft] : [];
  const articles = source && recapArticles(candidateItems, source);
  const matched = articles?.find((a) => a.deliverableId === input.deliverableId);
  if (
    !source ||
    !draft ||
    !articles ||
    !matched ||
    items.some(
      (d) =>
        !task.deliverables.some(
          (t) => t.id === d.id && t.kind === d.kind && t.body === d.body && t.title === d.title && t.summary === d.summary,
        ),
    )
  )
    return writeConflict();
  const lang = translationLang(input.lang);
  const selected = task.deliverables.find((d) => d.id === draft.id);
  const preview = selected && previewDeliverable(selected);
  if (preview?.kind !== "post_article") return writeConflict();
  const hasAudioInput = Boolean(source.audio || source.parts?.length);
  if ((hasAudioInput && !source.recordingParts?.length) || (!source.transcript && !source.audio))
    return {
      ok: false,
      error: { code: "conflict", retryable: false, messageKey: "Refresh the event materials before adding this Recap." },
    };
  const compiled = compileRecapArticle(source, { ...matched, title: preview.title, lead: preview.lead }, lang);
  if (!compiled)
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Check the Recap, slide numbers and recording times." } };
  const directCaptions = articleCaptions(articles, source.durationMs);
  if (directCaptions === null)
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Check the Recap, slide numbers and recording times." } };
  let captions = directCaptions;
  if (!captions) {
    const legacyVerbatim = items
      .map((item) => (item.kind === "post_article" ? readRecapEdition(item.body, source, item.blobs) : undefined))
      .find((ed) => ed?.verbatim);
    if (legacyVerbatim) {
      captions = spokenLines(legacyVerbatim);
      if (!captions)
        return {
          ok: false,
          error: { code: "invalid", retryable: false, messageKey: "Check the Recap, slide numbers and recording times." },
        };
    }
  }

  const cityView = ctx.city.source.getSnapshot();
  const [decks, files, existingArticles, happening] = await Promise.all([
    DeckMaterials.list(ctx.store, { to: city }),
    FileMaterials.list(ctx.store, { to: city }),
    DeckArticles.list(ctx.store, { to: city, by: me }),
    resolveEventHappeningFromStore(ctx.store, cityView, city, source.event, ctx["domain.events"]),
  ]);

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

  const publicFiles = files.filter((f) => f.body.private !== true);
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
  const rawPages = Math.max(matched.slideCount ?? 0, source.slideCount ?? 0, matchedDeck?.body.pages ?? 0, maxReferencedSlide);
  const resolvedPages = hasSlides && rawPages > 0 ? Math.min(rawPages, 2000) : undefined;

  let resolvedCover: DeckArticle["cover"];
  if (compiled.cover) {
    const coverFile = publicFiles.find((f) => `${f.by}~${f.key}` === compiled.cover);
    const coverPic = source.pictures.find((p) => p.ref === compiled.cover);
    if (coverFile && (coverFile.body.w ?? 0) > 0 && (coverFile.body.h ?? 0) > 0) {
      resolvedCover = {
        cid: coverFile.body.file.cid,
        type: coverFile.body.file.type,
        size: coverFile.body.file.size,
        w: coverFile.body.w ?? 0,
        h: coverFile.body.h ?? 0,
        ...(coverFile.body.file.blob ? { blob: coverFile.body.file.blob } : {}),
      };
    } else {
      const cid = coverFile?.body.file.cid ?? coverPic?.cid;
      const mime = coverFile?.body.file.type ?? coverPic?.mime;
      const size = coverFile?.body.file.size ?? coverPic?.size;
      if (cid && mime?.startsWith("image/") && size && size > 0) {
        const bytes = await ctx.files.read(cid).catch(() => undefined);
        const dims = bytes && imageDimensions(bytes);
        if (bytes && dims) {
          resolvedCover = {
            cid,
            type: mime,
            size,
            w: dims.w,
            h: dims.h,
            blob: blobRef(bytes, mime),
          };
        }
      }
    }
  }

  const parsedDraftBody = parseBodyJson(draft.body);
  const explicitSpeakers = Array.isArray(parsedDraftBody?.speakers)
    ? parsedDraftBody.speakers.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim())
    : undefined;
  const creator = buildRecapCreators({
    view: cityView,
    event: happening,
    deckCreators: matchedDeck?.body.creator,
    explicitSpeakers,
  });

  const work = `recap-${recapBlockId(`${source.event}\0${compiled.recording}`).slice(0, 32)}`;
  const key = `${work}:${lang}`;
  const existing = existingArticles.find((a) => a.key === key);
  const payload = utf8(
    JSON.stringify({
      lang,
      ...compiled.manuscript,
      ...(captions?.length ? { captions } : {}),
    }),
  );
  const kept = await ctx.files.put(payload, "application/json").catch(() => undefined);
  if (!kept) return reviewWrite();

  const promotedFigureWrites: { readonly key: string; readonly body: Parameters<typeof FileMaterials.put>[1]["body"] }[] = [];
  const promotedFromRefs: string[] = [];
  for (const fig of compiled.promotedSlides) {
    const bytes = await ctx.files.read(fig.cid).catch(() => undefined);
    if (!bytes || bytes.byteLength === 0) continue;
    const dims = imageDimensions(bytes);
    const figKey = `${work}-fig-${fig.slide}`;
    const figBody: Parameters<typeof FileMaterials.put>[1]["body"] = {
      kind: "image",
      title: (fig.caption || preview.title).slice(0, 120),
      ...(dims ? { w: dims.w, h: dims.h } : {}),
      file: {
        cid: fig.cid,
        type: fig.mime,
        size: bytes.byteLength,
        blob: blobRef(bytes, fig.mime),
      },
    };
    if (!FileMaterials.fits(figBody)) continue;
    promotedFigureWrites.push({ key: figKey, body: figBody });
    promotedFromRefs.push(`${me}~${figKey}`);
  }

  const fromList = [...new Set([...source.from, ...promotedFromRefs])].slice(0, 60);
  const contribution = draftAgentCredit(remote, draft, city);
  const repeated = existing?.body.file === kept.cid ? existing : undefined;
  let prior = repeated && archiveCreditsOf(repeated.body);
  if (repeated && edit) {
    const ref = `${repeated.by}~${repeated.key}`;
    const rows = await ArchiveCredits.list(ctx.store, { to: city, key: archiveCreatorKey(ref, true) });
    const update = archiveCreditUpdates(rows)(ref, (by) => by === me || cityView.holders.coordinator.includes(by), repeated);
    if (update && !rows.some((row) => row.cid === update.cid && row.by === me)) return writeConflict();
    prior = update?.credits ?? prior;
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
    title: (compiled.manuscript.title ?? preview.title).slice(0, 300),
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
    blob: kept.ref,
  };
  if (!DeckArticles.fits(articleBody)) return reviewWrite();
  if (!allowed() || opts.task() !== task) return writeConflict();

  try {
    for (const fig of promotedFigureWrites) {
      await FileMaterials.put(ctx.store, { key: fig.key, to: city, body: fig.body });
    }
    if (!repeated || edit) await DeckArticles.put(ctx.store, { key, to: city, body: articleBody });
  } catch {
    return reviewWrite();
  }

  const written = (await ctx.store.query({ type: DeckArticles.type, by: me, key, to: city, limit: 1 }))[0];
  const pending = written?.pending === true;
  const created = !repeated;
  const id = recapBlockId(`work:${work}`);
  const code = id.slice(0, 10);
  const saved: ArchiveRecapResult = {
    id,
    code,
    channelId: recapBlockId(source.event),
    href: `/archive/b/${code}?article=${lang}`,
    created,
    pending,
    articleCreated: created,
    lang,
    sections: compiled.manuscript.sections.length,
  };
  if (!archivedRecap.is(saved) || !allowed() || opts.task() !== task) return reviewWrite();
  if (saved.pending) return { ok: true, data: saved };
  await recordPluginActionReceipt({
    data: ctx.data,
    city: ctx.city.source.getSnapshot(),
    now: ctx.clock.now(),
    job: task.job,
    bot: task.bot,
    role: task.role,
    scope: "self",
    deliverableId: draft.id,
    title: preview.title,
    targetKeys: ["arc/article", saved.href],
    onLocalReceipt: opts.onLocalReceipt,
  });
  return { ok: true, data: saved };
}
