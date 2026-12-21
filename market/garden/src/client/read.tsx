import { canServeGardenArticlePath, inspectGardenSiteRoutes, type Source, shortName } from "@pol/app-kit";
import type { EntryProps, RenderSlotOf } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Garden, Opened, PublicationDirectory, Published, ReadPublicationArticle, ReadPublicationDirectory } from "../model.ts";
import type { WatchPortfolio } from "../portfolio.ts";
import { Credits, type LoadCredits, usePublicCredits } from "./credits.tsx";
import { pageOf } from "./lib/blocks.ts";
import { PLOT_SANDBOX, type PortfolioHostNavigation, usePortfolioFrame } from "./portfolio-frame.ts";
import { PublicationView } from "./publication.tsx";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import type { T } from "./store.ts";
import "./read.css";
import "./themes.css";

interface NativeHomeMemory {
  scrollTop: number;
  focusHref: string;
  returning: boolean;
}

const MAX_NATIVE_HOME_MEMORY = 32;
const NATIVE_HOME_MEMORY = new Map<string, NativeHomeMemory>();

function rememberNativeHome(handle: string, patch: Partial<NativeHomeMemory>): void {
  const key = handle.toLowerCase();
  const prev = NATIVE_HOME_MEMORY.get(key) ?? { scrollTop: 0, focusHref: "", returning: false };
  const next: NativeHomeMemory = { ...prev, ...patch };
  NATIVE_HOME_MEMORY.delete(key);
  if (NATIVE_HOME_MEMORY.size >= MAX_NATIVE_HOME_MEMORY) {
    const oldest = NATIVE_HOME_MEMORY.keys().next().value;
    if (oldest !== undefined) NATIVE_HOME_MEMORY.delete(oldest);
  }
  NATIVE_HOME_MEMORY.set(key, next);
}

function formatShortHomeDay(ts: number): string {
  try {
    return fmt.dateTime(ts, { month: "short", day: "numeric", timeZone: "UTC" });
  } catch {
    return new Date(ts).toISOString().slice(5, 10);
  }
}

function shouldInterceptHomeLink(e: MouseEvent<HTMLAnchorElement>, href: string, go: ((path: string) => void) | undefined): boolean {
  if (!go || !href.startsWith("/")) return false;
  if (/^\/@[^/]+\/feed\.(?:xml|json)(?:[?#]|$)/.test(href)) return false;
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return false;
  return true;
}

export interface ReadFace {
  readonly canAttend: () => boolean;
  readonly hooks?: {
    readonly garden: Source<Garden>;
    readonly creditRevision: Source<number>;
  };
  readonly credits: LoadCredits;
  readonly watchPortfolio: WatchPortfolio;
  readonly readPublicationDirectory?: ReadPublicationDirectory;
  readonly readPublicationArticle?: ReadPublicationArticle;
  readonly copyLink?: (path: string) => Promise<void>;
  open(name: string, versionId?: string): Promise<Opened>;
  readonly versionParam?: () => string;
  readonly articleParam?: () => string;
  readonly replace?: (address: string) => void;
}

interface PreviewFace {
  readonly hooks: { readonly garden: Source<Garden> };
  readonly watchPortfolio: WatchPortfolio;
}

export function AssistantPreview({
  html,
  title,
  watchPortfolio,
  useGarden,
}: EntryProps<"demos.garden", PreviewFace, never, "garden">): ReactNode {
  const owner = useGarden((g) => g.me);
  const loaded = usePortfolioFrame(owner, watchPortfolio, html);
  return (
    <iframe
      className="dm-garden-frame"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      title={title}
      srcDoc={html}
      onLoad={(event) => loaded(event.currentTarget)}
    />
  );
}

type ReadGarden = Pick<Garden, "exhibits" | "me" | "read" | "people">;

function leadOf(did: string, g: ReadGarden): string | null | undefined {
  if (!g.read) return undefined;
  const shown = g.exhibits.find((e) => e.owner === did);
  if (shown) return `/@${shown.handle}`;
  return did === g.me ? "/garden" : null;
}

interface ReadProps {
  readonly canAttend?: (() => boolean) | undefined;
  readonly sub: string;
  readonly credits?: LoadCredits;
  readonly watchPortfolio?: WatchPortfolio;
  readonly readPublicationDirectory?: ReadPublicationDirectory;
  readonly readPublicationArticle?: ReadPublicationArticle;
  readonly copyLink?: (path: string) => Promise<void>;
  readonly useCreditRevision?: <R>(selector: (n: number) => R) => R;
  open(name: string, versionId?: string): Promise<Opened>;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly useGarden?: <R>(selector: (g: ReadGarden) => R) => R;
  readonly usePanelInfo?: <R>(selector: (panel: { readonly from?: string | undefined; readonly search?: string | undefined }) => R) => R;
  readonly versionParam?: () => string;
  readonly articleParam?: () => string;
  readonly replace?: (address: string) => void;
  readonly go?: (path: string) => void;
  readonly renderSlot?: RenderSlotOf<"garden.card" | "garden.attend"> | (() => ReactNode) | object;
  readonly t: T;
}

const NO_PEOPLE: Garden["people"] = new Map();
const useNoGarden = <R,>(selector: (g: ReadGarden) => R): R => selector({ exhibits: [], me: "", read: true, people: NO_PEOPLE });
const useNoPanel = <R,>(selector: (panel: { readonly from?: string | undefined; readonly search?: string | undefined }) => R): R =>
  selector({});
const useNoRevision = <R,>(selector: (revision: number) => R): R => selector(0);

export function ReadPage({
  canAttend,
  sub,
  credits,
  watchPortfolio,
  readPublicationDirectory,
  readPublicationArticle,
  copyLink,
  useCreditRevision = useNoRevision,
  open,
  useFile,
  useGarden = useNoGarden,
  usePanelInfo = useNoPanel,
  versionParam,
  articleParam,
  replace,
  go,
  renderSlot,
  t,
}: ReadProps): ReactNode {
  const [name = "", ...rawSubParts] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const subParts = rawSubParts.filter(Boolean);
  const page = subParts.join("/");
  const versionId = versionParam ? versionParam() : "";
  const panelSearch = usePanelInfo(({ search }) => search ?? "");
  const requestedArticleLang = useMemo(() => {
    if (panelSearch) return new URLSearchParams(panelSearch).get("article") ?? "";
    return articleParam ? articleParam() : "";
  }, [panelSearch, articleParam]);
  const fromHall = usePanelInfo(({ from }) => /^\/garden\/?(?:[?#]|$)/.test(from ?? ""));
  const exhibits = useGarden((g) => g.exhibits ?? []);
  const byDid = name.startsWith("did:") ? name : "";
  const revision = useCreditRevision((n) => n);
  const alias = !!byDid || name.startsWith("u-");
  const reqKey = `${name}\0${versionId}\0${alias ? revision : 0}`;
  const immediate = useMemo((): Opened | null => {
    if (versionId || byDid || !name) return null;
    const lower = name.toLowerCase();
    const hit = exhibits.find((e) => e.handle.toLowerCase() === lower);
    if (!hit) return null;
    if (hit.kind === "static" && hit.uploadSrc) {
      return {
        owner: hit.owner,
        site: null,
        upload: {
          src: hit.uploadSrc,
          name: hit.name,
          ...(hit.bio ? { bio: hit.bio } : {}),
          ...(hit.staticPaths ? { paths: hit.staticPaths } : {}),
          ...(hit.coverSnap ? { coverSnap: hit.coverSnap } : {}),
          ...(hit.styleDna ? { styleDna: hit.styleDna } : {}),
        },
      };
    }
    if (hit.site) return { owner: hit.owner, site: hit.site };
    return null;
  }, [exhibits, name, versionId, byDid]);

  const [got, setGot] = useState<{
    readonly key: string;
    readonly people: Garden["people"];
    readonly data: Opened & { readonly error?: string };
  } | null>(null);
  const people = useGarden((g) => g.people);
  useEffect(() => {
    let alive = true;
    open(name, versionId || undefined).then(
      (x) => {
        if (alive) setGot({ key: reqKey, people, data: x });
      },
      (err: unknown) => {
        if (alive) {
          setGot({ key: reqKey, people, data: { owner: undefined, site: null, error: err instanceof Error ? err.message : String(err) } });
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [open, name, versionId, reqKey, people]);
  const shown: (Opened & { readonly error?: string }) | null =
    (got?.key === reqKey && got.people === people ? got.data : null) ?? immediate;

  const fallbackOwner = shown?.owner && !shown.upload && !shown.site;
  const profile = usePublicCredits(!page && !versionId && (alias || fallbackOwner) ? name : "", revision, credits);
  const suggested = useGarden((g) => (byDid ? leadOf(byDid, g) : null));
  const canonical = profile.page?.handle;
  const lead =
    canonical && canonical !== name && (byDid || name.startsWith("u-"))
      ? `/@${canonical}`
      : suggested === "/garden" && (profile.page === undefined || profile.page?.items.length)
        ? null
        : suggested;
  useLayoutEffect(() => {
    if (lead) (replace ?? go)?.(lead);
  }, [lead, replace, go]);

  const gardenReturn = fromHall ? (
    <a className="dr-garden-return" href="/garden" data-up="/garden" title={t("Back to Garden")} aria-label={t("Back to Garden")}>
      <Icon name="p-garden" />
    </a>
  ) : null;

  const fallback = (text: string): ReactNode => (
    <div className="dr-read-page dr-read-frame">
      <div className="dr-read dr-read-empty">
        <p className="dr-none">{text}</p>
        <div className="dr-none-links">
          <a
            className="dr-none-link"
            href="/garden"
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/garden");
            }}
          >
            {t("Back to Garden")}
          </a>
          <a
            className="dr-none-link"
            href="/"
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/");
            }}
          >
            {t("Back to Home")}
          </a>
        </div>
      </div>
    </div>
  );

  const readerSkeleton = (): ReactNode => (
    <div className="dr-read-page dr-read-frame">
      <div className="dr-read">
        <SectionSkeleton variant="reader" label={`@${name}`} />
      </div>
    </div>
  );

  if (!shown || (byDid && lead !== null) || (!page && shown.owner && !shown.upload && !shown.site && profile.page === undefined))
    return readerSkeleton();
  if (shown.error !== undefined) return fallback(t("Couldn’t connect."));
  if (!shown.owner) return fallback(t("Couldn’t find this garden."));
  const links =
    profile.page?.owner === shown.owner && profile.page.items.length > 0 ? (
      <Credits page={profile.page} more={profile.more} busy={profile.busy} go={go} t={t} />
    ) : null;
  const isArticlesRoute = subParts[0] === "articles";
  const ownerProfile = people.get(shown.owner);
  if (shown.upload) {
    if (isArticlesRoute && !versionId) {
      const staticSet = new Set((shown.upload.paths ?? []).map((p) => (p.startsWith("/") ? p : `/${p}`)));
      const wantPath = `/${subParts.join("/")}`;
      const ownsStaticSubpath = staticSet.has(wantPath) || staticSet.has(`${wantPath}.html`) || staticSet.has(`${wantPath}/index.html`);
      if (!ownsStaticSubpath) {
        if (subParts.length > 2) return fallback(t("Article unavailable."));
        const filesMap = Object.fromEntries([...staticSet].map((p) => [p, {}]));
        const routeInfo = inspectGardenSiteRoutes({
          did: shown.owner,
          handle: name,
          index: { kind: "static", files: filesMap },
        });
        const articleSlug = subParts.length === 2 ? subParts[1] : undefined;
        if (!canServeGardenArticlePath(routeInfo, articleSlug)) {
          return fallback(t("Article unavailable."));
        }
        const siteTitle =
          shown.upload.coverSnap?.headline?.trim() || shown.upload.name.trim() || ownerProfile?.card?.body.name?.trim() || `@${name}`;
        const siteBio = shown.upload.bio?.trim() || ownerProfile?.card?.body.bio?.trim() || shown.upload.coverSnap?.subline?.trim() || "";
        return (
          <PublicationView
            owner={shown.owner}
            handle={name}
            slug={articleSlug}
            requestedLang={requestedArticleLang}
            revision={revision}
            site={null}
            upload={shown.upload}
            siteTitle={siteTitle}
            siteBio={siteBio}
            readPublicationDirectory={readPublicationDirectory}
            readPublicationArticle={readPublicationArticle}
            useFile={useFile}
            copyLink={copyLink}
            go={go}
            replace={replace}
            gardenReturn={gardenReturn}
            renderUnavailable={fallback}
            renderSkeleton={readerSkeleton}
            t={t}
          />
        );
      }
    }
    const staticSet = new Set((shown.upload.paths ?? []).map((p) => (p.startsWith("/") ? p : `/${p}`)));
    const staticRouteInfo = inspectGardenSiteRoutes({
      did: shown.owner,
      handle: name,
      index: { kind: "static", files: Object.fromEntries([...staticSet].map((p) => [p, {}])) },
    });
    const staticCanServeArticles = !versionId && canServeGardenArticlePath(staticRouteInfo);
    const rest = rawSubParts.map(encodeURIComponent).join("/");
    const lowerName = name.toLowerCase();
    const frameHere = `/@${name}${rest ? `/${rest}` : ""}`;
    return (
      <div className="dr-read-page dr-plot">
        <AuthorFrame
          key={JSON.stringify([shown.owner, shown.upload.src, rest])}
          owner={shown.owner}
          here={frameHere}
          handle={lowerName}
          canServeArticles={staticCanServeArticles}
          go={go}
          canAttend={canAttend}
          renderSlot={renderSlot}
          t={t}
          src={shown.upload.src + rest}
          title={shown.upload.name || name}
          watch={versionId ? undefined : watchPortfolio}
        />
        {gardenReturn}
      </div>
    );
  }
  const site = shown.site;
  if (!site && links) {
    const title = people.get(shown.owner)?.card?.body.name || (canonical ? `@${canonical}` : shortName(shown.owner));
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read dr-profile">
          <h1>{title}</h1>
          {links}
        </div>
        {gardenReturn}
      </div>
    );
  }
  if (!site) return fallback(t("Nothing in this garden yet"));
  if (site.off) return fallback(t("Unpublished", { $ctx: "Read page: the owner has taken this site offline" }));
  const nativePagesMeta = Object.entries(site.pages).map(([key, p]) => ({
    key,
    slug: (p as { readonly slug?: string }).slug,
  }));
  const nativeRouteInfo = inspectGardenSiteRoutes({
    did: shown.owner,
    handle: name,
    index: { kind: "garden", root: site.root, pages: Object.keys(site.pages) },
    pages: nativePagesMeta,
  });
  if (isArticlesRoute && !versionId) {
    const nativeOwnsPage =
      subParts.length === 1 &&
      (Boolean(pageOf(site, subParts[0] ?? "")) || nativePagesMeta.some((p) => p.slug?.trim().toLowerCase() === "articles"));
    if (!nativeOwnsPage) {
      if (subParts.length > 2) return fallback(t("Article unavailable."));
      const articleSlug = subParts.length === 2 ? subParts[1] : undefined;
      if (!canServeGardenArticlePath(nativeRouteInfo, articleSlug)) {
        return fallback(t("Article unavailable."));
      }
      const rootTitle = site.pages[site.root]?.title?.trim() ?? "";
      const siteTitle = site.name.trim() || ownerProfile?.card?.body.name?.trim() || rootTitle || `@${name}`;
      const siteBio = ownerProfile?.card?.body.bio?.trim() ?? "";
      return (
        <PublicationView
          owner={shown.owner}
          handle={name}
          slug={articleSlug}
          requestedLang={requestedArticleLang}
          revision={revision}
          site={site}
          upload={undefined}
          siteTitle={siteTitle}
          siteBio={siteBio}
          readPublicationDirectory={readPublicationDirectory}
          readPublicationArticle={readPublicationArticle}
          useFile={useFile}
          copyLink={copyLink}
          go={go}
          replace={replace}
          gardenReturn={gardenReturn}
          renderUnavailable={fallback}
          renderSkeleton={readerSkeleton}
          t={t}
        />
      );
    }
  }
  const canShowNativeArticles = !page && !versionId && canServeGardenArticlePath(nativeRouteInfo);
  return (
    <>
      <Site
        site={site}
        owner={shown.owner}
        name={name}
        page={page}
        revision={revision}
        canShowArticles={canShowNativeArticles}
        readPublicationDirectory={canShowNativeArticles ? readPublicationDirectory : undefined}
        go={go}
        useFile={useFile}
        renderSlot={renderSlot}
        t={t}
      />
      {gardenReturn}
    </>
  );
}

function AuthorFrame({
  here,
  handle,
  canServeArticles,
  canAttend,
  renderSlot,
  t,
  go,
  owner,
  src,
  title,
  watch,
}: {
  readonly here: string;
  readonly handle: string;
  readonly canServeArticles: boolean;
  readonly go: ReadProps["go"];
  readonly canAttend: ReadProps["canAttend"];
  readonly renderSlot: ReadProps["renderSlot"];
  readonly t: T;
  readonly owner: string;
  readonly src: string;
  readonly title: string;
  readonly watch: WatchPortfolio | undefined;
}) {
  const [event, setEvent] = useState<string>();
  const slot = typeof renderSlot === "function" ? (renderSlot as RenderSlotOf<"garden.attend">) : undefined;
  const home = useCallback(() => {
    const base = here.split("/").slice(0, 2).join("/");
    if (here !== base) go?.(base);
  }, [here, go]);
  const navigation = useMemo<PortfolioHostNavigation | undefined>(
    () =>
      watch && go
        ? {
            here,
            handle,
            ...(canServeArticles ? { articlesPath: `/@${handle}/articles`, feedPath: `/@${handle}/feed.xml` } : {}),
            go,
          }
        : undefined,
    [watch, go, here, handle, canServeArticles],
  );
  const loaded = usePortfolioFrame(owner, watch, src, slot ? setEvent : undefined, canAttend, home, navigation);
  return (
    <>
      <iframe
        className="dr-plot-frame"
        src={src}
        title={title}
        sandbox={PLOT_SANDBOX}
        referrerPolicy="no-referrer"
        onLoad={(e) => loaded(e.currentTarget)}
      />
      {slot && event ? (
        <Sheet
          open
          title={title}
          closeLabel={t("Close")}
          onOpenChange={(open) => {
            if (!open) setEvent(undefined);
          }}
        >
          {slot("garden.attend", { event, here })}
        </Sheet>
      ) : null}
    </>
  );
}

function Site({
  site,
  owner,
  name,
  page,
  revision,
  canShowArticles,
  readPublicationDirectory,
  go,
  useFile,
  renderSlot,
  t,
}: {
  readonly site: Published;
  readonly owner: string;
  readonly name: string;
  readonly page: string;
  readonly revision: number;
  readonly canShowArticles: boolean;
  readonly readPublicationDirectory: ReadPublicationDirectory | undefined;
  readonly go: ReadProps["go"];
  readonly useFile: ReadProps["useFile"];
  readonly renderSlot?: ReadProps["renderSlot"];
  readonly t: T;
}): ReactNode {
  const lowerHandle = name.toLowerCase();
  const base = `/@${name}`;
  const id = pageOf(site, page) ? page : site.root;
  const href = (p: string): string => base + (p === site.root ? "" : `/${p}`);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const linkRefs = useRef<Map<string, HTMLAnchorElement>>(new Map());
  const dirKey = canShowArticles && readPublicationDirectory ? `${owner}\0${lowerHandle}\0${revision}` : "";
  const [dirLoaded, setDirLoaded] = useState<{ readonly key: string; readonly data: PublicationDirectory | undefined } | null>(null);

  useEffect(() => {
    if (!dirKey || !readPublicationDirectory) return;
    let alive = true;
    readPublicationDirectory(owner).then(
      (data) => {
        if (alive) setDirLoaded({ key: dirKey, data });
      },
      () => {
        if (alive) setDirLoaded({ key: dirKey, data: undefined });
      },
    );
    return () => {
      alive = false;
    };
  }, [dirKey, owner, readPublicationDirectory]);

  const recentArticles = useMemo(() => {
    if (!dirKey || dirLoaded?.key !== dirKey || !dirLoaded.data) return [];
    return dirLoaded.data.items.slice(0, 3);
  }, [dirKey, dirLoaded]);

  useLayoutEffect(() => {
    if (!canShowArticles || recentArticles.length === 0) return;
    const saved = NATIVE_HOME_MEMORY.get(lowerHandle);
    if (!saved?.returning) return;
    saved.returning = false;
    const targetScroll = saved.scrollTop;
    const targetHref = saved.focusHref;
    const restore = () => {
      if (scrollRef.current) scrollRef.current.scrollTop = targetScroll;
      const el = targetHref ? linkRefs.current.get(targetHref) : undefined;
      if (el?.isConnected) el.focus({ preventScroll: true });
      if (scrollRef.current) scrollRef.current.scrollTop = targetScroll;
    };
    restore();
    const timer = setTimeout(restore, 0);
    return () => clearTimeout(timer);
  }, [canShowArticles, recentArticles.length, lowerHandle]);

  const ctx: SiteCtx = {
    site,
    href,
    useImg: useFile,
    mimeOf: (cid) => site.files[`/media/${cid}`]?.mime ?? "application/octet-stream",
    t,
  };
  const cardBar = typeof renderSlot === "function" ? (renderSlot as RenderSlotOf<"garden.card">)("garden.card", { did: site.by }) : null;
  const directoryHref = `/@${lowerHandle}/articles`;
  const feedHref = `/@${lowerHandle}/feed.xml`;
  return (
    <div
      ref={scrollRef}
      className="dr-read-page dr-read-frame"
      onScroll={
        canShowArticles
          ? (e) => {
              rememberNativeHome(lowerHandle, { scrollTop: e.currentTarget.scrollTop });
            }
          : undefined
      }
      {...styleProps(site.style)}
    >
      <div className="dr-read">
        <Crumbs site={site} pageId={id} href={href} t={t} />
        {cardBar}
        <article className="dr-article">
          <SitePage pageId={id} ctx={ctx} />
          {recentArticles.length > 0 ? (
            <section className="dr-sec dr-native-articles" data-native-home-articles aria-label={t("Articles")}>
              <div className="dr-native-articles-head">
                <h2>{t("Articles")}</h2>
                <div className="dr-pub-foot-links">
                  <a
                    ref={(el) => {
                      if (el) linkRefs.current.set(directoryHref, el);
                      else linkRefs.current.delete(directoryHref);
                    }}
                    href={directoryHref}
                    onClick={(e) => {
                      rememberNativeHome(lowerHandle, {
                        scrollTop: scrollRef.current?.scrollTop ?? 0,
                        focusHref: directoryHref,
                        returning: true,
                      });
                      if (shouldInterceptHomeLink(e, directoryHref, go)) {
                        e.preventDefault();
                        go?.(directoryHref);
                      }
                    }}
                  >
                    {t("All articles")}
                  </a>
                  <a href={feedHref}>{t("Subscribe")}</a>
                </div>
              </div>
              <ul className="dr-pub-list">
                {recentArticles.map((row) => {
                  const iso = new Date(row.publishedAt).toISOString();
                  return (
                    <li key={row.workRef} className="dr-pub-row">
                      <time className="dr-pub-row-date" dateTime={iso}>
                        {formatShortHomeDay(row.publishedAt)}
                      </time>
                      <div className="dr-pub-row-main">
                        <a
                          ref={(el) => {
                            if (el) linkRefs.current.set(row.primaryPath, el);
                            else linkRefs.current.delete(row.primaryPath);
                          }}
                          className="dr-pub-row-link"
                          data-native-article-link
                          href={row.primaryPath}
                          onFocus={() => {
                            rememberNativeHome(lowerHandle, { focusHref: row.primaryPath });
                          }}
                          onClick={(e) => {
                            rememberNativeHome(lowerHandle, {
                              scrollTop: scrollRef.current?.scrollTop ?? 0,
                              focusHref: row.primaryPath,
                              returning: true,
                            });
                            if (shouldInterceptHomeLink(e, row.primaryPath, go)) {
                              e.preventDefault();
                              go?.(row.primaryPath);
                            }
                          }}
                        >
                          {row.title}
                        </a>
                        {row.about ? <p className="dr-pub-row-summary">{row.about}</p> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
        </article>
        <Sign site={site} sigil={site.by} t={t} />
      </div>
    </div>
  );
}
