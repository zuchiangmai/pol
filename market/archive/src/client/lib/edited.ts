import type { ArcArticle } from "../../model.ts";
import { cleanDownloadStem } from "./tape.ts";

const ESC: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" };
const esc = (s: string): string => s.replace(/[&<>"]/g, (c) => ESC[c] ?? c);

const STYLE =
  "body{font:17px/1.75 system-ui,-apple-system,sans-serif;max-width:720px;margin:40px auto;padding:0 20px;color:#1a1a1a}" +
  "h1{font-size:28px;line-height:1.3;margin:0 0 32px}figure{margin:40px 0 16px}" +
  "img{display:block;width:100%;height:auto;border:1px solid #ddd;border-radius:6px}" +
  "figcaption{margin-top:6px;font-size:13px;color:#666}p{margin:0 0 1em}" +
  "@media print{body{margin:0 auto}figure{break-inside:avoid}}";

/**
 * An edited transcript as one HTML page that opens on any device and prints to PDF: the title, then for each slide its
 * picture (when `slides` has one, as a data URL) and caption, and the paragraphs said over it.
 */
export function articleHtml(
  title: string,
  lang: string,
  article: ArcArticle,
  slides: ReadonlyMap<number, string>,
  caption: (page: number) => string,
): string {
  const body: string[] = [`<h1>${esc(title)}</h1>`];
  for (const sec of article.sections) {
    if (sec.slide > 0) {
      const pic = slides.get(sec.slide);
      const img = pic ? `<img src="${esc(pic)}" alt="${esc(caption(sec.slide))}">` : "";
      body.push(`<figure>${img}<figcaption>${esc(caption(sec.slide))}</figcaption></figure>`);
    }
    for (const p of sec.paragraphs) body.push(`<p>${esc(p.text)}</p>`);
  }
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style>`;
  return `<!doctype html>\n<html${lang ? ` lang="${esc(lang)}"` : ""}><head>${head}</head><body>\n${body.join("\n")}\n</body></html>\n`;
}

/** The file name an edited transcript downloads as. */
export const articleFileName = (title: string): string => `${cleanDownloadStem(title, "transcript")}.html`;
