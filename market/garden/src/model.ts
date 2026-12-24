import type { ArchiveMaterialItem, ContactKind, CreatorEntry, Manuscript, MaterialChannel, Source } from "@pol/app-kit";
import type { GardenCommands } from "./commands.ts";
import type { WatchPortfolio } from "./portfolio.ts";

declare module "cordis" {
  interface Context {
    "model.garden": GardenModel;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
    "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  }
}

interface WhoGardenOwner {
  readonly did: string;
  readonly handle: string;
  readonly seat?: string;
}

export interface Run {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly strike?: true;
  readonly code?: true;
  readonly href?: string;
}

export interface Block {
  readonly id: string;
  readonly type: string;
  readonly indent?: number;
  readonly content?: readonly Run[];
  readonly props?: Readonly<Record<string, unknown>>;
}

export interface Page {
  readonly title: string;
  readonly blocks: readonly Block[];
}

interface Picture {
  readonly src?: string;
  readonly media?: string;
  readonly w: number;
  readonly h: number;
}

export interface SiteStyle {
  readonly theme?: string;
  readonly accent?: string;
  readonly colors?: { readonly bg?: string; readonly ink?: string; readonly accent?: string };
  readonly font?: string;
  readonly cover?: Picture;
}

export type Avatar =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };

export interface CardLink {
  readonly label: string;
  readonly url: string;
  readonly kind?: ContactKind;
  readonly value?: string;
}

interface CardDraft {
  readonly avatar?: Avatar;
  readonly links?: readonly CardLink[];
  readonly direction?: string;
  readonly blocks?: readonly unknown[];
  readonly show?: number | readonly number[];
}

export interface Profile {
  readonly name: string;
  readonly bio: string;
}

export interface TemplateWords {
  readonly doing: string;
  readonly about: string;
}

export interface Draft {
  readonly v: 2;
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
  readonly style: SiteStyle;
  readonly rev: number;
  readonly pubRev: number | null;
  readonly based: string | null;
  readonly profile: Profile;
  readonly card: CardDraft;
  readonly meta: {
    readonly ghost?: true;
    readonly converted?: true;
    readonly base: { readonly tree?: string; readonly card?: string; readonly profile?: string };
  };
}

export type Where = unknown;

export interface Proofs {
  readonly stamps: readonly {
    readonly id: string;
    readonly title: string;
    readonly start: number;
    readonly tz?: string;
    readonly host: string;
    readonly hostName: string;
  }[];
  readonly cities: readonly { readonly id: string; readonly name: string }[];
  readonly channels: readonly { readonly id: string; readonly title: string }[];
  readonly programs: readonly {
    readonly id: string;
    readonly title: string;
    readonly city: string;
    readonly from: number;
    readonly to: number;
  }[];
}

export interface FileRef {
  readonly hash: string;
  readonly mime: string;
  readonly size: number;
}

export interface CoverFocal {
  readonly x: number;
  readonly y: number;
}

export interface CoverSnap {
  readonly bg: string;
  readonly ink: string;
  readonly accent?: string;
  readonly kicker?: string;
  readonly headline: string;
  readonly subline?: string;
  readonly coverCid?: string;
}

export interface StudioArticleEditionDraft {
  readonly title: string;
  readonly summary: string;
  readonly html: string;
  readonly publishedRev?: number;
}

export interface StudioArticlePublicationOutcome {
  readonly workId: string;
  readonly articleId?: string;
  readonly lang: string;
  readonly code: string;
  readonly slug: string;
  readonly url: string;
  readonly archiveHref: string;
  readonly status: "published" | "verifying";
  readonly created: boolean;
  readonly publishedAt: number;
  readonly updatedAt: number;
}

export interface LoadedArticleEditionDraft {
  readonly workId: string;
  readonly lang: string;
  readonly availableLanguages: readonly string[];
  readonly hidden: boolean;
  readonly title: string;
  readonly subtitle?: string;
  readonly summary: string;
  readonly html: string;
}

export interface StudioArticle {
  readonly id: string;
  readonly slug: string;
  readonly date: string;
  readonly title: string;
  readonly summary: string;
  readonly html: string;
  readonly enabled: boolean;
  readonly pinned?: boolean;
  readonly workId?: string;
  readonly lang?: string;
  readonly editions?: Readonly<Record<string, StudioArticleEditionDraft>>;
  readonly coverPath?: string;
  readonly publishedRev?: number;
  readonly lastPublishedSlug?: string;
  readonly lastPublishedAt?: number;
}

export interface StudioCurationItem {
  readonly ref: string;
  readonly title: string;
  readonly url?: string;
  readonly excerpt?: string;
  readonly cid?: string;
  readonly mime?: string;
}

export interface StudioCuration {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly enabled: boolean;
  readonly pinned?: boolean;
  readonly channelRef?: string;
  readonly items: readonly StudioCurationItem[];
}

export interface StudioEventOverride {
  readonly enabled: boolean;
  readonly title?: string;
  readonly place?: string;
  readonly date?: string;
  readonly note?: string;
}

export interface StudioTurn {
  readonly id: string;
  readonly role: "user" | "ai";
  readonly text: string;
  readonly at: number;
  readonly canUndo?: boolean;
}

export interface StudioProfile {
  readonly name: string;
  readonly kicker: string;
  readonly tagline: string;
  readonly secArticlesTitle: string;
  readonly secCurationsTitle: string;
  readonly secEventsTitle: string;
  readonly avatarPath?: string;
  readonly avatarCid?: string;
  readonly avatarMime?: string;
  readonly avatarSize?: number;
}

export interface StudioDraft {
  readonly v: 1;
  readonly styleId: string;
  readonly styleLabel: string;
  readonly styleDna: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly homeTemplate: string;
  readonly postTemplate: string;
  readonly externalHtml?: string;
  /** `externalHtml` is a `/home.html` template that the city fills in. Its sibling templates are in `mediaFiles`. */
  readonly externalLive?: boolean;
  readonly profile: StudioProfile;
  readonly links?: readonly CardLink[];
  readonly textOverrides: Readonly<Record<string, string>>;
  readonly articles: readonly StudioArticle[];
  readonly curations: readonly StudioCuration[];
  readonly eventOverrides: Readonly<Record<string, StudioEventOverride>>;
  readonly turns: readonly StudioTurn[];
  readonly mediaFiles: Readonly<Record<string, FileRef>>;
  readonly coverFocal: CoverFocal;
  readonly coverCid?: string;
  readonly rev: number;
  readonly pubRev: number | null;
}

export interface HostedEventItem {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly startMs: number;
  readonly place: string;
  readonly note: string;
  readonly enabled: boolean;
}

export interface StudioGenerateInput {
  readonly prompt: string;
  readonly inspireDna?: string;
  readonly inspireAuthor?: string;
  readonly materialsText?: string;
}

export interface Published {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly plot: "";
  readonly prev: string;
  readonly off?: false;
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
  readonly style: SiteStyle;
  readonly cites: readonly string[];
  readonly files: Readonly<Record<string, FileRef>>;
  readonly name: string;
  readonly proofs: Proofs;
  readonly versions: number;
  readonly forks: number;
  readonly pending: boolean;
}

export interface Unpublished {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly off: true;
  readonly pending: boolean;
}

export interface Version {
  readonly id: string;
  readonly at: number;
  readonly kind: "garden" | "static";
  readonly off: boolean;
  readonly title: string;
}

export interface SpaceInfo {
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

export interface Exhibit {
  readonly owner: string;
  readonly handle: string;
  readonly name: string;
  readonly bio: string;
  readonly avatar?: Avatar;
  readonly kind: "garden" | "static";
  readonly at: number;
  readonly site: Published | null;
  readonly uploadSrc?: string;
  readonly resident: boolean;
  readonly featured?: boolean;
  readonly coverFocal?: CoverFocal;
  readonly coverSnap?: CoverSnap;
  readonly styleDna?: string;
  readonly staticPaths?: readonly string[];
}

export interface Tree {
  readonly id: string;
  readonly at: number;
  readonly body: { readonly kind: "garden" | "static"; readonly off?: boolean; readonly files?: Readonly<Record<string, FileRef>> };
}

export interface Shown {
  readonly kind: "" | "garden" | "static";
  readonly off: boolean;
  readonly hidden: Tree | null;
}

export interface GardenView {
  readonly status: "loading" | "ok";
  readonly owner: string;
  readonly site: Published | Unpublished | null;
  readonly card: {
    readonly id: string;
    readonly body: { readonly name: string; readonly bio: string; readonly links?: readonly CardLink[]; readonly avatar?: Avatar };
  } | null;
  readonly profile: { readonly name?: string; readonly bio?: string };
  readonly plots: ReadonlyMap<string, "garden" | "static">;
  readonly hidden?: Tree | null;
  readonly hosted?: HostedSite;
}

export interface HostedSite {
  readonly at: number;
  readonly pages: number;
  readonly files: number;
  readonly bytes: number;
}

export interface Named {
  readonly kind: "person" | "offline" | "";
  readonly id: string;
}

export interface PublishResult {
  readonly status: "done" | "partial" | "refused";
  readonly reason?: string;
}

interface OpenedUpload {
  readonly src: string;
  readonly name: string;
  readonly bio?: string;
  readonly paths?: readonly string[];
  readonly coverSnap?: CoverSnap;
  readonly styleDna?: string;
}

export interface Opened {
  readonly owner: string | undefined;
  readonly site: Published | Unpublished | null;
  readonly upload?: OpenedUpload;
}

interface PublicationAuthor {
  readonly name: string;
  readonly handle?: string;
  readonly url?: string;
}

interface PublicationEditionOption {
  readonly lang: string;
  readonly isDefault: boolean;
  readonly title: string;
  readonly path: string;
}

interface PublicationMediaRef {
  readonly cid: string;
  readonly mime: string;
}

export interface PublicationDirectoryItem {
  readonly workRef: string;
  readonly articleSlug: string;
  readonly primaryPath: string;
  readonly primaryHandle?: string;
  readonly archivePath: string;
  readonly title: string;
  readonly about?: string;
  readonly defaultLang: string;
  readonly languages: readonly string[];
  readonly publishedAt: number;
  readonly updatedAt: number;
  readonly authors: readonly PublicationAuthor[];
}

export interface PublicationDirectory {
  readonly owner: string;
  readonly items: readonly PublicationDirectoryItem[];
}

export type PublicationArticleResult =
  | { readonly status: "not_found" }
  | { readonly status: "syncing"; readonly title?: string }
  | {
      readonly status: "ok";
      readonly workRef: string;
      readonly articleSlug: string;
      readonly basePath: string;
      readonly canonicalPath: string;
      readonly lang: string;
      readonly isDefaultEdition: boolean;
      readonly editions: readonly PublicationEditionOption[];
      readonly title: string;
      readonly subtitle?: string;
      readonly lead?: string;
      readonly publishedAt: number;
      readonly updatedAt: number;
      readonly authors: readonly PublicationAuthor[];
      readonly creditText?: string;
      readonly manuscript: Manuscript;
      readonly photos: Readonly<Record<string, PublicationMediaRef>>;
      readonly slides: Readonly<Record<number, PublicationMediaRef>>;
      readonly otherArticles: readonly PublicationDirectoryItem[];
    };

type ReadPublicationDirectory = (owner: string) => Promise<PublicationDirectory | undefined>;
type ReadPublicationArticle = (owner: string, handle: string, slug: string, requestedLang?: string) => Promise<PublicationArticleResult>;

export interface PublicCredits {
  readonly owner: string;
  readonly handle: string;
  readonly items: readonly CreatorEntry[];
}

export interface SiteFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly type: string;
}

export type GuideMode = "editor" | "upload";

export interface Garden {
  readonly me: string;
  readonly short: string;
  readonly read: boolean;
  readonly syncing?: boolean;
  readonly handle: string;
  readonly hosted: boolean;
  readonly space: SpaceInfo | null;
  readonly busy: boolean;
  readonly aiBusy: boolean;
  readonly aiAvailable: boolean;
  readonly canFeature: boolean;
  readonly featuredHandles: readonly string[];
  readonly hostedEvents: readonly HostedEventItem[];
  readonly archiveMaterials: readonly ArchiveMaterialItem[];
  readonly privateMaterials: readonly ArchiveMaterialItem[];
  readonly hiddenMaterials?: readonly ArchiveMaterialItem[];
  readonly materialChannels: readonly MaterialChannel[];
  readonly studioCanUndo: boolean;
  readonly studioCanRedo: boolean;
  readonly studioMediaUrls: Readonly<Record<string, string>>;
  readonly shown: Shown;
  readonly pub: Published | null;
  readonly mine: Published | Unpublished | null;
  readonly versions: readonly Version[];
  readonly uploads: readonly Tree[];
  readonly lastUpload: Tree | null;
  readonly cardChanged: boolean;
  readonly sent: ReadonlySet<string>;
  readonly proofs: Proofs;
  readonly people: ReadonlyMap<string, GardenView>;
  readonly exhibits: readonly Exhibit[];
  readonly types: ReadonlyMap<string, string>;
  readonly looking: ReadonlySet<string>;
  readonly canLook: boolean;
  readonly pref: Readonly<Record<string, unknown>>;
}

export interface GardenModel {
  readonly watchPortfolio: WatchPortfolio;
  readonly readPublicationDirectory?: ReadPublicationDirectory;
  readonly readPublicationArticle?: ReadPublicationArticle;
  readonly sources: {
    readonly draft: Source<Draft>;
    readonly studio: Source<StudioDraft>;
    readonly garden: Source<Garden>;
    readonly creditRevision: Source<number>;
    readonly guide: Source<string>;
  };
  readonly commands: GardenCommands;
  change(fn: (draft: Draft) => Draft, key?: string): Promise<void>;
  setHere(where: (() => Where) | null): Promise<void>;
  undo(onWhere?: (where: Where) => void): Promise<boolean>;
  redo(onWhere?: (where: Where) => void): Promise<boolean>;
  swapIn(next: unknown): Promise<void>;
  clearDraft(): Promise<void>;
  useVersion(id: string): Promise<boolean>;
  takeTheirs(): Promise<void>;
  templateWords(words: TemplateWords): Promise<void>;
  setPref(key: string, value: unknown): Promise<void>;
  startGuide(): Promise<void>;
  finishGuide(mode: GuideMode): Promise<void>;

  openStudio(): Promise<void>;
  changeStudio(fn: (studio: StudioDraft) => StudioDraft, key?: string): Promise<void>;
  studioUndo(): Promise<boolean>;
  studioRedo(): Promise<boolean>;

  load(): Promise<void>;
  send(): Promise<boolean>;
  imageFrom(url: string): Promise<{ readonly src: string; readonly w: number; readonly h: number }>;
}
