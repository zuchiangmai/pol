import type { Source } from "@pol/app-kit";
import type { RenderSlotOf } from "@pol/ui";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Garden, GardenModel, Opened, Published } from "../model.ts";
import type { T } from "./face.ts";
import { pageOf } from "./lib/blocks.ts";
import { useDocument } from "./lib/dom.ts";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import { PLOT_SANDBOX } from "./studio.tsx";
import "./read.css";
import "./themes.css";

/** What the visitor's page is handed: who holds a name, what they published, and optional exhibition stroll state. */
export interface ReadFace {
  readonly hooks?: {
    readonly garden: Source<Garden>;
    readonly stroll: Source<boolean>;
  };
  readonly open: GardenModel["open"];
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  /** Shows another address in place of this one, the same entry in history: where a person's page by their DID leads. */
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
  readonly sub: string;
  readonly open: GardenModel["open"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly useGarden?: <R>(selector: (g: ReadGarden) => R) => R;
  readonly useStroll?: <R>(selector: (on: boolean) => R) => R;
  readonly usePanelInfo?: <R>(selector: (info: { readonly from?: string | undefined }) => R) => R;
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  readonly replace?: (address: string) => void;
  readonly go?: (path: string) => void;
  readonly up?: (fallback?: string) => void;
  readonly renderSlot?: RenderSlotOf<"garden.card"> | (() => ReactNode);
  readonly t: T;
}

const NO_PEOPLE: Garden["people"] = new Map();
const useNoGarden = <R,>(selector: (g: ReadGarden) => R): R => selector({ exhibits: [], me: "", read: true, people: NO_PEOPLE });
const useNoStroll = <R,>(selector: (on: boolean) => R): R => selector(false);
const useNoPanelInfo = <R,>(selector: (info: { readonly from?: string | undefined }) => R): R => selector({ from: undefined });

export function ReadPage({
  sub,
  open,
  useFile,
  useGarden = useNoGarden,
  useStroll = useNoStroll,
  usePanelInfo = useNoPanelInfo,
  leaveStroll,
  versionParam,
  replace,
  go,
  up,
  renderSlot,
  t,
}: ReadProps): ReactNode {
  const [name = "", page = ""] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const versionId = versionParam ? versionParam() : "";
  const strolling = useStroll((on) => on);
  const exhibits = useGarden((g) => g.exhibits ?? []);
  const byDid = name.startsWith("did:") ? name : "";
  const lead = useGarden((g) => (byDid ? leadOf(byDid, g) : null));
  useLayoutEffect(() => {
    if (lead) (replace ?? go)?.(lead);
  }, [lead, replace, go]);

  const reqKey = `${name}\0${versionId}`;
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

  const [got, setGot] = useState<{ readonly key: string; readonly data: Opened & { readonly error?: string } } | null>(null);
  const empty = got?.key === reqKey && got.data.site === null && got.data.upload === undefined && got.data.error === undefined;
  const people = useGarden((g) => g.people);
  const emptyNow = useRef(empty);
  emptyNow.current = empty;
  const seenPeople = useRef(people);
  useEffect(() => {
    if (seenPeople.current === people) return;
    seenPeople.current = people;
    if (!emptyNow.current) return;
    let alive = true;
    open(name, versionId || undefined).then(
      (x) => {
        if (alive) setGot({ key: reqKey, data: x });
      },
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [people, open, name, versionId, reqKey]);
  useEffect(() => {
    let alive = true;
    open(name, versionId || undefined).then(
      (x) => {
        if (alive) setGot({ key: reqKey, data: x });
      },
      (err: unknown) => {
        if (alive) {
          setGot({ key: reqKey, data: { owner: undefined, site: null, error: err instanceof Error ? err.message : String(err) } });
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [open, name, versionId, reqKey]);
  const shown: (Opened & { readonly error?: string }) | null = (got?.key === reqKey ? got.data : null) ?? immediate;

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

  const from = usePanelInfo((i) => i.from);
  const showCallerBack = from !== undefined && from !== "/" && !from.startsWith("/garden") && !from.startsWith("/@");
  const cornerPill =
    !strolling && go ? (
      <nav className="dr-corner" aria-label={t("Gallery navigation")}>
        {showCallerBack ? (
          <>
            <a
              className="dr-corner-home"
              href={from}
              data-corner-back=""
              data-up="/garden"
              aria-label={t("Back")}
              title={t("Back")}
              onClick={(e) => {
                if (e.defaultPrevented || e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                if (up) up("/garden");
                else go(from);
              }}
            >
              <ChevronLeft size={15} aria-hidden="true" />
            </a>
            <i className="dr-corner-sep" aria-hidden="true" />
          </>
        ) : null}
        <a
          className="dr-corner-home"
          href="/"
          aria-label={t("Back to Home")}
          title={t("Back to Home")}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            go("/");
          }}
        >
          {homeGlyph}
        </a>
        <i className="dr-corner-sep" aria-hidden="true" />
        <a
          className="dr-corner-garden"
          href="/garden"
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            go("/garden");
          }}
        >
          <span>{t("Garden", { $ctx: "App name: Garden, a person's own website" })}</span>
        </a>
      </nav>
    ) : null;

  const floatingNav = strollPill ?? cornerPill;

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
      {floatingNav}
    </div>
  );

  if (!shown || (byDid && lead !== null))
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read">
          <SectionSkeleton variant="reader" label={`@${name}`} />
        </div>
        {floatingNav}
      </div>
    );
  if (shown.error !== undefined) return fallback(t("Couldn’t connect."));
  if (!shown.owner) return fallback(t("Couldn’t find this garden."));
  if (shown.upload) {
    const rest = String(sub || "")
      .replace(/^@/, "")
      .split("/")
      .slice(1)
      .map(encodeURIComponent)
      .join("/");
    return (
      <div className="dr-read-page dr-plot">
        <iframe
          className="dr-plot-frame"
          src={shown.upload.src + rest}
          title={`/@${name}`}
          sandbox={PLOT_SANDBOX}
          referrerPolicy="no-referrer"
        />
        {floatingNav}
      </div>
    );
  }
  const site = shown.site;
  if (!site) return fallback(t("Nothing in this garden yet"));
  if (site.off) return fallback(t("Unpublished", { $ctx: "Read page: the owner has taken this site offline" }));
  return (
    <>
      <Site site={site} name={name} page={page} useFile={useFile} renderSlot={renderSlot} t={t} />
      {floatingNav}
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
  const cardBar = (renderSlot as RenderSlotOf<"garden.card"> | undefined)?.("garden.card", { did: site.by });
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
