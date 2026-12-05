import type { LivePackFile, LiveReportViewSummary, Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.archive": ArchiveModel;
  }
}

/** What a block is: a text, a link, a picture, a short video, a document (PDF or PPTX), a recording, a slide transcript (deck), or a sealed Live discussion report. */
export type ArcKind = "text" | "link" | "image" | "video" | "file" | "audio" | "deck" | "report";

/** One slide turn in a deck: timestamp in ms from the recording's start, and 1-based page number (0 for no slide). */
export interface ArcFlip {
  readonly t: number;
  readonly page: number;
}

/** One paragraph of an edited transcript, at the moment its speech starts in the recording. */
export interface ArcArticlePara {
  readonly t: number;
  readonly text: string;
}

/** The speech under one slide (0: none) in an edited transcript. */
export interface ArcArticleSec {
  readonly slide: number;
  readonly t: number;
  readonly paragraphs: readonly ArcArticlePara[];
}

/** An edited transcript: the talk as said, with verbal tics, repeats and false starts taken out, punctuated and in paragraphs. */
export interface ArcArticle {
  readonly sections: readonly ArcArticleSec[];
}

/** A deck's full page-turn timeline and ending timestamp. */
export interface ArcFlipSet {
  readonly flips: readonly ArcFlip[];
  readonly end: number;
  readonly src: "auto" | "hand" | "live";
}

/** Who shared a block: a person of the city, or a name written in (with a link, maybe). */
export type ArcSharer = { readonly by: string } | { readonly who: string; readonly url?: string };

/** A block, or a whole channel, placed into a channel. */
export interface ArcConn {
  readonly chan: string;
  readonly block?: string;
  readonly sub?: string;
  readonly by: string;
  readonly at: number;
  /** The block's author placed it there too. */
  readonly own: boolean;
  /**
   * Collected by the topic's own rule (ArcChan `auto`), not placed by anyone: `by` is who set the rule, `at` when the
   * block was put into the event it came in from. It gives no one any say over the block.
   */
  readonly auto?: boolean;
}

/** A file a block holds: `file` is its content id. */
export interface ArcFile {
  readonly file: string;
  readonly size: number;
  readonly type: string;
  readonly name: string;
}

export type ArcState = "open" | "hide" | "drop";

export interface ArcBlock {
  readonly id: string;
  /** The record's ref, `<did>~<key>`. */
  readonly ref: string;
  readonly by: string;
  readonly at: number;
  readonly kind: ArcKind;
  readonly title: string;
  /** A text's words; for the other kinds, the caption. */
  readonly body: string;
  readonly url: string;
  /**
   * The picture's content id (an image itself, a link's card picture, a document's first page); "" for none. The page
   * shows it by its CID (useFile): it is on this device at once, and fetched from the city's host otherwise.
   */
  readonly pic: string;
  /** The picture's media type. */
  readonly picType: string;
  readonly desc: string;
  readonly site: string;
  readonly w: number;
  readonly h: number;
  readonly ups: number;
  readonly done: boolean;
  readonly take: string;
  readonly report?: string;
  readonly dur: number;
  readonly files?: readonly ArcFile[];
  readonly pages?: number;
  /** Synchronized slide turns for a deck block. */
  readonly flip?: ArcFlipSet;
  /** A deck's edited transcripts by language ("" the original), as the city keeps them for everyone. */
  readonly articles?: ReadonlyMap<string, ArcArticle>;
  /** The blocks it was made from (a poster's, minutes'). */
  readonly from: readonly string[];
  /**
   * The channel of the event it came from: the event its own record names (`event`, followed to where a V0.2 event is
   * now), when that placed it there and it has not been taken out of it since. None for a block of no event; being
   * placed into an event later does not set it.
   */
  readonly event?: string;
  readonly in: readonly ArcConn[];
  readonly state: ArcState;
  readonly private: boolean;
  /** Put into an event by someone who is no resident, coordinator or host of it, and not yet taken in by one who is. */
  readonly waiting?: boolean;
  /** Who created or produced the material: a person of the city, an external name (with optional link), or null when unspecified. Separate from uploader `by`. */
  readonly sharer: ArcSharer | null;
  /** Written on this device and not yet kept by the city's host: the record, or a file it refers to. */
  readonly pending: boolean;
  /**
   * Kept by the city from V0.2 for an author who has not upgraded yet (`by` is their stand-in `did:v02:<id>`):
   * nobody edits, hides or deletes it; comments on it stay with it when its author signs it again.
   */
  readonly archived?: boolean;
}

export interface ArcEvent {
  readonly id: string;
  readonly ref: string;
  readonly host: string;
  readonly hosts?: readonly string[];
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly start: number;
  readonly end: number;
  /** An IANA zone name for drawing its dates. */
  readonly tz: string;
  readonly place: string;
  readonly tags?: readonly string[];
  /** "" or "ok": on the calendar; "pending", "no": not. */
  readonly review: "" | "ok" | "pending" | "no";
  readonly state: "" | "cancelled";
  /** The city it belongs to. */
  readonly polis: string;
  readonly scope?: string;
  /** Who said they are coming. */
  readonly going: ReadonlySet<string>;
  /** Who the host saw there. */
  readonly here: ReadonlySet<string>;
}

export interface ArcChan {
  readonly id: string;
  readonly ref: string;
  readonly kind: "channel" | "set" | "event";
  readonly by: string;
  readonly at: number;
  readonly updated: number;
  readonly title: string;
  readonly about: string;
  /** A topic: open to everyone or only its owner; a set is closed; an event is "event". */
  readonly status: "open" | "closed" | "event";
  /** The city it belongs to; "" for none. */
  readonly city: string;
  readonly list: readonly ArcConn[];
  readonly in: readonly ArcConn[];
  readonly ev?: ArcEvent;
  readonly byName?: string;
  readonly pending: boolean;
  /**
   * What a topic collects by itself, as its creator (a set's coordinators) last set it: the materials of these events
   * (their channel ids), and of the city's events on its calendar that carry one of these tags. None when it collects nothing.
   */
  readonly auto?: ArcAuto;
  /** Its items stand in the order its creator (a set's coordinators) set, the ones placed since first; else the newest first. */
  readonly ordered?: true;
}

/** How many events, and how many event tags, one topic may collect from by itself. */
export const AUTO_EVENTS = 200;
export const AUTO_TAGS = 20;
/** How many items one collection's own order may name; the rest stand after them, the newest first. */
export const ORDER_MAX = 1000;
/** As long as an event's tag may be (kinds/events.ts). */
export const AUTO_TAG_LENGTH = 20;

/** What a topic collects by itself: events by their channel id, and event tags as written. */
export interface ArcAuto {
  readonly events: readonly string[];
  readonly tags: readonly string[];
}

export interface ArcComment {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: { readonly text: string };
  readonly pending: boolean;
  /** Kept by the city from V0.2 for an author who has not upgraded yet. */
  readonly archived?: boolean;
}

interface ArcCity {
  readonly id: string;
  readonly name: string;
  readonly members: ReadonlySet<string>;
  readonly coordinators: ReadonlySet<string>;
}

/** The world as folded from the records (fold.ts). */
export interface ArcWorld {
  readonly chans: ReadonlyMap<string, ArcChan>;
  readonly blocks: ReadonlyMap<string, ArcBlock>;
  /** By `<chan id>|<block or channel id>`. */
  readonly conns: ReadonlyMap<string, ArcConn>;
  readonly comments: ReadonlyMap<string, readonly ArcComment[]>;
  readonly cities: ReadonlyMap<string, ArcCity>;
  readonly events: ReadonlyMap<string, ArcEvent>;
}

/** The city the person is in. */
export interface ArcHere {
  readonly id: string;
  readonly name: string;
  readonly member: boolean;
  readonly steward: boolean;
}

/** A place the person may add to, for the add sheet's 添加至. */
export interface ArcDest {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly title: string;
  readonly start?: number;
  readonly tz?: string;
  /** PDFs and PPTX may go there (an event or topic of a city the person may add to; a topic only from its residents). */
  readonly files: boolean;
  /**
   * Offered wherever the add sheet is opened; false for one the person may add to that is offered only when the
   * sheet is opened from its own page (an event of another city, one not on the calendar, a topic of no city).
   */
  readonly open: boolean;
}

export type ArcMarkTo = "open" | "hide" | "drop" | "mine";

/** A link's card: what the page at the link says of itself. No picture: nothing fetches it for the person yet. */
export interface ArcCard {
  readonly title?: string;
  readonly desc?: string;
  readonly site?: string;
}

interface ArcPicture {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly w: number;
  readonly h: number;
}

/** One item to add, as the page hands it over. Files come as bytes the page has read. */
export interface ArcNewItem {
  readonly kind: "text" | "link" | "image" | "video" | "file";
  readonly title?: string;
  readonly body?: string;
  readonly url?: string;
  readonly desc?: string;
  readonly site?: string;
  /** AI tidy's one line for a link, kept as its caption. */
  readonly tr?: string;
  /** The link's card picture, or the image itself, or a file's or video's cover frame. */
  readonly picture?: ArcPicture;
  /** A file's or short video's bytes. */
  readonly bytes?: Uint8Array;
  readonly type?: string;
  readonly name?: string;
  readonly w?: number;
  readonly h?: number;
  readonly dur?: number;
  readonly pages?: number;
  /** The blocks it was made from (minutes, a poster), by id. */
  readonly from?: readonly string[];
}

/** One file of a recording: `file` is its content id; times in milliseconds from the start of the take. */
export interface ArcTapePart {
  readonly n: number;
  readonly file: string;
  readonly size: number;
  readonly t0: number;
  readonly dur: number;
  readonly mime: string;
  /** A loudness from 0 to 9 for each second. */
  readonly lv: string;
}

/** One sentence of a transcript: when it starts, how long it is, who spoke ("" unknown). */
export interface ArcTapeSeg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}

/**
 * A recording, from 录制's take (kinds/tape.ts): one record, its files, marks and speakers' names, and the transcript
 * and translations in the files it names.
 */
export interface ArcTape {
  /** The take's ref (`<recorder>~<key>`). */
  readonly id: string;
  readonly by: string;
  /** The event's ref. */
  readonly event: string;
  readonly at: number;
  /** How long its files run, in milliseconds. */
  readonly dur: number;
  readonly parts: readonly ArcTapePart[];
  /** Marked moments, in milliseconds from the start. */
  readonly marks: readonly number[];
  readonly segs: readonly ArcTapeSeg[];
  readonly names: ReadonlyMap<string, string>;
  readonly langs: ReadonlyMap<string, ReadonlyMap<number, { readonly text: string; readonly of: string }>>;
  /** The language the captions were translated into; "" for none. */
  readonly tr: string;
  /** Those translations, a few minutes at a time, each at the last sentence of its minutes. */
  readonly trText: readonly { readonly t: number; readonly text: string }[];
  /** Kept by the city from V0.2 for a recorder who has not upgraded yet: nobody fixes, names or transcribes it. */
  readonly archived?: boolean;
  /** The take names a transcript file, read or not. */
  readonly text?: true;
}

/** A sealed Live discussion report projected onto its event channel, with optional loaded `LivePackFile`. */
export interface ArcLiveReport {
  readonly id: string;
  readonly by: string;
  readonly event: string;
  readonly title: string;
  readonly about: string;
  readonly archivedAt: number;
  readonly people: number;
  readonly says: number;
  readonly undecided: number;
  readonly agree: string;
  readonly views: readonly LiveReportViewSummary[];
  readonly packCid: string;
  readonly pack?: LivePackFile;
  readonly hiddenIds: ReadonlySet<string>;
}

interface ArcNewDeck {
  readonly title: string;
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly name: string;
  readonly pages: number;
  readonly picture?: ArcPicture;
  readonly take?: string;
  readonly audio?: {
    readonly bytes: Uint8Array;
    readonly mime: string;
    readonly dur: number;
    readonly name?: string;
  };
  readonly flips?: readonly ArcFlip[];
  readonly end?: number;
}

/** What the person may do with a block, as the city's offices say now. */
export interface BlockMay {
  /** It is shown to them: not deleted; private ones to its author and coordinators; hidden ones to those who may open them. */
  readonly see: boolean;
  /** Comment on it. */
  readonly talk: boolean;
  /** Set who shared it. */
  readonly share: boolean;
  /** Rename it: its author, or a coordinator of the city. */
  readonly name?: boolean;
  /** Edit synchronized slide page turns on a deck block. */
  readonly flip?: boolean;
  /** Set it open, hidden, deleted (drop) or private (mine). */
  readonly open: boolean;
  readonly hide: boolean;
  readonly drop: boolean;
  readonly mine: boolean;
}

export interface Block extends ArcBlock {
  readonly may: BlockMay;
  /** It belongs to a channel of a city: its sharer may be anyone who lives there. */
  readonly inCity: boolean;
}

export interface Chan extends ArcChan {
  /**
   * What the person may do here: add to it, add documents (PDF, PPTX) to it, set what it collects by itself (its
   * creator; a set's coordinators), and delete it (its creator).
   */
  readonly may: {
    readonly add: boolean;
    readonly file: boolean;
    readonly auto?: boolean;
    readonly order?: boolean;
    readonly drop?: boolean;
  };
}

/** The archive as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface Archive {
  /** False until the records have been read once. */
  readonly read: boolean;
  /** True while the initial sync of city archive sets from the host is still in flight. */
  readonly syncing?: boolean;
  /** The person on this device; "" while no identity is unlocked. */
  readonly me: string;
  /** The city the person is in; null in none. */
  readonly here: ArcHere | null;
  /** Who lives in the city the archive is read in. */
  readonly residents: readonly string[];
  readonly chans: ReadonlyMap<string, Chan>;
  readonly blocks: ReadonlyMap<string, Block>;
  /** By `<chan id>|<block or channel id>`. */
  readonly conns: ReadonlyMap<string, ArcConn>;
  readonly comments: ReadonlyMap<string, readonly ArcComment[]>;
  readonly cities: ReadonlyMap<string, ArcCity>;
  /** The recordings, by their take's ref. */
  readonly tapes: ReadonlyMap<string, ArcTape>;
  /** Sealed Live discussion reports, by their report record's ref (`<host>~<key>`). */
  readonly reports?: ReadonlyMap<string, ArcLiveReport>;
  /** Where the person may add, events first (the latest first), then topics (the most recently changed first). */
  readonly dests: readonly ArcDest[];
  /** The city whose design assistant is on for the person (it runs svc.ai, and they live there); "" for none. */
  readonly ai: string;
  /** Whether the city gives link cards (it runs svc.link). */
  readonly cards: boolean;
  /** Whether the city transcribes recordings for the person (it runs svc.stt, and they live there). */
  readonly transcribe?: boolean;
  /** The person's recordings being transcribed on this device, by take ref: "" while it runs, else why it failed. */
  readonly stt?: ReadonlyMap<string, string>;
}

/** What this device remembers of how the person looks at the archive. */
export interface ArchivePref {
  /** Which of the archive's two spaces it opens on: the person's own (「我的」) or the city's; the city's when none was chosen. */
  readonly space?: "me" | "city";
  /** AI 整理 in the add sheet; on unless turned off. */
  readonly tidy?: boolean;
  /** The transcript language last chosen: a language code, or "" for the original; none until one is chosen. */
  readonly tr?: string;
}

export interface ArchiveModel {
  readonly sources: { readonly archive: Source<Archive>; readonly pref: Source<ArchivePref> };
  /** Remembers how the person looks, on this device: which space ("me" or "city"), AI 整理 (on or off), the transcript language. */
  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  /** A new topic; a set (only coordinators add to it) when `set`. Its id. */
  newChannel(title: string, set?: boolean): Promise<string>;
  /** Adds one item into a channel. Its id. */
  addItem(chanId: string, item: ArcNewItem, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  /** Adds a standalone slide transcript combining a PDF/PPTX deck with an existing recording or uploaded audio. Its id. */
  addDeck?(chanId: string, deck: ArcNewDeck, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  /** Saves synchronized page-turn timestamps for a deck block. */
  saveFlips?(blockId: string, flips: readonly ArcFlip[], end: number): Promise<void>;
  /**
   * Keeps a deck's edited transcript in `lang` ("" the original) for everyone: a member of the city keeps the first one,
   * and only those who may set the deck's page turns replace it.
   */
  saveArticle?(blockId: string, lang: string, article: ArcArticle): Promise<void>;
  /**
   * Translates the lines of a recording's transcript that have no current translation into `lang` with the city's AI,
   * saving as it goes: what is done stays when the page closes, when `stop` aborts, or when a request fails.
   */
  translateTake?(
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ): Promise<{ readonly done: number; readonly total: number }>;
  /**
   * Has the city transcribe a recording of the person's own that has no transcript, and keeps the transcript as the
   * take's; resolves once it is kept. Started again on this device after the page closes, while the city keeps the work.
   */
  transcribeTake?(takeId: string): Promise<void>;
  /** Keeps an SRT or WebVTT file's captions as the transcript of a recording of the person's own, replacing any earlier one; how many lines. */
  importTranscript?(takeId: string, captions: string): Promise<number>;
  /** Places a block or a channel into a channel (`on`), or takes it out. */
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  /** Sets what a topic collects by itself: the events (by channel id) and the event tags; none of either turns it off. */
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  /** Moves item `id` (or a set's topic) of collection `chanId` to stand before `before`, or last when null; its creator (a set's coordinators) only. */
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  /** Changes one field: of a channel ("c": title, about, status) or of a block ("b": title, about, sharer). */
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  setStatus(id: string, status: "open" | "closed"): Promise<void>;
  /** Deletes a topic or a set of the person's own; the items in it stay, in no collection unless placed elsewhere. */
  dropChannel(id: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  /** A link of the person's own with no card yet: asks for its card once. */
  fillCard(id: string): Promise<void>;
  /** A link's card, or null when there is none to be had (also when the city has no link service). */
  card(url: string): Promise<ArcCard | null>;
  /** A file's bytes, by its content id. */
  readFile(cid: string): Promise<Uint8Array | undefined>;
  /** Loads remote transcript and translation files on demand for specific recording takes (or all takes when omitted). */
  loadTapes?(takeIds?: readonly string[]): Promise<void>;
  /** Loads remote `LivePackFile` blobs on demand for specific Live reports (or all reports when omitted). */
  loadReports?(reportIds?: readonly string[]): Promise<void>;
  /** Hands a request to the city's design assistant (poster, minutes, tidy); its answer, checked as V0.2's server checked it. */
  design(payload: unknown): Promise<unknown>;
}
