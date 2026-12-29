import type { DeliveredArticle } from "./article-delivery.ts";
import { escapeHtml as esc, renderManuscriptBlocksHtml } from "./seo.ts";

interface Language {
  readonly lang: string;
  readonly path: string;
}

export function renderReader({
  imageUrl,
  release,
  title,
  byline,
  related,
  lang,
  path,
  event,
  languages,
  photos,
  slides,
}: {
  readonly imageUrl: (cid: string) => string;
  readonly release: DeliveredArticle;
  readonly title: string;
  readonly byline: string;
  readonly related: string;
  readonly lang: string;
  readonly path: string;
  readonly event: { readonly title: string; readonly path: string } | undefined;
  readonly languages: readonly Language[];
  readonly photos: ReadonlyMap<string, string>;
  readonly slides: ReadonlyMap<number, string>;
}): string {
  const { manuscript, cover, images } = release;
  const labels = new Intl.DisplayNames(["en"], { type: "language" });
  let index = 0;
  const figure = (cid: string, alt: string, caption: string, isCover = false) => {
    const size = images.get(cid);
    if (!size) throw new Error("Unverified article image");
    const position = index++;
    const priority = position === 0 ? ' fetchpriority="high"' : "";
    const eager = position === 0 || (cover && position === 1);
    const src = esc(imageUrl(cid));
    const download = `<a download href="${src}" aria-label="Download image" title="Download image"><svg aria-hidden="true" viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5"/></svg></a>`;
    return `<figure data-index="${position}"${isCover ? ' data-cover="true"' : ""}><div class="frame" style="aspect-ratio:${size.w}/${size.h}"><img src="${src}" width="${size.w}" height="${size.h}" alt="${esc(alt || caption || title)}" loading="${eager ? "eager" : "lazy"}"${priority} decoding="async">${download}<span class="loading" aria-hidden="true">Loading…</span><div class="issue" hidden><span role="status">Image unavailable</span>${alt && !caption ? `<small>${esc(alt)}</small>` : ""}<button type="button">Try Again</button></div></div>${caption ? `<figcaption>${esc(caption)}</figcaption>` : ""}</figure>`;
  };
  const heading = `<h1>${esc(title)}</h1>${manuscript.subtitle ? `<p>${esc(manuscript.subtitle)}</p>` : ""}${byline ? `<div class="byline">${byline}</div>` : ""}${cover ? figure(cover, title, "", true) : ""}${manuscript.lead ? `<p>${esc(manuscript.lead)}</p>` : ""}`;
  const sections = manuscript.sections
    .map(
      (s, i) =>
        `<section id="part-${i}">${renderManuscriptBlocksHtml({ sections: [s] }, { photoCids: photos, slideCids: slides, figure })}</section>`,
    )
    .join("");
  const contents = manuscript.sections.map((s, i) => (s.title ? `<a href="#part-${i}">${esc(s.title)}</a>` : "")).join("");
  const languageOptions = languages
    .map((l) => {
      let name = l.lang;
      try {
        name = new Intl.DisplayNames([l.lang], { type: "language" }).of(l.lang) ?? labels.of(l.lang) ?? l.lang;
      } catch {}
      return `<a href="${esc(l.path)}" hreflang="${esc(l.lang)}"${l.path === path ? ' aria-current="page"' : ""}>${esc(name)}</a>`;
    })
    .join("");
  const menu =
    languages.length > 1
      ? `<details class="languages"><summary aria-label="Language">${esc(lang)} ▾</summary><nav>${languageOptions}</nav></details>`
      : "";
  const full = `${path}${path.includes("?") ? "&" : "?"}full=1`;
  const toolbar = `<header><a class="home" href="${esc(event?.path ?? "/archive")}"><span aria-hidden="true">‹</span><b>${esc(event?.title ?? "Archive")}</b></a><div class="actions">${menu}<a href="${esc(full)}">Open in Archive</a></div></header>`;
  const nav = contents ? `<aside><nav aria-label="Contents"><div>Contents</div>${contents}</nav></aside>` : "";
  const mobile = contents ? `<details><summary>Contents</summary><nav>${contents}</nav></details>` : "";
  return `${toolbar}<main>${nav}<article data-archive-body="${esc(release.ref.cid)}" lang="${esc(lang)}">${mobile}${heading}${sections}<footer>${related}</footer></article></main>`;
}
