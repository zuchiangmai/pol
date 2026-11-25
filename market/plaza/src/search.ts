// Builds per-event co-occurrence search lines across Archive materials and event details
// so searching a speaker, talk, slide deck, or post surfaces both the event and its photos.

import type { Material as ArchiveItem, FileMaterial, Happening, Item, Take } from "@pol/app-kit";
import type { DeckMaterial } from "./units.ts";

const LINE_MAX = 140;
const CORPUS_MAX = 1600;
const RAW_CAMERA_NAME = /^(?:img[_-]?|dsc[_-]?|pxl[_-]?|photo[_-]?|wechatimg|hw[0-9a-z]{6,}|screen\s*shot)/i;

function cleanLine(raw: string | undefined): string {
  if (!raw) return "";
  const single = raw.replace(/\s+/g, " ").trim();
  if (!single) return "";
  const chars = [...single];
  return chars.length > LINE_MAX ? `${chars.slice(0, LINE_MAX).join("")}…` : single;
}

const cleanTakeNote = (raw: string): string =>
  raw
    .trim()
    .replace(/^(?:recording|录音)\s*[·•:-]\s*/i, "")
    .trim();

/**
 * Collects deduplicated human-readable lines from an event's Archive recordings,
 * speakers, bookmarks, presentation decks, files, notes/links, and description.
 */
export function buildEventSearchText(
  event: Happening,
  items: readonly Item<ArchiveItem>[],
  files: readonly Item<FileMaterial>[],
  decks: readonly Item<DeckMaterial>[],
  takes: readonly Take[],
): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  let totalLen = 0;

  const push = (raw: string | undefined): void => {
    const line = cleanLine(raw);
    if (!line) return;
    const key = line.toLowerCase();
    if (seen.has(key)) return;
    if (totalLen + line.length > CORPUS_MAX) return;
    seen.add(key);
    lines.push(line);
    totalLen += line.length + 1;
  };

  const evRef = event.ref;

  for (const it of items) {
    if (it.body.event !== evRef || !it.key.startsWith("tape-")) continue;
    push(cleanTakeNote(it.body.title));
  }

  for (const t of takes) {
    if (t.body.event !== evRef) continue;
    for (const sp of t.body.speakers ?? []) push(sp.name);
    if (t.body.title.trim() !== event.body.title.trim()) push(t.body.title);
    for (const mk of t.body.marks ?? []) push(mk.text);
  }

  for (const d of decks) {
    if (d.body.event !== evRef) continue;
    push(d.body.title);
  }

  for (const f of files) {
    if (f.body.event !== evRef) continue;
    const title = f.body.title.trim();
    if (title && !RAW_CAMERA_NAME.test(title)) push(title);
    push(f.body.about);
  }

  for (const it of items) {
    if (it.body.event !== evRef || it.key.startsWith("tape-")) continue;
    push(it.body.title);
    const firstParagraph = (it.body.text ?? "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l !== "");
    push(firstParagraph);
    push(it.body.about);
    push(it.body.desc);
    push(it.body.site);
  }

  push(event.body.about);

  return lines.join("\n");
}
