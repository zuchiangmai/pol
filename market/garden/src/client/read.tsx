import { canServeGardenArticlePath, inspectGardenSiteRoutes, type Source, shortName } from "@pol/app-kit";
import type { EntryProps, RenderSlotOf } from "@pol/ui";
import { Icon } from "@pol/ui-kit/figures";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Garden, Opened, Published, ReadPublicationArticle, ReadPublicationDirectory } from "../model.ts";
import type { WatchPortfolio } from "../portfolio.ts";
import { Credits, type LoadCredits, usePublicCredits } from "./credits.tsx";
import { pageOf } from "./lib/blocks.ts";
import { usePortfolioFrame } from "./portfolio-frame.ts";
import { PublicationView } from "./publication.tsx";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import type { T } from "./store.ts";
import { PLOT_SANDBOX } from "./studio.tsx";
import "./read.css";
import "./themes.css";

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
    const rest = rawSubParts.map(encodeURIComponent).join("/");
    return (
      <div className="dr-read-page dr-plot">
        <AuthorFrame
          key={JSON.stringify([shown.owner, shown.upload.src, rest])}
          owner={shown.owner}
          here={`/@${name}${rest ? `/${rest}` : ""}`}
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
  if (isArticlesRoute && !versionId) {
    const nativeOwnsPage = subParts.length === 1 && Boolean(pageOf(site, subParts[0] ?? ""));
    if (!nativeOwnsPage) {
      if (subParts.length > 2) return fallback(t("Article unavailable."));
      const routeInfo = inspectGardenSiteRoutes({
        did: shown.owner,
        handle: name,
        index: { kind: "garden", root: site.root, pages: Object.keys(site.pages) },
      });
      const articleSlug = subParts.length === 2 ? subParts[1] : undefined;
      if (!canServeGardenArticlePath(routeInfo, articleSlug)) {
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
  return (
    <>
      <Site site={site} name={name} page={page} useFile={useFile} renderSlot={renderSlot} t={t} />
      {gardenReturn}
    </>
  );
}

function AuthorFrame({
  here,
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
  const loaded = usePortfolioFrame(owner, watch, src, slot ? setEvent : undefined, canAttend, home);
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
  name,
  page,
  useFile,
  renderSlot,
  t,
}: {
  readonly site: Published;
  readonly name: string;
  readonly page: string;
  readonly useFile: ReadProps["useFile"];
  readonly renderSlot?: ReadProps["renderSlot"];
  readonly t: T;
}): ReactNode {
  const base = `/@${name}`;
  const id = pageOf(site, page) ? page : site.root;
  const href = (p: string): string => base + (p === site.root ? "" : `/${p}`);
  const ctx: SiteCtx = {
    site,
    href,
    useImg: useFile,
    mimeOf: (cid) => site.files[`/media/${cid}`]?.mime ?? "application/octet-stream",
    t,
  };
  const cardBar = typeof renderSlot === "function" ? (renderSlot as RenderSlotOf<"garden.card">)("garden.card", { did: site.by }) : null;
  return (
    <div className="dr-read-page dr-read-frame" {...styleProps(site.style)}>
      <div className="dr-read">
        <Crumbs site={site} pageId={id} href={href} t={t} />
        {cardBar}
        <article className="dr-article">
          <SitePage pageId={id} ctx={ctx} />
        </article>
        <Sign site={site} sigil={site.by} t={t} />
      </div>
    </div>
  );
}
