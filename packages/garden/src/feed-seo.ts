import { type FeedPerson, type FeedPostBody, type FeedRow, feedRows, feedTimelineRows, findFeedPost } from "@pol/app-kit/kinds";
import type { AgentMapPage, FeedDocument, FeedItem, PageAlternate, SitemapEntry } from "@pol/city-head/head";
import { encodePreviewPath, eventIso, loadPictureByCid, type Picture, type Preview, type PublicIndex } from "./public-preview.ts";
import {
  type BreadcrumbItem,
  buildBreadcrumbJsonLd,
  escapeHtml,
  escapeMdLabel,
  formatMarkdownTwin,
  isoDateOf,
  isoLastmodOf,
  type ReadBlobBytes,
  renderBreadcrumbsHtml,
  type SeoCityContext,
} from "./seo.ts";

const MAX_LIST_ITEMS = 100;
const MAX_FEED_ITEMS = 50;
const MAX_LLMS_ITEMS = 30;
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

export interface IndexedFeedPost {
  readonly key: string;
  readonly at: number;
  readonly body: FeedPostBody;
}

const clean = (text: string | undefined, limit = 400): string => (text ?? "").replace(/\s+/g, " ").trim().slice(0, limit);

export function feedRowsOf(index: PublicIndex, city?: SeoCityContext): readonly FeedRow[] {
  const posts = index.feedPosts ?? [];
  if (posts.length === 0) return [];
  const gardens = new Map((city?.activeGardens() ?? []).map((g) => [g.did, g]));
  const person = (did: string): FeedPerson | undefined => {
    const canonical = index.resolveDid?.(did) ?? did;
    const garden = gardens.get(canonical) ?? gardens.get(did);
    const ref = city?.resolvePerson(did);
    const site = index.resolveGardenSite?.(canonical);
    const handle = garden?.handle ?? ref?.handle ?? site?.handle;
    const name = garden?.name || ref?.name;
    return {
      ...(name ? { name } : {}),
      ...(handle ? { handle } : {}),
      garden: Boolean(garden) || site?.active === true,
      ...(garden?.bio ? { bio: garden.bio } : {}),
    };
  };
  return feedRows({
    city: index.cityScope?.did ?? "",
    cityScope: index.cityScope,
    posts,
    materials: index.materials,
    events: index.visibleEvents,
    person,
    resolveDid: index.resolveDid,
    siteOfDid: index.resolveGardenSite,
  });
}

function speakerUrl(site: string, row: FeedRow, did: string | undefined): string | undefined {
  const p = row.speakers.find((s) => s.did === did);
  return p?.garden && p.handle ? `${site}/@${p.handle}` : undefined;
}

function absolute(site: string, path: string | undefined): string | undefined {
  return path ? `${site}${path}` : undefined;
}

function detailBodyParagraphs(row: FeedRow): readonly string[] {
  const out: string[] = [];
  if (row.lead.trim()) out.push(row.lead.trim());
  for (const para of row.body) {
    const trimmed = para.trim();
    if (!trimmed || (out.length === 1 && out[0] === trimmed)) continue;
    out.push(trimmed);
  }
  return out;
}

function detailHtml(row: FeedRow, crumbs: readonly BreadcrumbItem[]): string {
  const ev = row.event;
  const when = ev ? eventIso(ev.start, ev.tz) : isoDateOf(row.at);
  const meta = [
    when ? `<time datetime="${escapeHtml(when)}">${escapeHtml(when)}</time>` : "",
    ev ? escapeHtml(ev.title) : "",
    ev?.place ? escapeHtml(ev.place) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const byline = row.speakers
    .map((p) => (p.garden && p.handle ? `<a href="/@${escapeHtml(p.handle)}" rel="author">${escapeHtml(p.name)}</a>` : escapeHtml(p.name)))
    .join(", ");
  const paragraphs = detailBodyParagraphs(row);
  const parts = [
    renderBreadcrumbsHtml(crumbs),
    meta ? `<p>${meta}</p>` : "",
    `<h1>${escapeHtml(row.title)}</h1>`,
    byline ? `<p>${byline}</p>` : "",
    ...paragraphs.map((para) => `<p>${escapeHtml(para)}</p>`),
  ];
  const mats = row.materials.filter((m) => m.href);
  if (mats.length > 0) {
    parts.push(
      `<section><h2>Materials</h2><ul>${mats.map((m) => `<li><a href="${escapeHtml(m.href ?? "")}">${escapeHtml(m.title)}</a></li>`).join("")}</ul></section>`,
    );
  }
  const gardenSpeaker = row.speakers.find((s) => s.garden && s.handle);
  if (gardenSpeaker?.handle) {
    parts.push(`<p><a href="/@${escapeHtml(gardenSpeaker.handle)}">${escapeHtml(gardenSpeaker.name)}</a></p>`);
  } else if (ev?.archiveHref) {
    parts.push(`<p><a href="${escapeHtml(ev.archiveHref)}">${escapeHtml(ev.title)}</a></p>`);
  }
  return parts.filter(Boolean).join("");
}

function detailMarkdown(row: FeedRow, site: string): string {
  const base = site;
  const canonicalPath = `/feed/${row.slug}`;
  const published = isoDateOf(row.at);
  const paragraphs = detailBodyParagraphs(row);
  const contextLines: string[] = [];
  if (row.event) {
    const evLine = [eventIso(row.event.start, row.event.tz), row.event.title, row.event.place].filter(Boolean).join(" · ");
    contextLines.push(evLine);
  }
  const mats = row.materials.filter((m) => m.href);
  const matLines = mats.length > 0 ? ["## Materials", "", ...mats.map((m) => `- [${escapeMdLabel(m.title)}](${base}${m.href})`)] : [];
  return formatMarkdownTwin({
    title: row.title,
    url: `${base}${canonicalPath}`,
    language: row.lang || "en",
    ...(row.speakers.length > 0 ? { speakers: row.speakers.map((s) => s.name) } : {}),
    ...(published ? { published } : {}),
    bodySections: [contextLines.join("\n"), paragraphs.join("\n\n"), matLines.join("\n")],
  });
}

export async function feedRoutePreview(
  path: string,
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  city?: SeoCityContext,
  requestedLang?: string,
): Promise<Preview | undefined> {
  const segments = path.split("/").filter(Boolean);
  if (segments[0] !== "feed" || segments.length > 2) return undefined;
  const allRows = feedRowsOf(index, city);
  const site = city?.site ?? "";
  const cityName = city?.cityName ?? "";
  const home = { name: cityName || "Home", path: "/" };
  const listCrumb = { name: "Feed", path: "/feed" };

  if (segments.length === 1) {
    const description = cityName
      ? `Chronological posts from ended public events in ${cityName}.`
      : "Chronological posts from ended public events.";
    const shown = feedTimelineRows(allRows, requestedLang).slice(0, MAX_LIST_ITEMS);
    const list = shown.length
      ? `<ol>${shown
          .map((r) => {
            const when = r.event ? eventIso(r.event.start, r.event.tz) : (isoDateOf(r.when) ?? "");
            const by = r.speakers.map((s) => s.name).join(", ");
            const evMeta = [by, r.event?.title].filter(Boolean).join(" · ");
            return `<li><a href="/feed/${escapeHtml(r.slug)}">${escapeHtml(r.title)}</a>${when ? ` <time datetime="${escapeHtml(when)}">${escapeHtml(when.slice(0, 10))}</time>` : ""}${evMeta ? ` <span>${escapeHtml(evMeta)}</span>` : ""}<p>${escapeHtml(r.lead)}</p></li>`;
          })
          .join("")}</ol>`
      : "";
    const jsonLd: Record<string, unknown>[] = site
      ? [
          buildBreadcrumbJsonLd(site, [home, listCrumb]),
          {
            "@type": "CollectionPage",
            "@id": `${site}/feed`,
            name: "Feed",
            description,
            url: `${site}/feed`,
            ...(cityName ? { isPartOf: { "@id": `${site}/#website` } } : {}),
            mainEntity: {
              "@type": "ItemList",
              itemListElement: shown.map((r, i) => ({
                "@type": "ListItem",
                position: i + 1,
                item: {
                  "@type": "NewsArticle",
                  "@id": `${site}/feed/${r.slug}#article`,
                  url: `${site}/feed/${r.slug}`,
                  headline: r.title,
                  description: r.lead,
                  ...(isoDateOf(r.at) ? { datePublished: isoDateOf(r.at) } : {}),
                  inLanguage: r.lang,
                },
              })),
            },
          },
        ]
      : [];
    const listMdLines = shown.map((r) => `- [${escapeMdLabel(r.title)}](${site}/feed/${r.slug}): ${clean(r.lead, 240)}`);
    const markdown = formatMarkdownTwin({
      title: "Feed",
      url: `${site}/feed`,
      language: "en",
      bodySections: [description, listMdLines.join("\n")],
    });
    return {
      page: {
        personal: false,
        title: "Feed",
        description,
        article: false,
        canonicalPath: "/feed",
        bodyHtml: `${renderBreadcrumbsHtml([home, listCrumb])}<h1>Feed</h1><p>${escapeHtml(description)}</p>${list}`,
        noscript: true,
        markdown,
        markdownPath: "/feed.md",
        rssPath: "/feed/rss.xml",
        feedPath: "/feed/feed.xml",
        ...(jsonLd.length ? { jsonLd } : {}),
      },
    };
  }

  let decodedSlug: string;
  try {
    decodedSlug = decodeURIComponent(segments[1] ?? "");
  } catch {
    return undefined;
  }
  const matched = findFeedPost(allRows, decodedSlug);
  if (!matched) return undefined;
  const row =
    requestedLang && matched.event
      ? (allRows.find((r) => r.event?.ref === matched.event?.ref && r.lang.toLowerCase() === requestedLang.toLowerCase()) ?? matched)
      : matched;

  const canonicalPath = `/feed/${row.slug}`;
  const image: Picture | undefined = row.cover ? await loadPictureByCid(row.cover.cid, readBlob) : undefined;
  const imagePath = image ? encodePreviewPath(canonicalPath, image.version) : undefined;
  const crumbs = [home, listCrumb, { name: row.title, path: canonicalPath }];
  const published = isoDateOf(row.at);
  const url = `${site}${canonicalPath}`;
  const recap = row.materials.find((m) => m.kind === "recap");
  const ev = row.event;
  const alternates: PageAlternate[] =
    row.editions.length > 1
      ? [
          ...row.editions.map((ed) => ({ hreflang: ed.lang, path: `/feed/${ed.slug}` })),
          {
            hreflang: "x-default",
            path: `/feed/${(row.editions.find((ed) => ed.lang === "en") ?? row.editions[0])?.slug ?? row.slug}`,
          },
        ]
      : [];

  const jsonLd: Record<string, unknown>[] = [];
  if (site) {
    const authors = row.speakers.map((p) => {
      const sameAs = speakerUrl(site, row, p.did);
      return { "@type": "Person", name: p.name, ...(sameAs ? { url: sameAs } : {}) };
    });
    const eventLd = ev
      ? {
          "@type": "Event",
          name: ev.title,
          startDate: eventIso(ev.start, ev.tz),
          endDate: eventIso(ev.end, ev.tz),
          ...(ev.place ? { location: { "@type": "Place", name: ev.place } } : {}),
          ...(ev.archiveHref ? { url: `${site}${ev.archiveHref}` } : {}),
        }
      : undefined;
    jsonLd.push(buildBreadcrumbJsonLd(site, crumbs), {
      "@type": "NewsArticle",
      "@id": `${url}#article`,
      headline: row.title,
      description: row.lead,
      articleBody: detailBodyParagraphs(row).join("\n\n"),
      ...(published ? { datePublished: published, dateModified: published } : {}),
      ...(imagePath ? { image: [`${site}${imagePath}`] } : {}),
      ...(authors.length ? { author: authors } : {}),
      publisher: {
        "@type": "Organization",
        ...(cityName ? { name: cityName } : {}),
        url: `${site}/`,
        "@id": `${site}/#organization`,
      },
      ...(recap?.href ? { isBasedOn: absolute(site, recap.href) } : {}),
      ...(eventLd ? { about: eventLd } : {}),
      inLanguage: row.lang,
      mainEntityOfPage: { "@type": "WebPage", "@id": url },
      url,
    });
  }

  return {
    page: {
      personal: false,
      title: row.title,
      description: row.lead,
      article: true,
      canonicalPath,
      lang: row.lang,
      ...(alternates.length > 0 ? { alternates } : {}),
      ...(published ? { publishedTime: published, modifiedTime: published } : {}),
      ...(image && imagePath ? { image: { path: imagePath, wide: image.wide } } : {}),
      bodyHtml: detailHtml(row, crumbs),
      noscript: true,
      markdown: detailMarkdown(row, site),
      markdownPath: `${canonicalPath}.md`,
      rssPath: "/feed/rss.xml",
      feedPath: "/feed/feed.xml",
      ...(jsonLd.length ? { jsonLd } : {}),
    },
    ...(image ? { image } : {}),
  };
}

export function feedSitemapEntries(index: PublicIndex, city?: SeoCityContext): readonly SitemapEntry[] {
  const rows = feedRowsOf(index, city);
  if (rows.length === 0) return [];
  const now = city?.now ?? Date.now();
  const latest = isoLastmodOf(Math.max(...rows.map((r) => r.at)), now);
  return [
    { path: "/feed", ...(latest ? { lastmod: latest } : {}) },
    ...rows.map((r) => {
      const lastmod = isoLastmodOf(r.at, now);
      return { path: `/feed/${r.slug}`, ...(lastmod ? { lastmod } : {}) };
    }),
  ];
}

export function feedLlmsLines(index: PublicIndex, city: SeoCityContext): readonly string[] {
  const rows = feedTimelineRows(feedRowsOf(index, city)).slice(0, MAX_LLMS_ITEMS);
  if (rows.length === 0) return [];
  const base = city.site ?? "";
  return [
    "",
    "## Feed",
    `- [All Feed Posts](${base}/feed): Short factual posts from ended public events · [RSS Feed](${base}/feed/rss.xml) · [Atom Feed](${base}/feed/feed.xml)`,
    ...rows.map((r) => `- [${escapeMdLabel(r.title)}](${base}/feed/${r.slug}): ${clean(r.lead, 200)}`),
  ];
}

export function feedPostToFeedItem(r: FeedRow, site: string): FeedItem {
  const url = `${site}/feed/${r.slug}`;
  const iso = isoDateOf(r.at) ?? EPOCH_ISO;
  const authors = r.speakers.map((p) => {
    const href = speakerUrl(site, r, p.did);
    return { name: p.name, ...(href ? { url: href } : {}) };
  });
  return {
    id: url,
    url,
    title: clean(r.title, 200),
    summary: clean(r.lead, 400),
    contentHtml: detailBodyParagraphs(r)
      .map((p) => `<p>${escapeHtml(p)}</p>`)
      .join(""),
    published: iso,
    updated: iso,
    language: r.lang,
    ...(authors.length ? { authors } : {}),
    tags: ["feed"],
  };
}

export function buildFeedPostsDocument(index: PublicIndex, city: SeoCityContext): FeedDocument | undefined {
  const site = city.site;
  if (!site) return undefined;
  const rows = [...feedTimelineRows(feedRowsOf(index, city))].sort((a, b) => b.at - a.at).slice(0, MAX_FEED_ITEMS);
  const items = rows.map((r) => feedPostToFeedItem(r, site));
  const name = clean(city.cityName, 120) || "Polis";
  return {
    id: `${site}/feed`,
    title: `Feed · ${name}`,
    subtitle: city.cityName ? `Chronological posts from ended public events in ${name}.` : "Chronological posts from ended public events.",
    homePageUrl: `${site}/feed`,
    feedXmlUrl: `${site}/feed/feed.xml`,
    feedJsonUrl: `${site}/feed/feed.json`,
    rssXmlUrl: `${site}/feed/rss.xml`,
    ...(city.logoPath ? { iconUrl: `${site}${city.logoPath}` } : {}),
    updated: items[0]?.updated ?? isoDateOf(city.now) ?? EPOCH_ISO,
    items,
  };
}

export function feedAgentPages(index: PublicIndex, city: SeoCityContext, limit: number): readonly AgentMapPage[] {
  const site = city.site;
  if (!site || limit <= 0) return [];
  const rows = feedTimelineRows(feedRowsOf(index, city));
  if (rows.length === 0) return [];
  const cityTitle = clean(city.cityName, 120) || "Polis";
  const out: AgentMapPage[] = [
    {
      path: "/feed",
      url: `${site}/feed`,
      title: "Feed",
      description: city.cityName
        ? `Chronological posts from ended public events in ${cityTitle}.`
        : "Chronological posts from ended public events.",
      markdownUrl: `${site}/feed.md`,
      actions: [],
    },
  ];
  for (const r of rows) {
    if (out.length >= limit) break;
    const path = `/feed/${r.slug}`;
    out.push({
      path,
      url: `${site}${path}`,
      title: clean(r.title, 200) || "Post",
      description: clean(r.lead, 300),
      markdownUrl: `${site}${path}.md`,
      actions: [],
    });
  }
  return out;
}
