import { type Manuscript, type ManuscriptPara, normalizeManuscriptInline } from "@pol/app-kit";
import { cleanDownloadStem } from "./tape.ts";

interface TextRun {
  readonly at: number;
  readonly text: string;
  readonly bold: boolean;
}

interface ManuscriptGroup {
  readonly kind: "points" | "steps" | "one";
  readonly items: readonly ManuscriptPara[];
}

function textRuns(p: Pick<ManuscriptPara, "text" | "marks">, from = 0, to = p.text.length): readonly TextRun[] {
  const out: TextRun[] = [];
  let at = from;
  const push = (end: number, bold: boolean): void => {
    if (end > at) out.push({ at, text: p.text.slice(at, end), bold });
    at = end;
  };
  for (const [start, end] of p.marks ?? []) {
    if (end <= from || start >= to) continue;
    push(Math.max(start, from), false);
    push(Math.min(end, to), true);
  }
  push(to, false);
  return out;
}

export function linkedRuns(p: ManuscriptPara) {
  const parts: { at: number; href?: string; runs: readonly TextRun[] }[] = [];
  const line = p.links?.length ? normalizeManuscriptInline(p.text, p.marks, p.links) : p;
  let at = 0;
  for (const { start, end, href } of line.links ?? []) {
    if (start < at || end <= start || end > line.text.length) continue;
    if (start > at) parts.push({ at, runs: textRuns(line, at, start) });
    parts.push({ at: start, href, runs: textRuns(line, start, end) });
    at = end;
  }
  if (at < line.text.length) parts.push({ at, runs: textRuns(line, at) });
  return parts;
}

export function manuscriptGroups(paragraphs: readonly ManuscriptPara[]): readonly ManuscriptGroup[] {
  const out: { kind: ManuscriptGroup["kind"]; items: ManuscriptPara[] }[] = [];
  for (const p of paragraphs) {
    const kind = p.kind === "point" ? "points" : p.kind === "step" ? "steps" : "one";
    const last = out.at(-1);
    if (kind !== "one" && last?.kind === kind) last.items.push(p);
    else out.push({ kind, items: [p] });
  }
  return out;
}

const ESC: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ESC[c] ?? c);

const STYLE =
  "body{font:17px/1.8 system-ui,-apple-system,sans-serif;max-width:680px;margin:40px auto;padding:0 20px;color:#1a1a1a}" +
  "h1{font-size:34px;line-height:1.25;margin:0 0 16px}h2{font-size:23px;line-height:1.35;margin:44px 0 14px}h3{font-size:18px;margin:28px 0 10px}" +
  ".lead{font-size:18px;color:#5c5c5c;margin:0 0 32px}p{margin:0 0 1em}ul,ol{margin:0 0 1em;padding-left:1.4em}li{margin:0 0 .5em}" +
  "blockquote{margin:24px 0;padding-left:18px;border-left:3px solid #ccc}cite{display:block;font-style:normal;font-size:14px;color:#666}" +
  "figure{margin:28px 0}img{display:block;width:100%;height:auto;border:1px solid #ddd;border-radius:6px}" +
  "figcaption{margin-top:8px;font-size:13px;color:#666}.note{font-size:14px;color:#666}" +
  "@media print{body{margin:0 auto}figure,blockquote{break-inside:avoid}}";

const runsHtml = (p: ManuscriptPara): string =>
  linkedRuns(p)
    .map(({ href, runs }) => {
      const html = runs.map((r) => (r.bold ? `<strong>${esc(r.text)}</strong>` : esc(r.text))).join("");
      return href ? `<a href="${esc(href)}">${html}</a>` : html;
    })
    .join("");

export const DIRECT_RASL_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

function resolveExportSrc(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (/^(?:https?:|data:|blob:|\/|\.)/i.test(trimmed)) return trimmed;
  if (DIRECT_RASL_CID.test(trimmed)) return `/.well-known/rasl/${trimmed}`;
  return trimmed;
}

function figureExportSrc(p: ManuscriptPara, slides: ReadonlyMap<number, string>, photos?: ReadonlyMap<string, string>): string | undefined {
  if (p.photo) {
    const byPhoto = photos?.get(p.photo);
    if (byPhoto) return resolveExportSrc(byPhoto);
    if (photos) return;
  }
  if (p.cid) {
    const byCid = photos?.get(p.cid);
    return resolveExportSrc(byCid ?? p.cid);
  }
  if (p.photo && DIRECT_RASL_CID.test(p.photo)) {
    return `/.well-known/rasl/${p.photo}`;
  }
  return resolveExportSrc(slides.get(p.slide ?? 0));
}

function blockHtml(p: ManuscriptPara, slides: ReadonlyMap<number, string>, photos?: ReadonlyMap<string, string>): string {
  switch (p.kind) {
    case "sub":
      return `<h3>${runsHtml(p)}</h3>`;
    case "quote":
      return `<blockquote><p>${runsHtml(p)}</p>${p.cite ? `<cite>${esc(p.cite)}</cite>` : ""}</blockquote>`;
    case "figure": {
      const pic = figureExportSrc(p, slides, photos);
      if (!pic) return "";
      const cap = p.text.trim();
      const alt = (p.alt ?? "").trim() || cap;
      return `<figure><img src="${esc(pic)}" alt="${esc(alt)}">${cap ? `<figcaption>${esc(cap)}</figcaption>` : ""}</figure>`;
    }
    case "note":
      return `<p class="note">${runsHtml(p)}</p>`;
    default:
      return `<p>${runsHtml(p)}</p>`;
  }
}

export function articleHtml(
  fallbackTitle: string,
  lang: string,
  article: Manuscript,
  slides: ReadonlyMap<number, string>,
  photos?: ReadonlyMap<string, string>,
  cover?: string,
): string {
  const title = article.title ?? fallbackTitle;
  const inlineSrcs = new Set<string>();
  for (const sec of article.sections) {
    for (const p of sec.paragraphs) {
      if (p.kind !== "figure") continue;
      const src = figureExportSrc(p, slides, photos);
      if (src) inlineSrcs.add(src);
    }
  }
  const coverSrc = resolveExportSrc(cover ?? photos?.get("cover"));
  const body: string[] = [`<h1>${esc(title)}</h1>`];
  if (coverSrc && !inlineSrcs.has(coverSrc)) {
    body.push(`<figure class="cover"><img src="${esc(coverSrc)}" alt="${esc(title)}"></figure>`);
  }
  if (article.lead) body.push(`<p class="lead">${esc(article.lead)}</p>`);
  for (const sec of article.sections) {
    if (sec.title) body.push(`<h2>${esc(sec.title)}</h2>`);
    for (const group of manuscriptGroups(sec.paragraphs)) {
      const tag = group.kind === "points" ? "ul" : "ol";
      if (group.kind === "one") body.push(...group.items.map((p) => blockHtml(p, slides, photos)).filter((x) => x !== ""));
      else body.push(`<${tag}>${group.items.map((p) => `<li>${runsHtml(p)}</li>`).join("")}</${tag}>`);
    }
  }
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style>`;
  return `<!doctype html>\n<html${lang ? ` lang="${esc(lang)}"` : ""}><head>${head}</head><body>\n${body.join("\n")}\n</body></html>\n`;
}

export const articleFileName = (title: string): string => `${cleanDownloadStem(title, "recap")}.html`;
