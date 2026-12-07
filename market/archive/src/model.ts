import type { LivePackFile, LiveReportViewSummary, Source } from "@pol/app-kit";
import type { ArchiveCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.archive": ArchiveModel;
  }
}

export type ArcKind = "text" | "link" | "image" | "video" | "file" | "audio" | "deck" | "report";

export interface ArcFlip {
  readonly t: number;
  readonly page: number;
}

export interface ArcArticlePara {
  readonly t: number;
  readonly text: string;
}

export interface ArcArticleSec {
  readonly slide: number;
  readonly t: number;
  readonly paragraphs: readonly ArcArticlePara[];
}

export interface ArcArticle {
  readonly sections: readonly ArcArticleSec[];
}

export interface ArcFlipSet {
  readonly flips: readonly ArcFlip[];
  readonly end: number;
  readonly src: "auto" | "hand" | "live";
}

export type ArcSharer = { readonly by: string } | { readonly who: string; readonly url?: string };

export interface ArcConn {
  readonly chan: string;
  readonly block?: string;
  readonly sub?: string;
  readonly by: string;
  readonly at: number;
  readonly own: boolean;
  readonly auto?: boolean;
}

export interface ArcFile {
  readonly file: string;
  readonly size: number;
  readonly type: string;
  readonly name: string;
}

export type ArcState = "open" | "hide" | "drop";

export interface ArcBlock {
  readonly id: string;
  readonly ref: string;
  readonly by: string;
  readonly at: number;
  readonly kind: ArcKind;
  readonly title: string;
  readonly body: string;
  readonly url: string;
  readonly pic: string;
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
  readonly flip?: ArcFlipSet;
  readonly articles?: ReadonlyMap<string, ArcArticle>;
  readonly from: readonly string[];
  readonly event?: string;
  readonly in: readonly ArcConn[];
  readonly state: ArcState;
  readonly private: boolean;
  readonly waiting?: boolean;
  readonly sharer: ArcSharer | null;
  readonly pending: boolean;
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
  readonly tz: string;
  readonly place: string;
  readonly tags?: readonly string[];
  readonly review: "" | "ok" | "pending" | "no";
  readonly state: "" | "cancelled";
  readonly polis: string;
  readonly scope?: string;
  readonly going: ReadonlySet<string>;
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
  readonly status: "open" | "closed" | "event";
  readonly city: string;
  readonly list: readonly ArcConn[];
  readonly in: readonly ArcConn[];
  readonly ev?: ArcEvent;
  readonly byName?: string;
  readonly pending: boolean;
  readonly auto?: ArcAuto;
  readonly ordered?: true;
}

export const AUTO_EVENTS = 200;
export const AUTO_TAGS = 20;
export const ORDER_MAX = 1000;
export const AUTO_TAG_LENGTH = 20;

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
  readonly archived?: boolean;
}

interface ArcCity {
  readonly id: string;
  readonly name: string;
  readonly members: ReadonlySet<string>;
  readonly coordinators: ReadonlySet<string>;
}

export interface ArcWorld {
  readonly chans: ReadonlyMap<string, ArcChan>;
  readonly blocks: ReadonlyMap<string, ArcBlock>;
  readonly conns: ReadonlyMap<string, ArcConn>;
  readonly comments: ReadonlyMap<string, readonly ArcComment[]>;
  readonly cities: ReadonlyMap<string, ArcCity>;
  readonly events: ReadonlyMap<string, ArcEvent>;
}

export interface ArcHere {
  readonly id: string;
  readonly name: string;
  readonly member: boolean;
  readonly steward: boolean;
}

export interface ArcDest {
  readonly id: string;
  readonly kind: "event" | "topic";
  readonly title: string;
  readonly start?: number;
  readonly tz?: string;
  readonly files: boolean;
  readonly open: boolean;
}

export type ArcMarkTo = "open" | "hide" | "drop" | "mine";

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

export interface ArcNewItem {
  readonly kind: "text" | "link" | "image" | "video" | "file";
  readonly title?: string;
  readonly body?: string;
  readonly url?: string;
  readonly desc?: string;
  readonly site?: string;
  readonly tr?: string;
  readonly picture?: ArcPicture;
  readonly bytes?: Uint8Array;
  readonly type?: string;
  readonly name?: string;
  readonly w?: number;
  readonly h?: number;
  readonly dur?: number;
  readonly pages?: number;
  readonly from?: readonly string[];
}

export interface ArcTapePart {
  readonly n: number;
  readonly file: string;
  readonly size: number;
  readonly t0: number;
  readonly dur: number;
  readonly mime: string;
  readonly lv: string;
}

export interface ArcTapeSeg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}

export interface ArcTape {
  readonly id: string;
  readonly by: string;
  readonly event: string;
  readonly at: number;
  readonly dur: number;
  readonly parts: readonly ArcTapePart[];
  readonly marks: readonly number[];
  readonly segs: readonly ArcTapeSeg[];
  readonly names: ReadonlyMap<string, string>;
  readonly langs: ReadonlyMap<string, ReadonlyMap<number, { readonly text: string; readonly of: string }>>;
  readonly tr: string;
  readonly trText: readonly { readonly t: number; readonly text: string }[];
  readonly archived?: boolean;
  readonly text?: true;
}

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

export interface BlockMay {
  readonly see: boolean;
  readonly talk: boolean;
  readonly share: boolean;
  readonly name?: boolean;
  readonly flip?: boolean;
  readonly open: boolean;
  readonly hide: boolean;
  readonly drop: boolean;
  readonly mine: boolean;
}

export interface Block extends ArcBlock {
  readonly may: BlockMay;
  readonly inCity: boolean;
}

export interface Chan extends ArcChan {
  readonly may: {
    readonly add: boolean;
    readonly file: boolean;
    readonly auto?: boolean;
    readonly order?: boolean;
    readonly drop?: boolean;
  };
}

export interface Archive {
  readonly read: boolean;
  readonly syncing?: boolean;
  readonly me: string;
  readonly here: ArcHere | null;
  readonly residents: readonly string[];
  readonly chans: ReadonlyMap<string, Chan>;
  readonly blocks: ReadonlyMap<string, Block>;
  readonly conns: ReadonlyMap<string, ArcConn>;
  readonly comments: ReadonlyMap<string, readonly ArcComment[]>;
  readonly cities: ReadonlyMap<string, ArcCity>;
  readonly tapes: ReadonlyMap<string, ArcTape>;
  readonly reports?: ReadonlyMap<string, ArcLiveReport>;
  readonly dests: readonly ArcDest[];
  readonly ai: string;
  readonly cards: boolean;
  readonly transcribe?: boolean;
  readonly stt?: ReadonlyMap<string, string>;
}

export interface ArchivePref {
  readonly space?: "me" | "city";
  readonly tidy?: boolean;
  readonly tr?: string;
}

export interface ArchiveModel {
  readonly sources: { readonly archive: Source<Archive>; readonly pref: Source<ArchivePref> };
  readonly commands: ArchiveCommands;
  setPref(key: "space" | "tidy" | "tr", value: string | boolean): Promise<void>;
  newChannel(title: string, set?: boolean): Promise<string>;
  addItem(chanId: string, item: ArcNewItem, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  addDeck?(chanId: string, deck: ArcNewDeck, priv?: boolean, sharer?: ArcSharer | null): Promise<string>;
  saveFlips?(blockId: string, flips: readonly ArcFlip[], end: number): Promise<void>;
  saveArticle?(blockId: string, lang: string, article: ArcArticle): Promise<void>;
  translateTake?(
    takeId: string,
    lang: string,
    onProgress?: (done: number, total: number) => void,
    stop?: AbortSignal,
  ): Promise<{ readonly done: number; readonly total: number }>;
  transcribeTake?(takeId: string): Promise<void>;
  importTranscript?(takeId: string, captions: string): Promise<number>;
  connect(chanId: string, targetId: string, on: boolean): Promise<void>;
  autoCollect(chanId: string, events: readonly string[], tags: readonly string[]): Promise<void>;
  reorder(chanId: string, id: string, before: string | null): Promise<void>;
  edit(kind: "b" | "c", id: string, key: string, value: unknown): Promise<void>;
  setStatus(id: string, status: "open" | "closed"): Promise<void>;
  dropChannel(id: string): Promise<void>;
  comment(id: string, text: string): Promise<void>;
  mark(id: string, to: ArcMarkTo): Promise<void>;
  fillCard(id: string): Promise<void>;
  card(url: string): Promise<ArcCard | null>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  loadTapes?(takeIds?: readonly string[]): Promise<void>;
  loadReports?(reportIds?: readonly string[]): Promise<void>;
  design(payload: unknown): Promise<unknown>;
}
