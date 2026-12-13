import { type ReactNode, useMemo } from "react";
import { groundOf, type Look, type Looks, listedApps, markClass, markIcon, type TileSignal, tileMarks } from "./app-look.ts";
import { Icon } from "./figures.tsx";

/** An installed app as its tile names it: its ID, its name in the workshop and what it is called in the person's language. */
export interface TileApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
}

export interface AppTileProps {
  readonly app: TileApp;
  readonly look: Look;
  /** What the app's model says on its tile, if anything. */
  readonly said?: TileSignal | undefined;
  readonly open: (id: string) => void;
  /** Pre-fetches the app while the pointer is over its tile or the tile has focus. */
  readonly warm?: ((id: string) => void) | undefined;
  /** Starts the app as the pointer goes down, before the press opens it. */
  readonly activate?: ((id: string) => void) | undefined;
  /** True while the home is edited: the tile opens nothing. */
  readonly still?: boolean | undefined;
}

/**
 * An app's tile on the home: its mark, its name, and what its model says (a count, a dot, or that it could not run).
 * Each home theme gives the tile its own look through `.tile`, `.tile-mark`, `.tile-name`, `.tile-count` and `.tile-dot`.
 */
export function AppTile({ app, look, said, open, warm, activate, still }: AppTileProps): ReactNode {
  const marks = tileMarks(app.title, look.error, said, app.name);
  return (
    <button
      className="tile"
      inert={still || undefined}
      aria-label={marks.label}
      title={marks.note !== "" ? marks.note : undefined}
      data-state={marks.state}
      type="button"
      onPointerEnter={warm ? () => warm(app.id) : undefined}
      onPointerDown={activate ? () => activate(app.id) : warm ? () => warm(app.id) : undefined}
      onFocus={warm ? () => warm(app.id) : undefined}
      onClick={() => open(app.id)}
    >
      <span className={`tile-mark ${markClass(look)}`} style={groundOf(look)}>
        <Icon name={markIcon(look)} />
        {marks.count !== undefined ? (
          <b className="tile-count" aria-hidden="true">
            {marks.count}
          </b>
        ) : marks.dot ? (
          <b className="tile-dot" aria-hidden="true" />
        ) : null}
      </span>
      <span className="tile-name">{app.title}</span>
    </button>
  );
}

export function PageTile({
  tile,
  open,
  still,
  full,
}: {
  readonly tile: { readonly title: string; readonly icon: string; readonly color?: string; readonly ground?: string };
  readonly open: () => void;
  readonly still?: boolean | undefined;
  readonly full?: boolean;
}): ReactNode {
  const mark = { icon: tile.icon, color: tile.color ?? "blue" };
  const ground = tile.ground ? `${markClass(mark)} ${tile.ground}` : markClass(mark);
  const icon = <Icon name={markIcon(mark)} />;
  return full ? (
    <button className={`tile ${ground}`} type="button" style={groundOf(mark)} onClick={open}>
      {icon}
      <span>{tile.title}</span>
    </button>
  ) : (
    <button className="tile" type="button" inert={still} onClick={open}>
      <span className={`tile-mark ${ground}`} style={groundOf(mark)}>
        {icon}
      </span>
      <span className="tile-name">{tile.title}</span>
    </button>
  );
}

export interface AddTileProps {
  /** What the tile is called under its plus. */
  readonly name: string;
  /** What pointing at it says. */
  readonly title: string;
  readonly open: () => void;
  readonly still?: boolean | undefined;
}

/** The tile that leads to the workshop, to add apps. */
export function AddTile({ name, title, open, still }: AddTileProps): ReactNode {
  return (
    <button className="tile add" title={title} type="button" inert={still || undefined} onClick={open}>
      <span className="tile-mark">
        <Icon name="i-plus" />
      </span>
      <span className="tile-name">{name}</span>
    </button>
  );
}

/** What the library says, in the home's words. */
export interface LibraryWords {
  readonly all: string;
  readonly search: string;
  readonly none: string;
  readonly unmatched: string;
}

export interface AppLibraryProps {
  readonly apps: readonly TileApp[];
  readonly looks: Looks;
  readonly query: string;
  readonly ask: (query: string) => void;
  readonly open: (id: string) => void;
  readonly words: LibraryWords;
  /** `page` stands as a page of the home; `shelf` beside the computer's home. */
  readonly kind?: "page" | "shelf" | undefined;
  /** What follows the last app, such as the tile that leads to the workshop. */
  readonly after?: ReactNode;
  /** What the section is called for a screen reader; the library's heading by default. */
  readonly label?: string | undefined;
}

/** 全部应用: every app with a tile, by what it is called, with a search. */
export function AppLibrary({ apps, looks, query, ask, open, words, kind = "page", after, label }: AppLibraryProps): ReactNode {
  const listed = useMemo(() => listedApps(apps, query), [apps, query]);
  return (
    <section className={`${kind} library`} aria-label={label ?? words.all}>
      <h2>{words.all}</h2>
      <input
        type="search"
        value={query}
        placeholder={words.search}
        aria-label={words.search}
        onChange={(event) => ask(event.target.value)}
      />
      {listed.length > 0 ? (
        <ul>
          {listed.map((app) => {
            const look = looks[app.id];
            return look === undefined ? null : (
              <li key={app.id}>
                <button className="row" type="button" onClick={() => open(app.id)}>
                  <span className={`tile-mark row-mark ${markClass(look)}`} style={groundOf(look)}>
                    <Icon name={markIcon(look)} />
                  </span>
                  <span className="row-name">{app.title}</span>
                </button>
              </li>
            );
          })}
          {after ? <li>{after}</li> : null}
        </ul>
      ) : (
        <>
          <p>{query.trim() === "" ? words.none : words.unmatched}</p>
          {after}
        </>
      )}
    </section>
  );
}
