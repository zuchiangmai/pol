import { type Source, shortName } from "@pol/app-kit";
import type { RenderSlotOf } from "@pol/ui";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Garden, Opened, Published } from "../model.ts";
import type { WatchPortfolio } from "../portfolio.ts";
import { Credits, type LoadCredits, usePublicCredits } from "./credits.tsx";
import { pageOf } from "./lib/blocks.ts";
import { useDocument } from "./lib/dom.ts";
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
    readonly stroll: Source<boolean>;
    readonly creditRevision: Source<number>;
  };
  readonly credits: LoadCredits;
  readonly watchPortfolio: WatchPortfolio;
  open(name: string, versionId?: string): Promise<Opened>;
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  readonly replace?: (address: string) => void;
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
  readonly useStroll?: <R>(selector: (on: boolean) => R) => R;
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  readonly replace?: (address: string) => void;
  readonly go?: (path: string) => void;
  readonly renderSlot?: RenderSlotOf<"garden.card" | "garden.attend"> | (() => ReactNode) | object;
  readonly t: T;
}

const NO_PEOPLE: Garden["people"] = new Map();
const useNoGarden = <R,>(selector: (g: ReadGarden) => R): R => selector({ exhibits: [], me: "", read: true, people: NO_PEOPLE });
const useNoStroll = <R,>(selector: (on: boolean) => R): R => selector(false);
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
  useStroll = useNoStroll,
  leaveStroll,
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
  const fromHall = useStroll((on) => on);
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

  const strolling = fromHall && shown !== null && !shown.upload;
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

  const idx = useMemo(() => {
    const lower = name.toLowerCase();
    return exhibits.findIndex((e) => e.handle.toLowerCase() === lower);
  }, [exhibits, name]);

  const prevEx = idx > 0 ? exhibits[idx - 1] : exhibits.length > 1 ? exhibits[exhibits.length - 1] : undefined;
  const nextEx = idx >= 0 && exhibits.length > 1 ? exhibits[(idx + 1) % exhibits.length] : undefined;

  useEffect(() => {
    if (!strolling) return;
    if (prevEx) void open(prevEx.handle).catch(() => undefined);
    if (nextEx) void open(nextEx.handle).catch(() => undefined);
  }, [strolling, prevEx, nextEx, open]);

  const jump = (handle: string): void => {
    const to = `/@${handle}`;
    if (go) go(to);
  };

  useDocument(
    "keydown",
    (e) => {
      if (!strolling || exhibits.length < 2) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (e.key === "ArrowLeft" && prevEx) {
        e.preventDefault();
        jump(prevEx.handle);
      } else if (e.key === "ArrowRight" && nextEx) {
        e.preventDefault();
        jump(nextEx.handle);
      }
    },
    [strolling, exhibits.length, prevEx?.handle, nextEx?.handle],
  );

  const homeGlyph = (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5.5 9.5V20a1 1 0 0 0 1 1h4.2v-5.5h2.6V21h4.2a1 1 0 0 0 1-1V9.5" />
    </svg>
  );

  const strollPill =
    strolling && idx >= 0 && exhibits.length > 0 ? (
      <nav className="dr-stroll" aria-label={t("Gallery navigation")}>
        {go ? (
          <a
            className="dr-stroll-desktop"
            href="/"
            aria-label={t("Back to Home")}
            title={t("Back to Home")}
            onClick={(e) => {
              leaveStroll?.();
              if (e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/");
            }}
          >
            {homeGlyph}
          </a>
        ) : null}
        {prevEx ? (
          <a
            className="dr-stroll-btn"
            href={`/@${prevEx.handle}`}
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              jump(prevEx.handle);
            }}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>@{prevEx.handle}</span>
          </a>
        ) : null}
        <a
          className="dr-stroll-home"
          href="/garden"
          onClick={(e) => {
            leaveStroll?.();
            if (!go || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            go("/garden");
          }}
        >
          <span>{t("Garden", { $ctx: "App name: Garden, a person's own website" })}</span>
          <span className="dr-stroll-pos">
            {idx + 1}/{exhibits.length}
          </span>
        </a>
        {nextEx ? (
          <a
            className="dr-stroll-btn"
            href={`/@${nextEx.handle}`}
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              jump(nextEx.handle);
            }}
          >
            <span>@{nextEx.handle}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </a>
        ) : null}
      </nav>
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
              leaveStroll?.();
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
              leaveStroll?.();
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/");
            }}
          >
            {t("Back to Home")}
          </a>
        </div>
      </div>
      {strollPill}
    </div>
  );

  if (!shown || (byDid && lead !== null) || (shown.owner && !shown.upload && !shown.site && profile.page === undefined))
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read">
          <SectionSkeleton variant="reader" label={`@${name}`} />
        </div>
        {strollPill}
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
        {strollPill}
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
        {strollPill}
      </div>
    );
  }
  if (!site) return fallback(t("Nothing in this garden yet"));
  if (site.off) return fallback(t("Unpublished", { $ctx: "Read page: the owner has taken this site offline" }));
  return (
    <>
      <Site site={site} name={name} page={page} useFile={useFile} renderSlot={renderSlot} t={t} />
      {strollPill}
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
