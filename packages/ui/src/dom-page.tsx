// The one transitional component of the move to a React root (zumind 0160,
// P1b): a page of the shell that is still drawn by hand with the DOM, moved
// as it was out of apps/web main.ts into its package, is given a box (a
// container node) and its old way of drawing; what it holds open is stopped
// when the component goes. dsh has no such thing because its pages are all
// components; P2 rewrites these pages as components and this file goes.
//
// The page draws itself as it did in main.ts: `show(...)` puts its nodes in
// the box (unless the person has moved on: `live`), `hold(stop)` keeps
// something open until it goes, `again()` draws it again. It is drawn afresh
// at each move to it, and again, where it was scrolled to, when it asks or
// one of its events happens (the words, and the ones its plugin names);
// nothing else on the page is drawn again. As a page of `main` it says when
// it has drawn (ctx.layout landed), so the frame scrolls, focuses and names
// it once its nodes are there.

import { cell } from "@pol/app-kit/source";
import type {} from "@pol/ui-layout";
import type { Context, Events } from "cordis";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import type { SourceHook } from "./dsh.ts";
import "./dom-page.css";

/** What a page drawn by hand puts in its box. */
export type Child = Node | string | false | undefined;

/** The box a page drawn by hand is given, and the ways it had in main.ts. */
export interface Page {
  /** Whether this drawing is still the one on the page: false once the person moved on or it is drawn again. */
  readonly live: boolean;
  /** Puts the page's nodes in its box, in place of what was there; nothing once the drawing is not live. */
  show(...children: Child[]): void;
  /** Keeps something open (a stream, a listener) until this drawing goes, which stops it. */
  hold(stop: () => void): void;
  /** Draws the page again, where it is scrolled to. */
  again(): void;
}

/** A page's old way of drawing: given the box, it shows its nodes when it has them. */
export type PageDraw = (page: Page) => void | Promise<void>;

export interface DomPageProps {
  readonly draw: PageDraw;
  /** The move it is drawn for (ctx.layout panelInfo.move): a new one draws it afresh. */
  readonly move: number;
  /** Grows when the page is to be drawn again where it is scrolled to. */
  readonly again: number;
  /** Asks for it to be drawn again (`again` grows). */
  readonly redraw: () => void;
  /** Told once the page's nodes are in its box; nothing for a part of a page. */
  readonly landed?: () => void;
  /** Told what the drawing threw. */
  readonly report: (err: unknown) => void;
}

export function DomPage({ draw, move, again, redraw, landed, report }: DomPageProps): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const drawnFor = useRef<number | undefined>(undefined);
  // biome-ignore lint/correctness/useExhaustiveDependencies: drawn afresh for each move, again when it grows
  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    // Drawn again for the same move: it stays where it was scrolled to, as main.ts's route kept it.
    const same = drawnFor.current === move;
    drawnFor.current = move;
    const y = same ? window.scrollY : 0;
    let live = true;
    const holds: (() => void)[] = [];
    const page: Page = {
      get live() {
        return live;
      },
      show(...children) {
        if (!live) return;
        node.replaceChildren(...children.filter((c): c is Node | string => Boolean(c)));
        if (same) window.scrollTo(0, y);
        landed?.();
      },
      hold(stop) {
        if (live) holds.push(stop);
        else stop();
      },
      again: redraw,
    };
    const failed = (err: unknown): void => {
      report(err);
      if (live) landed?.();
    };
    try {
      void Promise.resolve(draw(page)).catch(failed);
    } catch (err) {
      failed(err);
    }
    return () => {
      live = false;
      for (const stop of holds.splice(0)) {
        try {
          stop();
        } catch (err) {
          report(err);
        }
      }
    };
  }, [draw, move, again]);
  return <div ref={box} className="dom-page" />;
}

/** What a page drawn by hand is registered with (domPage). */
interface DomFace {
  /** A page of `main` is drawn afresh at each move; a layer over every page is not. */
  readonly moves: boolean;
  readonly hooks: { readonly drawing: { getSnapshot(): number; subscribe(listener: () => void): () => void } };
  readonly draw: PageDraw;
  readonly redraw: () => void;
  readonly landed?: () => void;
  readonly report: (err: unknown) => void;
}

/** DomPage as an entry: the move and the count of redrawings are read from hooks. */
function DomEntry({
  usePanelInfo,
  useDrawing,
  moves,
  draw,
  redraw,
  landed,
  report,
}: Omit<DomFace, "hooks"> & {
  readonly usePanelInfo: SourceHook<{ readonly move: number }>;
  readonly useDrawing: SourceHook<number>;
}): ReactNode {
  const move = usePanelInfo((info) => (moves ? info.move : 0));
  const again = useDrawing((n) => n);
  return <DomPage draw={draw} move={move} again={again} redraw={redraw} {...(landed ? { landed } : {})} report={report} />;
}

export interface DomPageOptions {
  /** The entry's key in `main`, or its id in `shell.overlay`. */
  readonly key: string;
  readonly draw: PageDraw;
  /** Where it goes: a page of `main` (the default), or a layer over every page. */
  readonly slot?: "main" | "shell.overlay";
  /** The events that draw it again, besides the words changing. */
  readonly again?: readonly (keyof Events)[];
  /** False for what the words do not draw again (a node that keeps its own words, which moving would close). */
  readonly words?: boolean;
  /** Its place among the overlay's entries. */
  readonly order?: number;
}

/**
 * Registers a page drawn by hand, for as long as `ctx`'s plugin stays loaded: an entry of `main` under `key` (one
 * that says itself when it has drawn, ctx.layout later), or of `shell.overlay`. What it returns draws it again.
 */
export function domPage(ctx: Context, options: DomPageOptions): { readonly again: () => void } {
  const drawing = cell(0);
  const again = (): void => drawing.set(drawing.getSnapshot() + 1);
  const events: (keyof Events)[] = [...(options.words === false ? [] : ["locale/change" as const]), ...(options.again ?? [])];
  for (const event of events) ctx.on(event, again);
  const report = (err: unknown): void => ctx.logger(options.key).warn(err);
  if ((options.slot ?? "main") === "main") {
    ctx.layout.later(options.key);
    const face: DomFace = {
      moves: true,
      hooks: { drawing },
      draw: options.draw,
      redraw: again,
      landed: () => ctx.layout.landed(),
      report,
    };
    ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: options.key, inject: () => face }, DomEntry));
  } else {
    const face: DomFace = { moves: false, hooks: { drawing }, draw: options.draw, redraw: again, report };
    ctx.slots.inject("shell.overlay", () =>
      ctx.slots.register({ name: "shell.overlay", id: options.key, order: options.order ?? 0, inject: () => face }, DomEntry),
    );
  }
  return { again };
}
