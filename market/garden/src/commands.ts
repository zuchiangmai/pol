import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  CardLinkSchema,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  CreatorReading,
  creatorReadingFields,
  defineCommands,
  type Infer,
  type NextStepResolver,
  paginateEventItems as paginateItems,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  SITE_NAME,
  s,
  shortCodeOfId,
  type TapeQuote,
  withInteraction,
} from "@pol/app-kit";
import { bytesToDataUrl } from "./bytes.ts";
import { blocksText } from "./draft.ts";
import type {
  CardLink,
  Draft,
  Exhibit,
  Garden,
  LoadedArticleEditionDraft,
  Named,
  Opened,
  PublicCredits,
  Published,
  PublishResult,
  SiteFile,
  StudioArticlePublicationOutcome,
  StudioGenerateInput,
  Unpublished,
} from "./model.ts";
import { exportPageMarkdown, exportSiteMarkdown, exportSiteSourceJson, markdownToBlocks, parseGardenImportBytes } from "./portable.ts";
import { readZip } from "./zip-archive.ts";

interface GardenCommandOps {
  credits(target: string): Promise<PublicCredits | undefined>;
  reading(id: string): Promise<CreatorReading | undefined>;
  readState(): Promise<{ readonly garden: Garden; readonly draft: Draft }>;
  newId(n?: number): string;
  setDraftPage(input: { readonly pageId?: string; readonly title?: string; readonly blocks: Draft["pages"][string]["blocks"] }): Promise<{
    readonly pageId: string;
    readonly title: string;
    readonly blockCount: number;
    readonly rev: number;
  }>;
  swapDraft(next: Draft): Promise<void>;
  setCard(input: {
    readonly name?: string;
    readonly bio?: string;
    readonly links?: readonly CardLink[];
    readonly seat?: string;
    readonly avatar?: Uint8Array;
    readonly avatarMime?: string;
    readonly avatarCid?: string;
    readonly avatarDataUrl?: string;
    readonly clearAvatar?: boolean;
  }): Promise<{
    readonly owner: string;
    readonly name: string;
    readonly bio: string;
    readonly linksCount: number;
    readonly avatarCid?: string;
  }>;
  takeName(name: string): Promise<void>;
  publish(mode: "garden" | "studio"): Promise<PublishResult>;
  unpublish(plot?: string): Promise<{ readonly unpublished: boolean }>;
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;
  isOwnSeat?(seat: string): boolean | Promise<boolean>;
  uploadSite(files: readonly SiteFile[], plot?: string): Promise<void>;
  seatSite(seat: string, files: readonly SiteFile[]): Promise<void>;
  setStudioLinks(links: readonly CardLink[]): Promise<number>;
  studioDraft(
    includeFiles: boolean,
    seat?: string,
  ): Promise<{ readonly owner: string; readonly rev: number; readonly handle?: string; readonly files: readonly SiteFile[] }>;
  previewStudio(files: readonly SiteFile[]): string;
  importStudioFiles(files: readonly SiteFile[], expectedRev?: number, expectedOwner?: string): Promise<number>;
  setFeatured(handles: readonly string[]): Promise<void>;
  keepFile(
    bytes: Uint8Array,
    mime: string,
    studio?: boolean,
  ): Promise<{ readonly cid: string; readonly size: number; readonly mime: string; readonly path?: string }>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  open(name: string, versionId?: string): Promise<Opened>;
  resolve(name: string): Promise<Named>;
  fillCard(id: string, url: string, again?: boolean): Promise<void>;
  generateStudioSite(input: StudioGenerateInput): Promise<void>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
  publishArticle?(input: {
    readonly articleId?: string;
    readonly work?: string;
    readonly lang?: string;
    readonly title?: string;
    readonly subtitle?: string;
    readonly summary?: string;
    readonly html?: string;
    readonly coverPath?: string;
  }): Promise<ActionOutcome<StudioArticlePublicationOutcome>>;
  unpublishArticle?(work: string): Promise<ActionOutcome<{ readonly workId: string; readonly hidden: boolean }>>;
  republishArticle?(work: string): Promise<
    ActionOutcome<{
      readonly workId: string;
      readonly hidden: boolean;
      readonly status: "published" | "verifying";
      readonly slug?: string;
      readonly url?: string;
    }>
  >;
  loadArticleEdition?(work: string, lang?: string): Promise<ActionOutcome<LoadedArticleEditionDraft>>;
}

const MAX_BYTES = 50 * 1024 * 1024;

const creditRole = s.oneOf("creator", "performer", "related");
const creditEntry = s.object({
  ...creatorReadingFields,
  at: s.int(),
  href: s.text(),
  kind: s.oneOf("event", "work", "post", "article"),
  workKind: s.optional(s.oneOf("recap", "article", "replay", "work", "post")),
  role: creditRole,
  lang: s.optional(s.string(40)),
  url: s.optional(s.text()),
});
const creditCursor: Schema<string | null> = {
  is: (value: unknown): value is string | null => value === null || typeof value === "string",
  field: { type: "any" },
};

const exhibitSchema = s.object({
  owner: s.doc(s.string(), "Owner DID"),
  code: s.doc(s.string(), "Short code for CLI addressing"),
  handle: s.doc(s.string(), "Site @handle without leading @"),
  name: s.doc(s.string(), "Display name"),
  bio: s.doc(s.string(), "Short bio"),
  kind: s.doc(s.oneOf("garden", "static"), "Published site kind"),
  at: s.doc(s.int(), "Last published timestamp in milliseconds"),
  resident: s.doc(s.boolean(), "Whether owner is a city resident"),
  featured: s.doc(s.boolean(), "Whether garden is featured"),
  uploadSrc: s.optional(s.doc(s.string(), "Static upload URL path")),
});

const pageSummarySchema = s.object({
  id: s.doc(s.string(), "Page identifier"),
  title: s.doc(s.string(), "Page title"),
  text: s.doc(s.string(), "Plain text / Markdown content of the page"),
});

const versionSummarySchema = s.object({
  id: s.doc(s.string(), "Version CID"),
  code: s.doc(s.string(), "Short code for version addressing"),
  at: s.doc(s.int(), "Published timestamp in milliseconds"),
  kind: s.doc(s.oneOf("garden", "static"), "Version site kind"),
  off: s.doc(s.boolean(), "True when this version took the site offline"),
  title: s.doc(s.string(), "Version label"),
});

const importResult = s.object({
  format: s.string(),
  pageCount: s.int(),
  fileCount: s.int(),
  rev: s.optional(s.int()),
  skipped: s.array(s.string()),
});

const siteFileSchema = s.object({
  path: s.doc(s.text(512), "Relative or root-anchored file path inside the site"),
  bytes: s.doc(s.bytes(MAX_BYTES), "Raw file bytes"),
  type: s.doc(s.string(120), "MIME type"),
});

const siteFileInputSchema = s.object({
  path: s.doc(s.text(512), "Relative or root-anchored file path inside the site"),
  bytes: s.optional(s.doc(s.bytes(MAX_BYTES), "Raw file bytes")),
  cid: s.optional(s.doc(s.text(200), "Host blob CID from a reviewed Garden draft")),
  type: s.optional(s.doc(s.string(120), "MIME type")),
});

function inferSiteMime(path: string, explicit?: string): string {
  const clean = explicit?.trim();
  if (clean) return clean;
  const ext = path.slice(path.lastIndexOf(".")).toLowerCase();
  switch (ext) {
    case ".html":
    case ".htm":
      return "text/html";
    case ".css":
      return "text/css";
    case ".js":
    case ".mjs":
      return "text/javascript";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".gif":
      return "image/gif";
    case ".avif":
      return "image/avif";
    case ".ico":
      return "image/x-icon";
    case ".woff2":
      return "font/woff2";
    case ".woff":
      return "font/woff";
    case ".ttf":
      return "font/ttf";
    case ".otf":
      return "font/otf";
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mp3":
      return "audio/mpeg";
    case ".ogg":
      return "audio/ogg";
    case ".wav":
      return "audio/wav";
    case ".json":
      return "application/json";
    default:
      return "application/octet-stream";
  }
}

const anyDefinedSchema: Schema<unknown> = {
  is: (value: unknown): value is unknown => value !== undefined,
  field: { type: "any" },
};

const unpublishedSiteSchema = s.object({
  id: s.string(),
  at: s.int(),
  by: s.string(),
  off: s.boolean(),
  pending: s.boolean(),
});

const publishedSiteSchema = s.object({
  id: s.string(),
  at: s.int(),
  by: s.string(),
  plot: s.string(),
  prev: s.string(),
  off: s.optional(s.boolean()),
  root: s.string(),
  pages: s.record(
    s.object({
      title: s.string(),
      blocks: s.array(
        s.object({
          id: s.string(),
          type: s.string(),
          indent: s.optional(s.int()),
          content: s.optional(
            s.array(
              s.object({
                text: s.string(100_000),
                bold: s.optional(s.boolean()),
                italic: s.optional(s.boolean()),
                strike: s.optional(s.boolean()),
                code: s.optional(s.boolean()),
                href: s.optional(s.string()),
              }),
              10_000,
            ),
          ),
          props: s.optional(s.record(anyDefinedSchema)),
        }),
        10_000,
      ),
    }),
  ),
  style: s.object({}),
  cites: s.array(s.string(), 10_000),
  files: s.record(
    s.object({
      hash: s.string(),
      mime: s.string(),
      size: s.int(),
    }),
  ),
  name: s.string(),
  proofs: s.object({
    stamps: s.array(
      s.object({
        id: s.string(),
        title: s.string(),
        start: s.int(),
        tz: s.optional(s.string()),
        host: s.string(),
        hostName: s.string(),
      }),
      10_000,
    ),
    cities: s.array(s.object({ id: s.string(), name: s.string() }), 10_000),
    channels: s.array(s.object({ id: s.string(), title: s.string() }), 10_000),
    programs: s.array(
      s.object({
        id: s.string(),
        title: s.string(),
        city: s.string(),
        from: s.int(),
        to: s.int(),
      }),
      10_000,
    ),
  }),
  versions: s.int(),
  forks: s.int(),
  pending: s.boolean(),
});

const openedSiteSchema: Schema<Published | Unpublished | null> = {
  is: (value: unknown): value is Published | Unpublished | null => {
    if (value === null) return true;
    if (publishedSiteSchema.is(value)) return true;
    return unpublishedSiteSchema.is(value) && value.off === true;
  },
  field: { type: "any" },
};

const tapeQuoteSchema = s.object({
  timeMs: s.int(),
  timeLabel: s.string(),
  speaker: s.string(),
  text: s.string(),
  marked: s.boolean(),
});

function paginatePair<A, B>(
  firstAll: readonly A[],
  secondAll: readonly B[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly first: readonly A[]; readonly second: readonly B[]; readonly nextCursor?: string } {
  const first = paginateItems(firstAll, limit, cursor);
  const second = paginateItems(secondAll, limit, cursor);
  const nextCursor = first.nextCursor ?? second.nextCursor;
  return { first: first.items, second: second.items, ...(nextCursor ? { nextCursor } : {}) };
}

const FORBIDDEN_MESSAGES = new Set<string>(["Only coordinators or curators can feature gardens"]);

const INVALID_MESSAGES = new Set<string>([
  "Enter a label and a valid email address or website.",
  "Site names can use only lowercase letters, numbers and hyphens.",
  "Can’t read this ZIP file.",
  "The tar file is incomplete.",
  "There are no pages in it.",
  "Couldn’t find the home page.",
  "This isn’t a person-os export. {file} is missing.",
  "Can’t read this file.",
  "Can’t read this image.",
  "This file was exported from a newer version of Garden. Update first.",
  "This isn’t a valid Garden source file.",
  "This file wasn’t exported from Garden.",
  "The top folder needs an index.html file.",
]);

export const STUDIO_CONFLICT = "This draft changed. Open it again.";
export const MEDIA_CONFLICT = "This file is used by your profile or an article. Rename it and try again.";
const CONFLICT_MESSAGES = new Set<string>(["Set your name first.", STUDIO_CONFLICT, MEDIA_CONFLICT]);

function defaultRetryable(code: ActionErrorCode): boolean {
  return code === "offline" || code === "unavailable" || code === "external_failed" || code === "outcome_unknown";
}

function classifyGardenError(
  err: unknown,
  messageKey: string,
): { readonly code: ActionErrorCode; readonly retryable: boolean; readonly field?: string } | null {
  if (FORBIDDEN_MESSAGES.has(messageKey)) return { code: "forbidden", retryable: false };
  if (messageKey === "Site names can use only lowercase letters, numbers and hyphens.") {
    return { code: "invalid", retryable: false, field: "name" };
  }
  if (INVALID_MESSAGES.has(messageKey) || err instanceof SyntaxError) return { code: "invalid", retryable: false };
  if (CONFLICT_MESSAGES.has(messageKey)) return { code: "conflict", retryable: false };
  return null;
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly retryable?: boolean; readonly field?: string },
): ErrOutcome {
  const base = actionErrorOf(err);
  const messageKey =
    base.messageKey === "Something went wrong here." && err instanceof Error && err.message.trim() !== "" ? err.message : base.messageKey;
  const classified = overrides?.code === undefined ? classifyGardenError(err, messageKey) : null;
  const code = overrides?.code ?? classified?.code ?? base.code;
  const retryable =
    overrides?.retryable ?? (overrides?.code !== undefined ? defaultRetryable(overrides.code) : (classified?.retryable ?? base.retryable));
  const field = overrides?.field ?? classified?.field ?? base.field;
  return {
    ok: false,
    error: {
      ...base,
      code,
      retryable,
      messageKey,
      ...(field !== undefined ? { field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function pageNotFound(): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      field: "page",
      retryable: false,
      messageKey: "Page not found.",
      nextStep: "Run garden.show without --page to inspect available page IDs.",
    },
  };
}

function serializeExhibit(ex: Exhibit, codes: ReadonlyMap<string, string>) {
  return {
    owner: ex.owner,
    code: codes.get(ex.owner) ?? shortCodeOfId(ex.owner, codes),
    handle: ex.handle,
    name: ex.name,
    bio: ex.bio,
    kind: ex.kind,
    at: ex.at,
    resident: ex.resident,
    featured: ex.featured === true,
    ...(ex.uploadSrc !== undefined ? { uploadSrc: ex.uploadSrc } : {}),
  };
}

function resolveExhibit(target: string, exhibits: readonly Exhibit[], codes: ReadonlyMap<string, string>): Exhibit | undefined {
  const clean = target.trim();
  if (clean === "") return undefined;
  const bareHandle = clean.replace(/^@/, "").toLowerCase();
  const byHandle = exhibits.find((e) => e.handle.toLowerCase() === bareHandle);
  if (byHandle) return byHandle;
  const byOwner = exhibits.find((e) => e.owner === clean);
  if (byOwner) return byOwner;
  return resolveRecordSlug(
    clean,
    exhibits,
    (e) => e.owner,
    (e) => e.handle,
    codes,
  );
}

function summarizePages(pages: Readonly<Record<string, Draft["pages"][string]>>, pageFilter?: string) {
  const titleOf = (id: string): string => pages[id]?.title || id;
  return Object.entries(pages)
    .filter(([id]) => !pageFilter || id === pageFilter)
    .map(([id, page]) => ({ id, title: page.title, text: blocksText(page.blocks, titleOf) }));
}

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly nextStep?: NextStepResolver;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function gardenCommands(ops: GardenCommandOps) {
  const exhibitFor = async (target: string, garden: Garden) => {
    const name = target.replace(/^@/, "").toLowerCase();
    if (name.startsWith("did:seat:") || name.startsWith("u-")) {
      const person = await ops.resolve(name);
      if (person.kind === "person") return garden.exhibits.find((ex) => ex.owner === person.id);
    }
    return resolveExhibit(target, garden.exhibits, recordCodeMap(garden.exhibits.map((e) => e.owner)));
  };
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err, nextStep);
    }
  };

  const withSignedIn = <T>(
    command: string,
    nextStep: string,
    fn: (state: { readonly garden: Garden; readonly draft: Draft }) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> =>
    guard(nextStep, async () => {
      const state = await ops.readState();
      if (state.garden.me === "") {
        return {
          ok: false,
          error: {
            code: "forbidden",
            retryable: false,
            messageKey: "Sign in first.",
            nextStep: `Unlock an identity and retry garden.${command}.`,
          },
        };
      }
      return fn(state);
    });

  const defs = {
    reading: cmd({
      doc: "Read one visible work or event in the Zu Creator format. Use a complete zu:// object ID from garden.credits.",
      effect: "read",
      args: s.object({ id: s.doc(s.text(), "Normalized Zu path of the work or event") }),
      ret: s.object({ reading: CreatorReading }),
      run: ({ id }) =>
        guard("Check the ID and retry garden.reading.", async () => {
          const reading = await ops.reading(id);
          if (!reading)
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "No public credit record found.",
                nextStep: "Run garden.credits to find a visible event or work ID.",
              },
            };
          return { ok: true, data: { reading } };
        }),
    }),
    credits: cmd({
      doc: "List a person’s public works, talks and related posts without requiring a published website.",
      effect: "read",
      args: s.object({
        target: s.doc(s.text(512), "Garden @handle, person code, DID or reserved DID"),
        role: s.optional(s.doc(creditRole, "Filter by explicit creation, speaking or directly related coverage")),
        limit: s.optional(s.doc(s.int(), "Number of credits per page, up to 100")),
        cursor: s.optional(s.doc(s.text(), "Last object ID from the previous page")),
      }),
      ret: s.object({
        owner: s.string(),
        handle: s.string(),
        items: s.array(creditEntry, 100),
        nextCursor: creditCursor,
      }),
      run: ({ target, role, limit = 20, cursor }) =>
        guard("Check the person and retry garden.credits.", async () => {
          const profile = await ops.credits(target);
          if (!profile)
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: "Couldn’t find this garden.",
                nextStep: "Check the @handle or DID in this city.",
              },
            };
          const items = role ? profile.items.filter((item) => item.role === role) : profile.items;
          const page = paginateItems(items, Math.min(100, Math.max(1, limit)), cursor, (row) => row.id);
          return {
            ok: true,
            data: { owner: profile.owner, handle: profile.handle, items: page.items, nextCursor: page.nextCursor ?? null },
          };
        }),
    }),
    list: cmd({
      doc: "List published gardens in the current city from local state.",
      effect: "read",
      args: s.object({
        query: s.optional(s.doc(s.string(256), "Filter exhibits by handle, name, or bio")),
        residentOnly: s.optional(s.doc(s.boolean(), "Only include resident gardens")),
        featuredOnly: s.optional(s.doc(s.boolean(), "Only include featured gardens")),
        limit: s.optional(s.doc(s.int(), "Maximum number of gardens to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        me: s.string(),
        handle: s.string(),
        count: s.int(),
        featuredHandles: s.array(s.string()),
        exhibits: s.array(exhibitSchema),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local storage and retry garden.list.", async () => {
          const { garden } = await ops.readState();
          const codes = recordCodeMap(garden.exhibits.map((e) => e.owner));
          let list = garden.exhibits;
          if (args.residentOnly === true) list = list.filter((e) => e.resident);
          if (args.featuredOnly === true) list = list.filter((e) => e.featured === true);
          if (args.query !== undefined && args.query.trim() !== "") {
            const needle = args.query.trim().toLowerCase().replace(/^@/, "");
            list = list.filter(
              (e) =>
                e.handle.toLowerCase().includes(needle) || e.name.toLowerCase().includes(needle) || e.bio.toLowerCase().includes(needle),
            );
          }
          const page = paginateItems(list, args.limit, args.cursor, (e) => e.owner);
          return {
            ok: true,
            data: {
              me: garden.me,
              handle: garden.handle,
              count: page.items.length,
              featuredHandles: garden.featuredHandles,
              exhibits: page.items.map((e) => serializeExhibit(e, codes)),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    status: cmd({
      doc: "Return current user garden status, handle, draft revision, and counts.",
      effect: "read",
      ret: s.object({
        me: s.string(),
        handle: s.string(),
        read: s.boolean(),
        kind: s.oneOf("", "garden", "static"),
        off: s.boolean(),
        rev: s.int(),
        pubRev: s.optional(s.int()),
        pageCount: s.int(),
        versionCount: s.int(),
        uploadCount: s.int(),
        featuredCount: s.int(),
        aiAvailable: s.boolean(),
        canFeature: s.boolean(),
      }),
      run: () =>
        guard("Check local storage and retry garden.status.", async () => {
          const { garden, draft } = await ops.readState();
          return {
            ok: true,
            data: {
              me: garden.me,
              handle: garden.handle,
              read: garden.read,
              kind: garden.shown.kind,
              off: garden.shown.off,
              rev: draft.rev,
              ...(draft.pubRev !== null ? { pubRev: draft.pubRev } : {}),
              pageCount: Object.keys(draft.pages).length,
              versionCount: garden.versions.length,
              uploadCount: garden.uploads.length,
              featuredCount: garden.featuredHandles.length,
              aiAvailable: garden.aiAvailable,
              canFeature: garden.canFeature,
            },
          };
        }),
    }),
    show: cmd({
      doc: "Show a garden by @handle, DID, or short code (defaults to your own garden).",
      effect: "read",
      args: s.object({
        target: s.optional(s.doc(s.string(256), "Optional @handle, handle, DID, or short code")),
        version: s.optional(s.doc(s.string(256), "Optional version CID or short code")),
        page: s.optional(s.doc(s.string(64), "Optional page ID to filter")),
        limit: s.optional(s.doc(s.int(), "Maximum number of pages and versions to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        owner: s.string(),
        handle: s.string(),
        name: s.string(),
        bio: s.string(),
        kind: s.oneOf("", "garden", "static"),
        off: s.boolean(),
        published: s.boolean(),
        versionId: s.optional(s.string()),
        uploadSrc: s.optional(s.string()),
        pages: s.array(pageSummarySchema),
        versions: s.array(versionSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        not_found: "No garden or page matches the given target or page ID.",
      },
      run: (args) =>
        guard("Run garden.list to verify handles and retry garden.show.", async () => {
          const { garden, draft } = await ops.readState();
          const versionCodes = recordCodeMap(garden.versions.map((v) => v.id));
          const serializedVersions = garden.versions.map((v) => ({
            id: v.id,
            code: versionCodes.get(v.id) ?? shortCodeOfId(v.id, versionCodes),
            at: v.at,
            kind: v.kind,
            off: v.off,
            title: v.title,
          }));
          const rawTarget = args.target?.trim() ?? "";
          const requestedPage = args.page !== undefined ? args.page.trim() : undefined;
          const showMine = () => {
            const mine = garden.pub;
            const view = garden.people.get(garden.me);
            const sourcePages = mine ? mine.pages : draft.pages;
            if (requestedPage !== undefined && !Object.hasOwn(sourcePages, requestedPage)) return pageNotFound();
            const paged = paginatePair(summarizePages(sourcePages, requestedPage), serializedVersions, args.limit, args.cursor);
            return {
              ok: true as const,
              data: {
                owner: garden.me,
                handle: garden.handle,
                name: view?.card?.body.name ?? draft.profile.name,
                bio: view?.card?.body.bio ?? draft.profile.bio,
                kind: garden.shown.kind,
                off: garden.shown.off,
                published: mine !== null || garden.shown.kind === "static",
                ...(mine ? { versionId: mine.id } : {}),
                pages: paged.first,
                versions: paged.second,
                ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
              },
            };
          };
          if (rawTarget === "") return showMine();
          const found = await exhibitFor(rawTarget, garden);
          if (!found) {
            const lower = rawTarget.replace(/^@/, "").toLowerCase();
            if (garden.handle !== "" && garden.handle.toLowerCase() === lower) return showMine();
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "target",
                retryable: false,
                messageKey: "Couldn’t find this garden.",
                nextStep: "Run garden.list to inspect available @handles and short codes.",
              },
            };
          }
          if (requestedPage !== undefined && (!found.site || !Object.hasOwn(found.site.pages, requestedPage))) {
            return pageNotFound();
          }
          const allPages = found.site ? summarizePages(found.site.pages, requestedPage) : [];
          const allVersions = found.owner === garden.me ? serializedVersions : [];
          const paged = paginatePair(allPages, allVersions, args.limit, args.cursor);
          return {
            ok: true,
            data: {
              owner: found.owner,
              handle: found.handle,
              name: found.name,
              bio: found.bio,
              kind: found.kind as "" | "garden" | "static",
              off: false,
              published: true,
              ...(found.site ? { versionId: found.site.id } : {}),
              ...(found.uploadSrc !== undefined ? { uploadSrc: found.uploadSrc } : {}),
              pages: paged.first,
              versions: paged.second,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        }),
    }),
    open: cmd({
      doc: "Open a garden by @handle, person code or DID.",
      effect: "read",
      args: s.object({
        name: s.doc(s.text(512), "Garden @handle, person code or DID"),
        version: s.optional(s.doc(s.string(256), "Optional version CID")),
      }),
      ret: s.object({
        owner: s.optional(s.string()),
        site: openedSiteSchema,
        upload: s.optional(
          s.object({
            src: s.string(),
            name: s.string(),
            bio: s.optional(s.string()),
            paths: s.optional(s.array(s.string())),
            coverSnap: s.optional(
              s.object({
                bg: s.string(),
                ink: s.string(),
                accent: s.optional(s.string()),
                kicker: s.optional(s.string()),
                headline: s.string(),
                subline: s.optional(s.string()),
                coverCid: s.optional(s.string()),
              }),
            ),
            styleDna: s.optional(s.string()),
          }),
        ),
      }),
      run: ({ name, version }) =>
        guard("Check connectivity or handle spelling and retry garden.open.", async () => ({
          ok: true,
          data: await ops.open(name.trim().replace(/^@/, ""), version),
        })),
    }),
    resolve: cmd({
      doc: "Resolve a garden @handle or person code to an owner DID.",
      effect: "read",
      args: s.object({
        name: s.doc(s.text(512), "Garden @handle, person code or DID"),
      }),
      ret: s.object({
        kind: s.oneOf("person", "offline", ""),
        id: s.string(),
      }),
      run: ({ name }) =>
        guard("Check connectivity and retry garden.resolve.", async () => {
          await ops.readState();
          return { ok: true, data: await ops.resolve(name.trim().replace(/^@/, "").toLowerCase()) };
        }),
    }),
    setCard: cmd({
      doc: "Update the profile card name, bio, links, or avatar for your garden or a delegated seat.",
      effect: "write",
      args: withInteraction(
        s.object({
          name: s.optional(s.doc(s.string(40), "Card display name")),
          bio: s.optional(s.doc(s.string(400), "Short bio")),
          links: s.optional(s.doc(s.array(CardLinkSchema, 8), "Profile links")),
          seat: s.optional(s.doc(s.text(128), "Optional delegated seat CID, did:seat:, visa:, or @handle")),
          avatar: s.optional(s.doc(s.bytes(5_000_000), "Raw image bytes for a new avatar (CLI: @path or base64url)")),
          avatarMime: s.optional(s.doc(s.string(64), "MIME type for avatar bytes (auto-detected when omitted)")),
          avatarCid: s.optional(s.doc(s.text(200), "Existing uploaded blob CID to use as avatar")),
          avatarDataUrl: s.optional(s.doc(s.string(7_000_000), "Data URL (data:image/...;base64,...) for a new avatar")),
          clearAvatar: s.optional(s.doc(s.boolean(), "Remove the current avatar")),
        }),
        {
          action: "save",
          submitLabel: "Save",
          bundle: {
            group: "garden-site",
            role: "fields",
            singleton: true,
            handleFields: ["seat", "handle"],
          },
          fields: {
            name: { control: "text", maxLength: 40, label: "Name", visibility: "primary" },
            bio: { control: "text", maxLength: 400, label: "Bio", visibility: "primary" },
            links: { control: "links", maxItems: 8, label: "Link", addLabel: "Add Link", visibility: "addable" },
            seat: { control: "text", maxLength: 128, label: "Handle", hidden: true },
            avatar: { control: "file", typeField: "avatarMime", accept: "image/*", maxBytes: 5_000_000, label: "Avatar", hidden: true },
            avatarMime: { control: "hidden", label: "Avatar MIME" },
            avatarCid: { control: "hidden", label: "Avatar CID" },
            avatarDataUrl: { control: "hidden", label: "Avatar Data URL" },
            clearAvatar: { control: "hidden", label: "Remove Avatar" },
          },
        },
      ),
      ret: s.object({
        owner: s.string(),
        name: s.string(),
        bio: s.string(),
        linksCount: s.int(),
        avatarCid: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: (args) =>
        withSignedIn("setCard", "Unlock an identity and provide a valid card name, then retry garden.setCard.", async () => {
          const rawSeat = args.seat?.trim() ?? "";
          const ownSeat = rawSeat !== "" && ((await ops.isOwnSeat?.(rawSeat)) ?? false);
          const nextArgs = ownSeat
            ? {
                ...(args.name !== undefined ? { name: args.name } : {}),
                ...(args.bio !== undefined ? { bio: args.bio } : {}),
                ...(args.links !== undefined ? { links: args.links } : {}),
                ...(args.avatar !== undefined ? { avatar: args.avatar } : {}),
                ...(args.avatarMime !== undefined ? { avatarMime: args.avatarMime } : {}),
                ...(args.avatarCid !== undefined ? { avatarCid: args.avatarCid } : {}),
                ...(args.avatarDataUrl !== undefined ? { avatarDataUrl: args.avatarDataUrl } : {}),
                ...(args.clearAvatar !== undefined ? { clearAvatar: args.clearAvatar } : {}),
              }
            : args;
          return {
            ok: true,
            data: await ops.setCard(nextArgs),
          };
        }),
    }),
    takeName: cmd({
      doc: "Claim a lowercase @handle for your personal garden.",
      effect: "write",
      args: withInteraction(
        s.object({
          name: s.doc(s.text(32), "Lowercase handle (letters, numbers, hyphens)"),
        }),
        {
          action: "save",
          previewKind: "summary",
          submitLabel: "Claim Name",
          receiptRoute: "/@{handle}",
          receiptLinkLabel: "Open Page",
          fields: {
            name: { control: "text", maxLength: 32, label: "Handle" },
          },
        },
      ),
      ret: s.object({
        handle: s.string(),
      }),
      errs: {
        forbidden: "Sign in first.",
        invalid: "Site names can use only lowercase letters, numbers and hyphens.",
      },
      run: ({ name }) =>
        withSignedIn("takeName", "Choose an available lowercase handle (a-z, 0-9, -) and retry garden.takeName.", async () => {
          const clean = name.trim().replace(/^@/, "").toLowerCase();
          if (!SITE_NAME.test(clean)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "name",
                retryable: false,
                messageKey: "Site names can use only lowercase letters, numbers and hyphens.",
                nextStep: "Choose an available lowercase handle (a-z, 0-9, -) and retry garden.takeName.",
              },
            };
          }
          await ops.takeName(clean);
          return { ok: true, data: { handle: clean } };
        }),
    }),
    setPage: cmd({
      doc: "Author or replace a garden draft page from Markdown text.",
      effect: "write",
      args: withInteraction(
        s.object({
          pageId: s.optional(s.doc(s.string(16), "Existing page ID (defaults to root page)")),
          title: s.optional(s.doc(s.string(200), "Page title")),
          markdown: s.doc(s.string(80_000), "Markdown body converted into Garden blocks"),
        }),
        {
          action: "save",
          previewKind: "editorial",
          submitLabel: "Save Page",
          editorial: {
            titleField: "title",
            bodyField: "markdown",
          },
          fields: {
            title: { control: "text", maxLength: 200, label: "Title" },
            markdown: { control: "textarea", maxLength: 80_000, label: "Content" },
            pageId: { control: "hidden" },
          },
        },
      ),
      ret: s.object({
        pageId: s.string(),
        title: s.string(),
        blockCount: s.int(),
        rev: s.int(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: (args) =>
        withSignedIn("setPage", "Check pageId and Markdown payload, then retry garden.setPage.", async () => ({
          ok: true,
          data: await ops.setDraftPage({
            ...(args.pageId !== undefined ? { pageId: args.pageId } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            blocks: markdownToBlocks(args.markdown, ops.newId),
          }),
        })),
    }),
    publish: cmd({
      doc: "Sign and publish the current garden draft or studio site.",
      effect: "write",
      args: withInteraction(
        s.object({
          mode: s.optional(s.doc(s.oneOf("garden", "studio"), "Publish block draft ('garden') or static studio ('studio')")),
        }),
        {
          action: "publish",
          submitLabel: "Deploy",
          receiptRoute: "/@{handle}",
          receiptLinkLabel: "Open Page",
          bundle: {
            group: "garden-site",
            role: "commit",
            submitLabel: "Deploy",
            previewKind: "garden-site",
            handleFields: ["seat", "handle"],
          },
          fields: {
            mode: { control: "hidden" },
          },
        },
      ),
      ret: s.object({
        status: s.oneOf("done", "partial", "refused"),
        reason: s.optional(s.string()),
        handle: s.string(),
        kind: s.oneOf("garden", "static"),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: ({ mode }) =>
        withSignedIn("publish", "Run garden.takeName to claim a handle before publishing.", async ({ garden }) => {
          const targetMode = mode ?? "garden";
          const res = await ops.publish(targetMode);
          const after = await ops.readState();
          return {
            ok: true,
            data: {
              status: res.status,
              ...(res.reason !== undefined ? { reason: res.reason } : {}),
              handle: after.garden.handle || garden.handle,
              kind: (targetMode === "studio" ? "static" : "garden") as "garden" | "static",
            },
          };
        }),
    }),
    unpublish: cmd({
      doc: "Take the current published garden offline.",
      effect: "write",
      args: withInteraction(
        s.object({
          plot: s.optional(s.doc(s.string(64), "Optional plot name (empty for root site)")),
        }),
        {
          action: "cancel",
          previewKind: "summary",
          submitLabel: "Unpublish",
          fields: {
            plot: { control: "text", maxLength: 64, label: "Page" },
          },
        },
      ),
      ret: s.object({
        unpublished: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: ({ plot }) =>
        withSignedIn("unpublish", "Check local garden status via garden.status and retry garden.unpublish.", async () => ({
          ok: true,
          data: await ops.unpublish(plot ?? ""),
        })),
    }),
    reshow: cmd({
      doc: "Restore a prior published version by CID or short code, or switch active site kind.",
      effect: "write",
      args: s.object({
        id: s.optional(s.doc(s.string(256), "Version CID or short code")),
        kind: s.optional(s.doc(s.oneOf("garden", "static"), "Site kind to restore when id is omitted")),
      }),
      ret: s.object({
        shown: s.boolean(),
        kind: s.string(),
        id: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Sign in first.",
        not_found: "Version not found.",
        invalid: "Specify either id or kind.",
      },
      run: ({ id, kind }) =>
        withSignedIn("reshow", "Run garden.show to inspect available versions and retry garden.reshow.", async ({ garden }) => {
          if (id !== undefined && id.trim() !== "") {
            const codes = recordCodeMap(garden.versions.map((v) => v.id));
            const match = resolveRecordSlug(id.trim(), garden.versions, (v) => v.id, undefined, codes);
            if (!match) {
              return {
                ok: false,
                error: {
                  code: "not_found",
                  field: "id",
                  retryable: false,
                  messageKey: "Version not found.",
                  nextStep: "Run garden.show to inspect version CIDs and short codes.",
                },
              };
            }
            await ops.reshow(match.id);
            return { ok: true, data: { shown: true, kind: match.kind as string, id: match.id as string | undefined } };
          }
          if (kind !== undefined) {
            await ops.showForm(kind);
            return { ok: true, data: { shown: true, kind: kind as string, id: undefined as string | undefined } };
          }
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "Specify either id or kind.",
              nextStep: "Pass --id <version-code> or --kind garden|static.",
            },
          };
        }),
    }),
    setStudioLinks: cmd({
      doc: "Replace the contact links in the local Studio template without changing the profile card or publishing. Pass [] to hide all links.",
      effect: "write",
      args: s.object({ links: s.doc(s.array(CardLinkSchema, 8), "Labeled website URLs or email addresses") }),
      ret: s.object({ rev: s.int() }),
      run: ({ links }) =>
        withSignedIn("setStudioLinks", "Check the links and retry garden.setStudioLinks.", async () => ({
          ok: true,
          data: { rev: await ops.setStudioLinks(links) },
        })),
    }),
    studioDraft: cmd({
      doc: "Inspect the signed-in owner’s local Studio revision or an open reserved visa’s hosted static site. Include files only when selected by the owner.",
      effect: "read",
      confirm: true,
      args: s.object({
        includeFiles: s.optional(s.doc(s.boolean(), "Include the selected homepage and linked media")),
        seat: s.optional(s.doc(s.text(128), "Optional open reserved visa CID, did:seat:, visa:, or @handle")),
      }),
      ret: s.object({
        draft: s.object({
          owner: s.string(),
          rev: s.int(),
          handle: s.optional(s.string()),
          files: s.array(siteFileSchema, 500),
        }),
      }),
      run: ({ includeFiles, seat }) =>
        withSignedIn("studioDraft", "Open the current draft in Garden and try again.", async () => ({
          ok: true,
          data: { draft: await ops.studioDraft(includeFiles === true, seat) },
        })),
    }),
    previewStudio: cmd({
      doc: "Render a Garden homepage for sandboxed preview without saving files, changing the draft or publishing.",
      effect: "read",
      args: s.object({ files: s.doc(s.array(siteFileSchema, 500), "Site files including a root home.html template or index.html page") }),
      ret: s.object({ owner: s.string(), rev: s.int(), html: s.string(MAX_BYTES) }),
      run: ({ files }) =>
        withSignedIn("previewStudio", "Check the site files and try again.", async () => {
          const { owner, rev } = await ops.studioDraft(false);
          return { ok: true, data: { owner, rev, html: ops.previewStudio(files) } };
        }),
    }),
    import: cmd({
      doc: "Import Markdown, a Garden export, a ZIP archive, or static site files.",
      effect: "write",
      args: withInteraction(
        s.object({
          format: s.optional(s.doc(s.oneOf("markdown", "garden", "static", "zip", "studio"), "Import format")),
          title: s.optional(s.doc(s.string(200), "Title for Markdown import")),
          markdown: s.optional(s.doc(s.string(200_000), "Markdown text for markdown format")),
          bytes: s.optional(s.doc(s.bytes(MAX_BYTES), "Raw bytes of a Garden export, tar, Markdown, or ZIP file")),
          filename: s.optional(s.doc(s.string(256), "Original filename hint for byte imports")),
          files: s.optional(
            s.doc(s.array(siteFileInputSchema, 500), "Static site files (raw bytes or host blob CIDs) to upload or import"),
          ),
          seat: s.optional(s.doc(s.text(128), "Optional delegated seat CID, did:seat:, visa:, or @handle for static upload")),
          plot: s.optional(s.doc(s.string(64), "Optional plot name for static upload")),
          publish: s.optional(s.doc(s.boolean(), "Publish immediately after Markdown or Garden import")),
          expectedRev: s.optional(s.doc(s.int(), "Studio draft revision reviewed by the owner")),
          expectedOwner: s.optional(s.doc(s.text(512), "Studio draft owner who reviewed the preview")),
        }),
        {
          action: "publish",
          submitLabel: "Deploy",
          receiptRoute: "/@{handle}",
          receiptLinkLabel: "Open Page",
          bundle: {
            group: "garden-site",
            role: "artifact",
            singleton: true,
            submitLabel: "Deploy",
            previewKind: "garden-site",
            handleFields: ["seat", "handle"],
            titleField: "title",
            formatField: "format",
            formatLabels: { markdown: "Markdown page" },
            defaultFormatLabel: "Static page",
            supersedes: { command: "publish", unlessFalseArg: "publish" },
          },
          fields: {
            format: { control: "hidden" },
            title: { control: "hidden" },
            markdown: { control: "hidden" },
            bytes: { control: "hidden" },
            filename: { control: "hidden" },
            files: { control: "hidden" },
            seat: { control: "hidden", label: "Handle" },
            plot: { control: "hidden" },
            publish: { control: "hidden" },
            expectedRev: { control: "hidden" },
            expectedOwner: { control: "hidden" },
          },
        },
      ),
      ret: importResult,
      errs: {
        forbidden: "Sign in first.",
        invalid: "Import payload is missing or malformed.",
      },
      run: (args) =>
        withSignedIn<Infer<typeof importResult>>("import", "Check the files and retry.", async ({ draft }) => {
          const fmt =
            args.format ??
            (args.files !== undefined
              ? "static"
              : args.markdown !== undefined
                ? "markdown"
                : args.filename && /\.zip$/i.test(args.filename)
                  ? "zip"
                  : "garden");
          if (fmt !== "studio" && (args.expectedRev !== undefined || args.expectedOwner !== undefined)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "format",
                retryable: false,
                messageKey: "This isn’t a valid Garden source file.",
                nextStep: "Pass format studio when updating a reviewed draft.",
              },
            };
          }
          if (fmt === "markdown") {
            const md = args.markdown ?? (args.bytes ? new TextDecoder().decode(args.bytes) : "");
            if (md.trim() === "") {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "markdown",
                  retryable: false,
                  messageKey: "Markdown content is required.",
                  nextStep: "Pass non-empty markdown text or UTF-8 bytes.",
                },
              };
            }
            const blocks = markdownToBlocks(md, ops.newId);
            await ops.setDraftPage({ ...(args.title !== undefined ? { title: args.title } : {}), blocks });
            if (args.publish === true) await ops.publish("garden");
            const after = await ops.readState();
            return {
              ok: true,
              data: {
                format: "markdown",
                pageCount: Object.keys(after.draft.pages).length,
                fileCount: 0,
                skipped: [] as readonly string[],
              },
            };
          }
          if (fmt === "zip" || fmt === "static" || fmt === "studio") {
            let list: readonly SiteFile[];
            if (args.files !== undefined) {
              const resolved: SiteFile[] = [];
              let totalBytes = 0;
              for (const item of args.files) {
                let fileBytes: Uint8Array | undefined = item.bytes;
                if (fileBytes === undefined) {
                  const cid = item.cid?.trim();
                  if (!cid) {
                    return {
                      ok: false,
                      error: {
                        code: "invalid",
                        field: "files",
                        retryable: false,
                        messageKey: "Each site file requires bytes or cid.",
                        nextStep: "Pass either raw bytes or a host blob cid for each entry in files.",
                      },
                    };
                  }
                  fileBytes = (await ops.readFile(cid)) ?? (await ops.readFile(cid));
                  if (!fileBytes) {
                    return {
                      ok: false,
                      error: {
                        code: "not_found",
                        field: "files",
                        retryable: true,
                        messageKey: "Site file blob was not found.",
                        nextStep: "Deliver the site via pol_deliver_draft first and pass the returned blob CIDs.",
                      },
                    };
                  }
                }
                totalBytes += fileBytes.byteLength;
                if (totalBytes > MAX_BYTES) {
                  return {
                    ok: false,
                    error: {
                      code: "invalid",
                      field: "files",
                      retryable: false,
                      messageKey: "Site files exceed the maximum size.",
                      nextStep: "Reduce site asset sizes and retry garden.import.",
                    },
                  };
                }
                resolved.push({ path: item.path, bytes: fileBytes, type: inferSiteMime(item.path, item.type) });
              }
              list = resolved;
            } else if (args.bytes !== undefined) {
              try {
                list = await readZip(args.bytes);
              } catch (err) {
                return fail(err, "Pass a valid ZIP archive with home.html or index.html at its root and retry garden.import.", {
                  code: "invalid",
                  retryable: false,
                  field: "bytes",
                });
              }
            } else {
              list = [];
            }
            if (list.length === 0) {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: args.files !== undefined ? "files" : "bytes",
                  retryable: false,
                  messageKey: "No site files provided.",
                  nextStep: "Pass a non-empty files array or ZIP bytes with home.html or index.html at the root.",
                },
              };
            }
            const rawSeat = args.seat?.trim() ?? "";
            const ownSeat = rawSeat !== "" && ((await ops.isOwnSeat?.(rawSeat)) ?? false);
            const delegatedSeat = rawSeat !== "" && !ownSeat ? rawSeat : undefined;
            if (delegatedSeat !== undefined) {
              await ops.seatSite(delegatedSeat, list);
              return { ok: true, data: { format: fmt, pageCount: 0, fileCount: list.length, skipped: [] as readonly string[] } };
            }
            if (fmt === "studio") {
              const rev = await ops.importStudioFiles(list, args.expectedRev, args.expectedOwner);
              return {
                ok: true,
                data: { format: "studio", rev, pageCount: 1, fileCount: list.length, skipped: [] as readonly string[] },
              };
            }
            await ops.uploadSite(list, args.plot ?? "");
            return { ok: true, data: { format: fmt, pageCount: 0, fileCount: list.length, skipped: [] as readonly string[] } };
          }
          if (!args.bytes || args.bytes.byteLength === 0) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "bytes",
                retryable: false,
                messageKey: "Import bytes are required.",
                nextStep: "Pass bytes of a Garden HTML/JSON export, person-os tar/JSON, or Markdown file.",
              },
            };
          }
          let parsed: ReturnType<typeof parseGardenImportBytes>;
          try {
            parsed = parseGardenImportBytes(args.bytes, args.filename ?? "garden.json", draft.profile, ops.newId);
          } catch (err) {
            return fail(err, "Pass a valid Garden JSON/HTML export, person-os tar/JSON, or Markdown file and retry garden.import.", {
              code: "invalid",
              retryable: false,
              field: "bytes",
            });
          }
          await ops.swapDraft(parsed.draft);
          if (args.publish === true) await ops.publish("garden");
          return {
            ok: true,
            data: {
              format: "garden",
              pageCount: Object.keys(parsed.draft.pages).length,
              fileCount: 0,
              skipped: [...parsed.skipped] as readonly string[],
            },
          };
        }),
    }),
    export: cmd({
      doc: "Export a garden as Markdown or Garden source JSON without a browser.",
      effect: "read",
      args: s.object({
        target: s.optional(s.doc(s.string(256), "Optional @handle, DID, or short code (defaults to your draft)")),
        format: s.optional(s.doc(s.oneOf("markdown", "json"), "Export format (default markdown)")),
        page: s.optional(s.doc(s.string(64), "Optional single page ID for Markdown export")),
      }),
      ret: s.object({
        format: s.oneOf("markdown", "json"),
        filename: s.string(),
        mime: s.string(),
        content: s.string(),
      }),
      errs: {
        not_found: "No matching garden or page was found.",
      },
      run: (args) =>
        guard<{ readonly format: "markdown" | "json"; readonly filename: string; readonly mime: string; readonly content: string }>(
          "Check target and retry garden.export.",
          async () => {
            const { garden, draft } = await ops.readState();
            const format: "markdown" | "json" = args.format ?? "markdown";
            const rawTarget = args.target?.trim() ?? "";
            const requestedPage = args.page !== undefined ? args.page.trim() : undefined;
            let targetDraft = draft;
            let handle = garden.handle || "garden";
            if (rawTarget !== "") {
              const found = await exhibitFor(rawTarget, garden);
              if (!found?.site) {
                return {
                  ok: false,
                  error: {
                    code: "not_found",
                    field: "target",
                    retryable: false,
                    messageKey: "Couldn’t find this garden.",
                    nextStep: "Run garden.list to inspect published block gardens.",
                  },
                };
              }
              const site = found.site;
              handle = found.handle || "garden";
              targetDraft = {
                v: 2,
                root: site.root,
                pages: site.pages,
                style: site.style,
                rev: 1,
                pubRev: 1,
                based: site.id,
                profile: { name: found.name, bio: found.bio },
                card: {},
                meta: { base: {} },
              };
            }
            if (requestedPage !== undefined && !Object.hasOwn(targetDraft.pages, requestedPage)) return pageNotFound();
            if (format === "json") {
              return {
                ok: true,
                data: {
                  format,
                  filename: `${handle}.garden.json`,
                  mime: "application/json",
                  content: exportSiteSourceJson(targetDraft),
                },
              };
            }
            const content = requestedPage !== undefined ? exportPageMarkdown(targetDraft, requestedPage) : exportSiteMarkdown(targetDraft);
            return {
              ok: true,
              data: { format, filename: `${handle}.md`, mime: "text/markdown; charset=utf-8", content },
            };
          },
        ),
    }),
    setFeatured: cmd({
      doc: "Set the ordered list of featured garden @handles (coordinators or curators only).",
      effect: "write",
      args: s.object({
        handles: s.doc(s.array(s.string(40), 100), "Ordered list of handles to feature"),
      }),
      ret: s.object({
        handles: s.array(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators or curators can feature gardens",
      },
      run: ({ handles }) =>
        withSignedIn("setFeatured", "Sign in as a coordinator or curator and retry garden.setFeatured.", async ({ garden }) => {
          if (!garden.canFeature) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Only coordinators or curators can feature gardens",
                nextStep: "Sign in as a coordinator or curator and retry garden.setFeatured.",
              },
            };
          }
          await ops.setFeatured(handles);
          const after = await ops.readState();
          return { ok: true, data: { handles: after.garden.featuredHandles } };
        }),
    }),
    keepFile: cmd({
      doc: "Store raw media bytes in local garden storage and return its CID.",
      effect: "write",
      args: s.object({
        bytes: s.doc(s.bytes(MAX_BYTES), "Raw file bytes"),
        mime: s.doc(s.text(120), "MIME type"),
        studio: s.optional(s.doc(s.boolean(), "Register the stored file in Studio mediaFiles")),
      }),
      ret: s.object({
        cid: s.string(),
        size: s.int(),
        mime: s.string(),
        path: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: ({ bytes, mime, studio }) =>
        withSignedIn("keepFile", "Check file size and MIME type, then retry garden.keepFile.", async () => ({
          ok: true,
          data: await ops.keepFile(bytes, mime, studio),
        })),
    }),
    readFile: cmd({
      doc: "Read stored garden file bytes by CID (optionally formatted as a data URL).",
      effect: "read",
      args: s.object({
        cid: s.doc(s.text(200), "Content identifier (CID)"),
        dataUrl: s.optional(s.doc(s.boolean(), "Include base64 data URL string")),
        mime: s.optional(s.doc(s.string(120), "MIME type used when building dataUrl")),
      }),
      ret: s.object({
        cid: s.string(),
        bytes: s.bytes(MAX_BYTES),
        byteLength: s.int(),
        dataUrl: s.optional(s.string()),
      }),
      errs: {
        not_found: "File not found in local or host storage.",
      },
      run: ({ cid, dataUrl, mime }) =>
        guard("Verify CID and retry garden.readFile.", async () => {
          await ops.readState();
          const bytes = await ops.readFile(cid);
          if (!bytes) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "cid",
                retryable: false,
                messageKey: "File not found.",
                nextStep: "Verify the file CID is cached locally or reachable on the city host.",
              },
            };
          }
          return {
            ok: true,
            data: {
              cid,
              bytes,
              byteLength: bytes.byteLength,
              ...(dataUrl === true ? { dataUrl: bytesToDataUrl(bytes, mime ?? "application/octet-stream") } : {}),
            },
          };
        }),
    }),
    fillCard: cmd({
      doc: "Fetch link preview metadata for a bookmark block in the draft.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(32), "Bookmark block ID"),
        url: s.doc(s.text(2000), "Bookmark URL"),
        again: s.optional(s.doc(s.boolean(), "Throw on fetch error instead of ignoring")),
      }),
      ret: s.object({
        filled: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: ({ id, url, again }) =>
        withSignedIn("fillCard", "Check link service availability and retry garden.fillCard.", async () => {
          await ops.fillCard(id, url, again ?? false);
          return { ok: true, data: { filled: true } };
        }),
    }),
    generateStudio: cmd({
      doc: "Generate or restyle the personal studio site from a prompt.",
      effect: "write",
      args: s.object({
        prompt: s.doc(s.string(4000), "Design or bio prompt"),
        inspireDna: s.optional(s.doc(s.string(500), "Optional reference style DNA")),
        inspireAuthor: s.optional(s.doc(s.string(64), "Optional reference @handle")),
        materialsText: s.optional(s.doc(s.string(20_000), "Optional reference materials text")),
      }),
      ret: s.object({
        generated: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      run: (args) =>
        withSignedIn("generateStudio", "Verify prompt and retry garden.generateStudio.", async () => {
          await ops.generateStudioSite(args);
          return { ok: true, data: { generated: true } };
        }),
    }),
    loadTapeQuotes: cmd({
      doc: "Extract timestamped quotes from an archive recording item.",
      effect: "read",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive material item ID"),
        limit: s.optional(s.doc(s.int(), "Maximum number of quotes to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        quotes: s.array(tapeQuoteSchema, 10_000),
        nextCursor: s.optional(s.string()),
      }),
      run: ({ itemId, limit, cursor }) =>
        guard("Verify the item ID and retry garden.loadTapeQuotes.", async () => {
          await ops.readState();
          const page = paginateItems(await ops.loadTapeQuotes(itemId), limit, cursor);
          return {
            ok: true,
            data: {
              quotes: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    publishArticle: cmd({
      doc: "Publish or update a standalone original Article language edition on your active Garden site without republishing site/index.",
      effect: "write",
      args: withInteraction(
        s.object({
          articleId: s.optional(s.doc(s.string(120), "Local Studio article draft ID")),
          work: s.optional(s.doc(s.string(120), "Explicit standalone work ID (for example article-civic-notes)")),
          lang: s.optional(s.doc(s.string(35), "BCP 47 language tag (defaults to the draft language or en)")),
          title: s.optional(s.doc(s.string(500), "Article title")),
          subtitle: s.optional(s.doc(s.string(300), "Optional article subtitle")),
          summary: s.optional(s.doc(s.string(6000), "Optional lead summary")),
          html: s.optional(s.doc(s.string(400_000), "Article body HTML")),
          coverPath: s.optional(s.doc(s.string(240), "Optional Studio media cover path")),
        }),
        {
          action: "publish",
          previewKind: "editorial",
          submitLabel: "Publish Article",
          receiptRoute: "{href}",
          receiptLinkLabel: "Open Article",
          editorial: {
            titleField: "title",
            subtitleField: "subtitle",
            bodyField: "html",
            langField: "lang",
            coverField: "coverPath",
          },
          fields: {
            title: { control: "text", maxLength: 500, label: "Title" },
            subtitle: { control: "text", maxLength: 300, label: "Subtitle" },
            summary: { control: "textarea", maxLength: 6000, label: "Summary" },
            lang: { control: "text", maxLength: 35, label: "Language" },
            html: { control: "hidden" },
            articleId: { control: "hidden" },
            work: { control: "hidden" },
            coverPath: { control: "hidden" },
          },
        },
      ),
      ret: s.object({
        workId: s.string(),
        articleId: s.optional(s.string()),
        lang: s.string(),
        code: s.string(),
        slug: s.string(),
        url: s.string(),
        archiveHref: s.string(),
        status: s.oneOf("published", "verifying"),
        created: s.boolean(),
        publishedAt: s.int(),
        updatedAt: s.int(),
      }),
      errs: {
        forbidden: "Sign in first.",
        invalid: "Publish your Garden site before publishing articles.",
        conflict: "This article is already being published.",
        unavailable: "Archive publishing service is unavailable.",
      },
      run: (args) =>
        withSignedIn(
          "publishArticle",
          "Publish your Garden site or fix unsupported formatting and retry garden.publishArticle.",
          async () => {
            if (!ops.publishArticle) {
              return {
                ok: false,
                error: {
                  code: "unavailable",
                  retryable: false,
                  messageKey: "Archive publishing service is unavailable.",
                  nextStep: "Enable the Archive app on this device and retry garden.publishArticle.",
                },
              };
            }
            return ops.publishArticle(args);
          },
        ),
    }),
    unpublishArticle: cmd({
      doc: "Hide a standalone Article across all public entrypoints and feeds while keeping it recoverable for the author.",
      effect: "write",
      args: withInteraction(
        s.object({
          work: s.doc(s.text(120), "Standalone article work ID (for example article-civic-notes)"),
        }),
        {
          action: "cancel",
          previewKind: "summary",
          submitLabel: "Unpublish",
          fields: {
            work: { control: "text", maxLength: 120, label: "Article" },
          },
        },
      ),
      ret: s.object({
        workId: s.string(),
        hidden: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
        not_found: "Article not found.",
        unavailable: "Archive publishing service is unavailable.",
      },
      run: ({ work }) =>
        withSignedIn("unpublishArticle", "Check the work ID and retry garden.unpublishArticle.", async () => {
          if (!ops.unpublishArticle) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "Archive publishing service is unavailable.",
                nextStep: "Enable the Archive app on this device and retry garden.unpublishArticle.",
              },
            };
          }
          return ops.unpublishArticle(work);
        }),
    }),
    republishArticle: cmd({
      doc: "Restore an unpublished standalone Article across all public entrypoints and feeds.",
      effect: "write",
      args: withInteraction(
        s.object({
          work: s.doc(s.text(120), "Standalone article work ID (for example article-civic-notes)"),
        }),
        {
          action: "publish",
          previewKind: "summary",
          submitLabel: "Publish Article",
          receiptRoute: "{href}",
          receiptLinkLabel: "Open Article",
          fields: {
            work: { control: "text", maxLength: 120, label: "Article" },
          },
        },
      ),
      ret: s.object({
        workId: s.string(),
        hidden: s.boolean(),
        status: s.oneOf("published", "verifying"),
        slug: s.optional(s.string()),
        url: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Sign in first.",
        invalid: "Publish your Garden site before publishing articles.",
        not_found: "Article not found.",
        unavailable: "Archive publishing service is unavailable.",
      },
      run: ({ work }) =>
        withSignedIn("republishArticle", "Check the work ID and retry garden.republishArticle.", async () => {
          if (!ops.republishArticle) {
            return {
              ok: false,
              error: {
                code: "unavailable",
                retryable: false,
                messageKey: "Archive publishing service is unavailable.",
                nextStep: "Enable the Archive app on this device and retry garden.republishArticle.",
              },
            };
          }
          return ops.republishArticle(work);
        }),
    }),
    loadArticleEdition: cmd({
      doc: "Load a published or unpublished standalone Article edition into lossless Studio HTML for editing or recovery.",
      effect: "read",
      args: s.object({
        work: s.doc(s.text(120), "Standalone article work ID"),
        lang: s.optional(s.doc(s.string(35), "Optional language tag (defaults to primary edition)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of available language tags to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        workId: s.string(),
        lang: s.string(),
        availableLanguages: s.array(s.string(), 40),
        nextCursor: s.optional(s.string()),
        hidden: s.boolean(),
        title: s.string(),
        subtitle: s.optional(s.string()),
        summary: s.string(),
        html: s.string(),
      }),
      errs: {
        not_found: "Article not found.",
        unavailable: "Article content is still syncing.",
      },
      run: ({ work, lang, limit, cursor }) =>
        guard("Check the work ID and retry garden.loadArticleEdition.", async () => {
          await ops.readState();
          if (!ops.loadArticleEdition) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "work",
                retryable: false,
                messageKey: "Article not found.",
                nextStep: "Check the work ID and retry garden.loadArticleEdition.",
              },
            };
          }
          const loaded = await ops.loadArticleEdition(work, lang);
          if (!loaded.ok) return loaded;
          const page = paginateItems(loaded.data.availableLanguages, limit, cursor, (tag) => tag);
          return {
            ok: true,
            data: {
              ...loaded.data,
              availableLanguages: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type GardenCommands = ReturnType<typeof gardenCommands>;
