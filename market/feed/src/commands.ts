import {
  type ActionOutcome,
  type CommandDefinition,
  CREATOR_ROLE_LABELS,
  type Creator,
  defineCommands,
  detectArticleLang,
  FEED_FROM_MAX,
  FEED_LEAD_MAX,
  FEED_MATERIAL_KINDS,
  FEED_PARAGRAPH_MAX,
  FEED_PARAGRAPHS_MAX,
  FEED_TITLE_MAX,
  type FeedCover,
  FeedCoverSchema,
  type FeedRow,
  feedPostKey,
  feedSpeakers,
  feedTimelineRows,
  findFeedPost,
  normalizeArticleLang,
  recapSpeakerCredits,
  refused,
  type Schema,
  s,
} from "@pol/app-kit";
import type { FeedView } from "./model.ts";

interface PublishedFeedPostResult {
  readonly id: string;
  readonly key: string;
  readonly slug: string;
  readonly url: string;
  readonly at: number;
}

export interface FeedCommandOps {
  read(): Promise<FeedView>;
  canPublish(): boolean;
  hasVisibleEvent(eventRef: string): Promise<{ readonly visible: boolean }>;
  resolveSpeakers(speakers: readonly string[], recapRef: string, eventRef: string): Promise<readonly Creator[]>;
  publishPost(input: {
    readonly key: string;
    readonly event: string;
    readonly recap: string;
    readonly from: readonly string[];
    readonly title: string;
    readonly lead: string;
    readonly body: readonly string[];
    readonly lang: string;
    readonly publishedAt?: number;
    readonly creator: readonly Creator[];
    readonly cover?: FeedCover;
  }): Promise<PublishedFeedPostResult>;
}

const DEFAULT_LIMIT_ITEMS = 20;
const MAX_LIMIT_ITEMS = 100;

const speakerSchema = s.object({
  name: s.string(),
  did: s.optional(s.string()),
  handle: s.optional(s.string()),
  garden: s.boolean(),
});

const materialSchema = s.object({
  ref: s.string(),
  kind: s.oneOf(...FEED_MATERIAL_KINDS),
  title: s.string(),
  href: s.optional(s.string()),
  creator: s.optional(s.string()),
});

const editionSchema = s.object({
  lang: s.string(),
  slug: s.string(),
});

const summarySchema = s.object({
  id: s.doc(s.string(), "Feed post ID (city~key)"),
  key: s.doc(s.string(), "Deterministic record key derived from the event ref"),
  slug: s.doc(s.string(), "URL segment under /feed/"),
  url: s.doc(s.string(), "Canonical path of the feed post"),
  title: s.string(),
  lead: s.string(),
  lang: s.string(),
  when: s.doc(s.int(), "Event start timestamp in milliseconds"),
  at: s.doc(s.int(), "Publication timestamp in milliseconds"),
  event: s.optional(s.doc(s.string(), "Event title")),
  speakers: s.array(s.string()),
});

const detailSchema = s.object({
  id: s.string(),
  key: s.string(),
  slug: s.string(),
  url: s.string(),
  title: s.string(),
  lead: s.string(),
  body: s.array(s.string()),
  lang: s.string(),
  when: s.int(),
  at: s.doc(s.int(), "Publication timestamp in milliseconds"),
  event: s.optional(
    s.object({
      ref: s.string(),
      title: s.string(),
      start: s.int(),
      end: s.int(),
      place: s.string(),
      tz: s.optional(s.string()),
      archiveHref: s.optional(s.string()),
    }),
  ),
  speakers: s.array(speakerSchema),
  materials: s.array(materialSchema),
  editions: s.array(editionSchema),
});

const summaryOf = (r: FeedRow) => ({
  id: r.id,
  key: r.key,
  slug: r.slug,
  url: `/feed/${r.slug}`,
  title: r.title,
  lead: r.lead,
  lang: r.lang,
  when: r.when,
  at: r.at,
  ...(r.event ? { event: r.event.title } : {}),
  speakers: r.speakers.map((p) => p.name).filter(Boolean),
});

const detailOf = (r: FeedRow) => ({
  id: r.id,
  key: r.key,
  slug: r.slug,
  url: `/feed/${r.slug}`,
  title: r.title,
  lead: r.lead,
  body: [...r.body],
  lang: r.lang,
  when: r.when,
  at: r.at,
  ...(r.event
    ? {
        event: {
          ref: r.event.ref,
          title: r.event.title,
          start: r.event.start,
          end: r.event.end,
          place: r.event.place,
          ...(r.event.tz ? { tz: r.event.tz } : {}),
          ...(r.event.archiveHref ? { archiveHref: r.event.archiveHref } : {}),
        },
      }
    : {}),
  speakers: r.speakers.map((p) => ({
    name: p.name,
    ...(p.did ? { did: p.did } : {}),
    ...(p.handle ? { handle: p.handle } : {}),
    garden: p.garden,
  })),
  materials: r.materials.map((m) => ({
    ref: m.ref,
    kind: m.kind,
    title: m.title,
    ...(m.href ? { href: m.href } : {}),
    ...(m.creator ? { creator: m.creator } : {}),
  })),
  editions: r.editions.map((e) => ({ lang: e.lang, slug: e.slug })),
});

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export function feedCommands(ops: FeedCommandOps) {
  const defs = {
    list: cmd({
      doc: "List published feed posts, newest event first, with cursor pagination.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of feed posts to return (default 20, max 100)")),
        cursor: s.optional(s.doc(s.string(600), "Last returned post ID from a previous call")),
        lang: s.optional(s.doc(s.string(35), "Preferred edition language tag")),
      }),
      ret: s.object({ items: s.array(summarySchema), nextCursor: s.optional(s.string()) }),
      nextStep: "Check local device storage and retry feed.list.",
      async run(args) {
        const { items: rawItems } = await ops.read();
        const items = args.lang ? feedTimelineRows(rawItems, args.lang) : feedTimelineRows(rawItems);
        const cursor = args.cursor?.trim() ?? "";
        const at = cursor ? items.findIndex((r) => r.id === cursor) : -1;
        if (cursor && at < 0) {
          return refused("invalid", "This cursor doesn’t match a post.", "cursor", "Call feed.list without a cursor.");
        }
        const start = at + 1;
        const limit = Math.min(MAX_LIMIT_ITEMS, Math.max(1, Math.trunc(args.limit ?? DEFAULT_LIMIT_ITEMS)));
        const page = items.slice(start, start + limit);
        const last = page.at(-1);
        return {
          ok: true,
          data: {
            items: page.map(summaryOf),
            ...(last && start + page.length < items.length ? { nextCursor: last.id } : {}),
          },
        };
      },
    }),
    get: cmd({
      doc: "Read one feed post in full by slug, record ID, key, or event ref.",
      effect: "read",
      args: s.object({ id: s.doc(s.text(600), "Post slug, record ID, key, or event ref") }),
      ret: s.object({ post: detailSchema }),
      errs: { not_found: "No feed post matches this slug, ID, or event." },
      nextStep: "Run feed.list to inspect available post slugs.",
      async run(args) {
        const { items } = await ops.read();
        const hit = findFeedPost(items, args.id);
        if (!hit) {
          return refused("not_found", "Couldn’t find this post.", "id", "Run feed.list to inspect available post slugs.");
        }
        return { ok: true, data: { post: detailOf(hit) } };
      },
    }),
    publish: cmd({
      doc: "Publish or update an idempotent feed post for an ended public event.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Ended public ev/event record ref"),
        recap: s.doc(s.text(600), "Published arc/article Recap record ref"),
        from: s.optional(s.doc(s.array(s.text(600), FEED_FROM_MAX), "Referenced material record refs")),
        title: s.doc(s.text(FEED_TITLE_MAX), "Topic-led headline (at most 120 characters)"),
        lead: s.doc(s.text(FEED_LEAD_MAX), "Self-contained factual summary (at most 400 characters)"),
        body: s.doc(s.array(s.text(FEED_PARAGRAPH_MAX), FEED_PARAGRAPHS_MAX), "Post paragraphs (at most 6 x 1000 characters)"),
        lang: s.optional(s.doc(s.string(35), "BCP-47 language tag")),
        publishedAt: s.optional(s.doc(s.int(), "Explicit publication timestamp in milliseconds")),
        speakers: s.optional(s.doc(s.array(s.text(512), 16), "Verified speaker DIDs or names")),
        cover: s.optional(s.doc(FeedCoverSchema, "Hero cover image descriptor")),
        multiLang: s.optional(s.doc(s.boolean(), "Include language suffix in deterministic key for multilingual editions")),
      }),
      ret: s.object({
        id: s.string(),
        key: s.string(),
        slug: s.string(),
        url: s.string(),
        at: s.int(),
      }),
      errs: {
        forbidden: "Only a coordinator or the city identity can publish feed posts.",
        not_found: "The referenced public event was not found.",
        invalid: "At least one verified speaker and one paragraph are required.",
      },
      nextStep: "Verify the event ref, Recap ref, and speaker credits, then retry feed.publish.",
      async run(args) {
        await ops.read();
        if (!ops.canPublish()) {
          return refused(
            "forbidden",
            "Only coordinators can publish feed posts.",
            undefined,
            "Sign in as a coordinator before publishing feed posts.",
          );
        }
        const eventRef = args.event.trim();
        const recapRef = args.recap.trim();
        if (!(await ops.hasVisibleEvent(eventRef)).visible) {
          return refused("not_found", "Couldn’t find this public event.", "event", "Check the event ref with events.list.");
        }
        const paragraphs = args.body.map((p) => p.trim()).filter((p) => p !== "");
        if (paragraphs.length === 0) {
          return refused("invalid", "Enter at least one paragraph.", "body", "Provide 1 to 6 body paragraphs.");
        }
        const resolvedCreators = await ops.resolveSpeakers(args.speakers ?? [], recapRef, eventRef);
        const speakers = feedSpeakers(
          resolvedCreators.length > 0
            ? resolvedCreators
            : recapSpeakerCredits(args.speakers, {}).map((c) => ({ ...c, roleName: CREATOR_ROLE_LABELS.speaker })),
        );
        if (speakers.length === 0) {
          return refused("invalid", "Enter at least one verified speaker.", "speakers", "Pass speaker DIDs or names for the session.");
        }
        const detected = detectArticleLang(
          paragraphs.map((text) => ({ kind: "paragraph", text })),
          args.lead,
          args.lang,
        );
        const lang = normalizeArticleLang(args.lang) ?? detected;
        const key = feedPostKey(eventRef, args.multiLang ? lang : undefined);
        const fromSet = new Set<string>([recapRef, ...(args.from ?? []).map((r) => r.trim()).filter(Boolean)]);
        const from = [...fromSet].slice(0, FEED_FROM_MAX);
        const published = await ops.publishPost({
          key,
          event: eventRef,
          recap: recapRef,
          from,
          title: args.title.trim(),
          lead: args.lead.trim(),
          body: paragraphs,
          lang,
          ...(args.publishedAt !== undefined ? { publishedAt: args.publishedAt } : {}),
          creator: speakers,
          ...(args.cover ? { cover: args.cover } : {}),
        });
        return { ok: true, data: published };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type FeedCommands = ReturnType<typeof feedCommands>;
