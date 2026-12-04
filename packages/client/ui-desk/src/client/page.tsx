import type { AppEntry, EntryProps, Source, SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { TreeView } from "@pol/ui-kit/tree";
import { type ComponentType, type CSSProperties, type ReactNode, type RefObject, useCallback, useMemo, useRef } from "react";
import type { Look, Looks, Widget } from "../desk.ts";
import { markClass, markColors, markIcon } from "../mark.ts";
import type {} from "../model.ts";
import {
  type CardPlan,
  type CardSize,
  cardsOf,
  cellsOf,
  listedApps,
  PAGE_COLUMNS,
  PAGE_ROWS,
  type PlaceSize,
  pagesOf,
  tiledIds,
  tileMarks,
} from "../tiles.ts";
import type { NowFeed } from "./now-rules.ts";
import "@pol/ui-kit/kiln.css";
import "./desk.css";
import type { DeskStoreProps } from "./store.ts";

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** What the desktop's registration hands its page (index.ts). */
export interface DeskFace {
  readonly hooks: {
    /** How each installed app looks on its tile, by the app's ID (desk.ts looksOf). */
    readonly looks: Source<Looks>;
    /** What apps published by others draw into home.apps (desk.ts widgetsOf). */
    readonly widgets: Source<readonly Widget[]>;
    /** Whether ui-identity's row is up, whose 登录 the desktop's button leads to (index.ts). */
    readonly canLogin: Source<boolean>;
    /** The last key that turns a page of the home on a computer, counted so the same key twice is two turns. */
    readonly turns: Source<Turn>;
    /** What 此刻 reads while it is the home: the city's calendar, the archive's newest items, the minute it is now. */
    readonly now: Source<NowFeed>;
  };
  /**
   * The words of V0.2's shared domain (os), the passport's and 设置's (hall), which the desktop says as V0.2 said them,
   * and the kernel's (登录, as ui-identity's page is called).
   */
  readonly words: { readonly os: Say; readonly passport: Say; readonly hall: Say; readonly kernel: Say };
  /** Opens an installed app's page, at its address on this device. */
  readonly openApp: (id: string) => void;
  /** Pre-fetches an installed app's bundle and client chunk on pointer hover or focus. */
  readonly warmApp?: (id: string) => void;
  /** Starts mounting an installed app on pointer press before navigation fires. */
  readonly activateApp?: (id: string) => void;
  /** Opens the sheet about the person on this device (ui-identity's). */
  readonly openMe: () => void;
  /** With no identity on this device: 登录 (ui-identity's page). */
  readonly login: () => void;
  /** With no identity on this device: 注册 (ui-identity's /new). */
  readonly signup?: () => void;
  /** Told what a callback of an app's tree throws. */
  readonly report: (err: unknown) => void;
  /** Once a callback of an app's tree has finished: the trees are drawn again. */
  readonly after: () => void;
}

/** A key that turns the home's page: `by` -1 back, 1 on; `n` counts the keys pressed. */
export interface Turn {
  readonly n: number;
  readonly by: -1 | 0 | 1;
}

export type DeskProps = EntryProps<"main", DeskFace, "desk.card", "pol-shell"> & DeskStoreProps;
type T = DeskProps["t"];

/** The desktop's home on a phone: apps and cards share pages of icons, the library last. */
export function DeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Pages} />;
}

/** The desktop's frame (the city's button, the person's mark or 登录) around a home of pages, `Home`. */
export function DeskFrame({
  Home,
  renderSlot,
  renderFactorySlot,
  useMe,
  useAvatar,
  useFile,
  useApps,
  useCity,
  useTile,
  useLooks,
  useWidgets,
  useCanLogin,
  useTurns,
  useStore,
  actions,
  go,
  openApp,
  warmApp,
  activateApp,
  openMe,
  login,
  signup,
  report,
  after,
  words,
  t,
}: DeskProps & { readonly Home: ComponentType<HomeProps> }): ReactNode {
  const me = useMe((value) => value.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  return (
    <div id="desk">
      <header className="top">
        {renderFactorySlot("city.button", {})}
        <div className="me-slot">
          {me !== undefined ? (
            <button className="me-btn" title={words.hall("Identity")} aria-label={words.hall("Identity")} type="button" onClick={openMe}>
              <PersonAvatar did={me} avatar={avatar} useFile={useFile} size={44} />
            </button>
          ) : canLogin ? (
            <>
              <Button className="login-btn" onClick={login}>
                {words.kernel("Sign In")}
              </Button>
              <Button variant="primary" className="signup-btn" onClick={signup ?? (() => go("/new"))}>
                {t("Sign Up")}
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <Home
        renderSlot={renderSlot}
        signed={me !== undefined}
        useApps={useApps}
        useCity={useCity}
        useTile={useTile}
        useLooks={useLooks}
        useTurns={useTurns}
        useStore={useStore}
        actions={actions}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        {...(activateApp ? { activateApp } : {})}
        words={words}
        t={t}
        tail={me !== undefined ? <Widgets useWidgets={useWidgets} report={report} after={after} /> : null}
      />
    </div>
  );
}

/** What a home of pages is handed by the desktop's frame. */
export type HomeProps = Pick<
  DeskProps,
  | "renderSlot"
  | "useApps"
  | "useCity"
  | "useTile"
  | "useLooks"
  | "useTurns"
  | "useStore"
  | "actions"
  | "go"
  | "openApp"
  | "warmApp"
  | "activateApp"
  | "words"
  | "t"
> & { readonly signed: boolean; readonly tail: ReactNode };

interface Place {
  readonly key: string;
  readonly size: PlaceSize;
  readonly app?: AppEntry;
}

const PASSPORT: Place = { key: "shell.passport", size: "icon" };
const ADD: Place = { key: "shell.add", size: "icon" };
const PER_PAGE = PAGE_COLUMNS * PAGE_ROWS;
const GRID = { "--cols": PAGE_COLUMNS, "--rows": PAGE_ROWS } as CSSProperties;

/** The apps with a tile for this person and the cards that stand for them. */
export interface Shown {
  readonly shown: readonly AppEntry[];
  readonly cards: readonly CardPlan<AppEntry>[];
}

/** The apps that have a tile for this person, and the cards of pol's own apps among them when someone is signed in. */
export function useShown({ useApps, useCity, useLooks }: Pick<DeskProps, "useApps" | "useCity" | "useLooks">, signed: boolean): Shown {
  const apps = useApps((list) => list);
  const loaded = useCity((city) => city.loaded);
  const resident = useCity((city) => city.resident);
  const roles = useCity((city) => city.roles);
  const here = useMemo(() => (loaded ? { resident, roles: new Set<string>(roles) } : undefined), [loaded, resident, roles]);
  const tiled = useLooks((looks) => tiledIds(apps, looks, here).join(" "));
  const shown = useMemo(() => tiled.split(" ").flatMap((id) => apps.find((app) => app.id === id) ?? []), [apps, tiled]);
  const failed = useLooks((looks) =>
    Object.keys(looks)
      .filter((id) => looks[id]?.error !== undefined)
      .join(" "),
  );
  const cards = useMemo(() => {
    const down = new Set(failed.split(" "));
    return (signed ? cardsOf(shown) : []).filter(({ app }) => !down.has(app.id));
  }, [shown, signed, failed]);
  return { shown, cards };
}

/** A row of pages that snap: the page shown, the box's ref and scroll handler, and a way to turn to a page. */
export interface Pager {
  readonly page: number;
  readonly hold: (el: HTMLDivElement | null) => void;
  readonly turned: () => void;
  readonly turn: (at: number) => void;
  readonly box: RefObject<HTMLDivElement | null>;
}

/** Keeps the page shown in the desktop's store as the row of pages scrolls, and turns to a page on request. */
export function usePager({ useStore, actions }: Pick<DeskProps, "useStore" | "actions">): Pager {
  const page = useStore((state) => state.page);
  const box = useRef<HTMLDivElement | null>(null);
  const left = useRef(page);
  const hold = useCallback((el: HTMLDivElement | null) => {
    box.current = el;
    if (left.current > 0) el?.children[left.current]?.scrollIntoView?.({ behavior: "instant", inline: "start", block: "nearest" });
  }, []);
  const turned = (): void => {
    const el = box.current;
    if (!el || el.clientWidth === 0) return;
    const at = Math.round(Math.abs(el.scrollLeft) / el.clientWidth);
    if (at !== page) actions.setPage(at);
  };
  const turn = useCallback((at: number): void => box.current?.children[at]?.scrollIntoView?.({ inline: "start", block: "nearest" }), []);
  return { page, hold, turned, turn, box };
}

function Pages({
  renderSlot,
  signed,
  useApps,
  useCity,
  useTile,
  useLooks,
  useStore,
  actions,
  go,
  openApp,
  warmApp,
  activateApp,
  words,
  t,
  tail,
}: HomeProps): ReactNode {
  const { shown, cards } = useShown({ useApps, useCity, useLooks }, signed);
  const pages = useMemo(() => {
    const placed = cards.map(({ app, size }): Place => ({ key: `card:${app.id}`, size, app }));
    const icons = shown.map((app): Place => ({ key: app.id, size: "icon", app }));
    return pagesOf([...placed, PASSPORT, ...icons, ADD], PER_PAGE, (place) => cellsOf(place.size));
  }, [shown, cards]);
  const { page, hold, turned, turn } = usePager({ useStore, actions });
  const numbers = Array.from({ length: pages.length }, (_, at) => at + 1);
  return (
    <>
      <div className="pages" style={GRID} ref={hold} onScroll={turned}>
        {numbers.map((n) => (
          <section key={n} className="page" aria-label={t("Page {n}", { n })}>
            {(pages[n - 1] ?? []).map((place) =>
              place === PASSPORT ? (
                <button key={place.key} className="tile" type="button" onClick={() => go("/passport")}>
                  <span className="tile-mark p-passport">
                    <Icon name="p-passport" />
                  </span>
                  <span className="tile-name">{words.passport("Passport")}</span>
                </button>
              ) : place.app && place.size !== "icon" ? (
                <CardPlace key={place.key} app={place.app} size={place.size} useLooks={useLooks} openApp={openApp}>
                  {renderSlot("desk.card", { size: place.size }, { entryKey: place.app.name })}
                </CardPlace>
              ) : place.app ? (
                <AppTile
                  key={place.key}
                  app={place.app}
                  useLooks={useLooks}
                  useTile={useTile}
                  openApp={openApp}
                  warmApp={warmApp}
                  activateApp={activateApp}
                />
              ) : (
                <AddTile key={place.key} go={go} words={words} t={t} />
              ),
            )}
            {n === 1 ? tail : null}
          </section>
        ))}
        <Library apps={shown} useLooks={useLooks} useStore={useStore} actions={actions} openApp={openApp} t={t} />
      </div>
      <nav className="dots" aria-label={t("Pages")}>
        {numbers.map((n) => (
          <button
            key={n}
            className="dot"
            type="button"
            aria-label={t("Page {n}", { n })}
            aria-current={page === n - 1 ? "page" : undefined}
            onClick={() => turn(n - 1)}
          />
        ))}
        <button
          className="dot"
          type="button"
          aria-label={t("All Apps")}
          aria-current={page === pages.length ? "page" : undefined}
          onClick={() => turn(pages.length)}
        />
      </nav>
    </>
  );
}

interface AppTileProps {
  readonly app: AppEntry;
  readonly useLooks: SourceHook<Looks>;
  readonly useTile: DeskProps["useTile"];
  readonly openApp: DeskFace["openApp"];
  readonly warmApp?: DeskFace["warmApp"];
  readonly activateApp?: DeskFace["activateApp"];
}

const groundOf = (look: Look): CSSProperties | undefined => {
  const colors = markColors(look);
  return colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined;
};

/** An app's tile: its mark, its name, and what its model says. */
export function AppTile({ app, useLooks, useTile, openApp, warmApp, activateApp }: AppTileProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const said = useTile(app.name, (tile) => tile);
  if (look === undefined) return null;
  const marks = tileMarks(app.title, look.error, said, app.name);
  return (
    <button
      className="tile"
      aria-label={marks.label}
      title={marks.note !== "" ? marks.note : undefined}
      data-state={marks.state}
      type="button"
      onPointerEnter={warmApp ? () => warmApp(app.id) : undefined}
      onPointerDown={activateApp ? () => activateApp(app.id) : warmApp ? () => warmApp(app.id) : undefined}
      onFocus={warmApp ? () => warmApp(app.id) : undefined}
      onClick={() => openApp(app.id)}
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

interface CardPlaceProps extends Pick<AppTileProps, "app" | "useLooks" | "openApp"> {
  readonly size: CardSize;
  readonly children: ReactNode;
}

/** A card's place: its app's ground, what the app draws, and the app's name under it. */
export function CardPlace({ app, size, useLooks, openApp, children }: CardPlaceProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  return (
    <div className="card-place" data-size={size}>
      <div className={look ? `card-face ${markClass(look)}` : "card-face"} style={look ? groundOf(look) : undefined}>
        {children}
      </div>
      <button className="card-name" type="button" onClick={() => openApp(app.id)}>
        {app.title}
      </button>
    </div>
  );
}

/** The tile that leads to the workshop, to add apps. */
export function AddTile({ go, words, t }: Pick<DeskProps, "go" | "words"> & { readonly t: T }): ReactNode {
  return (
    <button className="tile add" title={t("Install apps from Workshop")} type="button" onClick={() => go("/workshop")}>
      <span className="tile-mark">
        <Icon name="i-plus" />
      </span>
      <span className="tile-name">{words.os("Add Apps")}</span>
    </button>
  );
}

type LibraryProps = Pick<DeskProps, "useLooks" | "useStore" | "actions" | "openApp" | "t"> & {
  readonly apps: readonly AppEntry[];
  readonly kind?: "page" | "shelf";
  readonly after?: ReactNode;
  readonly label?: string;
};

/** 全部应用: every app with a tile, by name, with a search. */
export function Library({ apps, useLooks, useStore, actions, openApp, t, kind = "page", after: trailing, label }: LibraryProps): ReactNode {
  const query = useStore((state) => state.query);
  const listed = useMemo(() => listedApps(apps, query), [apps, query]);
  return (
    <section className={`${kind} library`} aria-label={label ?? t("All Apps")}>
      <h2>{t("All Apps")}</h2>
      <input
        type="search"
        value={query}
        placeholder={t("Search apps")}
        aria-label={t("Search apps")}
        onChange={(event) => actions.setQuery(event.target.value)}
      />
      {listed.length > 0 ? (
        <ul>
          {listed.map((app) => (
            <li key={app.id}>
              <LibraryRow app={app} useLooks={useLooks} openApp={openApp} />
            </li>
          ))}
          {trailing ? <li>{trailing}</li> : null}
        </ul>
      ) : (
        <>
          <p>{query.trim() === "" ? t("No apps yet") : t("No apps match your search")}</p>
          {trailing}
        </>
      )}
    </section>
  );
}

function LibraryRow({ app, useLooks, openApp }: Pick<AppTileProps, "app" | "useLooks" | "openApp">): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  if (look === undefined) return null;
  return (
    <button className="row" type="button" onClick={() => openApp(app.id)}>
      <span className={`tile-mark row-mark ${markClass(look)}`} style={groundOf(look)}>
        <Icon name={markIcon(look)} />
      </span>
      <span className="row-name">{app.title}</span>
    </button>
  );
}

function Widgets({ useWidgets, report, after }: Pick<DeskProps, "useWidgets" | "report" | "after">): ReactNode {
  const widgets = useWidgets((list) => list);
  return (
    <section className="widgets">
      <div>
        {widgets.map((widget) => (
          <TreeView key={widget.key} view={widget.view} report={report} after={after} />
        ))}
      </div>
    </section>
  );
}
