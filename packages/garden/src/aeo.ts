import {
  canServeGardenArticlePath,
  compileManuscript,
  eventSlug,
  type Happening,
  type Manuscript,
  publicationBody,
} from "@pol/app-kit/kinds";
import type { AgentMapPage, FeedAuthor, FeedDocument, FeedItem, FeedScope } from "@pol/city-head/head";
import { recordSlug } from "@pol/contract/routes";
import {
  type BlockEntry,
  eventEndOf,
  eventIso,
  orderEventsForDirectory,
  type PublicIndex,
  type ResolvedWorkMeta,
  resolveBlockWorkMeta,
  resolveWorkImageSrc,
  workPhotoCids,
  workSlideCids,
} from "./public-preview.ts";
import {
  type CreditedWorkSummary,
  escapeHtml,
  escapeMdLabel,
  isoDateOf,
  loadCachedManuscript,
  type ManuscriptCache,
  type ReadBlobBytes,
  renderBylineMarkdown,
  renderManuscriptBlocksHtml,
  resolveWorkCredits,
  type SeoCityContext,
  workCreditsPerson,
  workEditionCredits,
} from "./seo.ts";

const MAX_LLMS_FEATURED_WORKS_ITEMS = 50;
const MAX_LLMS_EVENTS_ITEMS = 30;
const MAX_LLMS_CREATORS_ITEMS = 50;
const MAX_LLMS_FULL_WORKS_ITEMS = 25;
const MAX_LLMS_FULL_BYTES = 500_000;
const MAX_FEED_ITEMS = 50;
const MAX_AGENT_PAGES_ITEMS = 100;
const EPOCH_ISO = "1970-01-01T00:00:00.000Z";

function cleanLine(value: string | undefined, limit: number): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
}

interface IndexedWorkEntry {
  readonly block: BlockEntry;
  readonly meta: ResolvedWorkMeta;
  readonly atMs: number;
}

async function collectIndexedWorks(
  index: PublicIndex,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
  dids?: ReadonlySet<string>,
  options?: {
    readonly city?: SeoCityContext;
    readonly articlesOnly?: boolean;
  },
): Promise<readonly IndexedWorkEntry[]> {
  const entries: IndexedWorkEntry[] = [];
  const seenBlockIds = new Set<string>();
  const resolveOpts = index.resolveDid ? { resolveDid: index.resolveDid } : undefined;
  for (const block of index.blocks) {
    if (seenBlockIds.has(block.id)) continue;
    seenBlockIds.add(block.id);
    const { item } = block;
    if (options?.articlesOnly) {
      if (item.workKind !== "article") continue;
    } else if (item.workKind !== "recap" && item.workKind !== "article") {
      continue;
    }
    if (dids && !workCreditsPerson(item, dids, resolveOpts)) continue;
    const meta = await resolveBlockWorkMeta(block, index, readBlob, cache, options?.city);
    if (!meta.indexed) continue;
    const atMs = meta.publishedAt ?? meta.defaultEdition?.at ?? item.at;
    entries.push({ block, meta, atMs });
  }
  entries.sort((a, b) => b.atMs - a.atMs || a.meta.slug.localeCompare(b.meta.slug));
  return entries;
}

async function loadDefaultManuscript(
  entry: IndexedWorkEntry,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<Manuscript | undefined> {
  const { item } = entry.block;
  const pages = item.article?.pages ?? item.deck?.pages;
  if (entry.meta.defaultEdition) {
    return loadCachedManuscript(entry.meta.defaultEdition.cid, pages, readBlob, cache);
  }
  if (item.publication && item.fullText?.trim()) {
    return compileManuscript(item.fullText);
  }
  return undefined;
}

function externalHostLabel(url: string): string {
  try {
    const parsed = new URL(url);
    return parsed.hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}

export async function buildCityLlmsTxt(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<string> {
  const base = city.site ?? "";
  const namedCity = cleanLine(city.cityName, 120);
  const cityTitle = namedCity || "Polis";
  const summary = cleanLine(city.cityTagline || city.cityAbout, 400) || `Public directory, archive, and events for ${cityTitle}.`;
  const lines: string[] = [`# ${cityTitle}`, "", `> ${summary}`];
  if (city.cityTagline && city.cityAbout && cleanLine(city.cityAbout, 400) !== cleanLine(city.cityTagline, 400)) {
    lines.push("", cleanLine(city.cityAbout, 600));
  }
  if (base) {
    lines.push("", `Official website: ${base}/`);
  }

  lines.push(
    "",
    "## Overview",
    ...(base ? [`- [Website](${base}/): Canonical web home${namedCity ? ` for ${namedCity}` : ""}`] : []),
    `- [Home](${base}/index.md)${city.cityTagline ? `: ${cleanLine(city.cityTagline, 200)}` : ""}`,
    `- [Events](${base}/events.md): Public events and gatherings`,
    `- [Archive](${base}/archive.md): Published recaps, articles, and event archives`,
    `- [Full Corpus](${base}/llms-full.txt): Expanded Markdown corpus of latest published works`,
    `- [Atom Feed](${base}/feed.xml): Latest public works and events`,
    `- [JSON Feed](${base}/feed.json): JSON Feed 1.1 stream of public works and events`,
    `- [Sitemap](${base}/sitemap.xml): Complete public URL index`,
    `- [Agent Map](${base}/.well-known/agent.json): Read-only machine page directory`,
  );

  const works = await collectIndexedWorks(index, readBlob, cache, undefined, { city });
  if (works.length > 0) {
    lines.push("", "## Featured Works");
    for (const w of works.slice(0, MAX_LLMS_FEATURED_WORKS_ITEMS)) {
      const lead = cleanLine(w.meta.defaultLead, 200);
      lines.push(`- [${escapeMdLabel(w.meta.defaultTitle)}](${base}${w.meta.primaryPath}.md)${lead ? `: ${lead}` : ""}`);
    }
  }

  const events = orderEventsForDirectory(index.visibleEvents, city.now).slice(0, MAX_LLMS_EVENTS_ITEMS);
  if (events.length > 0) {
    lines.push("", "## Events");
    for (const ev of events) {
      const slug = eventSlug(ev, index.eventCodes);
      const startIso = eventIso(ev.body.start, ev.body.tz);
      const place = ev.body.place ? ` · ${cleanLine(ev.body.place, 120)}` : "";
      lines.push(`- [${escapeMdLabel(ev.body.title)}](${base}/events/${slug}.md): ${startIso}${place}`);
    }
  }

  const gardens = city.activeGardens().slice(0, MAX_LLMS_CREATORS_ITEMS);
  if (gardens.length > 0) {
    lines.push("", "## Resident Creators");
    for (const g of gardens) {
      const label = g.name && g.name !== `@${g.handle}` ? `${g.name} (@${g.handle})` : `@${g.handle}`;
      const bio = cleanLine(g.bio, 160);
      lines.push(
        `- [${escapeMdLabel(label)}](${base}/@${g.handle}.md): ${bio ? `${bio} · ` : ""}[llms.txt](${base}/@${g.handle}/llms.txt)`,
      );
    }
  }

  return `${lines.join("\n")}\n`;
}

function truncateUtf8(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const len = Buffer.byteLength(ch, "utf8");
    if (used + len > maxBytes) break;
    out += ch;
    used += len;
  }
  return out;
}

export async function buildCityLlmsFullTxt(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<string> {
  const base = city.site ?? "";
  const overview = await buildCityLlmsTxt(index, city, readBlob, cache);
  let out = truncateUtf8(overview, MAX_LLMS_FULL_BYTES);
  let usedBytes = Buffer.byteLength(out, "utf8");

  const works = (await collectIndexedWorks(index, readBlob, cache, undefined, { city })).slice(0, MAX_LLMS_FULL_WORKS_ITEMS);
  let appendedCount = 0;
  for (const entry of works) {
    const { item } = entry.block;
    const manuscript = await loadDefaultManuscript(entry, readBlob, cache);
    const photoCids = workPhotoCids(item, index);
    const slideCids = workSlideCids(item);
    const bodyMd = manuscript
      ? publicationBody(manuscript, {
          baseUrl: base,
          resolveImageSrc: (p) => resolveWorkImageSrc(p, photoCids, slideCids, base),
        })
      : (item.fullText ?? "").trim();
    if (!bodyMd) continue;

    const active = workEditionCredits(item, entry.meta.defaultEdition);
    const credits = resolveWorkCredits({ ...active, city });
    const byline = renderBylineMarkdown(credits, base, active.creditText);
    const publishedIso = isoDateOf(entry.atMs);
    const title = cleanLine(entry.meta.defaultTitle, 200);
    const lead = cleanLine(entry.meta.defaultLead, 400);

    const sectionLines: string[] = ["", "---", "", `# ${title}`, "", `URL: ${base}${entry.meta.primaryPath}.md`];
    if (publishedIso) sectionLines.push(`Published: ${publishedIso}`);
    if (byline) sectionLines.push(byline);
    if (lead && lead !== title) sectionLines.push("", lead);
    sectionLines.push("", bodyMd, "");
    const chunk = sectionLines.join("\n");
    const chunkBytes = Buffer.byteLength(chunk, "utf8");

    if (usedBytes + chunkBytes <= MAX_LLMS_FULL_BYTES) {
      out += chunk;
      usedBytes += chunkBytes;
      appendedCount++;
    } else {
      if (appendedCount === 0 && usedBytes + 128 < MAX_LLMS_FULL_BYTES) {
        out += `${truncateUtf8(chunk, MAX_LLMS_FULL_BYTES - usedBytes - 1)}\n`;
      }
      break;
    }
  }

  return out.endsWith("\n") ? out : `${out}\n`;
}

export function buildCreatorLlmsTxt(options: {
  readonly handle: string;
  readonly authorName: string;
  readonly bio: string;
  readonly subpaths: readonly string[];
  readonly sameAs: readonly string[];
  readonly creditedWorks: readonly CreditedWorkSummary[];
  readonly city: SeoCityContext;
}): string {
  const { handle, authorName, bio, subpaths, sameAs, creditedWorks, city } = options;
  const base = city.site ?? "";
  const cleanAuthor = cleanLine(authorName, 120);
  const displayName = !cleanAuthor || cleanAuthor === `@${handle}` ? handle : cleanAuthor;
  const summary = cleanLine(bio, 400) || `Resident creator in ${cleanLine(city.cityName, 100) || "Polis"}.`;
  const lines: string[] = [
    `# ${displayName} (@${handle})`,
    "",
    `> ${summary}`,
    "",
    "## Profile",
    `- [${escapeMdLabel(displayName)}](${base}/@${handle}.md): Personal page`,
    `- [Atom Feed](${base}/@${handle}/feed.xml): Published works and talks`,
  ];
  for (const sub of subpaths) {
    lines.push(`- [${escapeMdLabel(sub)}](${base}/@${handle}${sub}.md)`);
  }
  for (const url of sameAs) {
    lines.push(`- [${escapeMdLabel(externalHostLabel(url))}](${url})`);
  }
  if (creditedWorks.length > 0) {
    const sorted = [...creditedWorks].sort((a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0) || a.slug.localeCompare(b.slug));
    lines.push("", "## Works & Talks");
    for (const w of sorted) {
      const lead = cleanLine(w.lead, 200);
      const workPath = w.primaryPath ?? `/archive/b/${w.slug}`;
      lines.push(`- [${escapeMdLabel(w.title)}](${base}${workPath}.md)${lead ? `: ${lead}` : ""}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

interface RankedFeedItem {
  readonly atMs: number;
  readonly item: FeedItem;
}

async function workToFeedItem(
  entry: IndexedWorkEntry,
  index: PublicIndex,
  site: string,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<RankedFeedItem> {
  const { item } = entry.block;
  const manuscript = await loadDefaultManuscript(entry, readBlob, cache);
  const photoCids = workPhotoCids(item, index);
  const slideCids = workSlideCids(item);
  const rawContentHtml = manuscript
    ? renderManuscriptBlocksHtml(manuscript, { site, photoCids, slideCids })
    : item.fullText?.trim()
      ? `<p>${escapeHtml(item.fullText.trim())}</p>`
      : undefined;
  const active = workEditionCredits(item, entry.meta.defaultEdition);
  const credits = resolveWorkCredits({ ...active, city });
  const authors: FeedAuthor[] = credits
    .filter((c) => c.roleKind !== "editor")
    .map((c) => ({
      name: c.displayName,
      ...(c.handle ? { url: `${site}/@${c.handle}` } : c.externalUrl ? { url: c.externalUrl } : {}),
    }));
  const origin = index.workOrigins?.get(entry.block.id);
  let feedIdSlug = entry.meta.slug;
  let unrecoverableLegacyTitle = false;
  if (origin) {
    let titleForId = origin.initialTitle;
    if (!titleForId && origin.initialFileCid) {
      const initMs = await loadCachedManuscript(origin.initialFileCid, origin.initialPages, readBlob, cache);
      titleForId = initMs?.title?.trim() || undefined;
    }
    if (titleForId !== undefined) {
      feedIdSlug = recordSlug(entry.block.id, titleForId, index.blockCodes);
    } else if (origin.revisionCount > 1) {
      unrecoverableLegacyTitle = true;
    }
  }
  const id = `${site}/archive/b/${feedIdSlug}`;
  const url = unrecoverableLegacyTitle ? `${site}${entry.meta.archivePath}` : `${site}${entry.meta.primaryPath}`;
  const readSiteLabel = entry.meta.primaryHandle
    ? cleanLine(
        city.activeGardens().find((g) => g.handle === entry.meta.primaryHandle)?.name || authors[0]?.name || `@${entry.meta.primaryHandle}`,
        80,
      )
    : cleanLine(city.cityName, 80) || "Archive";
  const contentHtml = rawContentHtml
    ? `${rawContentHtml}<p><a href="${escapeHtml(url)}">Read on ${escapeHtml(readSiteLabel)}</a></p>`
    : undefined;
  const publishedIso = isoDateOf(entry.meta.publishedAt ?? entry.atMs) ?? EPOCH_ISO;
  const updatedIso = isoDateOf(entry.meta.updatedAt ?? entry.meta.publishedAt ?? entry.atMs) ?? publishedIso;
  const summary = cleanLine(entry.meta.defaultLead, 400);
  return {
    atMs: entry.atMs,
    item: {
      id,
      url,
      title: cleanLine(entry.meta.defaultTitle, 200) || "Untitled",
      ...(summary ? { summary } : {}),
      ...(contentHtml ? { contentHtml } : {}),
      published: publishedIso,
      updated: updatedIso,
      ...(entry.meta.defaultLang ? { language: entry.meta.defaultLang } : {}),
      ...(authors.length > 0 ? { authors } : {}),
      tags: [item.workKind],
    },
  };
}

function eventToFeedItem(ev: Happening, index: PublicIndex, site: string, city: SeoCityContext): RankedFeedItem | undefined {
  if (ev.body.cancelled === true || ev.body.state === "cancelled") return undefined;
  const title = cleanLine(ev.body.title, 200);
  if (!title) return undefined;
  const slug = eventSlug(ev, index.eventCodes);
  const url = `${site}/events/${slug}`;
  const startIso = eventIso(ev.body.start, ev.body.tz);
  const endIso = eventIso(eventEndOf(ev), ev.body.tz);
  const summary = cleanLine(ev.body.about || ev.body.place, 400);
  const htmlParts = [`<p>${escapeHtml(startIso)} – ${escapeHtml(endIso)}${ev.body.place ? ` · ${escapeHtml(ev.body.place)}` : ""}</p>`];
  if (ev.body.about) htmlParts.push(`<p>${escapeHtml(cleanLine(ev.body.about, 1000))}</p>`);
  const hostPerson = city.resolvePerson(ev.host);
  const hostName = hostPerson.name || (hostPerson.handle ? `@${hostPerson.handle}` : "");
  const authors: FeedAuthor[] = hostName
    ? [{ name: hostName, ...(hostPerson.handle ? { url: `${site}/@${hostPerson.handle}` } : {}) }]
    : [];
  const atMs = ev.at > 0 ? ev.at : ev.body.start;
  const iso = isoDateOf(atMs) ?? EPOCH_ISO;
  return {
    atMs,
    item: {
      id: url,
      url,
      title,
      ...(summary ? { summary } : {}),
      contentHtml: htmlParts.join(""),
      published: iso,
      updated: iso,
      ...(authors.length > 0 ? { authors } : {}),
      tags: ["event"],
    },
  };
}

export async function buildCityFeedDocument(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<FeedDocument | undefined> {
  const site = city.site;
  if (!site) return undefined;
  const works = (await collectIndexedWorks(index, readBlob, cache, undefined, { city })).slice(0, MAX_FEED_ITEMS);
  const ranked: RankedFeedItem[] = [];
  for (const w of works) {
    ranked.push(await workToFeedItem(w, index, site, city, readBlob, cache));
  }
  for (const ev of index.visibleEvents) {
    const item = eventToFeedItem(ev, index, site, city);
    if (item) ranked.push(item);
  }
  ranked.sort((a, b) => b.atMs - a.atMs || a.item.id.localeCompare(b.item.id));
  const items = ranked.slice(0, MAX_FEED_ITEMS).map((r) => r.item);
  const title = cleanLine(city.cityName, 120) || "Polis";
  const subtitle = cleanLine(city.cityAbout || city.cityTagline, 400);
  const updated = items[0]?.updated ?? isoDateOf(city.now) ?? EPOCH_ISO;
  return {
    id: `${site}/`,
    title,
    ...(subtitle ? { subtitle } : {}),
    homePageUrl: `${site}/`,
    feedXmlUrl: `${site}/feed.xml`,
    feedJsonUrl: `${site}/feed.json`,
    ...(city.logoPath ? { iconUrl: `${site}${city.logoPath}` } : {}),
    updated,
    authors: [{ name: title, url: `${site}/` }],
    items,
  };
}

export async function buildCreatorFeedDocument(options: {
  readonly handle: string;
  readonly dids: ReadonlySet<string>;
  readonly authorName: string;
  readonly bio: string;
  readonly iconPath?: string;
  readonly scope?: FeedScope;
  readonly index: PublicIndex;
  readonly city: SeoCityContext;
  readonly readBlob: ReadBlobBytes;
  readonly cache?: ManuscriptCache;
}): Promise<FeedDocument | undefined> {
  const { handle, dids, authorName, bio, iconPath, scope, index, city, readBlob, cache } = options;
  const site = city.site;
  if (!site) return undefined;
  const articlesOnly = scope === "articles";
  const works = (await collectIndexedWorks(index, readBlob, cache, dids, { city, articlesOnly })).slice(0, MAX_FEED_ITEMS);
  const ranked: RankedFeedItem[] = [];
  for (const w of works) {
    ranked.push(await workToFeedItem(w, index, site, city, readBlob, cache));
  }
  if (!articlesOnly) {
    for (const ev of index.visibleEvents) {
      const involved =
        dids.has(ev.host) ||
        Boolean(ev.hosts?.some((h) => dids.has(h))) ||
        Boolean(ev.body.agenda?.some((part) => part.by !== undefined && dids.has(part.by)));
      if (!involved) continue;
      const item = eventToFeedItem(ev, index, site, city);
      if (item) ranked.push(item);
    }
  }
  ranked.sort((a, b) => b.atMs - a.atMs || a.item.id.localeCompare(b.item.id));
  const items = ranked.slice(0, MAX_FEED_ITEMS).map((r) => r.item);
  const baseTitle = cleanLine(authorName, 120) || `@${handle}`;
  const title = articlesOnly ? `${baseTitle} · Articles` : baseTitle;
  const subtitle = cleanLine(bio, 400);
  const profileUrl = `${site}/@${handle}`;
  const siteOfDid = city.resolveGardenSite ?? index.resolveGardenSite;
  const canServeArticlesDir = articlesOnly && Boolean(siteOfDid && [...dids].some((d) => canServeGardenArticlePath(siteOfDid(d))));
  const homePageUrl = canServeArticlesDir ? `${profileUrl}/articles` : profileUrl;
  const scopeQuery = articlesOnly ? "?scope=articles" : "";
  const updated = items[0]?.updated ?? isoDateOf(city.now) ?? EPOCH_ISO;
  return {
    id: `${profileUrl}${scopeQuery}`,
    title,
    ...(subtitle ? { subtitle } : {}),
    homePageUrl,
    feedXmlUrl: `${profileUrl}/feed.xml${scopeQuery}`,
    feedJsonUrl: `${profileUrl}/feed.json${scopeQuery}`,
    ...(iconPath ? { iconUrl: `${site}${iconPath}` } : {}),
    updated,
    authors: [{ name: baseTitle, url: profileUrl }],
    items,
  };
}

export async function buildPublicAgentPages(
  index: PublicIndex,
  city: SeoCityContext,
  readBlob: ReadBlobBytes,
  cache?: ManuscriptCache,
): Promise<readonly AgentMapPage[] | undefined> {
  const site = city.site;
  if (!site) return undefined;
  const cityTitle = cleanLine(city.cityName, 120) || "Polis";
  const cityDesc = cleanLine(city.cityAbout || city.cityTagline, 400);
  const pages: AgentMapPage[] = [
    {
      path: "/",
      url: `${site}/`,
      title: cityTitle,
      ...(cityDesc ? { description: cityDesc } : {}),
      markdownUrl: `${site}/index.md`,
      actions: [],
    },
    {
      path: "/events",
      url: `${site}/events`,
      title: "Events",
      description: city.cityName ? `Public events and gatherings in ${cityTitle}.` : "Public events and gatherings.",
      markdownUrl: `${site}/events.md`,
      actions: [],
    },
    {
      path: "/archive",
      url: `${site}/archive`,
      title: "Archive",
      description: city.cityName
        ? `Published recaps, articles, and event archives from ${cityTitle}.`
        : "Published recaps, articles, and event archives.",
      markdownUrl: `${site}/archive.md`,
      actions: [],
    },
  ];

  const works = await collectIndexedWorks(index, readBlob, cache, undefined, { city });
  for (const w of works) {
    if (pages.length >= MAX_AGENT_PAGES_ITEMS) break;
    const path = w.meta.primaryPath;
    const desc = cleanLine(w.meta.defaultLead, 300);
    pages.push({
      path,
      url: `${site}${path}`,
      title: cleanLine(w.meta.defaultTitle, 200) || "Work",
      ...(desc ? { description: desc } : {}),
      markdownUrl: `${site}${path}.md`,
      actions: [],
    });
  }

  for (const ev of orderEventsForDirectory(index.visibleEvents, city.now)) {
    if (pages.length >= MAX_AGENT_PAGES_ITEMS) break;
    const slug = eventSlug(ev, index.eventCodes);
    const path = `/events/${slug}`;
    const desc = cleanLine(ev.body.about || ev.body.place, 300);
    pages.push({
      path,
      url: `${site}${path}`,
      title: cleanLine(ev.body.title, 200) || "Event",
      ...(desc ? { description: desc } : {}),
      markdownUrl: `${site}${path}.md`,
      actions: [],
    });
  }

  for (const topic of index.topicChannels) {
    if (pages.length >= MAX_AGENT_PAGES_ITEMS) break;
    const hasMats = index.materials.some((m) => m.channelRef === topic.rawId || m.topicRefs?.includes(topic.rawId));
    if (!hasMats) continue;
    const slug = recordSlug(topic.id, topic.title, index.topicChannelCodes);
    const path = `/archive/c/${slug}`;
    pages.push({
      path,
      url: `${site}${path}`,
      title: cleanLine(topic.title, 200) || "Topic",
      markdownUrl: `${site}${path}.md`,
      actions: [],
    });
  }

  for (const g of city.activeGardens()) {
    if (pages.length >= MAX_AGENT_PAGES_ITEMS) break;
    const path = `/@${g.handle}`;
    const desc = cleanLine(g.bio, 300);
    pages.push({
      path,
      url: `${site}${path}`,
      title: cleanLine(g.name, 120) || `@${g.handle}`,
      ...(desc ? { description: desc } : {}),
      markdownUrl: `${site}${path}.md`,
      actions: [],
    });
  }

  return pages;
}
