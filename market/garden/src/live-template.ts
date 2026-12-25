import Mustache from "mustache";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

type Tokens = ReturnType<typeof Mustache.parse>;
type Frame = Readonly<Record<string, unknown>>;

interface LiveEvent {
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly start: number;
  readonly end?: number;
  readonly date?: string;
  readonly place?: string;
  readonly note?: string;
  readonly recap?: { readonly title: string; readonly summary?: string };
}

export interface LiveWork {
  readonly id: string;
  readonly kind: "article" | "recap";
  readonly title: string;
  readonly summary?: string;
  readonly at: number;
}

interface LiveHome {
  readonly profile: {
    readonly name: string;
    readonly tagline?: string;
    readonly kicker?: string;
    readonly avatarUrl?: string;
    readonly links?: readonly { readonly label: string; readonly url: string; readonly email?: string; readonly showEmail?: boolean }[];
  };
  readonly events: readonly LiveEvent[];
  readonly works: readonly LiveWork[];
  readonly now: number;
}

function lookup(stack: readonly unknown[], name: string): unknown {
  if (name === ".") return stack[0];
  const [first = "", ...rest] = name.split(".");
  const frame = stack.find((item): item is Frame => item !== null && typeof item === "object" && Object.hasOwn(item, first));
  return rest.reduce<unknown>(
    (value, key) => (value !== null && typeof value === "object" && Object.hasOwn(value, key) ? (value as Frame)[key] : undefined),
    frame?.[first],
  );
}

export class LiveList {
  readonly ahead: readonly Frame[];
  readonly settled: Frame;

  constructor(ahead: readonly Frame[], settled: Frame) {
    this.ahead = ahead;
    this.settled = settled;
  }
}

export function bakeTemplate(template: string, values: Frame): string {
  const inert = (text: string) => text.replaceAll("{{", "&#123;&#123;");
  const bake = (tokens: Tokens, stack: readonly unknown[]): string =>
    tokens
      .map((token) => {
        const [kind, name, start, end] = token;
        const [children, close] = token.length === 6 ? [token[4], token[5]] : [[], end];
        if (kind === "text") return name;
        if (kind === "!") return "";
        const value = lookup(stack, name);
        const section = kind === "#" || kind === "^";
        if (value === undefined || value instanceof LiveList) {
          const tag = template.slice(start, end);
          if (!section) return tag;
          const list = value instanceof LiveList ? value : undefined;
          const ahead = kind === "#" ? (list?.ahead ?? []).map((item) => bake(children, [item, ...stack])).join("") : "";
          const inner = bake(children, list ? [list.settled, ...stack] : stack);
          return ahead + tag + inner + template.slice(close, template.indexOf("}}", close) + 2);
        }
        if (!section) return inert(kind === "&" ? String(value) : Mustache.escape(String(value)));
        const items: readonly unknown[] = Array.isArray(value) ? value : value ? [value] : [];
        if (kind === "^") return items.length ? "" : bake(children, stack);
        return items.map((item) => bake(children, item === true ? stack : [item, ...stack])).join("");
      })
      .join("");
  return bake(Mustache.parse(template), [values]);
}

export function hasRetiredBlock(html: string): boolean {
  return /\sdata-garden-portfolio\b/.test(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ""));
}

export function showsLive(template: string, collection: "articles" | "events"): boolean {
  const names = collection === "events" ? "(?:hasE|e)vents" : "(?:hasA|a)rticles|(?:hasP|p)osts";
  return new RegExp(`\\{\\{#\\s*(?:${names})\\s*\\}\\}`).test(template);
}

const ymd = (ms: number) => (Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString().slice(0, 10) : "");
const iso = (ms: number) => new Date(Number.isFinite(ms) && ms > 0 ? ms : 0).toISOString();

function eventView(event: LiveEvent, now: number) {
  const end = event.end ?? event.start + HOUR;
  const status = now < event.start ? "upcoming" : now < end ? "live" : "past";
  const summary = event.summary?.trim() ?? "";
  return {
    id: event.id,
    slug: event.id,
    title: event.title,
    summary,
    hasSummary: summary !== "",
    note: event.note ?? "",
    date: event.date ?? ymd(event.start),
    startIso: iso(event.start),
    endIso: iso(end),
    startMs: event.start,
    endMs: end,
    tz: "",
    allDay: false,
    place: event.place ?? "",
    hasPlace: Boolean(event.place?.trim()),
    status,
    isUpcoming: status === "upcoming",
    isLive: status === "live",
    isPast: status === "past",
    href: "#",
    hasRecap: event.recap !== undefined,
    recapHref: event.recap ? "#" : "",
    recapTitle: event.recap?.title ?? "",
    recapSummary: event.recap?.summary ?? "",
    actionHref: "#",
    actionLabel: event.recap ? "Read recap" : status === "upcoming" ? "Register" : "Event details",
  };
}

function workView(work: LiveWork) {
  const label = work.kind === "recap" ? "Recap" : "Article";
  return {
    id: work.id,
    workRef: work.id,
    slug: work.id,
    href: "#",
    mdPath: "#",
    workKind: work.kind,
    kindLabel: label,
    typeLabel: label,
    title: work.title,
    subtitle: "",
    hasSubtitle: false,
    summary: work.summary ?? "",
    hasSummary: Boolean(work.summary),
    excerpt50: work.summary ?? "",
    date: ymd(work.at),
    publishedAt: work.at,
    updatedAt: work.at,
    publishedIso: iso(work.at),
    updatedIso: iso(work.at),
    lang: "en",
    postClass: `post tag-${work.kind} no-image`,
    featured: false,
    isArticle: work.kind === "article",
    isRecap: work.kind === "recap",
    publicTags: [],
    hasImage: false,
    hasCover: false,
    coverUrl: "",
    hasEvent: false,
    eventTitle: "",
    eventHref: "",
    authorLabel: "",
  };
}

export function renderLiveHome(template: string, home: LiveHome): string {
  const works = home.works.map(workView).sort((a, b) => b.publishedAt - a.publishedAt);
  const articles = works.filter((work) => work.isArticle);
  const recaps = works.filter((work) => work.isRecap);
  const events = home.events.map((event) => eventView(event, home.now)).sort((a, b) => b.startMs - a.startMs);
  const { name, tagline = "", kicker = "", avatarUrl = "", links = [] } = home.profile;
  const owner = { avatarUrl, hasAvatar: avatarUrl !== "", links, hasLinks: links.length > 0 };
  return Mustache.render(template, {
    site: {
      handle: "preview",
      title: name,
      basePath: "/@preview",
      homeHref: "#",
      feedXmlHref: "#",
      feedJsonHref: "#",
      articlesFeedXmlHref: "#",
      articlesHref: works.length ? "#" : "",
      articlesLabel: "Articles",
      llmsTxtHref: "#",
      lang: "en",
    },
    profile: { name, bio: tagline, tagline, kicker, direction: "", ...owner },
    ...owner,
    hasPosts: works.length > 0,
    posts: works,
    hasArticles: articles.length > 0,
    articles,
    hasRecaps: recaps.length > 0,
    recaps,
    hasEvents: events.length > 0,
    events,
  });
}

export function renderSampleHome(template: string, now: number, profile: LiveHome["profile"] = { name: "Sample name" }): string {
  const day = Math.floor(now / DAY) * DAY;
  return renderLiveHome(template, {
    profile,
    now,
    events: [
      {
        id: "sample-workshop",
        title: "Sample workshop",
        start: day + 7 * DAY,
        place: "Sample venue",
        summary: "An event people can register for.",
      },
      {
        id: "sample-talk",
        title: "Sample talk",
        start: day - 14 * DAY,
        place: "Sample venue",
        summary: "A past event with a published Recap.",
        recap: { title: "Sample talk Recap", summary: "What the speaker said, in reading form." },
      },
      {
        id: "sample-meetup",
        title: "Sample meetup",
        start: day - 30 * DAY,
        place: "Sample venue",
        summary: "A past event without a Recap.",
      },
    ],
    works: [
      { id: "sample-article", kind: "article", title: "Sample article", summary: "A short summary of the article.", at: day - 3 * DAY },
      {
        id: "sample-essay",
        kind: "article",
        title: "Sample essay with a longer title",
        summary: "A second article in the list.",
        at: day - 21 * DAY,
      },
      {
        id: "sample-talk-recap",
        kind: "recap",
        title: "Sample talk Recap",
        summary: "What the speaker said, in reading form.",
        at: day - 13 * DAY,
      },
    ],
  });
}
