import {
  type CityView,
  type CreatorCredits,
  creatorFields,
  type DeckMaterial,
  type Infer,
  type Manuscript,
  manuscriptProblems,
  presentationFile,
  s,
  translationLang,
} from "@pol/app-kit";
import { captionLines } from "./article.ts";
import { legacyCityPair } from "./article-languages.ts";
import { canFlip, idOf, pairedArticleBlockOf, visible, type World } from "./fold.ts";
import type { ArcBlock } from "./model.ts";
import type { ArchiveSlice } from "./units.ts";

export const composeConflict = "This recording and presentation already have a different article. Open it to review.";
export const composeMissing = "Choose public slides, a recording and any photos from the same event.";
export const composeChanged = "The event materials changed. Review them again.";
export const composeInvalid = "Check the language, article, page numbers and times.";
export const composeMismatch = "This presentation has more than one matching transcript. Select one explicitly.";

export const compositionArgs = s.object({
  ...creatorFields,
  channel: s.doc(s.text(600), "Public event ID, reference, short code or slug"),
  slides: s.doc(s.text(600), "Existing presentation file or slide transcript in that event, by ID, code or reference"),
  recording: s.doc(s.text(600), "Existing recording in that event, by ID, code or take reference"),
  title: s.optional(s.doc(s.text(120), "Title for a new slide transcript. Defaults to the presentation title.")),
  cover: s.optional(s.doc(s.text(600), "Existing photo in that event, by ID, code or reference")),
  lang: s.optional(s.doc(s.text(35), "Language of a new edited article, together with markdown")),
  markdown: s.optional(
    s.doc(s.text(400_000), "Optional article in archive.saveArticle Markdown with section times, slide figures and event photos."),
  ),
  captions: s.optional(
    s.doc(captionLines, "Verified speech in the recording, with millisecond times. Only missing intervals are added to this article."),
  ),
  expect: s.optional(
    s.doc(
      s.object({
        slides: s.optional(s.text(200)),
        pages: s.optional(s.int()),
        audio: s.optional(s.array(s.text(200), 2000)),
        parts: s.optional(s.array(s.object({ cid: s.text(200), offset: s.int() }), 2000)),
        durationMs: s.optional(s.int()),
        transcript: s.optional(s.text(200)),
        photos: s.optional(s.array(s.object({ id: s.text(64), cid: s.text(200) }), 40)),
      }),
      "Pin the source files and recording parts the assistant reviewed. Changes stop the write.",
    ),
  ),
});

export interface Composition {
  readonly channel: string;
  readonly slides: string;
  readonly recording: string;
  readonly title?: string;
  readonly cover?: string;
  readonly lang?: string;
  readonly article?: Manuscript;
  readonly credits?: CreatorCredits;
  readonly captions?: Infer<typeof compositionArgs>["captions"];
  readonly expect?: Infer<typeof compositionArgs>["expect"];
  readonly inferredPages?: number;
}

export interface CompositionResult {
  readonly id: string;
  readonly created: boolean;
  readonly pending: boolean;
  readonly articleCreated: boolean;
  readonly sections: number;
  readonly lang: string;
}

function published(w: World, b: ArcBlock | undefined, channel: string, local?: string): b is ArcBlock {
  return !!b && b.event === channel && !b.archived && (!b.pending || b.ref === local) && !b.reel && b.state === "open" && visible(w, b, "");
}

function language(code: string) {
  return translationLang(
    code
      .toLowerCase()
      .split("-")
      .map((part, index) =>
        !index ? part : part.length === 2 ? part.toUpperCase() : part.length === 4 ? part.slice(0, 1).toUpperCase() + part.slice(1) : part,
      )
      .join("-"),
  );
}

export function composition(w: World, data: ArchiveSlice, input: Composition, view: CityView, me: string) {
  const c = w.chans.get(input.channel);
  const slides = w.blocks.get(input.slides);
  const audio = w.blocks.get(input.recording);
  const event = c && data.calendar(view).find((e) => e.ref === c.ref);
  if (
    c?.kind !== "event" ||
    c.ev?.review !== "ok" ||
    !event ||
    event.standing !== "on" ||
    event.binned ||
    event.archived ||
    (event.body.scope && event.body.scope !== "public") ||
    (!view.residents.includes(me) && !view.holders.coordinator.includes(me) && !(event.hosts ?? [event.host]).includes(me)) ||
    c.pending ||
    !published(w, slides, c.id) ||
    !published(w, audio, c.id) ||
    audio.kind !== "audio" ||
    (slides.kind !== "file" && slides.kind !== "deck")
  )
    throw new Error(composeMissing);
  const tape = w.tapes.get(audio.take);
  const file = slides.files?.[0];
  const format = file && presentationFile(file);
  const pages =
    slides.pages ||
    (slides.kind === "file" && input.expect?.slides === file?.file ? input.expect?.pages : 0) ||
    (slides.kind === "file" || slides.kind === "deck" ? input.inferredPages : 0) ||
    0;
  if (
    !tape ||
    tape.archived ||
    tape.reel ||
    (tape.event && tape.event !== c.ref) ||
    !tape.parts.length ||
    tape.dur <= 0 ||
    !file ||
    pages < 1 ||
    pages > 2000 ||
    !file.file ||
    file.size <= 0 ||
    (slides.kind === "file" && (!format || format === "gslides"))
  )
    throw new Error(composeMissing);
  const take = data.takes.find((r) => `${r.by}~${r.key}` === tape.id);
  const expected = input.expect;
  if (
    !take ||
    take.pending ||
    take.archived ||
    !take.body.end ||
    (expected?.slides && expected.slides !== file.file) ||
    (expected?.pages !== undefined && expected.pages !== pages) ||
    (expected?.transcript && expected.transcript !== take.body.text?.file) ||
    (expected?.durationMs !== undefined && expected.durationMs !== tape.dur) ||
    (expected?.parts &&
      (expected.parts.length !== tape.parts.length ||
        expected.parts.some((part, i) => tape.parts[i]?.file !== part.cid || tape.parts[i]?.t0 !== part.offset))) ||
    (expected?.audio && (expected.audio.length !== tape.parts.length || expected.audio.some((cid, i) => tape.parts[i]?.file !== cid)))
  )
    throw new Error(composeChanged);
  if (
    input.captions &&
    (!input.article ||
      !expected?.parts?.length ||
      expected.transcript !== take.body.text?.file ||
      input.captions.some((s) => s.t < 0 || s.d < 0 || s.t + s.d > tape.dur))
  )
    throw new Error(composeInvalid);
  const lang = language(input.lang ?? "");
  if (
    input.article
      ? !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(lang) ||
        manuscriptProblems(input.article, { pages, durMs: tape.dur }).length ||
        input.article.sections.some((sec) => sec.t > tape.dur)
      : input.lang !== undefined
  )
    throw new Error(composeInvalid);
  const from = new Set([slides.ref, audio.ref]);
  const photo = (id: string) => {
    const image = w.blocks.get(id);
    if (!published(w, image, c.id) || image.kind !== "image" || !image.pic || !image.picType.startsWith("image/"))
      throw new Error(composeMissing);
    const pin = expected?.photos?.find((p) => p.id === id);
    if (expected?.photos && pin?.cid !== image.pic) throw new Error(composeChanged);
    from.add(image.ref);
    const found =
      data.files.find((f) => `${f.by}~${f.key}` === image.ref)?.body.file ??
      data.items.find((f) => `${f.by}~${f.key}` === image.ref)?.body.pic;
    if (!found || found.cid !== image.pic || found.size <= 0) throw new Error(composeMissing);
    return { cid: found.cid, type: found.type, size: found.size, w: image.w, h: image.h, ...(found.blob ? { blob: found.blob } : {}) };
  };
  const cover = input.cover ? photo(input.cover) : undefined;
  for (const sec of input.article?.sections ?? []) for (const p of sec.paragraphs) if (p.photo) photo(p.photo);
  if (from.size > 60) throw new Error(composeInvalid);

  const key = `linked-${idOf(JSON.stringify([c.ref, tape.id, file.file])).slice(0, 48)}`;
  const ref = `${me}~${key}`;
  const matches =
    slides.kind === "deck"
      ? [slides]
      : [...w.blocks.values()].filter(
          (b) => b.kind === "deck" && b.event === c.id && b.take === tape.id && b.files?.some((f) => f.file === file.file),
        );
  if (matches.length > 1) throw new Error(composeMismatch);
  const existing = matches[0];
  const linked = slides.kind === "file" && existing?.ref === ref;
  if (existing && slides.kind === "file" && !linked) throw new Error(composeMismatch);
  if (
    existing &&
    (!published(w, existing, c.id, linked ? ref : undefined) ||
      existing.take !== tape.id ||
      existing.pages !== pages ||
      existing.files?.[0]?.file !== file.file)
  )
    throw new Error(composeMissing);
  if (!existing && (w.blocks.has(idOf(ref)) || data.decks.some((d) => d.by === me && d.key === key))) throw new Error(composeChanged);
  const raw = data.files.find((f) => `${f.by}~${f.key}` === slides.ref)?.body;
  if (
    slides.kind === "file" &&
    (raw?.kind !== "file" || raw.file.cid !== file.file || (raw.pages !== undefined && raw.pages !== 0 && raw.pages !== pages))
  )
    throw new Error(composeChanged);
  const picture = cover ?? raw?.cover;
  const title = input.title?.trim() || slides.title;
  if (existing) {
    const saved = data.decks.find((d) => `${d.by}~${d.key}` === existing.ref)?.body;
    if (
      !saved ||
      (input.title && existing.title !== title) ||
      (cover && cover.cid !== existing.pic) ||
      (linked &&
        (existing.title !== title ||
          saved.cover?.cid !== picture?.cid ||
          saved.event !== c.ref ||
          saved.files.length !== 1 ||
          saved.take !== tape.id ||
          !saved.from?.includes(slides.ref) ||
          !saved.from.includes(audio.ref)))
    )
      throw new Error(composeConflict);
  }
  if (existing && input.captions && !canFlip(w, existing, me)) throw new Error(composeConflict);
  const body: DeckMaterial | undefined =
    existing || !raw
      ? undefined
      : {
          event: c.ref,
          take: tape.id,
          title,
          pages,
          files: [raw.file],
          ...(picture ? { cover: picture } : {}),
          ...(slides.creator ? { creator: slides.creator } : {}),
          ...(slides.creditText ? { creditText: slides.creditText } : {}),
          from: [...from],
        };
  const target = existing?.ref ?? ref;
  const existingArt = existing ? (pairedArticleBlockOf(w.blocks, existing) ?? existing) : undefined;
  if (existingArt && lang === "en" && legacyCityPair(existingArt, w.city.did)) throw new Error(composeConflict);
  const arts = data.arts.filter(
    (a) => a.body.deck !== undefined && !a.body.work?.trim() && data.v02.here(a.body.deck) === target && language(a.body.lang) === lang,
  );
  const pending = !!existing?.pending || arts.some((a) => !!a.pending);
  return { key, ref: target, id: idOf(target), existing, body, lang, arts, tape, slides, pending };
}
