// The frame, registered into the built-in `root` slot, as dsh's AppFrame is
// (dsh-client-ui-layout src/client/AppFrame.tsx): it declares the two places
// every page of pol has, `main` (the page, by key) and `shell.overlay` (what
// lies over it), and draws them. Which entry of `main` draws the address is
// ctx.layout's (entriesAt); the frame draws the first one registered.
//
// dsh's frame has three columns and a session title; pol's page is one column
// (V0.2's look; the page's element defaults are base.css beside this file,
// what the shell gives every page is shell.css, and the kernel's dialog's
// buttons are the design's, @pol/ui-kit kiln.css), so what is kept of dsh is
// the split of the work: the frame owns the main area and the overlay and
// subscribes only to where the page is and which pages there are; the page's name goes
// in the tab from a component of its own beside it (dsh's DocumentTitle), so
// what only the name reads draws only that. pol's own, because dsh moves
// between panels without a history: once a move's page has drawn (layout
// `landing`), the page is scrolled to where it was left (going back) or to its
// top, and, for a move from another page, focus goes to the page and its name
// is said to screen readers (as Gatsby's route announcer does). That is the
// same component's, so its state draws the announcer and not the page.

import { homeTitle } from "@pol/contract/routes";
import type { EntryProps, Source, SourceHook } from "@pol/ui";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Drawn, PanelInfo } from "../index.ts";
import { documentTitle } from "../routes.ts";
import "@pol/ui-kit/kiln.css";
import "./base.css";
import "./shell.css";
import "./frame.css";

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
  readonly arrived: (y: number) => void;
}

export type FrameProps = EntryProps<"root", FrameFace, "main" | "shell.overlay", "pol-shell">;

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
  t,
}: FrameProps): ReactNode {
  const info = usePanelInfo((value) => value);
  const pages = usePages((value) => value);
  const candidates = entriesAt(info);
  // The first entry that is registered draws the page; the last one says nothing answers.
  const shown = candidates.find((drawn) => pages.has(drawn.key)) ?? (candidates[candidates.length - 1] as Drawn);
  const page = useRef<HTMLDivElement>(null);

  // A page drawn by React is there once committed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once for each move and each entry that draws it
  useLayoutEffect(() => {
    landed();
  }, [info.move, shown.key, landed]);

  return (
    <>
      <div ref={page} className="pol-page" data-wide={wideAt(info) || undefined} tabIndex={-1}>
        {renderSlot("main", { sub: shown.sub }, { entryKey: shown.key })}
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
  /** The page's box, which takes focus after a move. */
  readonly page: RefObject<HTMLDivElement | null>;
  readonly t: FrameProps["t"];
}

/** The page's name in the tab (dsh's DocumentTitle), and what follows a move once its page has drawn. */
function Arrival({ usePanelInfo, useLanding, useCity, titleOf, site, named, arrived, page, t }: ArrivalProps): ReactNode {
  const info = usePanelInfo((value) => value);
  const landing = useLanding((value) => value);
  const city = useCity((value) => value.name);
  const tagline = useCity((value) => value.tagline);
  // Not known here yet: the name and tagline the page's head came with, so the tab keeps the host's title from the
  // first byte. The home page's title has the tagline after the name (zumind 0180); every other page's the name.
  const name = city || site.name || t("本城");
  const title = info.path === "/" ? homeTitle(name, tagline ?? site.tagline) : documentTitle(titleOf(info), name);
  const titleNow = useRef(title);
  titleNow.current = title;
  const [said, setSaid] = useState("");

  useEffect(() => named(title), [named, title]);

  const handled = useRef(-1);
  useEffect(() => {
    if (landing !== info.move || handled.current === info.move) return;
    handled.current = info.move;
    arrived(info.y);
    if (!info.moved) return;
    // Focus starts at the page, not on the link that was pressed, which the new page has replaced.
    page.current?.focus({ preventScroll: true });
    // Cleared first and said a moment later, so the same name twice in a row is said again (a timer, not an
    // animation frame: frames do not run in a tab in the background).
    setSaid("");
    const timer = setTimeout(() => setSaid(titleNow.current), 100);
    return () => clearTimeout(timer);
  }, [landing, info.move, info.moved, info.y, arrived, page]);

  return (
    <p className="visually-hidden" id="route-announcer" aria-live="polite" aria-atomic="true">
      {said}
    </p>
  );
}
