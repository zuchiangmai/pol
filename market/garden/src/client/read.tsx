import { type Source, shortName } from "@pol/app-kit";
import type { EntryProps, RenderSlotOf } from "@pol/ui";
import { Icon } from "@pol/ui-kit/figures";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Garden, Opened, Published } from "../model.ts";
import type { WatchPortfolio } from "../portfolio.ts";
import { Credits, type LoadCredits, usePublicCredits } from "./credits.tsx";
import { pageOf } from "./lib/blocks.ts";
import { usePortfolioFrame } from "./portfolio-frame.ts";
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
  open(name: string, versionId?: string): Promise<Opened>;
  readonly versionParam?: () => string;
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
  readonly useCreditRevision?: <R>(selector: (n: number) => R) => R;
  open(name: string, versionId?: string): Promise<Opened>;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly useGarden?: <R>(selector: (g: ReadGarden) => R) => R;
  readonly usePanelInfo?: <R>(selector: (panel: { readonly from?: string | undefined }) => R) => R;
  readonly versionParam?: () => string;
  readonly replace?: (address: string) => void;
  readonly go?: (path: string) => void;
  readonly renderSlot?: RenderSlotOf<"garden.card" | "garden.attend"> | (() => ReactNode) | object;
  readonly t: T;
}

const NO_PEOPLE: Garden["people"] = new Map();
const useNoGarden = <R,>(selector: (g: ReadGarden) => R): R => selector({ exhibits: [], me: "", read: true, people: NO_PEOPLE });
const useNoPanel = <R,>(selector: (panel: { readonly from?: string | undefined }) => R): R => selector({});
const useNoRevision = <R,>(selector: (revision: number) => R): R => selector(0);

export function ReadPage({
  canAttend,
  sub,
  credits,
  watchPortfolio,
  useCreditRevision = useNoRevision,
  open,
  useFile,
  useGarden = useNoGarden,
  usePanelInfo = useNoPanel,
  versionParam,
  replace,
  go,
  renderSlot,
  t,
}: ReadProps): ReactNode {
  const [name = "", page = ""] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const versionId = versionParam ? versionParam() : "";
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
      return { owner: hit.owner, site: null, upload: { src: hit.uploadSrc, name: hit.name } };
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

  if (!shown || (byDid && lead !== null) || (shown.owner && !shown.upload && !shown.site && profile.page === undefined))
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read">
          <SectionSkeleton variant="reader" label={`@${name}`} />
        </div>
      </div>
    );
  if (shown.error !== undefined) return fallback(t("Couldn’t connect."));
  if (!shown.owner) return fallback(t("Couldn’t find this garden."));
  const links =
    profile.page?.owner === shown.owner && profile.page.items.length > 0 ? (
      <Credits page={profile.page} more={profile.more} busy={profile.busy} go={go} t={t} />
    ) : null;
  if (shown.upload) {
    const rest = String(sub || "")
      .replace(/^@/, "")
      .split("/")
      .slice(1)
      .map(encodeURIComponent)
      .join("/");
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
