import { presentationFile, presentationMime } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { isSlidesFileBlock } from "../event-materials.ts";
import type { Archive, Block } from "../model.ts";
import { queryRecordingOptions, type RecordingSegView } from "../query.ts";
import type { ExistingSlideOption } from "./add.tsx";
import type { T } from "./store.ts";

function publicSource(b: Block | undefined): b is Block {
  return !!b && b.may.see && b.state === "open" && !b.private && !b.waiting;
}

export function deckTakesOf(w: Archive, chanId: string, t: T): readonly DeckTakeOption[] {
  const res = queryRecordingOptions(w, {
    ...(chanId ? { channel: chanId } : {}),
    includeShort: true,
    lang: lang(),
    fallbackName: t("Recording"),
  });
  const recordings = res.items.filter((item) => publicSource(w.blocks.get(item.blockId)));
  return recordings.map((item) => ({
    id: item.takeId,
    title: item.rawTitle || item.ownName,
    ownName: item.ownName,
    dur: item.dur,
    ...(item.eventTitle ? { event: item.eventTitle } : {}),
    ...(item.eventId ? { eventId: item.eventId } : {}),
    ...(chanId && item.eventId === chanId ? { inDest: true } : {}),
    sameAsEvent: item.sameAsEvent,
    dayKey: item.dayKey,
    startClock: item.startClock,
    at: item.at,
    short: item.short,
    sttStatus: item.sttStatus,
    wordCount: item.wordCount,
    segs: item.segs,
    ...(item.audioPart ? { audioPart: item.audioPart } : {}),
    tz: res.tz,
  }));
}

export function deckSlidesOf(w: Archive, chanId: string): readonly ExistingSlideOption[] {
  if (!chanId) return [];
  const chan = w.chans.get(chanId);
  if (!chan) return [];
  const out: ExistingSlideOption[] = [];
  const seen = new Set<string>();
  for (const conn of chan.list) {
    const b: Block | undefined = conn.block !== undefined ? w.blocks.get(conn.block) : undefined;
    if (!publicSource(b) || b.kind !== "file" || (chan.kind === "event" && b.event !== chanId)) continue;
    if (!isSlidesFileBlock(b)) continue;
    const f = b.files?.[0];
    if (!f || seen.has(f.file)) continue;
    const format = presentationFile(f);
    if (!format || format === "gslides") continue;
    seen.add(f.file);
    out.push({
      id: b.id,
      cid: f.file,
      name: f.name || `${b.title || "slides"}.${format}`,
      type: presentationMime(format),
      size: f.size,
      pages: b.pages ?? 0,
      title: b.title,
    });
  }
  return out;
}

export async function readSlideFile(
  slide: ExistingSlideOption,
  readBytes?: (cid: string) => Promise<Uint8Array | undefined>,
): Promise<File | null> {
  if (!readBytes) return null;
  const bytes = await readBytes(slide.cid);
  if (!bytes || bytes.byteLength === 0) return null;
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], slide.name, { type: slide.type });
}

export interface DeckTakeOption {
  readonly id: string;
  readonly title: string;
  readonly dur: number;
  readonly event?: string;
  readonly inDest?: boolean;
  readonly ownName?: string;
  readonly eventId?: string;
  readonly sameAsEvent?: boolean;
  readonly dayKey?: string;
  readonly startClock?: string;
  readonly at?: number;
  readonly short?: boolean;
  readonly sttStatus?: string;
  readonly wordCount?: number;
  readonly segs?: readonly RecordingSegView[];
  readonly audioPart?: { readonly cid: string; readonly mime: string };
  readonly tz?: string;
}
