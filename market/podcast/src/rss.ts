// Pure deterministic compilers for Podcasting 2.0 RSS (`feed.xml`), JSON
// Chapters 1.2 (`chapters.json`), WebVTT speaker-tagged captions (`.vtt`), and
// platform-specific Shownotes dialects (Xiaoyuzhou, Ximalaya/NetEase sanitized
// plain text, and WeChat dialogue essay). Safe inside SES compartments.

import { sha256, toHex, utf8 } from "@pol/zu";
import type { ChapterItem, CompiledFeedArtifacts, EpisodeDraft, PodcastShow, PublishedEpisode, TranscriptUnit } from "./model.ts";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** Formats epoch milliseconds as RFC 2822 UTC date required by RSS `<pubDate>`. */
export function formatRfc2822(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number): string => String(n).padStart(2, "0");
  const dayName = WEEKDAYS[d.getUTCDay()] ?? "Mon";
  const monthName = MONTHS[d.getUTCMonth()] ?? "Jan";
  return `${dayName}, ${pad(d.getUTCDate())} ${monthName} ${d.getUTCFullYear()} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0000`;
}

/** Formats milliseconds as `MM:SS` (or `HH:MM:SS` over an hour) for chapter jump links. */
export function formatStamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (n: number): string => String(n).padStart(2, "0");
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function formatVttTime(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  const h = Math.floor(safe / 3_600_000);
  const m = Math.floor((safe % 3_600_000) / 60_000);
  const s = Math.floor((safe % 60_000) / 1000);
  const milli = safe % 1000;
  const pad = (n: number, len = 2): string => String(n).padStart(len, "0");
  return `${pad(h)}:${pad(m)}:${pad(s)}.${pad(milli, 3)}`;
}

/** Strips illegal XML control characters and escapes entities. */
export function escapeXml(raw: string): string {
  let cleaned = "";
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code === 0x09 || code === 0x0a || code === 0x0d || code >= 0x20) cleaned += raw[i];
  }
  return cleaned
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

/** Deterministic UUIDv5-shaped identifier derived from show reference for `<podcast:guid>`. */
export function derivePodcastGuid(seed: string): string {
  const hex = toHex(sha256(utf8(`pol-podcast-guid:${seed}`)));
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Podcasting 2.0 JSON Chapters v1.2.0 payload. */
export function compileChaptersJson(chapters: readonly ChapterItem[]): string {
  const sorted = [...chapters].sort((a, b) => a.startMs - b.startMs);
  return JSON.stringify(
    {
      version: "1.2.0",
      chapters: sorted.map((c) => ({
        startTime: Math.max(0, Math.round(c.startMs / 1000)),
        title: c.title,
        ...(c.url ? { url: c.url } : {}),
      })),
    },
    null,
    2,
  );
}

/** WebVTT captions with `<v Speaker>` voice spans over kept (non-cut) transcript units. */
export function compileWebVtt(units: readonly TranscriptUnit[]): string {
  const kept = units.filter((u) => !u.cut && u.text.trim().length > 0);
  const lines: string[] = ["WEBVTT", ""];
  let cursorMs = 0;
  for (const u of kept) {
    const dur = Math.max(400, u.endMs - u.startMs);
    const start = cursorMs;
    const end = cursorMs + dur;
    cursorMs = end;
    const arrow = ["-", "-", ">"].join("");
    lines.push(`${formatVttTime(start)} ${arrow} ${formatVttTime(end)}`);
    const speaker = u.speaker.trim() || "Speaker";
    lines.push(`<v ${speaker.replaceAll(">", "")}>${u.text.trim()}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** Expands `{{章节}}` or `{{chapters}}` placeholders for Xiaoyuzhou clickable timestamps. */
export function compileXiaoyuzhouNotes(draft: EpisodeDraft): string {
  const sorted = [...draft.chapters].sort((a, b) => a.startMs - b.startMs);
  const chapterBlock = sorted.map((c) => `${formatStamp(c.startMs)} ${c.title}`).join("\n");
  const base = draft.about.trim();
  const hasToken = base.includes("{{章节}}") || base.includes("{{chapters}}");
  let out = base.replaceAll("{{章节}}", chapterBlock).replaceAll("{{chapters}}", chapterBlock);
  if (!hasToken && chapterBlock) {
    out = out ? `${out}\n\n【时间轴】\n${chapterBlock}` : `【时间轴】\n${chapterBlock}`;
  }
  if (draft.guests.length > 0) {
    out += `\n\n嘉宾：${draft.guests.join("、")}`;
  }
  return out.trim();
}

/** Strips external URLs, Markdown link targets, and HTML tags for Ximalaya / NetEase Cloud Music portals. */
export function compileCleanPlainNotes(draft: EpisodeDraft): string {
  const raw = compileXiaoyuzhouNotes(draft);
  return raw
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "")
    .replace(/<[^>]+>/g, "")
    .replace(/^>\s*/gm, "「")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Compiles an edited clean dialogue article grouped by chapters for WeChat / newsletters. */
export function compileWechatArticle(draft: EpisodeDraft): string {
  const kept = draft.units.filter((u) => !u.cut && u.text.trim().length > 0);
  const sortedChaps = [...draft.chapters].sort((a, b) => a.startMs - b.startMs);
  const parts: string[] = [`# ${draft.title}`, ""];
  if (draft.about.trim()) {
    parts.push(draft.about.replaceAll("{{章节}}", "").replaceAll("{{chapters}}", "").trim(), "");
  }
  if (kept.length === 0) return parts.join("\n").trim();

  let chapPtr = 0;
  let lastSpeaker = "";
  let buffer = "";
  const flush = (): void => {
    if (buffer.trim()) {
      parts.push(`**${lastSpeaker}**：${buffer.trim()}`, "");
      buffer = "";
    }
  };

  for (const u of kept) {
    while (chapPtr < sortedChaps.length && (sortedChaps[chapPtr]?.startMs ?? 0) <= u.startMs) {
      flush();
      const ch = sortedChaps[chapPtr];
      if (ch) parts.push(`## ${ch.title}`, "");
      chapPtr++;
    }
    if (u.speaker !== lastSpeaker) {
      flush();
      lastSpeaker = u.speaker;
    }
    buffer += u.text;
  }
  flush();
  return parts.join("\n").trim();
}

/** Builds a standards-compliant RSS 2.0 + iTunes + Podcasting 2.0 XML feed. */
export function compileFeedXml(options: {
  readonly show: PodcastShow | null;
  readonly episodes: readonly PublishedEpisode[];
  readonly activeDraft?: EpisodeDraft;
  readonly baseUrl: string;
  readonly now: number;
}): string {
  const base = options.baseUrl.replace(/\/+$/, "") || "https://podcast.example.org";
  const showTitle = options.show?.title || "独立播客";
  const showAbout = options.show?.about || showTitle;
  const showAuthor = options.show?.author || "Creator";
  const showLang = options.show?.lang || "zh-CN";
  const showCat = options.show?.category || "Technology";
  const explicit = options.show?.explicit ? "true" : "false";
  const guid = options.show?.guid || derivePodcastGuid(options.show?.ref || showTitle);
  const coverUrl = options.show?.cover ? `${base}/${options.show.cover.path.replace(/^\/+/, "")}` : `${base}/cover.jpg`;

  const itemsXml: string[] = [];

  if (options.activeDraft) {
    const d = options.activeDraft;
    const slug = `ep-${d.episodeNumber || 1}-${d.id}`;
    const desc = compileXiaoyuzhouNotes(d);
    const durSec = Math.max(
      1,
      Math.round(d.units.filter((u) => !u.cut).reduce((sum, u) => sum + Math.max(0, u.endMs - u.startMs), 0) / 1000),
    );
    const personTags = d.guests.map((g) => `      <podcast:person role="guest">${escapeXml(g)}</podcast:person>`).join("\n");
    itemsXml.push(`    <item>
      <title>${escapeXml(d.title)}</title>
      <guid isPermaLink="false">${escapeXml(d.publishedKey || d.id)}</guid>
      <pubDate>${formatRfc2822(d.scheduledAt ?? options.now)}</pubDate>
      <description>${escapeXml(desc)}</description>
      <enclosure url="${escapeXml(`${base}/episodes/${slug}.wav`)}" length="${durSec * 32000}" type="audio/wav" />
      <itunes:duration>${durSec}</itunes:duration>
      <itunes:season>${d.season}</itunes:season>
      <itunes:episode>${d.episodeNumber}</itunes:episode>
      <itunes:episodeType>${d.kind}</itunes:episodeType>
      <podcast:chapters url="${escapeXml(`${base}/episodes/${slug}-chapters.json`)}" type="application/json+chapters" />
      <podcast:transcript url="${escapeXml(`${base}/episodes/${slug}.vtt`)}" type="text/vtt" />${personTags ? `\n${personTags}` : ""}
    </item>`);
  }

  for (const ep of options.episodes) {
    if (options.activeDraft?.publishedKey === ep.key) continue;
    const audioHref = ep.audioUrl || (ep.file ? `${base}/${ep.file.path.replace(/^\/+/, "")}` : `${base}/episodes/${ep.key}.mp3`);
    const mime = ep.file?.mime || "audio/mpeg";
    const size = ep.file?.size || Math.max(1024, ep.durationSec * 16000);
    itemsXml.push(`    <item>
      <title>${escapeXml(ep.title)}</title>
      <guid isPermaLink="false">${escapeXml(ep.key)}</guid>
      <pubDate>${formatRfc2822(ep.at)}</pubDate>
      <description>${escapeXml(ep.about)}</description>
      <enclosure url="${escapeXml(audioHref)}" length="${size}" type="${escapeXml(mime)}" />
      <itunes:duration>${ep.durationSec}</itunes:duration>
      <itunes:episodeType>${ep.kind}</itunes:episodeType>
    </item>`);
  }

  const emailBlock = options.show?.email
    ? `\n    <itunes:owner>\n      <itunes:name>${escapeXml(showAuthor)}</itunes:name>\n      <itunes:email>${escapeXml(options.show.email)}</itunes:email>\n    </itunes:owner>`
    : "";
  const verifyBlock = options.show?.appleVerify
    ? `\n    <podcast:txt purpose="applepodcastsverify">${escapeXml(options.show.appleVerify)}</podcast:txt>`
    : "";

  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>${escapeXml(showTitle)}</title>
    <link>${escapeXml(base)}</link>
    <language>${escapeXml(showLang)}</language>
    <description>${escapeXml(showAbout)}</description>
    <itunes:author>${escapeXml(showAuthor)}</itunes:author>
    <itunes:explicit>${explicit}</itunes:explicit>
    <itunes:image href="${escapeXml(coverUrl)}" />
    <itunes:category text="${escapeXml(showCat)}" />
    <podcast:guid>${escapeXml(guid)}</podcast:guid>
    <podcast:locked>yes</podcast:locked>${emailBlock}${verifyBlock}
${itemsXml.join("\n")}
  </channel>
</rss>
`;
}

export function compileAllArtifacts(options: {
  readonly show: PodcastShow | null;
  readonly episodes: readonly PublishedEpisode[];
  readonly draft: EpisodeDraft;
  readonly baseUrl: string;
  readonly now: number;
}): CompiledFeedArtifacts {
  return {
    feedXml: compileFeedXml({
      show: options.show,
      episodes: options.episodes,
      activeDraft: options.draft,
      baseUrl: options.baseUrl,
      now: options.now,
    }),
    chaptersJson: compileChaptersJson(options.draft.chapters),
    transcriptVtt: compileWebVtt(options.draft.units),
    xiaoyuzhouNotes: compileXiaoyuzhouNotes(options.draft),
    cleanPlainNotes: compileCleanPlainNotes(options.draft),
    wechatArticle: compileWechatArticle(options.draft),
  };
}
