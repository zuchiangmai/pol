import { resolveCityDid } from "@pol/contract/city";
import { recordSlug } from "@pol/contract/routes";
import { sha256, toHex, utf8 } from "@pol/zu";
import { type Infer, s } from "../schema.ts";
import {
  type CityCreditScope,
  CREATOR_ROLE_LABELS,
  type Creator,
  type CreatorCredits,
  classifyCreatorRole,
  isCitySelfCredit,
  isCreatorDid,
  pruneAgentCollaborators,
} from "./creator.ts";
import { manuscriptSubtitle, RECAP_SUBTITLE_MAX } from "./manuscript.ts";

function normalizeSpeakerKey(raw: string | undefined): string {
  return (raw ?? "").trim().replace(/\s+/gu, " ").toLowerCase();
}

function canonicalRecapCreator(person: Creator, city: CityCreditScope): Creator | undefined {
  if (person.type === "Organization") return undefined;
  const rawDid = person.did?.trim();
  const resolvedDid = rawDid && isCreatorDid(rawDid) ? resolveCityDid(city, rawDid) : undefined;
  const cleanName = person.name?.trim().replace(/\s+/gu, " ") || undefined;
  const candidate: Creator = {
    ...(resolvedDid ? { did: resolvedDid } : {}),
    ...(cleanName ? { name: cleanName } : {}),
    ...(person.type ? { type: person.type } : {}),
    ...(person.url ? { url: person.url } : {}),
    ...(person.roleName ? { roleName: person.roleName } : {}),
  };
  if ((!candidate.did && !candidate.name) || isCitySelfCredit(candidate, city)) return undefined;
  return candidate;
}

export function recapSpeakerCredits(names: readonly string[] | undefined, view: CityCreditScope): readonly Creator[] {
  const speakers = new Map<string, Creator>();
  for (const value of names ?? []) {
    const trimmed = value.trim().replace(/\s+/gu, " ");
    if (!trimmed || trimmed.length > 512) continue;
    if (isCreatorDid(trimmed)) {
      const did = resolveCityDid(view, trimmed);
      if (!isCitySelfCredit({ did }, view)) {
        const key = `did:${did}`;
        if (!speakers.has(key)) speakers.set(key, { did, roleName: CREATOR_ROLE_LABELS.speaker });
      }
      continue;
    }
    if (trimmed.length > 160 || /^(?:did:|https?:)/iu.test(trimmed) || isCitySelfCredit({ name: trimmed }, view)) continue;
    const key = `name:${trimmed}`;
    if (!speakers.has(key)) speakers.set(key, { name: trimmed, roleName: CREATOR_ROLE_LABELS.speaker });
  }
  return [...speakers.values()];
}

export function resolveRecapCredits(
  base: CreatorCredits,
  deck: CreatorCredits | undefined,
  agenda: readonly Creator[] | undefined,
  city: CityCreditScope,
): CreatorCredits {
  const deckSpeakers = (deck?.creator ?? [])
    .map((person) => canonicalRecapCreator(person, city))
    .filter((person): person is Creator => person !== undefined && classifyCreatorRole(person.roleName, "speaker") === "speaker");
  const performers = (agenda ?? [])
    .map((person) => canonicalRecapCreator(person, city))
    .filter((person): person is Creator => person !== undefined);
  const rawOwn = (base.creator ?? [])
    .map((person) => canonicalRecapCreator(person, city))
    .filter((person): person is Creator => person !== undefined);

  const candidates = [...deckSpeakers, ...performers];
  const didsByName = new Map<string, Set<string>>();
  const nameByDid = new Map<string, string>();
  for (const cand of candidates) {
    if (cand.did && cand.name && !nameByDid.has(cand.did)) {
      nameByDid.set(cand.did, cand.name);
    }
    const norm = normalizeSpeakerKey(cand.name);
    if (cand.did && norm) {
      const set = didsByName.get(norm);
      if (set) set.add(cand.did);
      else didsByName.set(norm, new Set([cand.did]));
    }
  }

  const ownNamelessCounts = new Map<string, number>();
  for (const person of rawOwn) {
    if (person.did) continue;
    const norm = normalizeSpeakerKey(person.name);
    if (norm) ownNamelessCounts.set(norm, (ownNamelessCounts.get(norm) ?? 0) + 1);
  }

  const hadExplicitDidCredit = rawOwn.some((person) => {
    if (!person.did) return false;
    const role = classifyCreatorRole(person.roleName);
    return role === "speaker" || role === "author";
  });
  const hadAnySpeakerOrAuthor = rawOwn.some((person) => {
    const role = classifyCreatorRole(person.roleName);
    return role === "speaker" || role === "author";
  });

  const enrichedOwn = rawOwn.map((person): Creator => {
    if (person.did) {
      const matchedName = !person.name ? nameByDid.get(person.did) : undefined;
      return matchedName ? { ...person, name: matchedName } : person;
    }
    const role = classifyCreatorRole(person.roleName);
    if (role !== "speaker" && role !== "author") return person;
    const norm = normalizeSpeakerKey(person.name);
    if (!norm || (ownNamelessCounts.get(norm) ?? 0) !== 1) return person;
    const matchedDids = didsByName.get(norm);
    const uniqueDid = matchedDids && matchedDids.size === 1 ? [...matchedDids][0] : undefined;
    return uniqueDid ? { ...person, did: uniqueDid } : person;
  });

  const enrichedHasDid = enrichedOwn.some((person) => {
    if (!person.did) return false;
    const role = classifyCreatorRole(person.roleName);
    return role === "speaker" || role === "author";
  });
  const sourceSpeakers = deckSpeakers.length > 0 ? deckSpeakers : performers;
  const fallbackSpeakers = hadExplicitDidCredit
    ? []
    : hadAnySpeakerOrAuthor
      ? enrichedHasDid
        ? sourceSpeakers.filter((person) => Boolean(person.did))
        : []
      : sourceSpeakers;

  const merged: Creator[] = [];
  const speakerIndexByDid = new Map<string, number>();
  const seenExact = new Set<string>();
  const pushCreator = (person: Creator) => {
    const role = classifyCreatorRole(person.roleName);
    if (person.did && (role === "speaker" || role === "author")) {
      const existingIdx = speakerIndexByDid.get(person.did);
      if (existingIdx !== undefined) {
        const prev = merged[existingIdx];
        if (prev) {
          merged[existingIdx] = {
            ...prev,
            ...(!prev.name && person.name ? { name: person.name } : {}),
            ...(!prev.url && person.url ? { url: person.url } : {}),
          };
        }
        return;
      }
      speakerIndexByDid.set(person.did, merged.length);
    }
    const exactKey = JSON.stringify([person.did, person.name, person.type, person.url, person.roleName]);
    if (seenExact.has(exactKey)) return;
    seenExact.add(exactKey);
    merged.push(person);
  };

  for (const person of enrichedOwn) {
    const role = classifyCreatorRole(person.roleName);
    if (role === "speaker" || role === "author") pushCreator(person);
  }
  for (const person of fallbackSpeakers) {
    pushCreator({ ...person, roleName: CREATOR_ROLE_LABELS.speaker });
  }
  for (const person of enrichedOwn) {
    const role = classifyCreatorRole(person.roleName);
    if (role !== "speaker" && role !== "author") pushCreator(person);
  }

  const creditText = base.creditText ?? deck?.creditText;
  const { creator: _stored, ...credits } = base;
  return pruneAgentCollaborators(
    {
      ...credits,
      ...(merged.length ? { creator: merged } : {}),
      ...(creditText ? { creditText } : {}),
    },
    undefined,
    city.seatDids,
  );
}

export const RECAP_TASK_PREFIX = "[Event recap ";
export const RECAP_DEFAULT_DELAY = 30;
export const RECAP_BOT = "pol";

export function recapBlockId(ref: string): string {
  return toHex(sha256(utf8(ref)));
}

export function recapSlidesHref(ref: string): string {
  return `/archive/b/${recordSlug(recapBlockId(ref), "")}`;
}

export function recapCueHref(ref: string, time: string | number): string {
  const seconds = typeof time === "number" ? time / 1000 : time.split(":").reduce((total, part) => total * 60 + Number(part), 0);
  return recapSlidesHref(ref) + (Number.isFinite(seconds) && seconds >= 0 ? `?t=${seconds}` : "");
}

export function recapDelay(schedule: string | undefined): number | undefined {
  const match = /^after-event:(0|[1-9]\d{0,3})$/.exec(schedule ?? "");
  return match && Number(match[1]) <= 1440 ? Number(match[1]) : undefined;
}

export function draftSchedule(schedule?: string) {
  const match = /^draft-event:(0|30|60):(zh-Hans|en|th):(-|en,th|zh-Hans,th|zh-Hans,en):(1|3|10)$/.exec(schedule ?? "");
  if (!match?.[2] || !match[3]) return;
  const subtitleLanguages = match[3] === "-" ? [] : match[3].split(",");
  if (subtitleLanguages.includes(match[2])) return;
  return { delay: Number(match[1]), language: match[2], subtitleLanguages, limit: Number(match[4]) };
}

export function automaticArticle(data: string) {
  const source = recapSource(data);
  if (!source?.reviewOnly) return;
  const payload: unknown = JSON.parse(data);
  if (
    !s.object({ manual: s.boolean(), draftRule: s.text(80), draftFilter: s.text(100), schedule: s.text(120) }).is(payload) ||
    payload.manual
  )
    return;
  const rule = draftSchedule(payload.schedule);
  if (rule)
    return {
      ...rule,
      id: payload.draftRule,
      signature: recapBlockId(JSON.stringify([payload.draftRule, payload.draftFilter, payload.schedule])),
    };
}

const RecapPicture = s.object({
  cid: s.text(200),
  mime: s.text(80),
  size: s.int(),
  ref: s.text(600),
  slide: s.optional(s.int()),
});
export type RecapPicture = Infer<typeof RecapPicture>;

const RecapPresentationFile = s.object({
  cid: s.text(200),
  mime: s.text(120),
  size: s.int(),
  name: s.optional(s.text(200)),
});
export type RecapPresentationFile = Infer<typeof RecapPresentationFile>;

const RecapSource = s.object({
  id: s.text(64),
  event: s.text(600),
  from: s.array(s.text(600), 60),
  pictures: s.array(RecapPicture, 240),
  presentation: s.optional(s.text(200)),
  presentationFile: s.optional(RecapPresentationFile),
  slideCount: s.optional(s.int()),
  flips: s.optional(s.array(s.object({ t: s.int(), page: s.int() }), 5000)),
  flipEnd: s.optional(s.int()),
  transcript: s.optional(s.text(200)),
  transcriptPatches: s.optional(s.array(s.text(200), 20)),
  recording: s.optional(s.text(600)),
  replacement: s.optional(s.object({ original: s.text(600), offsetMs: s.int() })),
  translations: s.optional(s.array(s.object({ lang: s.string(40), file: s.string(200) }), 20)),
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
  if (
    !RecapSource.is(source) ||
    !/^[0-9a-f]{32}$/.test(source.id) ||
    !source.from.length ||
    (!source.pictures.length &&
      !source.presentationFile &&
      !(source.transcript || source.transcriptPatches?.length || source.audio || source.recordingParts?.length || source.parts?.length))
  )
    return;
  if (source.durationMs !== undefined && source.durationMs <= 0) return;
  if (source.parts && (!source.audio || source.parts[0]?.cid !== source.audio || source.parts.some((part) => part.offset < 0))) return;
  if (source.pictures.some((p) => !source.from.includes(p.ref) || !p.mime.startsWith("image/") || p.size <= 0)) return;
  if (source.presentationFile && source.presentationFile.size <= 0) return;
  return source;
}

const CityEditorial = s.object({
  cityEditorial: s.boolean(),
  manual: s.boolean(),
  article: s.object({ language: s.text(35), subtitleLanguages: s.optional(s.array(s.text(35), 8)) }),
});

export function cityArticle(data: string) {
  const source = recapSource(data);
  if (!source?.reviewOnly || !source.recordingParts?.length) return;
  const payload: unknown = JSON.parse(data);
  if (!CityEditorial.is(payload) || !payload.cityEditorial || payload.manual || "draftRule" in payload) return;
  return { language: payload.article.language, event: source.event };
}

const boldRange = {
  is: (value: unknown): value is readonly [number, number] =>
    Array.isArray(value) && value.length === 2 && value.every(Number.isSafeInteger),
};
const boldRanges = s.array(boldRange, 4000);

export function isRecapBold(text: string, value: unknown): value is readonly (readonly [number, number])[] {
  if (!boldRanges.is(value) || !value.length) return false;
  const boundary = (at: number) => !(at > 0 && at < text.length && (text.codePointAt(at - 1) ?? 0) > 0xffff);
  let previous = 0;
  for (const [start, end] of value) {
    if (start < previous || end <= start || end > text.length || !boundary(start) || !boundary(end)) return false;
    previous = end;
  }
  return true;
}

export function recapBoldHtml(text: string, marks?: readonly (readonly [number, number])[]): string | undefined {
  if (!isRecapBold(text, marks)) return;
  const escapeText = (raw: string) =>
    raw.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "<br />");
  let html = "";
  let at = 0;
  for (const [start, end] of marks) {
    html += escapeText(text.slice(at, start)) + "<strong>" + escapeText(text.slice(start, end)) + "</strong>";
    at = end;
  }
  return html + escapeText(text.slice(at));
}

export const recapLinks = s.array(s.object({ start: s.int(), end: s.int(), href: s.text(2048) }), 256);
const RecapBlock = s.object({
  links: s.optional(recapLinks),
  marks: s.optional(boldRanges),
  kind: s.oneOf("heading", "paragraph", "quote", "image", "divider"),
  text: s.optional(s.string(8000)),
  caption: s.optional(s.string(400)),
  alt: s.optional(s.string(1000)),
  cite: s.optional(s.string(200)),
  timeLabel: s.optional(s.string(32)),
  level: s.optional(s.int()),
  slide: s.optional(s.int()),
  cid: s.optional(s.string(200)),
  mime: s.optional(s.string(80)),
  size: s.optional(s.int()),
  cover: s.optional(s.boolean()),
});
export const RecapCaptionLine = s.object({
  t: s.int(),
  d: s.optional(s.int()),
  sp: s.optional(s.string(120)),
  text: s.string(4000),
});
export const RecapSpeakers = s.array(s.text(160), 12);
export const RecapEdition = s.object({
  edition: s.optional(s.oneOf("story", "manuscript")),
  workKind: s.optional(s.oneOf("recap", "article")),
  eventRef: s.optional(s.string(600)),
  speakers: s.optional(RecapSpeakers),
  lang: s.optional(s.string(35)),
  verbatim: s.optional(s.boolean()),
  cueTimes: s.optional(s.array(s.int(), 24_000)),
  captions: s.optional(s.array(RecapCaptionLine, 12_000)),
  captionTracks: s.optional(s.array(s.object({ lang: s.text(35), lines: s.array(s.text(4000), 12000) }), 8)),
  slideCount: s.optional(s.int()),
  subtitle: s.optional(s.text(RECAP_SUBTITLE_MAX)),
  lead: s.optional(s.string(2000)),
  blocks: s.array(RecapBlock, 360),
});
export type RecapEdition = Infer<typeof RecapEdition>;

export interface RecapBlobRef {
  readonly cid: string;
  readonly mime: string;
  readonly size?: number | bigint | undefined;
  readonly alt?: string | undefined;
}

export interface RecapArticleItem extends RecapEdition {
  readonly title: string;
  readonly lang: string;
  readonly deliverableId?: string;
  readonly blobs?: readonly RecapBlobRef[];
}

export function recapProse(text: unknown): string {
  return typeof text === "string" ? text.replace(/https?:\/\/\S+/giu, "").trim() : "";
}

export function normalizeArticleLang(raw?: string): string | undefined {
  const clean = raw?.trim();
  if (!clean) return undefined;
  const low = clean.toLowerCase();
  if (low === "zh" || low === "zh-cn" || low === "zh-hans" || low === "zh-sg") return "zh-Hans";
  if (low === "zh-tw" || low === "zh-hk" || low === "zh-hant") return "zh-Hant";
  if (low === "en" || low.startsWith("en-")) return "en";
  return clean;
}

export function detectArticleLang(
  blocks: readonly { readonly kind: string; readonly text?: string }[],
  lead?: string,
  explicit?: string,
): string {
  const normalized = normalizeArticleLang(explicit);
  if (normalized) return normalized;
  const sample = [
    lead ?? "",
    ...blocks.filter((b) => b.kind === "paragraph" || b.kind === "quote" || b.kind === "heading").map((b) => recapProse(b.text)),
  ].join(" ");
  const han = sample.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = sample.match(/\p{Script=Latin}+/gu)?.length ?? 0;
  return han > words ? "zh-Hans" : "en";
}

export function readRecapEdition(raw: string, source: RecapSource, extraBlobs: readonly RecapBlobRef[] = []): RecapEdition | undefined {
  let draft: unknown;
  try {
    draft = JSON.parse(raw);
  } catch {
    return;
  }
  if (!RecapEdition.is(draft)) return;
  if (draft.workKind === "article" || (draft.eventRef !== undefined && draft.eventRef !== source.event)) return;
  if (draft.subtitle !== undefined && !manuscriptSubtitle(draft.subtitle, undefined, draft.lead)) return;
  const { blocks, edition } = draft;
  if (blocks.some((b) => b.marks?.length && (draft.verbatim || b.kind !== "paragraph" || !b.text || !isRecapBold(b.text, b.marks)))) return;
  if (!blocks.some((b) => b.kind === "paragraph" && (draft.verbatim ? b.text?.trim() : recapProse(b.text)))) return;
  const images = blocks.filter((b) => b.kind === "image");
  const validExtraCids = new Set(extraBlobs.filter((b) => b.mime.startsWith("image/")).map((b) => b.cid));
  if (draft.verbatim) {
    const pages = source.pictures.filter((p) => p.slide && p.slide > 0);
    if (edition !== "manuscript" || !images.length || draft.slideCount !== (source.slideCount ?? pages.length)) return;
    if (images.some((b) => !pages.some((p) => p.cid === b.cid && p.slide === b.slide))) return;
    if (blocks.some((b) => b.kind !== "image" && (b.kind !== "paragraph" || !b.timeLabel))) return;
  } else if (
    images.length > 80 ||
    images.some((b) => {
      if (!b.cid) return true;
      const inSource = source.pictures.some((p) => p.cid === b.cid);
      const inBlobs = validExtraCids.has(b.cid);
      if (!inSource && !inBlobs) return true;
      if (b.slide !== undefined && (b.slide < 1 || b.slide > Math.max(2000, source.slideCount ?? 2000))) return true;
      return false;
    })
  ) {
    return;
  }
  const covers = blocks.filter((b) => b.cover);
  if (
    (draft.verbatim && covers.length) ||
    covers.length > 1 ||
    covers.some((b) => b.kind !== "image" || images.some((i) => i !== b && i.cid === b.cid))
  )
    return;
  const hasVisuals = source.pictures.length > 0 || validExtraCids.size > 0 || source.presentationFile !== undefined;
  if (edition !== "manuscript" && hasVisuals && !images.some((b) => !b.cover)) return;
  if (edition === "manuscript" && !blocks.some((b) => b.timeLabel && (b.kind === "paragraph" || b.kind === "quote"))) return;
  if (blocks.some((b) => b.kind !== "divider" && b.kind !== "image" && !b.text?.trim())) return;
  if (draft.captionTracks) {
    if (
      !draft.captions?.length ||
      new Set(draft.captionTracks.map((track) => track.lang)).size !== draft.captionTracks.length ||
      draft.captionTracks.some((track) => track.lines.length !== draft.captions?.length || !track.lines.every((text) => text.trim()))
    )
      return;
  }
  if (draft.captions) {
    let prevT = 0;
    for (const line of draft.captions) {
      if (line.t < prevT || (line.d !== undefined && line.d < 0) || !line.text.trim()) return;
      prevT = line.t;
    }
  }
  return draft;
}

export function recapArticles(
  items: readonly {
    readonly id?: string;
    readonly kind: string;
    readonly body: string;
    readonly title: string;
    readonly blobs?: readonly RecapBlobRef[];
  }[],
  source: RecapSource,
): readonly RecapArticleItem[] | undefined {
  const out: RecapArticleItem[] = [];
  const langs = new Set<string>();
  for (const item of items) {
    if (item.kind !== "post_article") continue;
    const draft = readRecapEdition(item.body, source, item.blobs);
    if (!draft) return;
    if (draft.edition === "manuscript" || draft.verbatim) continue;
    const lang = detectArticleLang(draft.blocks, draft.lead, draft.lang);
    if (langs.has(lang)) return;
    langs.add(lang);
    out.push({
      ...draft,
      lang,
      title: item.title,
      ...(item.id ? { deliverableId: item.id } : {}),
      ...(item.blobs ? { blobs: item.blobs } : {}),
    });
  }
  return out.length > 0 ? out : undefined;
}

export function recapEditions(
  items: readonly {
    readonly id?: string;
    readonly kind: string;
    readonly body: string;
    readonly title: string;
    readonly blobs?: readonly RecapBlobRef[];
  }[],
  source: RecapSource,
) {
  const editions = items.flatMap((item) => {
    const draft = item.kind === "post_article" ? readRecapEdition(item.body, source, item.blobs) : undefined;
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
