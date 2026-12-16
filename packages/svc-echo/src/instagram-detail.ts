import { asObject } from "@pol/svc-kit";
import type { MetricEntry, NormalizedCandidate, ParsedTarget } from "./normalize.ts";

const shortcode = /^[A-Za-z0-9_-]{5,24}$/;
const username = /^[A-Za-z0-9._]{1,30}$/;

function* objects(value: unknown, depth: number): Iterable<Record<string, unknown>> {
  if (depth > 48) return;
  if (Array.isArray(value)) {
    for (const item of value) yield* objects(item, depth + 1);
    return;
  }
  const row = asObject(value);
  if (!row) return;
  yield row;
  for (const item of Object.values(row)) {
    if (item && typeof item === "object") yield* objects(item, depth + 1);
  }
}

export function* instagramObjects(html: string): Iterable<Record<string, unknown>> {
  const page = html.slice(0, 4_194_304);
  const scripts = /<script\b[^>]*\btype=["']application\/json["'][^>]*>/gi;
  for (let match = scripts.exec(page); match; match = scripts.exec(page)) {
    const end = page.indexOf("</script>", scripts.lastIndex);
    if (end < 0) return;
    const json = page.slice(scripts.lastIndex, end);
    scripts.lastIndex = end + 9;
    let root: unknown;
    try {
      root = JSON.parse(json);
    } catch {
      continue;
    }
    yield* objects(root, 0);
  }
}

function count(raw: unknown): number | undefined {
  const n = typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : raw;
  return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function counters(likes: unknown, comments: unknown) {
  const metrics: MetricEntry[] = [];
  const like = count(likes);
  const reply = count(comments);
  if (like !== undefined) metrics.push({ kind: "like", count: like });
  if (reply !== undefined) metrics.push({ kind: "reply", count: reply });
  return metrics.length ? { metrics } : {};
}

function captionFields(raw: unknown) {
  if (typeof raw !== "string" || !raw.trim()) return {};
  const text = raw.trim();
  return { title: text.split("\n", 1)[0]?.slice(0, 160) ?? "", text: text.slice(0, 360) };
}

export function instagramCode(row: Record<string, unknown>): string | undefined {
  const code = row.code ?? row.shortcode;
  return typeof code === "string" && shortcode.test(code) ? code : undefined;
}

function publicationTime(raw: unknown) {
  const value = count(raw);
  if (value) return value < 10_000_000_000 ? value * 1000 : value;
  if (typeof raw !== "string" || !/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/i.test(raw)) return;
  const at = Date.parse(raw);
  return Number.isFinite(at) && at > 0 ? at : undefined;
}

export function instagramMediaCandidate(raw: unknown): NormalizedCandidate | undefined {
  const row = asObject(raw);
  if (!row) return;
  const code = instagramCode(row);
  const user = asObject(row.user) ?? asObject(row.owner);
  if (!code || !user || user.is_private === true || user.is_unpublished === true) return;
  const author = user.username;
  if (typeof author !== "string" || !username.test(author)) return;
  const pk = user.pk ?? user.id;
  const authorId = typeof pk === "string" && /^\d{1,32}$/.test(pk) ? pk : count(pk)?.toString();
  const at = publicationTime(row.taken_at ?? row.taken_at_timestamp);
  const hidden = row.like_and_view_counts_disabled === true;
  const video = row.product_type === "clips" || row.is_video === true || Number(row.media_type) === 2;
  const views = hidden ? undefined : count(row.play_count ?? row.video_view_count ?? (video ? row.view_count : undefined));
  const path = video ? "reel" : "p";
  return {
    key: `ins:${code}`,
    url: `https://www.instagram.com/${path}/${code}`,
    pf: "ins",
    kind: "post",
    id: code,
    author,
    ...(authorId ? { authorId } : {}),
    ...(at !== undefined ? { at } : {}),
    ...captionFields(asObject(row.caption)?.text ?? row.caption_text ?? row.caption),
    ...counters(hidden ? undefined : row.like_count, row.comment_count),
    ...(views !== undefined ? { views } : {}),
  };
}

const entities = new Map([
  ["quot", '"'],
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["apos", "'"],
  ["nbsp", " "],
]);

function decode(s: string) {
  return s
    .replace(/&(\w+|#\d+|#x[\da-f]+);/gi, (match, name: string) => {
      if (!name.startsWith("#")) return entities.get(name) ?? match;
      const cp = Number(name.slice(1).replace(/^x/i, "0x"));
      return cp > 0 && cp <= 0x10ffff && (cp < 0xd800 || cp > 0xdfff) ? String.fromCodePoint(cp) : match;
    })
    .trim();
}

function preview(html: string, id: string) {
  const meta = new Map<string, string>();
  for (const [tag] of html.slice(0, 262_144).matchAll(/<meta\b[^>]*>/gi)) {
    const name = /\b(?:property|name)=["']([^"']+)["']/i.exec(tag)?.[1];
    const value = /\bcontent=(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    if (name && value) meta.set(name, decode(value[1] ?? value[2] ?? ""));
  }
  const canonical = /^https:\/\/(?:www\.)?instagram\.com\/(?:([a-z0-9._]{1,30})\/)?(?:p|reel)\/([a-z0-9_-]+)(?:[/?#]|$)/i.exec(
    meta.get("og:url") ?? "",
  );
  if (canonical && canonical[2] !== id) return {};
  const desc = meta.get("og:description") ?? meta.get("description") ?? "";
  const header =
    /^(?:(\d[\d,.]*[KMB]?) likes?, )?(?:(\d[\d,.]*[KMB]?) comments? - )?([a-z0-9._]{1,30}) on [a-z]+ \d{1,2}, \d{4}:\s*(.*)$/is.exec(desc);
  const author = canonical?.[1] ?? header?.[3];
  const title = meta.get("og:title");
  const text = header?.[4]?.replace(/^"|"$/g, "");
  const published = Date.parse(meta.get("article:published_time") ?? "");
  return {
    ...(author ? { author } : {}),
    ...(text ? { text: text.slice(0, 360) } : {}),
    ...(title ? { title: title.slice(0, 160) } : {}),
    ...(Number.isFinite(published) && published > 0 ? { at: published } : {}),
    ...counters(header?.[1]?.replaceAll(",", ""), header?.[2]?.replaceAll(",", "")),
  };
}

export function parseInstagramDetail(target: ParsedTarget, html: string): NormalizedCandidate {
  const { key, url, pf, id } = target;
  const base = { key, url, pf };
  if (!id) return base;
  let teaser: NormalizedCandidate | undefined;
  for (const row of instagramObjects(html)) {
    if (row.code !== id) continue;
    const item = instagramMediaCandidate(row);
    if (!item) continue;
    if (row.taken_at || row.taken_at_timestamp || item.metrics || item.views !== undefined || row.like_and_view_counts_disabled === true)
      return { ...item, url };
    teaser ??= item;
  }
  return { ...base, ...preview(html, id), ...teaser, url };
}
