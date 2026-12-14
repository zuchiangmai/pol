import { recordSlug } from "@pol/contract/routes";
import { sha256, toHex, utf8 } from "@pol/zu";
import { type Infer, s } from "../schema.ts";

export const RECAP_TASK_PREFIX = "[Event recap ";
export const RECAP_DEFAULT_DELAY = 30;
export const RECAP_BOT = "pol";

export function recapBlockId(ref: string): string {
  return toHex(sha256(utf8(ref)));
}

export function recapSlidesHref(ref: string): string {
  return `/archive/b/${recordSlug(recapBlockId(ref), "")}`;
}

export function recapDelay(schedule: string | undefined): number | undefined {
  const match = /^after-event:(0|[1-9]\d{0,3})$/.exec(schedule ?? "");
  return match && Number(match[1]) <= 1440 ? Number(match[1]) : undefined;
}

const RecapPicture = s.object({
  cid: s.text(200),
  mime: s.text(80),
  size: s.int(),
  ref: s.text(600),
  slide: s.optional(s.int()),
});
export type RecapPicture = Infer<typeof RecapPicture>;

const RecapSource = s.object({
  id: s.text(64),
  event: s.text(600),
  from: s.array(s.text(600), 40),
  pictures: s.array(RecapPicture, 200),
  presentation: s.optional(s.text(200)),
  slideCount: s.optional(s.int()),
  flips: s.optional(s.array(s.object({ t: s.int(), page: s.int() }), 5000)),
  flipEnd: s.optional(s.int()),
  transcript: s.optional(s.text(200)),
  audio: s.optional(s.text(200)),
  durationMs: s.optional(s.int()),
  reviewOnly: s.optional(s.boolean()),
  recordingParts: s.optional(s.array(s.object({ cid: s.text(200), offset: s.int() }), 2000)),
  parts: s.optional(s.array(s.object({ cid: s.text(200), mime: s.text(80), offset: s.int() }), 2000)),
});
export type RecapSource = Infer<typeof RecapSource>;

export function recapSource(data: string): RecapSource | undefined {
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return;
  }
  if (!payload || typeof payload !== "object" || !("recap" in payload)) return;
  const source = payload.recap;
  if (!RecapSource.is(source) || !/^[0-9a-f]{32}$/.test(source.id) || !source.from.length || !source.pictures.length) return;
  if (source.durationMs !== undefined && source.durationMs <= 0) return;
  if (source.parts && (!source.audio || source.parts[0]?.cid !== source.audio || source.parts.some((part) => part.offset < 0))) return;
  if (source.pictures.some((p) => !source.from.includes(p.ref) || !p.mime.startsWith("image/") || p.size <= 0)) return;
  return source;
}

const RecapBlock = s.object({
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(5000)),
  caption: s.optional(s.string(400)),
  cite: s.optional(s.string(200)),
  timeLabel: s.optional(s.string(32)),
  level: s.optional(s.int()),
  slide: s.optional(s.int()),
  cid: s.optional(s.string(200)),
  cover: s.optional(s.boolean()),
});
export const RecapEdition = s.object({
  edition: s.oneOf("story", "manuscript"),
  verbatim: s.optional(s.boolean()),
  cueTimes: s.optional(s.array(s.int(), 24_000)),
  slideCount: s.optional(s.int()),
  lead: s.optional(s.string(1000)),
  blocks: s.array(RecapBlock, 360),
});
export type RecapEdition = Infer<typeof RecapEdition>;

export function recapProse(text: unknown): string {
  return typeof text === "string" ? text.replace(/https?:\/\/\S+/giu, "").trim() : "";
}

export function readRecapEdition(raw: string, source: RecapSource): RecapEdition | undefined {
  let draft: unknown;
  try {
    draft = JSON.parse(raw);
  } catch {
    return;
  }
  if (!RecapEdition.is(draft)) return;
  const { blocks, edition } = draft;
  if (!blocks.some((b) => b.kind === "paragraph" && (draft.verbatim ? b.text?.trim() : recapProse(b.text)))) return;
  const images = blocks.filter((b) => b.kind === "image");
  if (draft.verbatim) {
    const pages = source.pictures.filter((p) => p.slide && p.slide > 0);
    if (edition !== "manuscript" || !images.length || draft.slideCount !== (source.slideCount ?? pages.length)) return;
    if (images.some((b) => !pages.some((p) => p.cid === b.cid && p.slide === b.slide))) return;
    if (blocks.some((b) => b.kind !== "image" && (b.kind !== "paragraph" || !b.timeLabel))) return;
  } else if (images.length > 20 || images.some((b) => !source.pictures.some((p) => p.cid === b.cid))) return;
  const covers = blocks.filter((b) => b.cover);
  if (
    (draft.verbatim && covers.length) ||
    covers.length > 1 ||
    covers.some((b) => b.kind !== "image" || images.some((i) => i !== b && i.cid === b.cid))
  )
    return;
  if (edition === "story" && !images.some((b) => !b.cover)) return;
  if (edition === "manuscript" && !blocks.some((b) => b.timeLabel && (b.kind === "paragraph" || b.kind === "quote"))) return;
  if (blocks.some((b) => (b.kind !== "divider" && b.kind !== "image" && !b.text?.trim()) || (b.kind === "quote" && !b.timeLabel))) return;
  return draft;
}

export function recapEditions(items: readonly { kind: string; body: string; title: string }[], source: RecapSource) {
  const editions = items.flatMap((item) => {
    const draft = item.kind === "post_article" ? readRecapEdition(item.body, source) : undefined;
    return draft ? [{ ...draft, title: item.title }] : [];
  });
  const story = editions.find((d) => d.edition === "story");
  const manuscript = editions.find((d) => d.edition === "manuscript");
  const prose = (draft: RecapEdition) =>
    draft.blocks
      .filter((b) => b.kind === "paragraph" || b.kind === "quote")
      .map((b) => recapProse(b.text))
      .join("")
      .replace(/\s+/g, "")
      .toLowerCase();
  if (items.length !== 2 || !story || !manuscript || prose(story) === prose(manuscript)) return;
  return { story, manuscript };
}
