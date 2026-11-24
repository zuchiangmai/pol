// Recordings and the archive items that are files, from V0.2's records to the
// V0.3 records their authors sign again (README.md "每一类"); part of
// `convert`, which calls `carryTapesAndFiles` once with what it has worked out
// of the city's events and archive.
//
// A recording is read the way V0.2 read it (sibian-os src/lib/tape.js `tape`):
// only the recorder's parts, marks, fixes, names and ends count; transcripts
// count from the recorder and from those V0.2's `mayFill` let fill one in (the
// event's hosts and recorders, the city's coordinators), the recorder's
// sentence winning where both have one at the same moment; a fix replaces the
// sentence at its moment, and a sentence left empty is gone. Translations by
// sentence and a slide deck's page turns count from the recorder and from
// those who may fill one in. What V0.3 cannot hold is cut and named in
// `v02.cut`:
//   cap           the take's key for live captions (nothing reads it in V0.3).
// A recording becomes one record, signed by its recorder, and a few files
// (app-kit kinds/tape.ts; owner 2026-11-21, 「一段录音 = 一条签名记录 + 几个文件」):
// the tape/take holds its files (parts), marks, speakers' names and page turns;
// the transcript V0.2 displayed is one file it names (text), each language's
// translation another (translations). The files' bytes ride with the record
// (Conversion.files) for the city's host to keep, the same bytes on the host
// and on the device that signs it again. A take V0.2 put into the archive (an
// arc/block of kind audio) is the note 录制 writes for a finished take
// (arc/item at tape-<take key>).
//
// The archive's pictures and documents (arc/block image, file) become arc/file
// by the rules used for links and notes: on the city's tags, public, not
// hidden, with the author's edits, sharer and event. Their bytes are named by
// CID; `blob` when V0.2 kept the file (KEEP/files) or wrote the picture into
// the record itself. Slide decks and live questions are records of their own
// (zumind 0166), by the same rules:
//   arc/deck      { title, take?, pages, files: [{ cid, name?, size, type, blob? }],
//                 cover?, event?, sharer? }: a deck's pages as files, the take it goes with;
//   arc/question  { title, text, ups, done, event? }: a question asked live, its
//                 upvotes and whether it was answered.

import { TAPE_FILE_TYPE, transcriptBytes, translationBytes } from "@pol/app-kit";
import { base64Decode, sha256, toHex, type ValueMap } from "@pol/zu";
import type { ConvertContext, LeftOut } from "./convert.ts";
import { bodyOf, byTime, type Corpus, type Kept, linkOf, ofType } from "./corpus.ts";
import { blobCidOf, blobRefOf, type KeptFile, standIn } from "./records.ts";
import { isId } from "./v02.ts";

/** What `convert` has worked out that recordings and files need. */
export interface Carrying {
  readonly corpus: Corpus;
  readonly ctx: ConvertContext;
  /** The records of a list that are public and have an author. */
  readonly open: (list: readonly Kept[]) => Kept[];
  readonly add: (
    r: Kept,
    author: string,
    type: string,
    key: string,
    body: ValueMap,
    from?: readonly string[],
    files?: readonly TapeFile[],
  ) => void;
  readonly leave: (r: Kept, why: LeftOut) => void;
  /** The events carried, by V0.2 id. */
  readonly events: ReadonlyMap<string, Kept>;
  readonly eventRef: (id: string | undefined) => { ref: string } | { needs: string } | undefined;
  /** The tags of the city and its events. */
  readonly cityTags: ReadonlySet<string>;
  /** Into which channels each item's author put it. */
  readonly connects: ReadonlyMap<string, readonly string[]>;
  /** The hide and open marks on each item. */
  readonly marks: ReadonlyMap<string, readonly Kept[]>;
  /** The edits of each item. */
  readonly itemEdits: ReadonlyMap<string, readonly Kept[]>;
}

/** The V0.2 types read here. */
export const TAPE_TYPES: readonly string[] = [
  "tape/take",
  "tape/part",
  "tape/text",
  "tape/fix",
  "tape/who",
  "tape/mark",
  "tape/end",
  "tape/tr",
  "tape/flip",
  "arc/connect",
];

const HEX = /^[0-9a-f]{64}$/;
const keyOf = (id: string): string => `v02-${id}`;
const v3ref = (did: string, key: string): string => `${did}~${key}`;
/** V0.2's num: a finite number not below zero. */
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined);
const str = (v: unknown, n: number): string => (typeof v === "string" ? v.slice(0, n) : "");
/** The caption languages V0.2 recorded with (lib/tape.js TR_LANGS). */
const TR_LANGS = ["en", "zh", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru"];
const LANG_CODE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$/;
const IMAGE_TYPE = /^image\/(png|jpeg|webp|gif)$/;
const DATA = /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=]+)$/;
/** V0.2's attachments (lib/media.js ATTACH_TYPES, ATTACH_MAX). */
const ATTACH_TYPES = ["application/pdf", "application/vnd.openxmlformats-officedocument.presentationml.presentation"];
const ATTACH_MAX = 50 * 1024 * 1024;

/** Text trimmed and cut to `max` UTF-16 units; `cut` hears the field's name when it was cut (as convert.ts). */
function text(value: unknown, max: number, field: string, cut: Set<string>): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length <= max) return s;
  cut.add(field);
  return `${s.slice(0, max - 1)}…`;
}

function provenance(r: Kept, cut: ReadonlySet<string>): ValueMap {
  const v02: ValueMap = { id: r.id, at: Math.round(r.rec.e.at) };
  if (cut.size > 0) v02.cut = [...cut].sort();
  return v02;
}

/** A length of time as mm:ss, as 录制 writes it into a finished take's note. */
const mmss = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

/** A picture V0.2 wrote into a record (body.src, a data: address): its bytes and type; undefined for any other. */
function inlinePicture(body: Record<string, unknown>): { bytes: Uint8Array; type: string } | undefined {
  const m = typeof body.src === "string" ? DATA.exec(body.src) : null;
  if (!m) return undefined;
  try {
    return { bytes: base64Decode(m[2] as string), type: m[1] as string };
  } catch {
    return undefined;
  }
}

/**
 * The pictures V0.2 wrote into the archive's records themselves (an arc/block whose src is a data: address), by
 * SHA-256: their bytes, which the host keeps as blobs once the city's reading names them.
 */
export function inlinePictures(corpus: Corpus, withheld: ReadonlyMap<string, unknown>): Map<string, { file: KeptFile; bytes: Uint8Array }> {
  const out = new Map<string, { file: KeptFile; bytes: Uint8Array }>();
  for (const r of ofType(corpus, "arc/block")) {
    if (withheld.has(r.id) || bodyOf(r).kind !== "image") continue;
    const pic = inlinePicture(bodyOf(r));
    if (!pic) continue;
    const hash = toHex(sha256(pic.bytes));
    out.set(hash, { file: { hash, size: pic.bytes.length, mime: pic.type }, bytes: pic.bytes });
  }
  return out;
}

/** A file a record names, with its bytes, for the city's host to keep (its transcript, a translation). */
export interface TapeFile {
  readonly file: KeptFile;
  readonly bytes: Uint8Array;
}

/** A take's file from its bytes: what its record names it by, and what the host keeps. */
function tapeFile(bytes: Uint8Array): { entry: ValueMap; file: TapeFile } {
  const hash = toHex(sha256(bytes));
  const file: KeptFile = { hash, size: bytes.length, mime: TAPE_FILE_TYPE };
  return { entry: { file: blobCidOf(hash).toString(), size: bytes.length, blob: blobRefOf(file) }, file: { file, bytes } };
}

interface Seg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}

export function carryTapesAndFiles(c: Carrying): void {
  const { corpus, ctx } = c;
  const didOf = (author: string): string => ctx.successor(author) ?? standIn(author);
  const fileRef = (hash: string, mime: string): ValueMap | undefined => {
    const size = ctx.kept?.(hash);
    return size === undefined ? undefined : blobRefOf({ hash, size, mime: mime === "" ? "application/octet-stream" : mime });
  };
  const cidOf = (hash: string): string => blobCidOf(hash).toString();

  // Whether an item stays out as hidden, as convert.ts decides for links and notes.
  const hiddenWhy = (r: Kept): LeftOut | undefined => {
    const verdict = ctx.items?.get(r.id);
    const about = c.marks.get(r.id) ?? [];
    if (verdict) return verdict.state === "hide" ? "hidden" : undefined;
    if (about.some((m) => m.author !== r.author)) return "undecided";
    const last = [...about].sort(byTime).at(-1);
    return last && bodyOf(last).to === "hide" ? "hidden" : undefined;
  };
  // An item as its author last left it: the fields of its record, then the author's own edits.
  const edited = (r: Kept): Record<string, unknown> => {
    const b = bodyOf(r);
    const f: Record<string, unknown> = { title: b.title, body: b.body, sharer: b.sharer };
    for (const ed of (c.itemEdits.get(r.id) ?? []).filter((x) => x.author === r.author)) {
      const eb = bodyOf(ed);
      for (const k of ["title", "body"] as const) if (typeof eb[k] === "string") f[k] = eb[k];
      if ("sharer" in eb) f.sharer = eb.sharer;
    }
    return f;
  };
  // Who shared it: a person of the city by their new DID, or a name (V0.2's arc.js cleanSharer); the author's word.
  const sharerOf = (r: Kept, value: unknown, cut: Set<string>): ValueMap | undefined => {
    const sharer = value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
    if (sharer && typeof sharer.by === "string" && HEX.test(sharer.by)) {
      if (sharer.by === r.author) return undefined;
      const did = ctx.successor(sharer.by);
      if (did) return { by: did };
      cut.add("sharer");
      return undefined;
    }
    if (sharer && typeof sharer.who === "string" && sharer.who.trim() !== "") {
      const url = typeof sharer.url === "string" ? sharer.url.trim() : "";
      return {
        who: sharer.who.trim().slice(0, 40),
        ...(url.length <= 500 && !/\s/.test(url) && /^https?:\/\//i.test(url) ? { url } : {}),
      };
    }
    return undefined;
  };

  // ------------------------------------------------------------ recordings
  const blocks = ofType(corpus, "arc/block");
  const onCity = (r: Kept): boolean => r.tags.some((t) => c.cityTags.has(t));
  const evEdits = new Map<string, Kept[]>();
  for (const r of c.open(ofType(corpus, "ev/edit"))) {
    const id = linkOf(r, 0);
    if (id !== undefined) evEdits.set(id, [...(evEdits.get(id) ?? []), r]);
  }
  const hostLists = new Map<string, Kept>();
  for (const r of c.open(ofType(corpus, "ev/hosts"))) {
    const id = linkOf(r, 0);
    if (id !== undefined && c.events.get(id)?.author === r.author) hostLists.set(id, r);
  }
  // Each take's records, in V0.2's order.
  const ofTake = new Map<string, Kept[]>();
  for (const r of c.open([...corpus.records.values()].filter((x) => x.rec.e.type.startsWith("tape/") && x.rec.e.type !== "tape/take"))) {
    const id = linkOf(r, 0);
    if (id !== undefined) ofTake.set(id, [...(ofTake.get(id) ?? []), r]);
  }
  for (const list of ofTake.values()) list.sort(byTime);

  for (const take of c.open(ofType(corpus, "tape/take"))) {
    const by = take.author as string;
    const ev = c.events.get(linkOf(take, 0) ?? "");
    // V0.2 showed a take with its event; one whose event did not come over has nothing to belong to.
    if (!ev) continue;
    const block = blocks.find((b) => b.author === by && bodyOf(b).kind === "audio" && bodyOf(b).take === take.id);
    // What V0.2 did not show (or showed only to some) of the take's place in the archive keeps the take out too.
    if (block && ctx.withheld.has(block.id)) continue;
    const hidden = block ? hiddenWhy(block) : undefined;
    if (block && hidden) {
      if (onCity(block)) c.leave(block, hidden);
      continue;
    }
    const evAuthor = ev.author as string;
    const evState = [ev, ...(evEdits.get(ev.id) ?? []).filter((x) => x.author === evAuthor)];
    const evTitle =
      evState
        .map((x) => bodyOf(x).title)
        .filter((t): t is string => typeof t === "string")
        .at(-1) ?? "";
    const crewList =
      evState
        .map((x) => bodyOf(x).crew)
        .filter(Array.isArray)
        .at(-1) ?? [];
    const crew = new Set(crewList.filter((x): x is string => typeof x === "string" && HEX.test(x)));
    const listed = hostLists.get(ev.id);
    const rawHosts = bodyOf(listed ?? ev).hosts;
    const hostList: readonly unknown[] = Array.isArray(rawHosts) ? rawHosts : [];
    const hosts = new Set([evAuthor, ...hostList.filter((x): x is string => typeof x === "string")]);
    // V0.2's mayFill: the event's hosts and recorders, and the city's coordinators (as the roster has them now).
    const mayFill = (who: string): boolean => hosts.has(who) || crew.has(who) || ctx.coordinators?.has(who) === true;

    const cut = new Set<string>();
    const records = ofTake.get(take.id) ?? [];
    const own = records.filter((r) => r.author === by);
    let ended = 0;
    let last = take.rec.e.at;
    for (const r of own) if (r.rec.e.type !== "tape/tr") last = Math.max(last, r.rec.e.at);
    const parts = new Map<number, Kept>();
    const marks: Kept[] = [];
    const fixes = new Map<number, { text: string; r: Kept }>();
    const segs = new Map<number, { seg: Seg; r: Kept }>();
    const filled = new Map<number, { seg: Seg; r: Kept }>();
    const trOf = new Map<string, string>();
    const trs: Kept[] = [];
    const flips: Kept[] = [];
    const whos = new Map<string, Kept>();
    for (const r of records) {
      const b = bodyOf(r);
      const type = r.rec.e.type;
      if (type === "tape/tr") {
        if (
          (r.author === by || mayFill(r.author as string)) &&
          LANG_CODE.test(typeof b.lang === "string" ? b.lang : "") &&
          Array.isArray(b.segs)
        )
          trs.push(r);
        continue;
      }
      if (type === "tape/flip") {
        if ((r.author === by || mayFill(r.author as string)) && Array.isArray(b.flips)) flips.push(r);
        continue;
      }
      if (r.author !== by && (type !== "tape/text" || !mayFill(r.author as string))) continue;
      if (type === "tape/end") ended ||= r.rec.e.at;
      else if (type === "tape/part") {
        const n = b.n;
        if (
          Number.isInteger(n) &&
          (n as number) >= 0 &&
          HEX.test(str(b.file, 64)) &&
          !parts.has(n as number) &&
          num(b.t0) !== undefined &&
          num(b.dur) !== undefined
        )
          parts.set(n as number, r);
      } else if (type === "tape/mark" && num(b.t) !== undefined) marks.push(r);
      else if (type === "tape/text" && Array.isArray(b.segs)) {
        const rawSegs: readonly unknown[] = b.segs.slice(0, 2000);
        for (const s of rawSegs) {
          const x = (s ?? {}) as Record<string, unknown>;
          const t = num(x.t);
          if (t === undefined || typeof x.text !== "string" || x.text.trim() === "") continue;
          (r.author === by ? segs : filled).set(t, { seg: { t, d: num(x.d) ?? 0, sp: str(x.sp, 8), text: x.text.slice(0, 2000) }, r });
        }
        if (typeof b.tr === "string" && b.tr.trim() !== "") trOf.set(r.id, b.tr.slice(0, 20_000));
      } else if (type === "tape/fix" && num(b.t) !== undefined && typeof b.text === "string")
        fixes.set(b.t as number, { text: b.text.slice(0, 2000), r });
      else if (type === "tape/who" && typeof b.sp === "string" && b.sp !== "" && typeof b.name === "string") whos.set(b.sp.slice(0, 8), r);
    }
    for (const [k, s] of filled) if (!segs.has(k)) segs.set(k, s);

    const tb = bodyOf(take);
    if (typeof tb.cap === "string" && tb.cap !== "") cut.add("cap");
    const takeKey = keyOf(take.id);
    const evRef = v3ref(didOf(evAuthor), keyOf(ev.id));
    const start = Math.round(num(tb.started) || take.rec.e.at);
    const title = text(evTitle, 80, "title", cut) || "一段录音";
    const body: ValueMap = { event: evRef, title, start, end: Math.max(start, Math.round(ended || last)) };
    const mime = str(tb.mime, 60);
    if (mime !== "") body.mime = mime;
    const tr = typeof tb.tr === "string" && TR_LANGS.includes(tb.tr) ? tb.tr : "";
    if (tr !== "") body.tr = tr;
    /** Every V0.2 record the take is made of, in V0.2's order. */
    const from = new Set<string>([take.id]);
    const end = own.find((r) => r.rec.e.type === "tape/end");
    if (end) from.add(end.id);
    const files: TapeFile[] = [];

    // Its files, as V0.2 had them; the bytes by CID, and a blob reference when V0.2 kept the file.
    let dur = 0;
    const partList: ValueMap[] = [];
    for (const [n, r] of [...parts].sort((a, b) => a[0] - b[0]).slice(0, 2000)) {
      const b = bodyOf(r);
      const hash = b.file as string;
      const partMime = str(b.mime, 60);
      const part: ValueMap = {
        n,
        file: cidOf(hash),
        size: Math.round(num(b.size) ?? 0),
        t0: Math.round(b.t0 as number),
        dur: Math.round(b.dur as number),
        mime: partMime,
        lv: str(b.lv, 3600).replace(/[^0-9]/g, ""),
      };
      const blob = fileRef(hash, partMime);
      if (blob) part.blob = blob;
      dur = Math.max(dur, (part.t0 as number) + (part.dur as number));
      partList.push(part);
      from.add(r.id);
    }
    if (partList.length > 0) body.parts = partList;

    // Its marks: moments, as V0.2 marked them.
    const markList = marks.slice(0, 2000).map((r) => {
      from.add(r.id);
      return { at: Math.round(bodyOf(r).t as number) } as ValueMap;
    });
    if (markList.length > 0) body.marks = markList;

    // What each speaker is called: the recorder's newest word for each.
    const speakers: ValueMap[] = [];
    for (const [sp, r] of [...whos].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, 200)) {
      const name = text(bodyOf(r).name, 40, "name", cut);
      speakers.push({ sp, name });
      from.add(r.id);
    }
    if (speakers.length > 0) body.speakers = speakers;

    // A deck's page turns over the take: when (ms into the take) it turned to which page.
    const turns: ValueMap[] = [];
    for (const r of flips.slice(0, 50)) {
      const b = bodyOf(r);
      const rawFlips: readonly unknown[] = Array.isArray(b.flips) ? b.flips : [];
      const flipsOf = rawFlips
        .filter((x): x is unknown[] => Array.isArray(x) && x.length >= 2)
        .map((x) => [num(x[0]), num(x[1])])
        .filter((x): x is [number, number] => x[0] !== undefined && x[1] !== undefined)
        .slice(0, 5000)
        .map(([t, page]) => ({ t: Math.round(t), page: Math.round(page) }) as ValueMap);
      const turn: ValueMap = { flips: flipsOf };
      const deck = typeof b.deck === "string" ? corpus.records.get(b.deck) : undefined;
      if (deck && deck.author !== null) turn.deck = v3ref(didOf(deck.author), keyOf(deck.id));
      else if (b.deck !== undefined) cut.add("deck");
      const src = str(b.src, 600);
      if (src !== "") turn.src = src;
      const turnEnd = num(b.end);
      if (turnEnd !== undefined) turn.end = Math.round(turnEnd);
      turns.push(turn);
      from.add(r.id);
    }
    if (turns.length > 0) body.turns = turns;

    // The transcript V0.2 displayed: one file, its sentences in order of time, with the captions' translations.
    const shown = [...segs.values()]
      .map((s) => {
        const fix = fixes.get(s.seg.t);
        return fix ? { ...s, seg: { ...s.seg, text: fix.text }, fix: fix.r } : { ...s, fix: undefined };
      })
      .filter((s) => s.seg.text.trim() !== "")
      .sort((a, b) => a.seg.t - b.seg.t);
    const sentences = shown.map((s) => {
      from.add(s.r.id);
      if (s.fix) from.add(s.fix.id);
      return { t: Math.round(s.seg.t), d: Math.round(s.seg.d), sp: s.seg.sp, text: s.seg.text };
    });
    // A translation of captions stays with the minutes it came with, even when none of their sentences shows now.
    const captions: { t: number; text: string }[] = [];
    for (const r of records) {
      const line = trOf.get(r.id);
      if (line === undefined) continue;
      const rawSegs = bodyOf(r).segs;
      const segList: readonly unknown[] = Array.isArray(rawSegs) ? rawSegs : [];
      const ts = segList.map((x) => num((x as { t?: unknown } | null)?.t) ?? 0);
      captions.push({ t: Math.round(Math.max(0, ...ts)), text: line });
      from.add(r.id);
    }
    if (sentences.length > 0 || captions.length > 0) {
      const made = tapeFile(
        transcriptBytes({ segs: sentences, ...(captions.length > 0 ? { tr: captions.sort((a, b) => a.t - b.t) } : {}) }),
      );
      body.text = made.entry;
      files.push(made.file);
    }

    // Translations by sentence: one file a language, its sentences in order of time (a later word at the same moment wins).
    const langs = new Map<string, Map<number, ValueMap>>();
    for (const r of trs) {
      const b = bodyOf(r);
      const lang = (b.lang as string).slice(0, 40);
      const list = langs.get(lang) ?? new Map<number, ValueMap>();
      const langSegs: readonly unknown[] = Array.isArray(b.segs) ? b.segs.slice(0, 5000) : [];
      for (const x of langSegs) {
        const seg = (x ?? {}) as Record<string, unknown>;
        const t = num(seg.t);
        if (t === undefined || typeof seg.text !== "string") continue;
        const one: ValueMap = { t: Math.round(t), text: seg.text.slice(0, 4000) };
        if (typeof seg.of === "string" && seg.of !== "") one.of = seg.of.slice(0, 4000);
        list.set(Math.round(t), one);
      }
      langs.set(lang, list);
      from.add(r.id);
    }
    const translations: ValueMap[] = [];
    for (const [lang, list] of [...langs].sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, 20)) {
      const segsOf = [...list.values()].sort((a, b) => (a.t as number) - (b.t as number)) as { t: number; text: string; of?: string }[];
      const made = tapeFile(translationBytes({ lang, segs: segsOf }));
      translations.push({ lang, ...made.entry });
      files.push(made.file);
    }
    if (translations.length > 0) body.translations = translations;

    body.v02 = provenance(take, cut);
    c.add(take, by, "tape/take", takeKey, body, [...from], files);

    // The take in the archive: the note 录制 writes for a finished take.
    if (block && onCity(block)) {
      const f = edited(block);
      const noteCut = new Set<string>();
      const total = Math.max(dur, num(bodyOf(block).dur) ?? 0);
      const note: ValueMap = {
        kind: "note",
        title: text(f.title, 120, "title", noteCut) || `录音 · ${title}`.slice(0, 120),
        text: [`时长 ${mmss(total)}`, ...marks.map((m) => `${mmss(bodyOf(m).t as number)} 重点`)].join("\n\n"),
        event: evRef,
        tags: ["录制"],
      };
      const sharer = sharerOf(block, f.sharer, noteCut);
      if (sharer) note.sharer = sharer;
      note.v02 = provenance(block, noteCut);
      c.add(block, by, "arc/item", `tape-${takeKey}`, note);
    }
  }

  // ------------------------------------------------- slide decks and live questions
  const takeOf = new Map(c.open(ofType(corpus, "tape/take")).map((t) => [t.id, t]));
  for (const r of c.open(blocks)) {
    const b = bodyOf(r);
    if (!onCity(r) || (b.kind !== "deck" && b.kind !== "qa")) continue;
    const why = hiddenWhy(r);
    // One hidden in V0.2 is carried hidden: the item, and an arc/hide by whoever hid it last (zumind 0166).
    if (why && why !== "hidden") {
      c.leave(r, why);
      continue;
    }
    const f = edited(r);
    const cut = new Set<string>();
    let body: ValueMap;
    let type: string;
    if (b.kind === "deck") {
      type = "arc/deck";
      const rawFiles: readonly unknown[] = Array.isArray(b.files) ? b.files : [];
      const files = rawFiles
        .map((x) => (x ?? {}) as Record<string, unknown>)
        .filter((x) => HEX.test(str(x.file, 64)))
        .slice(0, 200)
        .map((x) => {
          const hash = x.file as string;
          const mime = str(x.type, 120) || "application/octet-stream";
          const file: ValueMap = { cid: cidOf(hash), type: mime, size: Math.round(num(x.size) ?? 0) };
          const name = typeof x.name === "string" ? x.name.trim().slice(0, 120) : "";
          if (name !== "") file.name = name;
          const blob = fileRef(hash, mime);
          if (blob) file.blob = blob;
          return file;
        });
      body = {
        title: text(f.title, 120, "title", cut) || "图文稿",
        pages: Math.max(0, Math.min(Math.round(num(b.pages) ?? 0), 2000)),
        files,
      };
      const take = typeof b.take === "string" ? takeOf.get(b.take) : undefined;
      if (take && take.author !== null) body.take = v3ref(didOf(take.author), keyOf(take.id));
      else if (b.take !== undefined) cut.add("take");
      if (HEX.test(str(b.file, 64)) && typeof b.type === "string" && IMAGE_TYPE.test(b.type)) {
        const cover: ValueMap = {
          cid: cidOf(b.file as string),
          type: b.type,
          size: Math.round(num(b.size) ?? 0),
          w: Math.round(num(b.w) ?? 0),
          h: Math.round(num(b.h) ?? 0),
        };
        const coverBlob = fileRef(b.file as string, b.type);
        if (coverBlob) cover.blob = coverBlob;
        body.cover = cover;
      }
      const sharer = sharerOf(r, f.sharer, cut);
      if (sharer) body.sharer = sharer;
    } else {
      type = "arc/question";
      body = {
        title: text(f.title, 200, "title", cut),
        text: text(f.body, 4000, "text", cut),
        ups: Math.max(0, Math.round(num(b.ups) ?? 0)),
        done: b.done === true,
      };
    }
    const into = [...(c.connects.get(r.id) ?? [])].reverse().find((x) => c.events.has(x));
    if (into !== undefined) {
      const ev = c.eventRef(into);
      if (ev && "ref" in ev) body.event = ev.ref;
      else cut.add("event");
    }
    body.v02 = provenance(r, cut);
    c.add(r, r.author as string, type, keyOf(r.id), body);
    if (why === "hidden") {
      const mark = [...(c.marks.get(r.id) ?? [])]
        .sort(byTime)
        .reverse()
        .find((m) => bodyOf(m).to === "hide");
      const hider = mark?.author ?? r.author;
      if (hider)
        c.add(mark ?? r, hider, "arc/hide", v3ref(didOf(r.author as string), keyOf(r.id)), { v02: provenance(mark ?? r, new Set()) });
    }
  }

  // ------------------------------------------------- pictures and documents
  for (const r of c.open(blocks)) {
    const b = bodyOf(r);
    if (!onCity(r) || (b.kind !== "image" && b.kind !== "file")) continue;
    const why = hiddenWhy(r);
    if (why) {
      c.leave(r, why);
      continue;
    }
    const f = edited(r);
    const cut = new Set<string>();
    let body: ValueMap;
    if (b.kind === "image") {
      let file: ValueMap;
      const inline = inlinePicture(b);
      if (inline) {
        const hash = toHex(sha256(inline.bytes));
        const size = inline.bytes.length;
        file = { cid: cidOf(hash), type: inline.type, size, blob: blobRefOf({ hash, size, mime: inline.type }) };
      } else if (HEX.test(str(b.file, 64)) && typeof b.type === "string" && IMAGE_TYPE.test(b.type)) {
        const hash = b.file as string;
        file = { cid: cidOf(hash), type: b.type, size: Math.round(num(b.size) ?? 0) };
        const blob = fileRef(hash, b.type);
        if (blob) file.blob = blob;
      } else continue; // V0.2 drew no picture for it
      body = { kind: "image", title: text(f.title, 120, "title", cut) || "图片", file };
      const w = num(b.w);
      const h = num(b.h);
      if (w !== undefined && w > 0) body.w = Math.round(w);
      if (h !== undefined && h > 0) body.h = Math.round(h);
    } else {
      // V0.2's deckFiles: the first PDF or PPTX within its limits; its first page is the block's own picture.
      const deckFiles: readonly unknown[] = Array.isArray(b.files) ? b.files : [];
      const doc = deckFiles
        .map((x) => (x ?? {}) as Record<string, unknown>)
        .find(
          (x) =>
            HEX.test(str(x.file, 64)) &&
            typeof x.type === "string" &&
            ATTACH_TYPES.includes(x.type) &&
            Number.isInteger(x.size) &&
            (x.size as number) > 0 &&
            (x.size as number) <= ATTACH_MAX,
        );
      if (!doc) continue;
      const hash = doc.file as string;
      const file: ValueMap = { cid: cidOf(hash), type: doc.type as string, size: doc.size as number };
      const name = typeof doc.name === "string" ? doc.name.trim().slice(0, 120) : "";
      if (name !== "") file.name = name;
      const blob = fileRef(hash, doc.type as string);
      if (blob) file.blob = blob;
      body = { kind: "file", title: text(f.title, 120, "title", cut) || name || "文件", file };
      if (Number.isInteger(b.pages) && (b.pages as number) > 0) body.pages = Math.min(b.pages as number, 2000);
      if (HEX.test(str(b.file, 64)) && typeof b.type === "string" && IMAGE_TYPE.test(b.type)) {
        const cover: ValueMap = {
          cid: cidOf(b.file as string),
          type: b.type,
          size: Math.round(num(b.size) ?? 0),
          w: Math.round(num(b.w) ?? 0),
          h: Math.round(num(b.h) ?? 0),
        };
        const coverBlob = fileRef(b.file as string, b.type);
        if (coverBlob) cover.blob = coverBlob;
        body.cover = cover;
      }
    }
    const about = text(f.body, 1000, "about", cut);
    if (about !== "") body.about = about;
    const sharer = sharerOf(r, f.sharer, cut);
    if (sharer) body.sharer = sharer;
    // The event it was put into by its author, when that event came over and its author has upgraded.
    const into = [...(c.connects.get(r.id) ?? [])].reverse().find((x) => c.events.has(x));
    if (into !== undefined) {
      const ev = c.eventRef(into);
      if (ev && "ref" in ev) body.event = ev.ref;
      else cut.add("event");
    }
    // The items it was made from (V0.2's links of a picture), by their new refs once their authors came over.
    const made = r.rec.e.links.filter((x) => isId(x) && corpus.records.get(x)?.rec.e.type === "arc/block");
    const from = made.flatMap((x) => {
      const src = corpus.records.get(x) as Kept;
      const did = src.author === null ? undefined : ctx.successor(src.author);
      return did ? [v3ref(did, keyOf(x))] : [];
    });
    if (from.length < made.length) cut.add("from");
    if (from.length > 0) body.from = from.slice(0, 60);
    body.v02 = provenance(r, cut);
    c.add(r, r.author as string, "arc/file", keyOf(r.id), body);
  }
}
