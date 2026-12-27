import type {
  ArchivePublication,
  ArchiveTextKind,
  CityView,
  CreatorCredits,
  LivePackFile,
  LiveReportViewSummary,
  Source,
} from "@pol/app-kit";
import type { LinkedArticle } from "./article.ts";
import type { Catalog, TidyRequest } from "./catalog.ts";
import type { ArchiveCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.archive": ArchiveModel;
  }
}

export type ArcKind = ArchiveTextKind | "link" | "image" | "video" | "file" | "audio" | "deck" | "recap" | "article" | "report" | "post";

export interface ArcPostMedia {
  readonly cid: string;
  readonly mime: string;
  readonly alt: string;
  readonly posterCid?: string;
  readonly posterMime?: string;
  readonly width: number;
  readonly height: number;
  readonly size: number;
}

export interface ArcPostReceipt {
  readonly platform: string;
  readonly label: string;
  readonly id: string;
  readonly url: string;
  readonly handle?: string;
}

interface ArcPostNote {
  readonly noteRef: string;
  readonly segments: readonly string[];
  readonly media: readonly ArcPostMedia[];
  readonly receipts: readonly ArcPostReceipt[];
}

export interface ArcLinkPicture {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly w: number;
  readonly h: number;
}

interface ArcLinkCache {
  readonly file: string;
  readonly size: number;
  readonly chars: number;
  readonly author?: string;
}

export interface ArcFlip {
  readonly t: number;
  readonly page: number;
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

export interface ArcReelMeta {
  readonly ref: string;
  readonly space: string;
  readonly spaceName: string;
  readonly state: "recording" | "sealed";
}

interface ArticleCredits extends CreatorCredits {
  readonly candidateFiles?: readonly string[];
  readonly title?: string;
  readonly about?: string;
  readonly declaredCredits?: CreatorCredits;
  readonly at?: number;
  readonly creditsCleared?: true;
  readonly file?: string;
  readonly language?: string;
  readonly legacyPending?: true;
  readonly pending?: true;
  readonly by: string;
  readonly key: string;
  readonly lang: string;
}

export interface ArcBlock extends CreatorCredits {
  readonly declaredCredits?: CreatorCredits;
  readonly id: string;
  readonly revision?: string;
  readonly catalog?: Catalog;
  readonly ref: string;
  readonly by: string;
  readonly at: number;
  readonly addedAt?: number;
  readonly kind: ArcKind;
  readonly incomplete?: true;
  readonly title: string;
  readonly titleEdited?: true;
  readonly body: string;
  readonly bodyEdited?: true;
  readonly publication?: ArchivePublication;
  readonly url: string;
  readonly pic: string;
  readonly picType: string;
  readonly coverCid?: string;
  readonly desc: string;
  readonly site: string;
  readonly w: number;
  readonly h: number;
  readonly ups: number;
  readonly done: boolean;
  readonly take: string;
  readonly report?: string;
  readonly post?: ArcPostNote;
  readonly linkPics?: readonly ArcLinkPicture[];
  readonly previewPages?: readonly ArcLinkPicture[];
  readonly linkCache?: ArcLinkCache;
  readonly cachedText?: string;
  readonly dur: number;
  readonly files?: readonly ArcFile[];
  readonly pages?: number;
  readonly flip?: ArcFlipSet;
  readonly docRole?: "slides" | "file";
  readonly transcribed?: true;
  readonly supersededBy?: string;
  readonly deckRef?: string;
  readonly pairedRecapId?: string;
  readonly pairedReplayId?: string;
  readonly articles?: ReadonlyMap<string, LinkedArticle>;
  readonly articleCredits?: ReadonlyMap<string, ArticleCredits>;
  readonly from: readonly string[];
  readonly sourceArticles?: ReadonlyMap<number, { readonly ref: string; readonly lang: string }>;
  readonly event?: string;
  readonly missingEvent?: true;
  readonly in: readonly ArcConn[];
  readonly state: ArcState;
  readonly private: boolean;
  readonly waiting?: boolean;
  readonly sharer: ArcSharer | null;
  readonly pending: boolean;
  readonly archived?: boolean;
  readonly reel?: ArcReelMeta;
}

export interface ArcEvent {
  readonly speakerOrder?: readonly string[];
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
  readonly guestUpload?: true;
  readonly going: ReadonlySet<string>;
  readonly here: ReadonlySet<string>;
}

export interface ArcChan extends CreatorCredits {
  readonly id: string;
  readonly ref: string;
  readonly kind: "channel" | "set" | "event";
  readonly owner?: string;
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

export const isCommunityCollection = (c: ArcChan): boolean => c.kind !== "event" && c.city !== "" && (c.owner ?? c.by) === c.city;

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
  readonly reel?: ArcReelMeta;
}

interface ArcCity {
  readonly id: string;
  readonly name: string;
  readonly members: ReadonlySet<string>;
  readonly coordinators: ReadonlySet<string>;
  readonly reviewers?: ReadonlySet<string>;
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
  readonly image?: string;
}

interface ArcPicture {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly w: number;
  readonly h: number;
}

export const PREVIEW_PAGES = 3;
export function isSlidePreview(p: ArcPicture | ArcLinkPicture): boolean {
  const bytes = "bytes" in p ? p.bytes.byteLength : p.size;
  return /^(image\/webp|image\/jpeg|image\/png)$/.test(p.type) && p.w > 0 && p.h > 0 && bytes > 0 && bytes <= 2 * 1024 * 1024;
}

export interface ArcNewItem extends CreatorCredits {
  readonly kind: ArchiveTextKind | "link" | "image" | "video" | "file" | "audio";
  readonly title?: string;
  readonly body?: string;
  readonly url?: string;
  readonly desc?: string;
  readonly site?: string;
  readonly tr?: string;
  readonly tidy?: TidyRequest;
  readonly picture?: ArcPicture;
  readonly previewPages?: readonly ArcPicture[];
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
  readonly source?: string;
  readonly revision?: string;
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
  readonly reel?: ArcReelMeta;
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

export interface BlockMay {
  readonly see: boolean;
  readonly talk: boolean;
  readonly share: boolean;
  readonly addCreator?: true;
  readonly creditArticle?: readonly string[];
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

export type TranscriptMode = "fill" | "retry" | "replace" | "restore";

export interface TranscriptComparison {
  readonly previous: number;
  readonly current: number;
  readonly changed: number;
  readonly items: readonly { readonly t: number; readonly before: string; readonly after: string }[];
  readonly nextCursor?: string;
}

export interface Archive extends Pick<CityView, "seatDids"> {
  readonly read: boolean;
  readonly closed?: boolean;
  readonly syncing?: boolean;
  readonly loadingTranscripts?: boolean;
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
  readonly undoTranscript?: ReadonlySet<string>;
  readonly checkedTranscript?: ReadonlySet<string>;
  readonly stt?: ReadonlyMap<string, string>;
  readonly editionRetries?: ReadonlyMap<string, readonly string[]>;
}

export interface ArchivePref {
  readonly space?: "me" | "city";
  readonly tidy?: boolean;
  readonly tr?: string;
}

export interface TranslateProgress {
  readonly lang?: string;
  readonly done: number;
  readonly total: number;
}

export const EDITION_WAIT_MS = 15_000;
export type EditionResult = "ready" | "missing" | "unavailable" | "invalid" | "forbidden" | "stale";

export interface ArchiveModel {
  readonly sources: {
    readonly archive: Source<Archive>;
    readonly pref: Source<ArchivePref>;
    readonly translateProgress?: Source<ReadonlyMap<string, TranslateProgress>>;
  };
  readonly commands: ArchiveCommands;
  loadTapes?(takeIds?: readonly string[]): Promise<void>;
  loadEdition?(blockId: string, language: string): Promise<EditionResult>;
  loadArticles?(blockIds: readonly string[], edition?: string): Promise<void>;
  loadReports?(reportIds?: readonly string[]): Promise<void>;
  loadLinkCaches?(cids?: readonly string[]): Promise<void>;
}
