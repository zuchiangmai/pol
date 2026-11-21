// The bar at the top of a page of the shell, and the page under it: the way
// back, the page's picture, its name; at the bar's end a place for the
// city's mark, and at the top of the page's body a place for the line that
// says how the way to the city stands. Both places are the city's to fill
// (packages/client/ui-city): a page passes what the city's row gives it, and
// the bar does not know what that is. Every shell page that is drawn under
// such a bar draws it with these, given props and nothing else: the words
// are the page's, the way back is the layout's (ui-layout backTitle, back).
// ShellPage takes the bar as a node, so a page may put there the bar the
// city's row draws itself (ui-city's factory city.bar), which can be this one
// with the city's mark in its place.
//
// The look is V0.2's (.v2page, .v2bar, .dot: page-bar.css beside this file,
// after the design's button, kiln.css), and a page drawn by React under the
// bar fills the window, as one drawn by hand did.

import type { ReactNode } from "react";
import { Icon } from "./figures.tsx";
import "./kiln.css";
import "./page-bar.css";

export interface PageBarProps {
  /** The page's name, said in the bar unless `named` is false. */
  readonly title: string;
  /** The picture beside the way back: a city's picture (`<Picture art="stele" />`), or an app's own mark. */
  readonly picture: ReactNode;
  /**
   * False for a page that says its name under the bar (工坊, 出品, 设置, an app's page): the picture stands for the
   * name there, so the name is not said twice; give the picture the name then (`<Picture title={…} />`).
   */
  readonly named?: boolean;
  /** The way back: what it says it does (返回, 返回桌面), and doing it. */
  readonly back: { readonly label: string; readonly go: () => void };
  /** The place at the bar's end for the city's mark, which the city's row draws; nothing when the page has none to give. */
  readonly city?: ReactNode;
}

/** The bar at the top of a page of the shell. */
export function PageBar({ title, picture, named = true, back, city }: PageBarProps): ReactNode {
  return (
    <div className="v2bar">
      <button type="button" className="sq dark" title={back.label} aria-label={back.label} onClick={back.go}>
        <Icon name="i-left" />
      </button>
      {picture}
      {named ? <h1>{title}</h1> : null}
      {city}
    </div>
  );
}

export interface ShellPageProps {
  /**
   * The bar at the top: a PageBar, or the bar the city's row draws with the city's mark at its end once the page
   * draws that one (ui-city's factory city.bar, `renderFactorySlot("city.bar", …)`).
   */
  readonly bar: ReactNode;
  /** The place under the bar for the line that says how the way to the city stands, which the city's row draws. */
  readonly line?: ReactNode;
  readonly children?: ReactNode;
}

/**
 * A page of the shell: its bar, the line under it as wide as the bar (its end under the city's mark), then the page's
 * body in the shell's column.
 */
export function ShellPage({ bar, line, children }: ShellPageProps): ReactNode {
  return (
    <div className="v2page">
      {bar}
      {line}
      <div className="body">{children}</div>
    </div>
  );
}

export interface PictureProps {
  /** One of the city's pictures (packages/client/ui-theme art.ts), such as "stele": the sprite's p-<art>. */
  readonly art: string;
  /** A class for the picture's ground, when the page gives it one. */
  readonly ground?: string;
  /** What the picture says when the bar does not say the page's name (`named: false`). */
  readonly title?: string;
}

/** The small square with one of the city's pictures, beside the bar's way back. */
export function Picture({ art, ground = "", title }: PictureProps): ReactNode {
  return (
    <span className={`dot p-${art} ${ground}`.trim()} title={title}>
      <Icon name={`p-${art}`} />
    </span>
  );
}
