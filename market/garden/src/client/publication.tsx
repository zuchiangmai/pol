import type { Manuscript, ManuscriptPara } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  CoverSnap,
  OpenedUpload,
  PublicationArticleResult,
  PublicationDirectory,
  PublicationDirectoryItem,
  Published,
  ReadPublicationArticle,
  ReadPublicationDirectory,
  SiteStyle,
} from "../model.ts";
import { styleProps } from "./site.tsx";
import type { T } from "./store.ts";

const PAGE_SIZE = 20;
const MAX_DIRECTORY_MEMORY = 32;
const DIRECT_IMAGE_CID = /^(?:baf[ky][a-z0-9_-]{6,200}|Qm[1-9A-HJ-NP-Za-km-z]{44})$/i;

interface DirectoryMemoryEntry {
  scrollTop: number;
  focusHref: string;
  pageIndex: number;
  returning: boolean;
}

const DIRECTORY_MEMORY = new Map<string, DirectoryMemoryEntry>();

function rememberDirectoryState(handle: string, patch: Partial<DirectoryMemoryEntry>): DirectoryMemoryEntry {
  const key = handle.toLowerCase();
  const prev = DIRECTORY_MEMORY.get(key) ?? { scrollTop: 0, focusHref: "", pageIndex: 0, returning: false };
  const next: DirectoryMemoryEntry = { ...prev, ...patch };
  DIRECTORY_MEMORY.delete(key);
  if (DIRECTORY_MEMORY.size >= MAX_DIRECTORY_MEMORY) {
    const oldest = DIRECTORY_MEMORY.keys().next().value;
    if (oldest !== undefined) DIRECTORY_MEMORY.delete(oldest);
  }
  DIRECTORY_MEMORY.set(key, next);
  return next;
}

function parseHexColor(raw: string | undefined): readonly [number, number, number] | undefined {
  if (!raw) return undefined;
  const clean = raw.trim();
  if (/^#[0-9a-f]{6}$/i.test(clean)) {
    return [Number.parseInt(clean.slice(1, 3), 16), Number.parseInt(clean.slice(3, 5), 16), Number.parseInt(clean.slice(5, 7), 16)];
  }
  if (/^#[0-9a-f]{3}$/i.test(clean)) {
    const r = clean[1] ?? "0";
    const g = clean[2] ?? "0";
    const b = clean[3] ?? "0";
    return [Number.parseInt(r + r, 16), Number.parseInt(g + g, 16), Number.parseInt(b + b, 16)];
  }
  return undefined;
}

function normalizeHex(raw: string | undefined): string | undefined {
  const rgb = parseHexColor(raw);
  if (!rgb) return undefined;
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  return `#${hex(rgb[0])}${hex(rgb[1])}${hex(rgb[2])}`;
}

function relativeLuminance([r, g, b]: readonly [number, number, number]): number {
  const channel = (v: number): number => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function readablePalette(
  bgRaw: string | undefined,
  inkRaw: string | undefined,
  accentRaw: string | undefined,
): { readonly bg?: string; readonly ink?: string; readonly accent?: string } {
  const bgHex = normalizeHex(bgRaw);
  const inkHex = normalizeHex(inkRaw);
  const accentHex = normalizeHex(accentRaw);
  const bgRgb = parseHexColor(bgHex);
  if (!bgRgb || !bgHex) {
    return {
      ...(inkHex ? { ink: inkHex } : {}),
      ...(accentHex ? { accent: accentHex } : {}),
    };
  }
  const lightBg = relativeLuminance(bgRgb) > 0.42;
  const inkRgb = parseHexColor(inkHex);
  const safeInk = inkRgb && inkHex && contrastRatio(bgRgb, inkRgb) >= 4.5 ? inkHex : lightBg ? "#141718" : "#f4f6f5";
  const accentRgb = parseHexColor(accentHex);
  const safeAccent =
    accentRgb && accentHex ? (contrastRatio(bgRgb, accentRgb) >= 2.8 ? accentHex : lightBg ? "#1e4885" : "#8ec0ff") : undefined;
  return {
    bg: bgHex,
    ink: safeInk,
    ...(safeAccent ? { accent: safeAccent } : {}),
  };
}

function fontFromDna(styleDna: string | undefined): SiteStyle["font"] | undefined {
  if (!styleDna) return undefined;
  if (/kai/i.test(styleDna)) return "kai";
  if (/mono|chrono|grid/i.test(styleDna)) return "mono";
  if (/serif|folio|letter|song|editorial/i.test(styleDna)) return "song";
  return "hei";
}

function publicationThemeProps(site: Published | null, upload: OpenedUpload | undefined): Record<string, unknown> {
  if (site) {
    const base = styleProps(site.style);
    const colors = site.style?.colors;
    if (!colors?.bg && !colors?.ink && !colors?.accent) {
      return Object.keys(base).length > 0 ? base : { "data-theme": "paper" };
    }
    const safe = readablePalette(colors.bg, colors.ink, colors.accent);
    const vars: Record<string, string> = {};
    if (safe.bg) vars["--c-bg"] = safe.bg;
    if (safe.ink) vars["--c-ink"] = safe.ink;
    if (safe.accent) vars["--c-accent"] = safe.accent;
    return {
      ...base,
      "data-theme": site.style?.theme || "paper",
      ...(Object.keys(vars).length > 0 ? { style: vars } : {}),
    };
  }
  const snap: CoverSnap | undefined = upload?.coverSnap;
  const font = fontFromDna(upload?.styleDna);
  const safe = snap ? readablePalette(snap.bg, snap.ink, snap.accent) : {};
  const vars: Record<string, string> = {};
  if (safe.bg) vars["--c-bg"] = safe.bg;
  if (safe.ink) vars["--c-ink"] = safe.ink;
  if (safe.accent) vars["--c-accent"] = safe.accent;
  return {
    "data-theme": "paper",
    ...(font ? { "data-font": font } : {}),
    ...(Object.keys(vars).length > 0 ? { style: vars } : {}),
  };
}

function formatDay(ts: number): string {
  try {
    return fmt.dateTime(ts, { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return new Date(ts).toISOString().slice(0, 10);
  }
}

function formatShortDay(ts: number): string {
  try {
    return fmt.dateTime(ts, { month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return new Date(ts).toISOString().slice(5, 10);
  }
}

function languageLabel(tag: string): string {
  try {
    const label = new Intl.DisplayNames([tag], { type: "language" }).of(tag);
    return label ? label : tag;
  } catch {
    return tag;
  }
}

function shouldInterceptClick(e: MouseEvent<HTMLAnchorElement>, href: string, go: ((path: string) => void) | undefined): boolean {
  if (!go || !href.startsWith("/")) return false;
  if (/^\/@[^/]+\/feed\.(?:xml|json)(?:[?#]|$)/.test(href)) return false;
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  return true;
}

function renderMarkedSegment(text: string, segStart: number, segEnd: number, marks: readonly (readonly [number, number])[]): ReactNode {
  const parts: ReactNode[] = [];
  let cursor = segStart;
  for (const [ms, me] of marks) {
    const s = Math.max(segStart, ms);
    const e = Math.min(segEnd, me);
    if (e <= s) continue;
    if (s > cursor) parts.push(<Fragment key={`t-${cursor}`}>{text.slice(cursor, s)}</Fragment>);
    parts.push(<strong key={`b-${s}`}>{text.slice(s, e)}</strong>);
    cursor = e;
  }
  if (cursor < segEnd) parts.push(<Fragment key={`t-${cursor}`}>{text.slice(cursor, segEnd)}</Fragment>);
  return parts;
}

function renderParagraphInline(para: ManuscriptPara, go: ((path: string) => void) | undefined): ReactNode {
  const marks = para.marks ?? [];
  const links = para.links ?? [];
  if (marks.length === 0 && links.length === 0) return para.text;
  const nodes: ReactNode[] = [];
  let at = 0;
  for (const link of links) {
    if (link.start > at) {
      nodes.push(<Fragment key={`seg-${at}`}>{renderMarkedSegment(para.text, at, link.start, marks)}</Fragment>);
    }
    const internal = link.href.startsWith("/");
    nodes.push(
      <a
        key={`lnk-${link.start}`}
        href={link.href}
        {...(internal ? {} : { target: "_blank", rel: "noopener noreferrer nofollow" })}
        onClick={(e) => {
          if (shouldInterceptClick(e, link.href, go)) {
            e.preventDefault();
            go?.(link.href);
          }
        }}
      >
        {renderMarkedSegment(para.text, link.start, link.end, marks)}
      </a>,
    );
    at = link.end;
  }
  if (at < para.text.length) {
    nodes.push(<Fragment key={`seg-${at}`}>{renderMarkedSegment(para.text, at, para.text.length, marks)}</Fragment>);
  }
  return nodes;
}

function PublicationFigure({
  para,
  photos,
  slides,
  useFile,
}: {
  readonly para: ManuscriptPara;
  readonly photos: Readonly<Record<string, { readonly cid: string; readonly mime: string }>>;
  readonly slides: Readonly<Record<number, { readonly cid: string; readonly mime: string }>>;
  readonly useFile: (cid: string, type: string) => string | undefined;
}): ReactNode {
  const media =
    (para.cid ? (Object.hasOwn(photos, para.cid) ? photos[para.cid] : { cid: para.cid, mime: para.mime || "image/png" }) : undefined) ??
    (para.photo
      ? Object.hasOwn(photos, para.photo)
        ? photos[para.photo]
        : DIRECT_IMAGE_CID.test(para.photo)
          ? { cid: para.photo, mime: para.mime || "image/png" }
          : undefined
      : undefined) ??
    (para.slide ? slides[para.slide] : undefined);

  const localSrc = useFile(media?.cid ?? "", media?.mime ?? "image/png");
  const src = media ? (localSrc ?? `/.well-known/rasl/${media.cid}`) : undefined;
  const caption = para.text.trim();
  const alt = (para.alt ?? "").trim() || caption;

  if (!src) {
    if (!caption) return null;
    return (
      <figure className="dr-img dr-pub-figure">
        <figcaption>{caption}</figcaption>
      </figure>
    );
  }

  return (
    <figure className="dr-img dr-pub-figure">
      <img src={src} alt={alt} loading="lazy" {...(para.w ? { width: para.w } : {})} {...(para.h ? { height: para.h } : {})} />
      {caption ? <figcaption>{caption}</figcaption> : null}
    </figure>
  );
}

function ManuscriptBlocks({
  manuscript,
  photos,
  slides,
  useFile,
  go,
}: {
  readonly manuscript: Manuscript;
  readonly photos: Readonly<Record<string, { readonly cid: string; readonly mime: string }>>;
  readonly slides: Readonly<Record<number, { readonly cid: string; readonly mime: string }>>;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly go: ((path: string) => void) | undefined;
}): ReactNode {
  const seenSections = new Map<string, number>();
  return manuscript.sections.map((section) => {
    const baseKey = `${section.slide}-${section.t}-${section.title ?? ""}`;
    const occ = (seenSections.get(baseKey) ?? 0) + 1;
    seenSections.set(baseKey, occ);
    const sectionKey = `${baseKey}-${occ}`;
    const nodes: ReactNode[] = [];
    if (section.title) {
      nodes.push(<h2 key="sec-h2">{section.title}</h2>);
    }
    for (let i = 0; i < section.paragraphs.length; i++) {
      const p = section.paragraphs[i];
      if (!p) continue;
      if (p.kind === "figure") {
        nodes.push(<PublicationFigure key={`fig-${i}`} para={p} photos={photos} slides={slides} useFile={useFile} />);
        continue;
      }
      if (p.kind === "point" || p.kind === "step") {
        const listKind = p.kind;
        const items: Array<{ readonly para: ManuscriptPara; readonly itemKey: string }> = [];
        let cur: ManuscriptPara | undefined = p;
        let j = i;
        while (cur && cur.kind === listKind) {
          items.push({ para: cur, itemKey: `li-${j}` });
          j += 1;
          cur = section.paragraphs[j];
        }
        i = j - 1;
        const listChildren = items.map(({ para, itemKey }) => <li key={itemKey}>{renderParagraphInline(para, go)}</li>);
        nodes.push(listKind === "step" ? <ol key={`ol-${i}`}>{listChildren}</ol> : <ul key={`ul-${i}`}>{listChildren}</ul>);
        continue;
      }
      if (p.kind === "sub") {
        nodes.push(<h3 key={`h3-${i}`}>{renderParagraphInline(p, go)}</h3>);
        continue;
      }
      if (p.kind === "quote") {
        nodes.push(
          <blockquote key={`q-${i}`}>
            <p>{renderParagraphInline(p, go)}</p>
            {p.cite ? <cite>{p.cite}</cite> : null}
          </blockquote>,
        );
        continue;
      }
      nodes.push(<p key={`p-${i}`}>{p.kind === "note" ? <em>{renderParagraphInline(p, go)}</em> : renderParagraphInline(p, go)}</p>);
    }
    return (
      <section key={sectionKey} className="dr-sec">
        {nodes}
      </section>
    );
  });
}

export function PublicationView({
  owner,
  handle,
  slug,
  requestedLang,
  revision,
  site,
  upload,
  siteTitle,
  siteBio,
  readPublicationDirectory,
  readPublicationArticle,
  useFile,
  copyLink,
  go,
  replace,
  gardenReturn,
  renderUnavailable,
  renderSkeleton,
  t,
}: {
  readonly owner: string;
  readonly handle: string;
  readonly slug: string | undefined;
  readonly requestedLang: string;
  readonly revision: number;
  readonly site: Published | null;
  readonly upload: OpenedUpload | undefined;
  readonly siteTitle: string;
  readonly siteBio: string;
  readonly readPublicationDirectory: ReadPublicationDirectory | undefined;
  readonly readPublicationArticle: ReadPublicationArticle | undefined;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly copyLink: ((path: string) => Promise<void>) | undefined;
  readonly go: ((path: string) => void) | undefined;
  readonly replace: ((path: string) => void) | undefined;
  readonly gardenReturn: ReactNode;
  readonly renderUnavailable: (message: string) => ReactNode;
  readonly renderSkeleton: () => ReactNode;
  readonly t: T;
}): ReactNode {
  const lowerHandle = handle.toLowerCase();
  const homeHref = `/@${lowerHandle}`;
  const directoryHref = `/@${lowerHandle}/articles`;
  const feedHref = `/@${lowerHandle}/feed.xml?scope=articles`;
  const themeAttrs = useMemo(() => publicationThemeProps(site, upload), [site, upload]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [copiedPath, setCopiedPath] = useState<string>("");

  const [pageIndex, setPageIndex] = useState<number>(() => {
    if (slug !== undefined) return 0;
    const saved = DIRECTORY_MEMORY.get(lowerHandle);
    return saved?.returning ? saved.pageIndex : 0;
  });

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    };
  }, []);

  const dirReqKey = slug === undefined ? `${owner}\0${lowerHandle}\0${revision}` : "";
  const [dirLoaded, setDirLoaded] = useState<{ readonly key: string; readonly data: PublicationDirectory | undefined } | null>(null);

  useEffect(() => {
    if (slug !== undefined || !readPublicationDirectory) return;
    let alive = true;
    readPublicationDirectory(owner).then(
      (data) => {
        if (alive) setDirLoaded({ key: dirReqKey, data });
      },
      () => {
        if (alive) setDirLoaded({ key: dirReqKey, data: undefined });
      },
    );
    return () => {
      alive = false;
    };
  }, [slug, owner, dirReqKey, readPublicationDirectory]);

  const artSlugPrefix = slug !== undefined ? `${owner}\0${lowerHandle}\0${slug}\0` : "";
  const artReqKey = slug !== undefined ? `${artSlugPrefix}${requestedLang}\0${revision}` : "";
  const [artLoaded, setArtLoaded] = useState<{ readonly key: string; readonly data: PublicationArticleResult } | null>(null);

  useEffect(() => {
    if (slug === undefined || !readPublicationArticle) return;
    let alive = true;
    readPublicationArticle(owner, lowerHandle, slug, requestedLang || undefined).then(
      (data) => {
        if (alive) setArtLoaded({ key: artReqKey, data });
      },
      () => {
        if (alive) setArtLoaded({ key: artReqKey, data: { status: "not_found" } });
      },
    );
    return () => {
      alive = false;
    };
  }, [slug, owner, lowerHandle, requestedLang, artReqKey, readPublicationArticle]);

  const exactArticle = slug !== undefined && artLoaded?.key === artReqKey ? artLoaded.data : null;
  const activeArticle =
    exactArticle ??
    (slug !== undefined && artLoaded?.key.startsWith(artSlugPrefix) && artLoaded.data.status === "ok" ? artLoaded.data : null);

  useLayoutEffect(() => {
    if (exactArticle?.status !== "ok") return;
    if (requestedLang !== "" && exactArticle.isDefaultEdition) {
      (replace ?? go)?.(exactArticle.basePath);
    }
  }, [exactArticle, requestedLang, replace, go]);

  const activeDirectory = slug === undefined && dirLoaded?.key === dirReqKey ? dirLoaded.data : null;
  const hasDirectory = activeDirectory !== null && activeDirectory !== undefined;

  useLayoutEffect(() => {
    if (slug !== undefined) {
      const existing = DIRECTORY_MEMORY.get(lowerHandle);
      if (existing && !existing.focusHref) {
        rememberDirectoryState(lowerHandle, { focusHref: `/@${lowerHandle}/articles/${slug}` });
      }
      return;
    }
    return () => {
      const cur = DIRECTORY_MEMORY.get(lowerHandle);
      const liveScroll = scrollRef.current?.scrollTop;
      if (cur || liveScroll) {
        rememberDirectoryState(lowerHandle, {
          ...(typeof liveScroll === "number" ? { scrollTop: liveScroll } : {}),
          returning: true,
        });
      }
    };
  }, [slug, lowerHandle]);

  useLayoutEffect(() => {
    if (slug !== undefined || !hasDirectory) return;
    const saved = DIRECTORY_MEMORY.get(lowerHandle);
    if (!saved?.returning) return;
    saved.returning = false;
    const targetScroll = saved.scrollTop;
    const targetHref = saved.focusHref;
    const applyRestore = () => {
      const container = scrollRef.current;
      if (container) container.scrollTop = targetScroll;
      const linkEl = targetHref ? linkRefs.current.get(targetHref) : undefined;
      if (linkEl?.isConnected) linkEl.focus({ preventScroll: true });
      if (container) container.scrollTop = targetScroll;
    };
    applyRestore();
    const timer = setTimeout(applyRestore, 0);
    return () => clearTimeout(timer);
  }, [slug, hasDirectory, lowerHandle]);

  if (slug === undefined) {
    if (!readPublicationDirectory) return renderUnavailable(t("Article unavailable."));
    if (dirLoaded?.key !== dirReqKey) return renderSkeleton();
    if (!activeDirectory) return renderUnavailable(t("Article unavailable."));

    const items = activeDirectory.items;
    const totalPages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const safePage = Math.min(Math.max(0, pageIndex), totalPages - 1);
    const pagedItems = items.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

    const groups: Array<{ readonly year: number; readonly rows: readonly PublicationDirectoryItem[] }> = [];
    for (const row of pagedItems) {
      const year = new Date(row.publishedAt).getUTCFullYear();
      const last = groups.at(-1);
      if (last && last.year === year) {
        (last.rows as PublicationDirectoryItem[]).push(row);
      } else {
        groups.push({ year, rows: [row] });
      }
    }

    const changePage = (nextPage: number) => {
      setPageIndex(nextPage);
      rememberDirectoryState(lowerHandle, { pageIndex: nextPage, scrollTop: 0 });
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
    };

    return (
      <div
        key="pub-dir"
        ref={scrollRef}
        className="dr-read-page dr-read-frame dr-pub-page"
        onScroll={(e) => {
          rememberDirectoryState(lowerHandle, { scrollTop: e.currentTarget.scrollTop, pageIndex: safePage });
        }}
        {...themeAttrs}
      >
        <div className="dr-read dr-pub-shell">
          <header className="dr-pub-topbar">
            <a
              className="dr-pub-brand"
              href={homeHref}
              onClick={(e) => {
                if (shouldInterceptClick(e, homeHref, go)) {
                  e.preventDefault();
                  go?.(homeHref);
                }
              }}
            >
              {siteTitle}
            </a>
            <nav className="dr-pub-nav" aria-label={t("Articles")}>
              <a className="dr-pub-sub" href={feedHref}>
                {t("Subscribe")}
              </a>
            </nav>
          </header>

          <header className="dr-pub-dir-head">
            <h1>{t("Articles")}</h1>
            {siteBio ? <p className="dr-pub-bio">{siteBio}</p> : null}
          </header>

          {items.length === 0 ? (
            <p className="dr-pub-empty">{t("No articles yet.")}</p>
          ) : (
            <div className="dr-pub-years">
              {groups.map((group) => (
                <section key={group.year} className="dr-pub-year">
                  <h2 className="dr-pub-year-label">{group.year}</h2>
                  <ul className="dr-pub-list">
                    {group.rows.map((row) => {
                      const iso = new Date(row.publishedAt).toISOString();
                      const authorSummary = row.authors.length > 1 ? row.authors.map((a) => a.name).join(", ") : "";
                      return (
                        <li key={row.workRef} className="dr-pub-row" data-publication-row={row.articleSlug}>
                          <time className="dr-pub-row-date" dateTime={iso}>
                            {formatShortDay(row.publishedAt)}
                          </time>
                          <div className="dr-pub-row-main">
                            <a
                              ref={(el) => {
                                if (el) linkRefs.current.set(row.primaryPath, el);
                                else linkRefs.current.delete(row.primaryPath);
                              }}
                              className="dr-pub-row-link"
                              href={row.primaryPath}
                              onFocus={() => {
                                rememberDirectoryState(lowerHandle, {
                                  focusHref: row.primaryPath,
                                  pageIndex: safePage,
                                });
                              }}
                              onClick={(e) => {
                                rememberDirectoryState(lowerHandle, {
                                  scrollTop: scrollRef.current?.scrollTop ?? 0,
                                  focusHref: row.primaryPath,
                                  pageIndex: safePage,
                                  returning: true,
                                });
                                if (shouldInterceptClick(e, row.primaryPath, go)) {
                                  e.preventDefault();
                                  go?.(row.primaryPath);
                                }
                              }}
                            >
                              {row.title}
                            </a>
                            {authorSummary ? <span className="dr-pub-row-authors">{authorSummary}</span> : null}
                            {row.about ? <p className="dr-pub-row-summary">{row.about}</p> : null}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              ))}
            </div>
          )}

          {totalPages > 1 ? (
            <nav className="dr-pub-pager" aria-label={t("Articles")}>
              <button
                type="button"
                className="dr-pub-page-btn"
                data-publication-prev
                disabled={safePage === 0}
                onClick={() => changePage(safePage - 1)}
              >
                {t("Previous")}
              </button>
              <span className="dr-pub-page-count">{t("Page {current} of {total}", { current: safePage + 1, total: totalPages })}</span>
              <button
                type="button"
                className="dr-pub-page-btn"
                data-publication-next
                disabled={safePage >= totalPages - 1}
                onClick={() => changePage(safePage + 1)}
              >
                {t("Next")}
              </button>
            </nav>
          ) : null}

          <footer className="dr-pub-foot">
            <div className="dr-pub-foot-links">
              <a
                href={homeHref}
                onClick={(e) => {
                  if (shouldInterceptClick(e, homeHref, go)) {
                    e.preventDefault();
                    go?.(homeHref);
                  }
                }}
              >
                {siteTitle}
              </a>
              <a href={feedHref}>{t("Subscribe")}</a>
            </div>
          </footer>
        </div>
        {gardenReturn}
      </div>
    );
  }

  if (!readPublicationArticle) return renderUnavailable(t("Article unavailable."));
  if (!activeArticle || activeArticle.status === "syncing") return renderSkeleton();
  if (activeArticle.status === "not_found") return renderUnavailable(t("Article unavailable."));

  const publishedIso = new Date(activeArticle.publishedAt).toISOString();
  const isCopied = copiedPath === activeArticle.canonicalPath;
  const displayAuthors = activeArticle.authors.length > 0 ? activeArticle.authors : [{ name: siteTitle, handle: lowerHandle }];
  const seenAuthors = new Map<string, number>();
  const authorRows = displayAuthors.map((author, position) => {
    const base = `${author.handle ?? ""}:${author.url ?? ""}:${author.name}`;
    const occ = (seenAuthors.get(base) ?? 0) + 1;
    seenAuthors.set(base, occ);
    return { author, key: `${base}:${occ}`, first: position === 0 };
  });

  return (
    <div key={`pub-art-${slug}`} className="dr-read-page dr-read-frame dr-pub-page" {...themeAttrs}>
      <div className="dr-read dr-pub-shell">
        <header className="dr-pub-topbar">
          <a
            className="dr-pub-brand"
            href={homeHref}
            onClick={(e) => {
              if (shouldInterceptClick(e, homeHref, go)) {
                e.preventDefault();
                go?.(homeHref);
              }
            }}
          >
            {siteTitle}
          </a>
          <nav className="dr-pub-nav" aria-label={t("Articles")}>
            <a
              className="dr-pub-all"
              href={directoryHref}
              onClick={(e) => {
                if (shouldInterceptClick(e, directoryHref, go)) {
                  e.preventDefault();
                  go?.(directoryHref);
                }
              }}
            >
              {t("All articles")}
            </a>
            {activeArticle.editions.length > 1 ? (
              <span className="dr-pub-langs">
                {activeArticle.editions.map((ed) => {
                  const active = ed.lang === activeArticle.lang;
                  return (
                    <a
                      key={ed.lang}
                      className={`dr-pub-lang${active ? " on" : ""}`}
                      href={ed.path}
                      data-replace=""
                      aria-current={active ? "page" : undefined}
                      onClick={(e) => {
                        if (shouldInterceptClick(e, ed.path, replace ?? go)) {
                          e.preventDefault();
                          (replace ?? go)?.(ed.path);
                        }
                      }}
                    >
                      {languageLabel(ed.lang)}
                    </a>
                  );
                })}
              </span>
            ) : null}
            <button
              type="button"
              className="dr-pub-copy"
              data-copy-article-link
              onClick={() => {
                const targetPath = activeArticle.canonicalPath;
                void copyLink?.(targetPath).then(
                  () => {
                    setCopiedPath(targetPath);
                    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
                    copyTimerRef.current = setTimeout(() => setCopiedPath(""), 1800);
                  },
                  () => undefined,
                );
              }}
            >
              {isCopied ? t("Copied") : t("Copy link")}
            </button>
          </nav>
        </header>

        <article className="dr-article dr-pub-article" lang={activeArticle.lang}>
          <header className="dr-pub-head">
            <h1>{activeArticle.title}</h1>
            {activeArticle.subtitle ? <p className="dr-pub-subtitle">{activeArticle.subtitle}</p> : null}
            {activeArticle.lead ? <p className="dr-pub-lead">{activeArticle.lead}</p> : null}
            <div className="dr-pub-meta">
              <span className="dr-pub-byline">
                {authorRows.map(({ author, key, first }) => {
                  const authorHref = author.handle ? `/@${author.handle}` : author.url;
                  return (
                    <Fragment key={key}>
                      {first ? null : ", "}
                      {authorHref ? (
                        <a
                          href={authorHref}
                          {...(authorHref.startsWith("/") ? {} : { target: "_blank", rel: "noopener noreferrer nofollow" })}
                          onClick={(e) => {
                            if (shouldInterceptClick(e, authorHref, go)) {
                              e.preventDefault();
                              go?.(authorHref);
                            }
                          }}
                        >
                          {author.name}
                        </a>
                      ) : (
                        <span>{author.name}</span>
                      )}
                    </Fragment>
                  );
                })}
              </span>
              <span className="dr-pub-sep" aria-hidden="true">
                ·
              </span>
              <time dateTime={publishedIso}>{formatDay(activeArticle.publishedAt)}</time>
            </div>
          </header>

          <ManuscriptBlocks
            manuscript={activeArticle.manuscript}
            photos={activeArticle.photos}
            slides={activeArticle.slides}
            useFile={useFile}
            go={go}
          />
        </article>

        <footer className="dr-pub-foot">
          {activeArticle.otherArticles.length > 0 ? (
            <section className="dr-pub-more">
              <h2>{t("More articles")}</h2>
              <ul className="dr-pub-list">
                {activeArticle.otherArticles.map((other) => (
                  <li key={other.workRef} className="dr-pub-row">
                    <time className="dr-pub-row-date" dateTime={new Date(other.publishedAt).toISOString()}>
                      {formatShortDay(other.publishedAt)}
                    </time>
                    <div className="dr-pub-row-main">
                      <a
                        className="dr-pub-row-link"
                        href={other.primaryPath}
                        onClick={(e) => {
                          if (shouldInterceptClick(e, other.primaryPath, go)) {
                            e.preventDefault();
                            go?.(other.primaryPath);
                          }
                        }}
                      >
                        {other.title}
                      </a>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="dr-pub-foot-links">
            <a
              href={directoryHref}
              onClick={(e) => {
                if (shouldInterceptClick(e, directoryHref, go)) {
                  e.preventDefault();
                  go?.(directoryHref);
                }
              }}
            >
              {t("All articles")}
            </a>
            <a href={feedHref}>{t("Subscribe")}</a>
            <a
              href={homeHref}
              onClick={(e) => {
                if (shouldInterceptClick(e, homeHref, go)) {
                  e.preventDefault();
                  go?.(homeHref);
                }
              }}
            >
              {siteTitle}
            </a>
          </div>
        </footer>
      </div>
      {gardenReturn}
    </div>
  );
}
