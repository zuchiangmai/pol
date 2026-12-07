import { chapterTimes, episodeLength } from "./edit.ts";
import type { EpisodeDraft, PodcastShow, PublishedEpisode } from "./model.ts";

function escapeXml(raw: string): string {
  return raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function formatRfc2822(ms: number): string {
  return new Date(ms).toUTCString();
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(rem)}`;
}

export function exportChaptersJson(draft: EpisodeDraft): string {
  const chapters = chapterTimes(draft)
    .filter((item): item is { readonly chapter: EpisodeDraft["chapters"][number]; readonly atMs: number } => item.atMs !== undefined)
    .map((item) => ({
      startTime: Math.max(0, Math.round(item.atMs / 1000)),
      title: item.chapter.title || "Chapter",
    }));
  return JSON.stringify({ version: "1.2.0", chapters });
}

export function exportFeedXml(options: {
  readonly show: PodcastShow | null;
  readonly episodes: readonly PublishedEpisode[];
  readonly draft?: EpisodeDraft;
  readonly baseUrl?: string;
}): string {
  const { show, episodes, draft } = options;
  const base = (options.baseUrl ?? show?.feedUrl ?? "").trim().replace(/\/+$/, "");
  const title = show?.title || draft?.title || "Podcast";
  const about = show?.about || draft?.about || title;
  const lang = show?.lang || "en";
  const author = show?.author || "";
  const email = show?.email || "";
  const category = show?.category || "Technology";
  const explicit = show?.explicit ? "true" : "false";
  const guid = show?.guid || "podcast";
  const feedUrl = show?.feedUrl || (base ? `${base}/feed.xml` : "");

  const items: string[] = [];
  for (const ep of episodes) {
    const audioUrl = ep.audioUrl || (base ? `${base}/episodes/${ep.key}.mp3` : "");
    const audioMime = ep.file?.mime || "audio/mpeg";
    const audioSize = ep.file?.size ?? 0;
    const lines = [
      "    <item>",
      `      <title>${escapeXml(ep.title)}</title>`,
      `      <description>${escapeXml(ep.about)}</description>`,
      `      <guid isPermaLink="false">${escapeXml(ep.key)}</guid>`,
      `      <pubDate>${formatRfc2822(ep.at)}</pubDate>`,
      `      <itunes:duration>${formatDuration(ep.durationSec)}</itunes:duration>`,
      `      <itunes:episodeType>${escapeXml(ep.kind)}</itunes:episodeType>`,
      ...(ep.episodeNumber !== undefined ? [`      <itunes:episode>${ep.episodeNumber}</itunes:episode>`] : []),
      ...(ep.season !== undefined ? [`      <itunes:season>${ep.season}</itunes:season>`] : []),
      ...(audioUrl ? [`      <enclosure url="${escapeXml(audioUrl)}" length="${audioSize}" type="${escapeXml(audioMime)}" />`] : []),
      "    </item>",
    ];
    items.push(lines.join("\n"));
  }

  if (draft && !episodes.some((ep) => ep.key === draft.id)) {
    const slug = `ep-${draft.episodeNumber || 1}-${draft.id}`;
    const ext = draft.lastExport?.format ?? draft.export.format ?? "wav";
    const audioMime = ext === "mp3" ? "audio/mpeg" : ext === "m4a" ? "audio/mp4" : "audio/wav";
    const audioUrl = base ? `${base}/episodes/${slug}.${ext}` : "";
    const durationSec = Math.round((draft.lastExport?.durationMs ?? episodeLength(draft.clips)) / 1000);
    const size = draft.lastExport?.size ?? 0;
    const lines = [
      "    <item>",
      `      <title>${escapeXml(draft.title || "Untitled Episode")}</title>`,
      `      <description>${escapeXml(draft.about)}</description>`,
      `      <guid isPermaLink="false">${escapeXml(draft.id)}</guid>`,
      `      <pubDate>${formatRfc2822(draft.updatedAt)}</pubDate>`,
      `      <itunes:duration>${formatDuration(durationSec)}</itunes:duration>`,
      ...(draft.episodeNumber > 0 ? [`      <itunes:episode>${draft.episodeNumber}</itunes:episode>`] : []),
      ...(audioUrl ? [`      <enclosure url="${escapeXml(audioUrl)}" length="${size}" type="${escapeXml(audioMime)}" />`] : []),
      ...(base
        ? [`      <podcast:chapters url="${escapeXml(`${base}/episodes/${slug}-chapters.json`)}" type="application/json+chapters" />`]
        : []),
      ...(base ? [`      <podcast:transcript url="${escapeXml(`${base}/episodes/${slug}.vtt`)}" type="text/vtt" />`] : []),
      "    </item>",
    ];
    items.unshift(lines.join("\n"));
  }

  const head = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    "  <channel>",
    `    <title>${escapeXml(title)}</title>`,
    `    <description>${escapeXml(about)}</description>`,
    `    <language>${escapeXml(lang)}</language>`,
    `    <podcast:guid>${escapeXml(guid)}</podcast:guid>`,
    `    <itunes:explicit>${explicit}</itunes:explicit>`,
    `    <itunes:category text="${escapeXml(category)}" />`,
    ...(author ? [`    <itunes:author>${escapeXml(author)}</itunes:author>`] : []),
    ...(email
      ? [
          `    <itunes:owner><itunes:name>${escapeXml(author || title)}</itunes:name><itunes:email>${escapeXml(email)}</itunes:email></itunes:owner>`,
        ]
      : []),
    ...(feedUrl ? [`    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`] : []),
    ...(show?.appleVerify ? [`    <podcast:txt purpose="applepodcastsverify">${escapeXml(show.appleVerify)}</podcast:txt>`] : []),
  ];

  return [...head, ...items, "  </channel>", "</rss>", ""].join("\n");
}
