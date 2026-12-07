import type { EpisodeDraft, PodcastShow, PublishedEpisode } from "@pol-market/podcast";

function escapeXml(raw: string): string {
  return raw.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(rem)}`;
}

function subtitleTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const milli = safe % 1000;
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(h)}:${two(m)}:${two(s)}.${String(milli).padStart(3, "0")}`;
}

function compileChaptersJson(draft: EpisodeDraft): string {
  const chapters: { readonly startTime: number; readonly title: string }[] = [];
  let epAt = 0;
  for (const clip of draft.clips) {
    for (const ch of draft.chapters) {
      if (ch.session === clip.session && ch.atMs >= clip.fromMs && ch.atMs < clip.toMs) {
        chapters.push({
          startTime: Math.max(0, Math.round((epAt + (ch.atMs - clip.fromMs)) / 1000)),
          title: ch.title || "Chapter",
        });
      }
    }
    epAt += Math.max(0, clip.toMs - clip.fromMs);
  }
  return JSON.stringify({ version: "1.2.0", chapters });
}

function compileVtt(draft: EpisodeDraft): string {
  const segs = draft.transcript?.segs ?? [];
  if (segs.length === 0 || draft.clips.length === 0) return "WEBVTT\n";
  const speakers = draft.transcript?.speakers ?? {};
  const blocks: string[] = [];
  const arrow = "--" + ">";
  let epAt = 0;
  for (const clip of draft.clips) {
    for (const seg of segs) {
      if (seg.session !== clip.session) continue;
      const a = Math.max(clip.fromMs, seg.fromMs);
      const b = Math.min(clip.toMs, seg.toMs);
      if (b - a < 20) continue;
      const text = seg.text.trim();
      if (!text) continue;
      const label = speakers[seg.speaker]?.trim() || "";
      const body = label ? `<v ${label.replaceAll(">", "")}>${text}` : text;
      blocks.push(`${subtitleTime(epAt + (a - clip.fromMs))} ${arrow} ${subtitleTime(epAt + (b - clip.fromMs))}\n${body}`);
    }
    epAt += Math.max(0, clip.toMs - clip.fromMs);
  }
  return blocks.length === 0 ? "WEBVTT\n" : `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}

export function compileR2Bundle(options: {
  readonly baseUrl: string;
  readonly show: PodcastShow | null;
  readonly episodes: readonly PublishedEpisode[];
  readonly draft?: EpisodeDraft;
  readonly slug: string;
  readonly audioKey: string;
  readonly audioMime: string;
  readonly audioSize: number;
  readonly durationSec: number;
  readonly title?: string;
  readonly nowMs: number;
}): { readonly feedXml: string; readonly chaptersJson: string; readonly transcriptVtt: string } {
  const { show, episodes, draft, slug, audioKey, audioMime, audioSize, durationSec, nowMs } = options;
  const base = options.baseUrl.replace(/\/+$/, "");
  const title = show?.title || options.title || draft?.title || "Podcast";
  const about = show?.about || draft?.about || title;
  const lang = show?.lang || "en";
  const author = show?.author || "";
  const category = show?.category || "Technology";
  const explicit = show?.explicit ? "true" : "false";
  const guid = show?.guid || "podcast";
  const feedUrl = `${base}/feed.xml`;
  const audioUrl = `${base}/${audioKey}`;
  const chaptersUrl = `${base}/episodes/${slug}-chapters.json`;
  const vttUrl = `${base}/episodes/${slug}.vtt`;

  const epTitle = options.title || draft?.title || "Untitled Episode";
  const epAbout = draft?.about || "";
  const epId = draft?.id || slug;
  const epDate = new Date(draft?.updatedAt ?? nowMs).toUTCString();

  const items: string[] = [
    [
      "    <item>",
      `      <title>${escapeXml(epTitle)}</title>`,
      `      <description>${escapeXml(epAbout)}</description>`,
      `      <guid isPermaLink="false">${escapeXml(epId)}</guid>`,
      `      <pubDate>${epDate}</pubDate>`,
      `      <itunes:duration>${formatDuration(durationSec)}</itunes:duration>`,
      ...(draft && draft.episodeNumber > 0 ? [`      <itunes:episode>${draft.episodeNumber}</itunes:episode>`] : []),
      `      <enclosure url="${escapeXml(audioUrl)}" length="${audioSize}" type="${escapeXml(audioMime)}" />`,
      `      <podcast:chapters url="${escapeXml(chaptersUrl)}" type="application/json+chapters" />`,
      `      <podcast:transcript url="${escapeXml(vttUrl)}" type="text/vtt" />`,
      "    </item>",
    ].join("\n"),
  ];

  for (const ep of episodes) {
    if (ep.key === epId) continue;
    const epAudio = ep.audioUrl || `${base}/episodes/${ep.key}.mp3`;
    items.push(
      [
        "    <item>",
        `      <title>${escapeXml(ep.title)}</title>`,
        `      <description>${escapeXml(ep.about)}</description>`,
        `      <guid isPermaLink="false">${escapeXml(ep.key)}</guid>`,
        `      <pubDate>${new Date(ep.at).toUTCString()}</pubDate>`,
        `      <itunes:duration>${formatDuration(ep.durationSec)}</itunes:duration>`,
        `      <enclosure url="${escapeXml(epAudio)}" length="${ep.file?.size ?? 0}" type="${escapeXml(ep.file?.mime || "audio/mpeg")}" />`,
        "    </item>",
      ].join("\n"),
    );
  }

  const feedXml = [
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
    `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`,
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");

  return {
    feedXml,
    chaptersJson: draft ? compileChaptersJson(draft) : '{"version":"1.2.0","chapters":[]}',
    transcriptVtt: draft ? compileVtt(draft) : "WEBVTT\n",
  };
}
