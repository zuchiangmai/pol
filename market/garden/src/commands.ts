import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  CardLinkSchema,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  SITE_NAME,
  s,
  shortCodeOfId,
  type TapeQuote,
} from "@pol/app-kit";
import { bytesToDataUrl } from "./bytes.ts";
import { blocksText } from "./draft.ts";
import type { CardLink, Draft, Exhibit, Garden, Named, Opened, PublishResult, SiteFile, StudioGenerateInput } from "./model.ts";
import { exportPageMarkdown, exportSiteMarkdown, exportSiteSourceJson, markdownToBlocks, parseGardenImportBytes } from "./portable.ts";
import { readZip } from "./zip-archive.ts";

interface GardenExhibitSummary {
  readonly owner: string;
  readonly code: string;
  readonly handle: string;
  readonly name: string;
  readonly bio: string;
  readonly kind: "garden" | "static";
  readonly at: number;
  readonly resident: boolean;
  readonly featured: boolean;
  readonly uploadSrc?: string;
}

interface GardenListOutput {
  readonly me: string;
  readonly handle: string;
  readonly count: number;
  readonly featuredHandles: readonly string[];
  readonly exhibits: readonly GardenExhibitSummary[];
}

interface GardenStatusOutput {
  readonly me: string;
  readonly handle: string;
  readonly read: boolean;
  readonly kind: "" | "garden" | "static";
  readonly off: boolean;
  readonly rev: number;
  readonly pubRev?: number;
  readonly pageCount: number;
  readonly versionCount: number;
  readonly uploadCount: number;
  readonly featuredCount: number;
  readonly aiAvailable: boolean;
  readonly canFeature: boolean;
}

interface GardenPageSummary {
  readonly id: string;
  readonly title: string;
  readonly text: string;
}

interface GardenVersionSummary {
  readonly id: string;
  readonly code: string;
  readonly at: number;
  readonly kind: "garden" | "static";
  readonly off: boolean;
  readonly title: string;
}

interface GardenShowOutput {
  readonly owner: string;
  readonly handle: string;
  readonly name: string;
  readonly bio: string;
  readonly kind: "" | "garden" | "static";
  readonly off: boolean;
  readonly published: boolean;
  readonly versionId?: string;
  readonly uploadSrc?: string;
  readonly pages: readonly GardenPageSummary[];
  readonly versions: readonly GardenVersionSummary[];
}

interface GardenPublishOutput {
  readonly status: PublishResult["status"];
  readonly reason?: string;
  readonly handle: string;
  readonly kind: "garden" | "static";
}

interface GardenSetCardOutput {
  readonly owner: string;
  readonly name: string;
  readonly bio: string;
  readonly linksCount: number;
}

interface GardenSetPageOutput {
  readonly pageId: string;
  readonly title: string;
  readonly blockCount: number;
  readonly rev: number;
}

interface GardenImportOutput {
  readonly format: string;
  readonly pageCount: number;
  readonly fileCount: number;
  readonly skipped: readonly string[];
}

interface GardenExportOutput {
  readonly format: "markdown" | "json";
  readonly filename: string;
  readonly mime: string;
  readonly content: string;
}

interface GardenKeepFileOutput {
  readonly cid: string;
  readonly size: number;
  readonly mime: string;
  readonly path?: string;
}

interface GardenReadFileOutput {
  readonly cid: string;
  readonly bytes: Uint8Array;
  readonly byteLength: number;
  readonly dataUrl?: string;
}

interface GardenCommandState {
  readonly garden: Garden;
  readonly draft: Draft;
}

interface GardenCommandOps {
  readState(): Promise<GardenCommandState>;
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
  }): Promise<GardenSetCardOutput>;
  takeName(name: string): Promise<void>;
  publish(mode: "garden" | "studio"): Promise<PublishResult>;
  unpublish(plot?: string): Promise<{ readonly unpublished: boolean }>;
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;
  uploadSite(files: readonly SiteFile[], plot?: string): Promise<void>;
  seatSite(seat: string, files: readonly SiteFile[]): Promise<void>;
  importStudioFiles(files: readonly SiteFile[]): Promise<void>;
  setFeatured(handles: readonly string[]): Promise<void>;
  keepFile(bytes: Uint8Array, mime: string, studio?: boolean): Promise<GardenKeepFileOutput>;
  readFile(cid: string): Promise<Uint8Array | undefined>;
  open(name: string, versionId?: string): Promise<Opened>;
  resolve(name: string): Promise<Named>;
  fillCard(id: string, url: string, again?: boolean): Promise<void>;
  generateStudioSite(input: StudioGenerateInput): Promise<void>;
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;
}

interface GardenCommandArgs {
  readonly list: {
    readonly query?: string;
    readonly residentOnly?: boolean;
    readonly featuredOnly?: boolean;
    readonly limit?: number;
  };
  readonly status: Readonly<Record<string, never>>;
  readonly show: {
    readonly target?: string;
    readonly version?: string;
    readonly page?: string;
  };
  readonly open: {
    readonly name: string;
    readonly version?: string;
  };
  readonly resolve: {
    readonly name: string;
  };
  readonly setCard: {
    readonly name?: string;
    readonly bio?: string;
    readonly links?: readonly CardLink[];
    readonly seat?: string;
  };
  readonly takeName: {
    readonly name: string;
  };
  readonly setPage: {
    readonly pageId?: string;
    readonly title?: string;
    readonly markdown: string;
  };
  readonly publish: {
    readonly mode?: "garden" | "studio";
  };
  readonly unpublish: {
    readonly plot?: string;
  };
  readonly reshow: {
    readonly id?: string;
    readonly kind?: "garden" | "static";
  };
  readonly import: {
    readonly format?: "markdown" | "garden" | "static" | "zip" | "studio";
    readonly title?: string;
    readonly markdown?: string;
    readonly bytes?: Uint8Array;
    readonly filename?: string;
    readonly files?: readonly SiteFile[];
    readonly seat?: string;
    readonly plot?: string;
    readonly publish?: boolean;
  };
  readonly export: {
    readonly target?: string;
    readonly format?: "markdown" | "json";
    readonly page?: string;
  };
  readonly setFeatured: {
    readonly handles: readonly string[];
  };
  readonly keepFile: {
    readonly bytes: Uint8Array;
    readonly mime: string;
    readonly studio?: boolean;
  };
  readonly readFile: {
    readonly cid: string;
    readonly dataUrl?: boolean;
    readonly mime?: string;
  };
  readonly fillCard: {
    readonly id: string;
    readonly url: string;
    readonly again?: boolean;
  };
  readonly generateStudio: {
    readonly prompt: string;
    readonly inspireDna?: string;
    readonly inspireAuthor?: string;
    readonly materialsText?: string;
  };
  readonly loadTapeQuotes: {
    readonly itemId: string;
  };
}

interface GardenCommandRet {
  readonly list: GardenListOutput;
  readonly status: GardenStatusOutput;
  readonly show: GardenShowOutput;
  readonly open: Opened;
  readonly resolve: Named;
  readonly setCard: GardenSetCardOutput;
  readonly takeName: { readonly handle: string };
  readonly setPage: GardenSetPageOutput;
  readonly publish: GardenPublishOutput;
  readonly unpublish: { readonly unpublished: boolean };
  readonly reshow: { readonly shown: boolean; readonly kind: string; readonly id?: string };
  readonly import: GardenImportOutput;
  readonly export: GardenExportOutput;
  readonly setFeatured: { readonly handles: readonly string[] };
  readonly keepFile: GardenKeepFileOutput;
  readonly readFile: GardenReadFileOutput;
  readonly fillCard: { readonly filled: boolean };
  readonly generateStudio: { readonly generated: boolean };
  readonly loadTapeQuotes: { readonly quotes: readonly TapeQuote[] };
}

const MAX_BYTES = 50 * 1024 * 1024;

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

const siteFileSchema = s.object({
  path: s.doc(s.text(512), "Relative or root-anchored file path inside the site"),
  bytes: s.doc(s.bytes(MAX_BYTES), "Raw file bytes"),
  type: s.doc(s.string(120), "MIME type"),
});

const FORBIDDEN_MESSAGES = new Set<string>(["Only coordinators or curators can feature gardens"]);

const INVALID_MESSAGES = new Set<string>([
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

const CONFLICT_MESSAGES = new Set<string>(["Set your name first."]);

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
): ActionOutcome<never> {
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

function requireSignedIn(garden: Garden, command: string): ActionOutcome<never> | null {
  if (garden.me !== "") return null;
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

function pageNotFound(): ActionOutcome<never> {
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

function serializeExhibit(ex: Exhibit, codes: ReadonlyMap<string, string>): GardenExhibitSummary {
  const code = codes.get(ex.owner) ?? shortCodeOfId(ex.owner, codes);
  return {
    owner: ex.owner,
    code,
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

function summarizePages(pages: Readonly<Record<string, Draft["pages"][string]>>, pageFilter?: string): GardenPageSummary[] {
  const titleOf = (id: string): string => pages[id]?.title || id;
  const entries = Object.entries(pages).filter(([id]) => !pageFilter || id === pageFilter);
  return entries.map(([id, page]) => ({
    id,
    title: page.title,
    text: blocksText(page.blocks, titleOf),
  }));
}

export function gardenCommands(ops: GardenCommandOps) {
  return defineCommands<GardenCommandArgs, GardenCommandRet>({
    list: {
      doc: "List published gardens in the current city from local state.",
      effect: "read",
      args: s.object({
        query: s.optional(s.doc(s.string(256), "Filter exhibits by handle, name, or bio")),
        residentOnly: s.optional(s.doc(s.boolean(), "Only include resident gardens")),
        featuredOnly: s.optional(s.doc(s.boolean(), "Only include featured gardens")),
        limit: s.optional(s.doc(s.int(), "Maximum number of gardens to return")),
      }),
      ret: s.object({
        me: s.string(),
        handle: s.string(),
        count: s.int(),
        featuredHandles: s.array(s.string()),
        exhibits: s.array(exhibitSchema),
      }),
      async run(args): Promise<ActionOutcome<GardenListOutput>> {
        try {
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
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              me: garden.me,
              handle: garden.handle,
              count: list.length,
              featuredHandles: garden.featuredHandles,
              exhibits: list.map((e) => serializeExhibit(e, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local storage and retry garden.list.");
        }
      },
    },
    status: {
      doc: "Return current user garden status, handle, draft revision, and counts.",
      effect: "read",
      args: s.object({}),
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
      async run(): Promise<ActionOutcome<GardenStatusOutput>> {
        try {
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
        } catch (err) {
          return fail(err, "Check local storage and retry garden.status.");
        }
      },
    },
    show: {
      doc: "Show a garden by @handle, DID, or short code (defaults to your own garden).",
      effect: "read",
      args: s.object({
        target: s.optional(s.doc(s.string(256), "Optional @handle, handle, DID, or short code")),
        version: s.optional(s.doc(s.string(256), "Optional version CID or short code")),
        page: s.optional(s.doc(s.string(64), "Optional page ID to filter")),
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
      }),
      errs: {
        not_found: "No garden or page matches the given target or page ID.",
      },
      async run(args): Promise<ActionOutcome<GardenShowOutput>> {
        try {
          const { garden, draft } = await ops.readState();
          const versionCodes = recordCodeMap(garden.versions.map((v) => v.id));
          const serializedVersions: GardenVersionSummary[] = garden.versions.map((v) => ({
            id: v.id,
            code: versionCodes.get(v.id) ?? shortCodeOfId(v.id, versionCodes),
            at: v.at,
            kind: v.kind,
            off: v.off,
            title: v.title,
          }));
          const rawTarget = args.target?.trim() ?? "";
          const requestedPage = args.page !== undefined ? args.page.trim() : undefined;
          if (rawTarget === "") {
            const mine = garden.pub;
            const view = garden.people.get(garden.me);
            const sourcePages = mine ? mine.pages : draft.pages;
            if (requestedPage !== undefined && !Object.hasOwn(sourcePages, requestedPage)) {
              return pageNotFound();
            }
            return {
              ok: true,
              data: {
                owner: garden.me,
                handle: garden.handle,
                name: view?.card?.body.name ?? draft.profile.name,
                bio: view?.card?.body.bio ?? draft.profile.bio,
                kind: garden.shown.kind,
                off: garden.shown.off,
                published: mine !== null || garden.shown.kind === "static",
                ...(mine ? { versionId: mine.id } : {}),
                pages: summarizePages(sourcePages, requestedPage),
                versions: serializedVersions,
              },
            };
          }
          const codes = recordCodeMap(garden.exhibits.map((e) => e.owner));
          const found = resolveExhibit(rawTarget, garden.exhibits, codes);
          if (!found) {
            const lower = rawTarget.replace(/^@/, "").toLowerCase();
            if (garden.handle !== "" && garden.handle.toLowerCase() === lower) {
              const mine = garden.pub;
              const view = garden.people.get(garden.me);
              const sourcePages = mine ? mine.pages : draft.pages;
              if (requestedPage !== undefined && !Object.hasOwn(sourcePages, requestedPage)) {
                return pageNotFound();
              }
              return {
                ok: true,
                data: {
                  owner: garden.me,
                  handle: garden.handle,
                  name: view?.card?.body.name ?? draft.profile.name,
                  bio: view?.card?.body.bio ?? draft.profile.bio,
                  kind: garden.shown.kind,
                  off: garden.shown.off,
                  published: mine !== null || garden.shown.kind === "static",
                  ...(mine ? { versionId: mine.id } : {}),
                  pages: summarizePages(sourcePages, requestedPage),
                  versions: serializedVersions,
                },
              };
            }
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
          return {
            ok: true,
            data: {
              owner: found.owner,
              handle: found.handle,
              name: found.name,
              bio: found.bio,
              kind: found.kind,
              off: false,
              published: true,
              ...(found.site ? { versionId: found.site.id } : {}),
              ...(found.uploadSrc !== undefined ? { uploadSrc: found.uploadSrc } : {}),
              pages: found.site ? summarizePages(found.site.pages, requestedPage) : [],
              versions: found.owner === garden.me ? serializedVersions : [],
            },
          };
        } catch (err) {
          return fail(err, "Run garden.list to verify handles and retry garden.show.");
        }
      },
    },
    open: {
      doc: "Open a garden by @handle (local-first, then host lookup if needed).",
      effect: "read",
      args: s.object({
        name: s.doc(s.text(128), "Handle (with or without leading @)"),
        version: s.optional(s.doc(s.string(256), "Optional version CID")),
      }),
      async run({ name, version }): Promise<ActionOutcome<Opened>> {
        try {
          const clean = name.trim().replace(/^@/, "");
          const data = await ops.open(clean, version);
          return { ok: true, data };
        } catch (err) {
          return fail(err, "Check connectivity or handle spelling and retry garden.open.");
        }
      },
    },
    resolve: {
      doc: "Resolve a garden @handle to an owner DID.",
      effect: "read",
      args: s.object({
        name: s.doc(s.text(128), "Handle to resolve"),
      }),
      ret: s.object({
        kind: s.oneOf("person", "offline", ""),
        id: s.string(),
      }),
      async run({ name }): Promise<ActionOutcome<Named>> {
        try {
          await ops.readState();
          const data = await ops.resolve(name.trim().replace(/^@/, "").toLowerCase());
          return { ok: true, data };
        } catch (err) {
          return fail(err, "Check connectivity and retry garden.resolve.");
        }
      },
    },
    setCard: {
      doc: "Update the profile card name, bio, or links for your garden or a delegated seat.",
      effect: "write",
      args: s.object({
        name: s.optional(s.doc(s.string(40), "Card display name")),
        bio: s.optional(s.doc(s.string(400), "Short bio")),
        links: s.optional(s.doc(s.array(CardLinkSchema, 8), "Profile links")),
        seat: s.optional(s.doc(s.text(128), "Optional delegated seat identifier")),
      }),
      ret: s.object({
        owner: s.string(),
        name: s.string(),
        bio: s.string(),
        linksCount: s.int(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      async run(args): Promise<ActionOutcome<GardenSetCardOutput>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "setCard");
          if (denied) return denied;
          const data = await ops.setCard(args);
          return { ok: true, data };
        } catch (err) {
          return fail(err, "Unlock an identity and provide a valid card name, then retry garden.setCard.");
        }
      },
    },
    takeName: {
      doc: "Claim a lowercase @handle for your personal garden.",
      effect: "write",
      args: s.object({
        name: s.doc(s.text(32), "Lowercase handle (letters, numbers, hyphens)"),
      }),
      ret: s.object({
        handle: s.string(),
      }),
      errs: {
        forbidden: "Sign in first.",
        invalid: "Site names can use only lowercase letters, numbers and hyphens.",
      },
      async run({ name }): Promise<ActionOutcome<{ readonly handle: string }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "takeName");
          if (denied) return denied;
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
        } catch (err) {
          return fail(err, "Choose an available lowercase handle (a-z, 0-9, -) and retry garden.takeName.");
        }
      },
    },
    setPage: {
      doc: "Author or replace a garden draft page from Markdown text.",
      effect: "write",
      args: s.object({
        pageId: s.optional(s.doc(s.string(16), "Existing page ID (defaults to root page)")),
        title: s.optional(s.doc(s.string(200), "Page title")),
        markdown: s.doc(s.string(80_000), "Markdown body converted into Garden blocks"),
      }),
      ret: s.object({
        pageId: s.string(),
        title: s.string(),
        blockCount: s.int(),
        rev: s.int(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      async run(args): Promise<ActionOutcome<GardenSetPageOutput>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "setPage");
          if (denied) return denied;
          const blocks = markdownToBlocks(args.markdown, ops.newId);
          const data = await ops.setDraftPage({
            ...(args.pageId !== undefined ? { pageId: args.pageId } : {}),
            ...(args.title !== undefined ? { title: args.title } : {}),
            blocks,
          });
          return { ok: true, data };
        } catch (err) {
          return fail(err, "Check pageId and Markdown payload, then retry garden.setPage.");
        }
      },
    },
    publish: {
      doc: "Sign and publish the current garden draft or studio site.",
      effect: "write",
      args: s.object({
        mode: s.optional(s.doc(s.oneOf("garden", "studio"), "Publish block draft ('garden') or static studio ('studio')")),
      }),
      ret: s.object({
        status: s.oneOf("done", "partial", "refused"),
        reason: s.optional(s.string()),
        handle: s.string(),
        kind: s.oneOf("garden", "static"),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      async run({ mode }): Promise<ActionOutcome<GardenPublishOutput>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "publish");
          if (denied) return denied;
          const targetMode = mode ?? "garden";
          const res = await ops.publish(targetMode);
          const after = await ops.readState();
          return {
            ok: true,
            data: {
              status: res.status,
              ...(res.reason !== undefined ? { reason: res.reason } : {}),
              handle: after.garden.handle || garden.handle,
              kind: targetMode === "studio" ? "static" : "garden",
            },
          };
        } catch (err) {
          return fail(err, "Run garden.takeName to claim a handle before publishing.");
        }
      },
    },
    unpublish: {
      doc: "Take the current published garden offline.",
      effect: "write",
      args: s.object({
        plot: s.optional(s.doc(s.string(64), "Optional plot name (empty for root site)")),
      }),
      ret: s.object({
        unpublished: s.boolean(),
      }),
      errs: {
        forbidden: "Sign in first.",
      },
      async run({ plot }): Promise<ActionOutcome<{ readonly unpublished: boolean }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "unpublish");
          if (denied) return denied;
          const res = await ops.unpublish(plot ?? "");
          return { ok: true, data: res };
        } catch (err) {
          return fail(err, "Check local garden status via garden.status and retry garden.unpublish.");
        }
      },
    },
    reshow: {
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
      async run({ id, kind }): Promise<ActionOutcome<{ readonly shown: boolean; readonly kind: string; readonly id?: string }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "reshow");
          if (denied) return denied;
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
            return { ok: true, data: { shown: true, kind: match.kind, id: match.id } };
          }
          if (kind !== undefined) {
            await ops.showForm(kind);
            return { ok: true, data: { shown: true, kind } };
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
        } catch (err) {
          return fail(err, "Run garden.show to inspect available versions and retry garden.reshow.");
        }
      },
    },
    import: {
      doc: "Import Markdown, a Garden export, a ZIP archive, or static site files.",
      effect: "write",
      args: s.object({
        format: s.optional(s.doc(s.oneOf("markdown", "garden", "static", "zip", "studio"), "Import format")),
        title: s.optional(s.doc(s.string(200), "Title for Markdown import")),
        markdown: s.optional(s.doc(s.string(200_000), "Markdown text for markdown format")),
        bytes: s.optional(s.doc(s.bytes(MAX_BYTES), "Raw bytes of a Garden export, tar, Markdown, or ZIP file")),
        filename: s.optional(s.doc(s.string(256), "Original filename hint for byte imports")),
        files: s.optional(s.doc(s.array(siteFileSchema, 500), "Static site files to upload or import")),
        seat: s.optional(s.doc(s.text(128), "Optional delegated seat identifier for static upload")),
        plot: s.optional(s.doc(s.string(64), "Optional plot name for static upload")),
        publish: s.optional(s.doc(s.boolean(), "Publish immediately after Markdown or Garden import")),
      }),
      ret: s.object({
        format: s.string(),
        pageCount: s.int(),
        fileCount: s.int(),
        skipped: s.array(s.string()),
      }),
      errs: {
        forbidden: "Sign in first.",
        invalid: "Import payload is missing or malformed.",
      },
      async run(args): Promise<ActionOutcome<GardenImportOutput>> {
        try {
          const { garden, draft } = await ops.readState();
          const denied = requireSignedIn(garden, "import");
          if (denied) return denied;
          const fmt =
            args.format ??
            (args.files !== undefined
              ? "static"
              : args.markdown !== undefined
                ? "markdown"
                : args.filename && /\.zip$/i.test(args.filename)
                  ? "zip"
                  : "garden");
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
              data: { format: "markdown", pageCount: Object.keys(after.draft.pages).length, fileCount: 0, skipped: [] },
            };
          }
          if (fmt === "zip" || fmt === "static" || fmt === "studio") {
            let list: readonly SiteFile[];
            if (args.files !== undefined) {
              list = args.files;
            } else if (args.bytes !== undefined) {
              try {
                list = await readZip(args.bytes);
              } catch (err) {
                return fail(err, "Pass a valid ZIP archive containing /index.html and retry garden.import.", {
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
                  nextStep: "Pass a non-empty files array or ZIP bytes containing /index.html.",
                },
              };
            }
            if (fmt === "studio") {
              await ops.importStudioFiles(list);
              return { ok: true, data: { format: "studio", pageCount: 1, fileCount: list.length, skipped: [] } };
            }
            if (args.seat !== undefined && args.seat.trim() !== "") {
              await ops.seatSite(args.seat.trim(), list);
            } else {
              await ops.uploadSite(list, args.plot ?? "");
            }
            return { ok: true, data: { format: fmt, pageCount: 0, fileCount: list.length, skipped: [] } };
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
              skipped: [...parsed.skipped],
            },
          };
        } catch (err) {
          return fail(err, "Verify the import payload format and retry garden.import.");
        }
      },
    },
    export: {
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
      async run(args): Promise<ActionOutcome<GardenExportOutput>> {
        try {
          const { garden, draft } = await ops.readState();
          const format = args.format ?? "markdown";
          const rawTarget = args.target?.trim() ?? "";
          const requestedPage = args.page !== undefined ? args.page.trim() : undefined;
          if (rawTarget !== "") {
            const codes = recordCodeMap(garden.exhibits.map((e) => e.owner));
            const found = resolveExhibit(rawTarget, garden.exhibits, codes);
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
            if (requestedPage !== undefined && !Object.hasOwn(site.pages, requestedPage)) {
              return pageNotFound();
            }
            if (format === "json") {
              const synthetic: Draft = {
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
              return {
                ok: true,
                data: {
                  format: "json",
                  filename: `${found.handle || "garden"}.garden.json`,
                  mime: "application/json",
                  content: exportSiteSourceJson(synthetic),
                },
              };
            }
            const md =
              requestedPage !== undefined
                ? exportPageMarkdown({ root: site.root, pages: site.pages, profile: { name: found.name } }, requestedPage)
                : exportSiteMarkdown({ root: site.root, pages: site.pages, profile: { name: found.name } });
            return {
              ok: true,
              data: {
                format: "markdown",
                filename: `${found.handle || "garden"}.md`,
                mime: "text/markdown; charset=utf-8",
                content: md,
              },
            };
          }
          if (requestedPage !== undefined && !Object.hasOwn(draft.pages, requestedPage)) {
            return pageNotFound();
          }
          if (format === "json") {
            return {
              ok: true,
              data: {
                format: "json",
                filename: `${garden.handle || "garden"}.garden.json`,
                mime: "application/json",
                content: exportSiteSourceJson(draft),
              },
            };
          }
          const md = requestedPage !== undefined ? exportPageMarkdown(draft, requestedPage) : exportSiteMarkdown(draft);
          return {
            ok: true,
            data: {
              format: "markdown",
              filename: `${garden.handle || "garden"}.md`,
              mime: "text/markdown; charset=utf-8",
              content: md,
            },
          };
        } catch (err) {
          return fail(err, "Check target and retry garden.export.");
        }
      },
    },
    setFeatured: {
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
      async run({ handles }): Promise<ActionOutcome<{ readonly handles: readonly string[] }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "setFeatured");
          if (denied) return denied;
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
        } catch (err) {
          return fail(err, "Sign in as a coordinator or curator and retry garden.setFeatured.");
        }
      },
    },
    keepFile: {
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
      async run({ bytes, mime, studio }): Promise<ActionOutcome<GardenKeepFileOutput>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "keepFile");
          if (denied) return denied;
          const data = await ops.keepFile(bytes, mime, studio);
          return { ok: true, data };
        } catch (err) {
          return fail(err, "Check file size and MIME type, then retry garden.keepFile.");
        }
      },
    },
    readFile: {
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
      async run({ cid, dataUrl, mime }): Promise<ActionOutcome<GardenReadFileOutput>> {
        try {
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
        } catch (err) {
          return fail(err, "Verify CID and retry garden.readFile.");
        }
      },
    },
    fillCard: {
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
      async run({ id, url, again }): Promise<ActionOutcome<{ readonly filled: boolean }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "fillCard");
          if (denied) return denied;
          await ops.fillCard(id, url, again ?? false);
          return { ok: true, data: { filled: true } };
        } catch (err) {
          return fail(err, "Check link service availability and retry garden.fillCard.");
        }
      },
    },
    generateStudio: {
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
      async run(args): Promise<ActionOutcome<{ readonly generated: boolean }>> {
        try {
          const { garden } = await ops.readState();
          const denied = requireSignedIn(garden, "generateStudio");
          if (denied) return denied;
          await ops.generateStudioSite(args);
          return { ok: true, data: { generated: true } };
        } catch (err) {
          return fail(err, "Verify prompt and retry garden.generateStudio.");
        }
      },
    },
    loadTapeQuotes: {
      doc: "Extract timestamped quotes from an archive recording item.",
      effect: "read",
      args: s.object({
        itemId: s.doc(s.text(256), "Archive material item ID"),
      }),
      async run({ itemId }): Promise<ActionOutcome<{ readonly quotes: readonly TapeQuote[] }>> {
        try {
          await ops.readState();
          const quotes = await ops.loadTapeQuotes(itemId);
          return { ok: true, data: { quotes } };
        } catch (err) {
          return fail(err, "Verify the item ID and retry garden.loadTapeQuotes.");
        }
      },
    },
  });
}

export type GardenCommands = ReturnType<typeof gardenCommands>;
