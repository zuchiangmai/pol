import { CompoundFile, getU16, getU32 } from "@mdgate/containers";
import { type Block, documentToMarkdown, inlinesToPlainText } from "@mdgate/document";
import {
  decodeMessage,
  deref,
  derefAll,
  fieldBytes,
  type IWorkArchive,
  keynoteSlides,
  parseIwa,
  shapeStorageBlocks,
  slideToBlocks,
  storageObjectToBlocks,
  TYPE,
} from "@mdgate/iwork-common";
import { unzipSync } from "fflate";
import type { PresentationPage } from "./kinds/presentation.ts";

const MAX_PAGES = 2_000;
const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const MAX_FILE_BYTES = 200 * 1024 * 1024;
const invalid = (): never => {
  throw new Error("Export this presentation as PPTX or PDF.");
};
const linesOf = (text: string) =>
  text
    .split(/[\r\n\v]+/)
    .map((x) => x.trim())
    .filter((x) => x !== "" && x !== "*");

function iwaSize(bytes: Uint8Array) {
  let total = 0;
  for (let offset = 0; offset < bytes.length; ) {
    const size = (getU32(bytes, offset) ?? invalid()) >>> 8;
    offset += 4;
    const end = offset + size;
    if (end > bytes.length || size === 0) invalid();
    let shift = 0;
    for (;;) {
      if (offset >= end || shift > 21) invalid();
      const v = bytes[offset++] ?? invalid();
      total += (v & 127) * 2 ** shift;
      if (v < 128) break;
      shift += 7;
    }
    offset = end;
  }
  return total;
}

function keynote(bytes: Uint8Array): PresentationPage[] {
  const archive: IWorkArchive = { kind: "keynote", objects: new Map() };
  let remaining = MAX_INDEX_BYTES;
  let decoded = MAX_INDEX_BYTES;
  let entries = 0;
  const load = (zip: Uint8Array, nested: boolean) => {
    const index = unzipSync(zip, {
      filter: ({ name, originalSize }) => {
        if (++entries > 12_000) invalid();
        if (!/^(?:Index\/)?[\w./ -]+\.iwa$/i.test(name) && (nested || name !== "Index.zip")) return false;
        remaining -= originalSize;
        if (remaining < 0) invalid();
        return true;
      },
    });
    for (const [name, part] of Object.entries(index)) {
      if (name === "Index.zip") {
        load(part, true);
        continue;
      }
      decoded -= iwaSize(part);
      if (decoded < 0) invalid();
      for (const obj of parseIwa(part)) {
        if (archive.objects.size >= 100_000) invalid();
        if (!archive.objects.has(obj.id)) archive.objects.set(obj.id, obj);
      }
    }
  };
  load(bytes, false);
  const ids = keynoteSlides(archive);
  if (ids.length > MAX_PAGES) invalid();
  const render = (blocks: Block[]) =>
    blocks
      .map((b) =>
        b.type === "paragraph"
          ? inlinesToPlainText(b.inlines)
          : b.type === "heading"
            ? inlinesToPlainText(b.content)
            : documentToMarkdown({ blocks: [b], notes: [], assets: [] }),
      )
      .join("\n")
      .trim();
  return ids.map((id) => {
    const slide = archive.objects.get(id) ?? invalid();
    const placeholders = [5, 6, 7, 30]
      .flatMap((field) => derefAll(archive, slide.fields, field))
      .flatMap((obj) => {
        if (obj.type !== TYPE.TP_PLACEHOLDER && obj.type !== TYPE.KN_PLACEHOLDER) return [];
        const shape = fieldBytes(obj.fields, 1);
        return shape ? shapeStorageBlocks(archive, { type: TYPE.TSWP_SHAPE_INFO, fields: decodeMessage(shape) }) : [];
      });
    const blocks = slideToBlocks(archive, id);
    const note = deref(archive, slide.fields, 27);
    const storage = note?.type === 15 ? deref(archive, note.fields, 1) : undefined;
    const notes = render(
      storage ? storageObjectToBlocks(archive, storage.id) : blocks.flatMap((b) => (b.type === "blockQuote" ? b.blocks : [])),
    );
    const lines = [...new Set(linesOf(render([...placeholders, ...blocks.filter((b) => b.type !== "blockQuote")])))];
    return { lines, ...(notes ? { notes } : {}) };
  });
}

const pptRecord = {
  document: 1000,
  slide: 1006,
  notes: 1008,
  notesAtom: 1009,
  slideRef: 1011,
  text: 4000,
  compressedText: 4008,
  slideList: 4080,
  edit: 4085,
  persist: 6002,
};

function record(data: Uint8Array, offset: number) {
  const tag = getU16(data, offset) ?? invalid();
  const type = getU16(data, offset + 2) ?? invalid();
  const size = getU32(data, offset + 4) ?? invalid();
  const end = offset + 8 + size;
  if (end > data.length) invalid();
  return { type, instance: tag >>> 4, container: (tag & 15) === 15, body: data.subarray(offset + 8, end), end };
}
function* children(data: Uint8Array) {
  for (let offset = 0; offset + 8 <= data.length; ) {
    const part = record(data, offset);
    yield part;
    offset = part.end;
  }
}

function activePptRecords(ole: CompoundFile) {
  const user = ole.readStream("Current User");
  if (getU32(user, 12) !== 0xe391c05f) invalid();
  const data = ole.readStream("PowerPoint Document");
  const refs = new Map<number, number>();
  let editOffset = getU32(user, 16) ?? invalid();
  let document: number | undefined;
  let revisions = 0;
  while (editOffset > 0) {
    if (++revisions > 1_000) invalid();
    const edit = record(data, editOffset);
    if (edit.type !== pptRecord.edit) invalid();
    document ??= getU32(edit.body, 16) ?? invalid();
    const dir = record(data, getU32(edit.body, 12) ?? invalid());
    if (dir.type !== pptRecord.persist) invalid();
    for (let i = 0; i < dir.body.length; ) {
      const head = getU32(dir.body, i) ?? invalid();
      const count = head >>> 20;
      i += 4;
      for (let j = 0; j < count; j++, i += 4) {
        const key = (head & 0xfffff) + j;
        if (!refs.has(key)) refs.set(key, getU32(dir.body, i) ?? invalid());
      }
    }
    const previous = getU32(edit.body, 8) ?? invalid();
    if (previous >= editOffset) invalid();
    editOffset = previous;
  }
  const read = (key: number) => record(data, refs.get(key) ?? invalid());
  const doc = read(document ?? invalid());
  if (doc.type !== pptRecord.document) invalid();
  return { doc, read };
}

const latin = new TextDecoder("latin1");
const unicode = new TextDecoder("utf-16le");
function textLines(part: ReturnType<typeof record>): string[] {
  if (part.type === pptRecord.text) return linesOf(unicode.decode(part.body));
  if (part.type === pptRecord.compressedText) return linesOf(latin.decode(part.body));
  return [];
}
function powerpoint(bytes: Uint8Array): PresentationPage[] {
  const { doc, read } = activePptRecords(CompoundFile.open(bytes));
  const notesBySlide = new Map<number, string>();
  const pages: { id: number; lines: string[] }[] = [];
  let remaining = MAX_FILE_BYTES;
  const collect = (body: Uint8Array, lines: string[], depth = 0) => {
    if (depth >= 24) invalid();
    for (const part of children(body)) {
      if (part.container) collect(part.body, lines, depth + 1);
      else for (const line of textLines(part)) lines.push(line);
    }
  };
  for (const list of children(doc.body)) {
    if (list.type !== pptRecord.slideList || !(list.instance === 0 || list.instance === 2)) continue;
    let current: string[] | undefined;
    for (const item of children(list.body)) {
      if (item.type !== pptRecord.slideRef) {
        if (current) for (const line of textLines(item)) current.push(line);
        continue;
      }
      const target = read(getU32(item.body, 0) ?? invalid());
      remaining -= target.body.length;
      if (remaining < 0) invalid();
      const lines: string[] = [];
      collect(target.body, lines);
      if (list.instance === 0) {
        if (target.type !== pptRecord.slide || pages.length >= MAX_PAGES) invalid();
        pages.push({ id: getU32(item.body, 12) ?? invalid(), lines });
        current = lines;
      } else if (target.type === pptRecord.notes) {
        const atom = record(target.body, 0);
        if (atom.type === pptRecord.notesAtom && lines.length) notesBySlide.set(getU32(atom.body, 0) ?? invalid(), lines.join("\n"));
      }
    }
  }
  return pages.map(({ id, lines }) => {
    const notes = notesBySlide.get(id);
    return { lines: [...new Set(lines)], ...(notes ? { notes } : {}) };
  });
}

export function nativeSlides(bytes: Uint8Array, format: "key" | "ppt"): readonly PresentationPage[] {
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) invalid();
  const pages = format === "ppt" ? powerpoint(bytes) : keynote(bytes);
  if (!pages.length || !pages.some((p) => p.lines.length || p.notes)) invalid();
  return pages;
}
