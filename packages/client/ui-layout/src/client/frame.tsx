import { homeTitle } from "@pol/contract/routes";
import type { EntryProps, Source, SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Drawn, PanelInfo } from "../index.ts";
import { documentTitle } from "../routes.ts";
import "@pol/ui-kit/kiln.css";
import "./base.css";
import "./shell.css";
import "./frame.css";

interface EmbeddedGate {
  readonly href: () => string;
  readonly copy: (text: string) => Promise<boolean>;
}

/** What the layout row hands its frame (client/index.ts). */
export interface FrameFace {
  readonly hooks: {
    /** The keys of the entries registered in `main` now. */
    readonly pages: Source<ReadonlySet<string>>;
    /** The move whose page has drawn (ctx.layout landing). */
    readonly landing: Source<number>;
  };
  readonly entriesAt: (info: PanelInfo) => readonly Drawn[];
  readonly titleOf: (info: PanelInfo) => string | undefined;
  readonly wideAt: (info: PanelInfo) => boolean;
  /** The page on the page has drawn. */
  readonly landed: () => void;
  /**
   * The city's name and tagline the page's head came with (client/index.ts): the tab's while the city's own are not
   * known here. A tagline of "" says the city has none; undefined, the head did not say.
   */
  readonly site: { readonly name: string | undefined; readonly tagline: string | undefined };
  /** Puts the page's name in the tab. */
  readonly named: (title: string) => void;
  /** A move's page has drawn: scroll to `y`; the first time, the loading page is told the page is there. */
  readonly arrived: (y: number, pageEl: HTMLElement | null) => void;
  readonly embedded?: EmbeddedGate;
}

type FrameProps = EntryProps<"root", FrameFace, "main" | "shell.overlay", "pol-shell">;

function EmbeddedPageGate({
  title,
  embedded,
  t,
}: {
  readonly title: string;
  readonly embedded: EmbeddedGate;
  readonly t: FrameProps["t"];
}): ReactNode {
  const [copied, setCopied] = useState<boolean | null>(null);
  const href = embedded.href();
  return (
    <div className="pol-embed-gate">
      <section className="pol-embed-card">
        <h1>{title}</h1>
        <p className="pol-embed-help">{t("This page does not run in an embedded frame. Open it in a new browser tab.")}</p>
        <div className="pol-embed-actions">
          <a className="pol-embed-open" href={href} target="_blank" rel="noopener noreferrer">
            {t("Open in Browser")}
          </a>
          <Button variant="secondary" onClick={() => void embedded.copy(href).then(setCopied)}>
            {copied === true ? t("Link Copied") : t("Copy Link")}
          </Button>
        </div>
        {copied === false ? <p className="mono pol-embed-url">{href}</p> : null}
      </section>
    </div>
  );
}

export function Frame({
  usePanelInfo,
  usePages,
  useLanding,
  useCity,
  renderSlot,
  entriesAt,
  titleOf,
  wideAt,
  landed,
  site,
  named,
  arrived,
  embedded,
  t,
}: FrameProps): ReactNode {
  const info = usePanelInfo((value) => value);
  const pages = usePages((value) => value);
  const candidates = entriesAt(info);
  const shown = candidates.find((drawn) => pages.has(drawn.key)) ?? (candidates[candidates.length - 1] as Drawn);
  const page = useRef<HTMLDivElement>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each move and each entry that draws it
  useLayoutEffect(() => {
    landed();
  }, [info.move, shown.key, landed]);

  return (
    <>
      <div ref={page} className="pol-page" data-wide={wideAt(info) || undefined} tabIndex={-1}>
        {embedded ? (
          <EmbeddedPageGate title={titleOf(info) || site.name || t("This city")} embedded={embedded} t={t} />
        ) : (
          renderSlot("main", { sub: shown.sub }, { entryKey: shown.key })
        )}
      </div>
      <Arrival
        usePanelInfo={usePanelInfo}
        useLanding={useLanding}
        useCity={useCity}
        titleOf={titleOf}
        site={site}
        named={named}
        arrived={arrived}
        page={page}
        t={t}
      />
      {renderSlot("shell.overlay", {})}
    </>
  );
}

interface ArrivalProps {
  readonly usePanelInfo: SourceHook<PanelInfo>;
  readonly useLanding: SourceHook<number>;
  readonly useCity: FrameProps["useCity"];
  readonly titleOf: FrameFace["titleOf"];
  readonly site: FrameFace["site"];
  readonly named: FrameFace["named"];
  readonly arrived: FrameFace["arrived"];
  readonly page: RefObject<HTMLDivElement | null>;
  readonly t: FrameProps["t"];
}

function CityArrival({
  useCity,
  path,
  pageTitle,
  site,
  t,
  onTitle,
}: {
  readonly useCity: NonNullable<ArrivalProps["useCity"]>;
  readonly path: string;
  readonly pageTitle: string | undefined;
  readonly site: FrameFace["site"];
  readonly t: FrameProps["t"];
  readonly onTitle: (title: string) => void;
}): null {
  const city = useCity((value) => value.name);
  const tagline = useCity((value) => value.tagline);
  const name = city || site.name || t("This city");
  const title = path === "/" ? homeTitle(name, tagline ?? site.tagline) : documentTitle(pageTitle, name);
  useEffect(() => onTitle(title), [onTitle, title]);
  return null;
}

function Arrival({ usePanelInfo, useLanding, useCity, titleOf, site, named, arrived, page, t }: ArrivalProps): ReactNode {
  const info = usePanelInfo((value) => value);
  const landing = useLanding((value) => value);
  const pageTitle = titleOf(info);
  const fallbackName = site.name || t("This city");
  const standaloneTitle = info.path === "/" ? homeTitle(fallbackName, site.tagline) : documentTitle(pageTitle, fallbackName);
  const titleNow = useRef(standaloneTitle);
  titleNow.current = standaloneTitle;
  const [said, setSaid] = useState("");

  useEffect(() => {
    if (!useCity) named(standaloneTitle);
  }, [useCity, named, standaloneTitle]);

  const handled = useRef(-1);
  useEffect(() => {
    if (landing !== info.move || handled.current === info.move) return;
    handled.current = info.move;
    arrived(info.y, page.current);
    if (!info.moved) return;
    page.current?.focus({ preventScroll: true });
    setSaid("");
    const timer = setTimeout(() => setSaid(titleNow.current), 100);
    return () => clearTimeout(timer);
  }, [landing, info.move, info.moved, info.y, arrived, page]);

  return (
    <>
      {useCity ? (
        <CityArrival
          useCity={useCity}
          path={info.path}
          pageTitle={pageTitle}
          site={site}
          t={t}
          onTitle={(next) => {
            titleNow.current = next;
            named(next);
          }}
        />
      ) : null}
      <p className="visually-hidden" id="route-announcer" aria-live="polite" aria-atomic="true">
        {said}
      </p>
    </>
  );
}
