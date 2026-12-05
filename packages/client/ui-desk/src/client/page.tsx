import type { HomeLayout } from "@pol/apps";
import type { Standing } from "@pol/contract/market";
import { forPerson } from "@pol/contract/market";
import type { AppEntry, EntryProps, Source, SourceHook } from "@pol/ui";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { ContextMenu, type ContextMenuEntry } from "@pol/ui-kit/context-menu";
import type { DeskMark } from "@pol/ui-kit/desk-card";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { TreeView } from "@pol/ui-kit/tree";
import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Look, Looks, Widget, WidgetChoices } from "../desk.ts";
import {
  drawnSize,
  footprints,
  homeOf,
  mineNumber,
  newPageId,
  type PageRow,
  type PageScreen,
  pageOf,
  pageRowsFor,
  pagesFor,
  roomFor,
  type ScreenGrid,
  type ShownPage,
  screensOf,
  spotOf,
  withChoice,
  withHidden,
  withOrder,
  withoutPage,
  withoutWidget,
  withPage,
  withPageOrder,
  withSize,
  withWidget,
  withWidgetAt,
} from "../home.ts";
import { markClass, markColors, markIcon } from "../mark.ts";
import type { DeskEditApp, DeskWidgetOwner, WidgetOffer, WidgetOption, WidgetShape } from "../model.ts";
import {
  type CardSize,
  listedApps,
  PAGE_COLUMNS,
  PAGE_ROWS,
  type PlaceSize,
  pagesOf,
  spansOf,
  tiledIds,
  tileMarks,
  widgetsFrom,
} from "../tiles.ts";
import { ChoiceSheet } from "./choice-sheet.tsx";
import type { NowFeed } from "./now-rules.ts";
import { PageSheet } from "./page-sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./desk.css";
import { type Arranging, type Grip, type Sizer, type Spans, useArrange } from "./drag.ts";
import { useHold } from "./press.ts";
import { shapeWord } from "./shape-words.ts";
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
    /** The widgets apps register into desk.widget (desk.ts offersOf). */
    readonly offers: Source<readonly WidgetOffer[]>;
    /** What each widget that may be set offers to show, by its ID (desk.ts choicesOf). */
    readonly choices: Source<WidgetChoices>;
    /** The home's pages as the person left them; undefined until they edit it (AppsService arrangement). */
    readonly home: Source<HomeLayout | undefined>;
  };
  /**
   * Keeps the home's pages as the person edited them: they go to their other devices (AppsService arrangeHome). The
   * change is drawn by a view transition unless `animate` is false, for a change the person's pointer has drawn or one
   * made in a sheet, whose transition would lift the widgets over it.
   */
  readonly arrangeHome: (home: HomeLayout, animate?: boolean) => void;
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

export type DeskProps = EntryProps<"main", DeskFace, "desk.widget" | "desk.edit", "pol-shell"> & DeskStoreProps;
type T = DeskProps["t"];

/** The desktop's home on a phone: the home's pages of widgets, then the apps' icons, the library last. */
export function DeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Pages} />;
}

/**
 * The desktop's frame (the city's button, the person's mark or 登录) around a home of pages, `Home`. A long press on a
 * widget edits the home; Escape ends it. On a phone, while the home is edited, 完成 stands in the city button's place
 * and ＋ (添加小组件) in the person's; on a computer (`wide`), `Home` draws what editing it needs.
 */
export function DeskFrame({
  Home,
  wide = false,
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
  useOffers,
  useChoices,
  useHome,
  useNow,
  useStore,
  actions,
  go,
  openApp,
  warmApp,
  activateApp,
  openMe,
  login,
  signup,
  arrangeHome,
  report,
  after,
  words,
  t,
}: DeskProps & { readonly Home: ComponentType<HomeProps>; readonly wide?: boolean }): ReactNode {
  const me = useMe((value) => value.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  const editing = useStore((state) => state.editing) && me !== undefined;
  const phoneEditing = editing && !wide;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and a press on a page's bare ground end editing as 完成 does, which stays the control
    <div
      id="desk"
      data-editing={editing ? "" : undefined}
      onKeyDown={
        editing
          ? (event) => {
              if (event.key === "Escape") actions.setEditing(false);
            }
          : undefined
      }
      onClick={
        editing
          ? (event) => {
              if (event.target instanceof Element && event.target.matches(BARE)) actions.setEditing(false);
            }
          : undefined
      }
    >
      <header className="top">
        {phoneEditing ? (
          <Button className="done-btn" variant="primary" onClick={() => actions.setEditing(false)}>
            {t("Done")}
          </Button>
        ) : (
          renderFactorySlot("city.button", {})
        )}
        <div className="me-slot">
          {phoneEditing ? (
            <button
              className="add-widget"
              type="button"
              title={t("Add Widget")}
              aria-label={t("Add Widget")}
              onClick={() => actions.setAdding(true)}
            >
              <Icon name="i-plus" className="add-widget-icon" />
            </button>
          ) : me !== undefined ? (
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
        useOffers={useOffers}
        useChoices={useChoices}
        useHome={useHome}
        useNow={useNow}
        useStore={useStore}
        actions={actions}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        {...(activateApp ? { activateApp } : {})}
        arrangeHome={arrangeHome}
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
  | "useOffers"
  | "useChoices"
  | "useHome"
  | "useNow"
  | "useStore"
  | "actions"
  | "go"
  | "openApp"
  | "warmApp"
  | "activateApp"
  | "arrangeHome"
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
const BARE = ".page, .shelf, .shelf-grid";
const GRID = { "--cols": PAGE_COLUMNS, "--rows": PAGE_ROWS } as CSSProperties;

/** The apps with a tile for this person, and the home's pages of widgets as they see them. */
export interface Shown {
  readonly shown: readonly AppEntry[];
  /** The widgets this person may put on the home: those of pol's apps shown here that came up, and for them. */
  readonly offers: readonly WidgetOffer[];
  /** The home as the person left it, or the home's own until they edit it. */
  readonly home: HomeLayout;
  readonly pages: readonly ShownPage[];
  /** Every page this person may see, hidden or not, for 编辑页面. */
  readonly rows: readonly PageRow[];
  /** The apps shown here, by name, which a widget names its app by. */
  readonly byName: ReadonlyMap<string, AppEntry>;
}

/**
 * The apps that have a tile for this person, and while someone is signed in the home's pages of widgets: of pol's apps
 * shown here that came up, those for this person, with every page of the home's own while it is `editing`.
 */
export function useShown(
  { useApps, useCity, useLooks, useOffers, useHome }: Pick<DeskProps, "useApps" | "useCity" | "useLooks" | "useOffers" | "useHome">,
  signed: boolean,
  editing: boolean,
): Shown {
  const apps = useApps((list) => list);
  const loaded = useCity((city) => city.loaded);
  const resident = useCity((city) => city.resident);
  const roles = useCity((city) => city.roles);
  const here = useMemo(
    (): Standing | undefined => (loaded ? { resident, roles: new Set<string>(roles) } : undefined),
    [loaded, resident, roles],
  );
  const tiled = useLooks((looks) => tiledIds(apps, looks, here).join(" "));
  const shown = useMemo(() => tiled.split(" ").flatMap((id) => apps.find((app) => app.id === id) ?? []), [apps, tiled]);
  const failed = useLooks((looks) =>
    Object.keys(looks)
      .filter((id) => looks[id]?.error !== undefined)
      .join(" "),
  );
  const offered = useOffers((list) => list);
  const stored = useHome((home) => home);
  const usable = useMemo(() => {
    if (!signed) return [];
    const down = new Set(failed.split(" "));
    const names = new Set([
      ...Object.keys(BUILT_IN),
      ...shown.filter((app) => widgetsFrom(app) && !down.has(app.id)).map((app) => app.name),
    ]);
    return offered.filter((offer) => names.has(offer.app));
  }, [offered, shown, signed, failed]);
  const home = useMemo(() => homeOf(stored, usable), [stored, usable]);
  const pages = useMemo(() => (signed ? pagesFor(home, usable, here, editing) : []), [signed, home, usable, here, editing]);
  const offers = useMemo(() => usable.filter((offer) => forPerson(offer.for ?? [], here)), [usable, here]);
  const rows = useMemo(() => (signed ? pageRowsFor(home, usable, here) : []), [signed, home, usable, here]);
  const byName = useMemo(() => new Map(shown.map((app) => [app.name, app])), [shown]);
  return { shown, offers, home, pages, rows, byName };
}

const PAGE_TITLES: Readonly<Record<string, (t: T) => string>> = {
  events: (t) => t("Events"),
  share: (t) => t("Shared"),
  city: (t) => t("In the city"),
  admin: (t) => t("Manage"),
};

/** What a page of the home is called: 我的一页 and the ones added after it by their number. */
export const pageTitle = (page: string, t: T): string => {
  const n = mineNumber(page);
  if (n !== undefined) return n === 1 ? t("My Page") : t("My Page {n}", { n });
  return PAGE_TITLES[page]?.(t) ?? page;
};

/** What editing the home gives a home of pages: whether it is edited, and its changes, each kept at once. */
export interface HomeEdit {
  readonly editing: boolean;
  /** On a computer: a widget's menu stays while the home is edited, and a widget taken off may be put back. */
  readonly wide: boolean;
  /** Starts editing the home, as 编辑主页 does. */
  readonly begin: () => void;
  /**
   * Takes a widget off the home as the person asked: on a phone once they say so in the dialog it opens, as an
   * iPhone asks; on a computer at once, with 撤销 to put it back, as a Mac does.
   */
  readonly takeOff: (widget: WidgetOffer) => void;
  /** The dialog that asks before a widget is taken off, and the line at the top: 撤销 after one was, or where one added went. */
  readonly overlays: ReactNode;
  /** Adds an empty page last, and says its name. */
  readonly addPage: () => string;
  /** Opens 编辑页面, where pages are hidden, shown again and put in order. */
  readonly editPages: () => void;
  /** Opens 编辑小组件 for a widget that may be set (DeskWidget `choose`), where the person picks what it shows. */
  readonly choose: (widget: WidgetOffer) => void;
  readonly removePage: (page: string) => void;
  /** The widgets of `page` in the order the person dragged them to, the pointer having drawn the change. */
  readonly order: (page: string, ids: readonly string[]) => void;
  readonly size: (id: string, shape: WidgetShape, animate: boolean) => void;
  /**
   * The sheet of widgets to add (desk.edit) while the home is edited. A widget added goes on page `target`, the page
   * shown, when it has room for it, else on the first page that has, else on a page added for it; `went` is told the
   * page when it is not `target`, and the line at the top says so.
   */
  readonly sheet: (target: string, went: (page: string) => void) => ReactNode;
}

/**
 * Editing the home: taking a widget off, moving and resizing one, adding or taking off a page, and the sheet that adds
 * widgets to a page. On a computer (`wide`) a widget goes at once and may be put back; on a phone the person is asked.
 */
export function useHomeEdit(
  {
    renderSlot,
    useStore,
    useLooks,
    useChoices,
    actions,
    arrangeHome,
    words,
    t,
  }: Pick<HomeProps, "renderSlot" | "useStore" | "useLooks" | "useChoices" | "actions" | "arrangeHome" | "words" | "t">,
  { home, offers, shown, pages, rows, byName }: Pick<Shown, "home" | "offers" | "shown" | "pages" | "rows" | "byName">,
  signed: boolean,
  grid: ScreenGrid,
  wide = false,
): HomeEdit {
  const [asked, setAsked] = useState<WidgetOffer | undefined>(undefined);
  const [said, setSaid] = useState<Said | undefined>(undefined);
  const [paging, setPaging] = useState(false);
  const [choosing, setChoosing] = useState<string | undefined>(undefined);
  const options = useChoices((all) => (choosing === undefined ? NO_OPTIONS : (all[choosing] ?? NO_OPTIONS)));
  const chosen = choosing === undefined ? undefined : pages.flatMap((page) => page.widgets).find((one) => one.id === choosing);
  const editing = useStore((state) => state.editing) && signed;
  const adding = useStore((state) => state.adding) && editing;
  const withMark = useMemo(
    (): DeskEditApp[] => [
      ...Object.entries(BUILT_IN).flatMap(([name, look]) => {
        const first = offers.find((offer) => offer.app === name);
        return first ? [{ id: name, name, title: first.name, look }] : [];
      }),
      ...shown.filter((app) => offers.some((offer) => offer.app === app.name)),
    ],
    [shown, offers],
  );
  const titleOf = (page: string | undefined): string | undefined => (page === undefined ? undefined : pageTitle(page, t));
  const say = (line: Omit<Said, "n"> | undefined): void => setSaid(line ? { ...line, n: (said?.n ?? 0) + 1 } : undefined);
  const takeOff = (widget: WidgetOffer): void => {
    if (!wide) {
      setAsked(widget);
      return;
    }
    const spot = spotOf(home, widget.id);
    arrangeHome(withoutWidget(home, widget.id));
    say(
      spot
        ? {
            text: t("Removed “{name}”", { name: widget.name }),
            act: { label: t("Undo"), run: () => arrangeHome(withWidgetAt(home, widget.id, spot)) },
          }
        : undefined,
    );
  };
  const overlays = (
    <>
      {wide ? null : (
        <AlertDialog
          open={asked !== undefined}
          onOpenChange={(open) => {
            if (!open) setAsked(undefined);
          }}
          title={t("Remove “{name}”?", { name: asked?.name ?? "" })}
          description={t("You can add it again from Add Widget.")}
          cancelLabel={t("Cancel")}
          actionLabel={t("Remove")}
          danger
          onAction={() => {
            if (asked) arrangeHome(withoutWidget(home, asked.id));
            setAsked(undefined);
          }}
        />
      )}
      {said ? <HomeLine key={said.n} said={said} gone={() => setSaid(undefined)} /> : null}
      {editing ? (
        <PageSheet
          open={paging}
          close={() => setPaging(false)}
          rows={rows}
          title={(page) => pageTitle(page, t)}
          hide={(page, hidden) => arrangeHome(withHidden(home, page, hidden), false)}
          order={(ids) => arrangeHome(withPageOrder(home, ids), false)}
          closeLabel={words.os("Close")}
          t={t}
        />
      ) : null}
      <ChoiceSheet
        widget={chosen}
        options={options}
        wide={wide}
        preview={
          chosen ? (
            <CardPlace
              widget={chosen}
              page={pageOf(home, chosen.id) ?? ""}
              appId={byName.get(chosen.app)?.id}
              size={drawnSize(chosen.shape)}
              useLooks={useLooks}
              draw={(owner) => renderSlot("desk.widget", owner, { only: chosen.id })}
            />
          ) : null
        }
        close={() => setChoosing(undefined)}
        choose={(value) => {
          if (chosen) arrangeHome(withChoice(home, chosen.id, value), false);
        }}
        closeLabel={words.os("Close")}
        t={t}
      />
    </>
  );
  return {
    editing,
    wide,
    begin: () => actions.setEditing(true),
    takeOff,
    overlays,
    addPage: () => {
      const id = newPageId(home);
      arrangeHome(withPage(home, id));
      return id;
    },
    editPages: () => setPaging(true),
    choose: (widget) => setChoosing(widget.id),
    removePage: (page) => arrangeHome(withoutPage(home, page)),
    order: (page, ids) => arrangeHome(withOrder(home, page, ids), false),
    size: (id, shape, animate) => arrangeHome(withSize(home, id, shape), animate),
    sheet: (target, went) =>
      editing
        ? renderSlot("desk.edit", {
            open: adding,
            close: () => actions.setAdding(false),
            target: pageTitle(target, t),
            offers,
            apps: withMark,
            placedOn: (id) => titleOf(pageOf(home, id)),
            wide,
            sizes: (id) => {
              const offer = offers.find((one) => one.id === id);
              return offer ? footprints(offer, grid.spans) : [];
            },
            preview: (id, shape) => {
              const offer = offers.find((one) => one.id === id);
              return offer ? (
                <CardPlace
                  widget={{ ...offer, shape }}
                  page={target}
                  appId={byName.get(offer.app)?.id}
                  size={drawnSize(shape)}
                  useLooks={useLooks}
                  draw={(owner) => renderSlot("desk.widget", owner, { only: id })}
                />
              ) : null;
            },
            add: (id, shape) => {
              const on = pages.flatMap((page) => page.widgets).find((one) => one.id === id) ?? offers.find((one) => one.id === id);
              const widget = on ? { ...on, shape } : undefined;
              const page = widget ? (roomFor(pages, target, widget, grid) ?? newPageId(home)) : target;
              actions.setAdding(false);
              if (widget && page !== target && page === pageOf(home, id)) {
                say({ text: t("No room on this page for “{name}”", { name: widget.name }) });
                return;
              }
              const put = withWidget(home, page, id);
              const own = offers.find((one) => one.id === id)?.shape === shape && !home.pages.some((one) => one.sizes?.[id]);
              arrangeHome(own ? put : withSize(put, id, shape));
              if (page === target || widget === undefined) return;
              went(page);
              say({ text: t("No room on this page: “{name}” went on “{page}”", { name: widget.name, page: pageTitle(page, t) }) });
            },
          })
        : null,
  };
}

const NO_OPTIONS: readonly WidgetOption[] = [];

const SAID_MS = 5000;

interface Said {
  readonly text: string;
  readonly act?: { readonly label: string; readonly run: () => void };
  readonly n: number;
}

function HomeLine({ said, gone }: { said: Said; gone: () => void }): ReactNode {
  const leave = useRef(gone);
  leave.current = gone;
  useEffect(() => {
    const timer = setTimeout(() => leave.current(), SAID_MS);
    return () => clearTimeout(timer);
  }, []);
  const act = said.act;
  return (
    <div className="home-line" role="status">
      <span>{said.text}</span>
      {act ? (
        <button
          type="button"
          onClick={() => {
            act.run();
            gone();
          }}
        >
          {act.label}
        </button>
      ) : null}
    </div>
  );
}

/** Turns to the first screen of a page once it is drawn: for a page just added. */
export function useTurnToPage(screens: readonly PageScreen[], turn: (at: number) => void): (page: string) => void {
  const wanted = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const page = wanted.current;
    if (page === undefined) return;
    const at = screens.findIndex((screen) => screen.page === page);
    if (at < 0) return;
    wanted.current = undefined;
    turn(at);
  }, [screens, turn]);
  return useCallback((page: string) => {
    wanted.current = page;
  }, []);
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
  useOffers,
  useChoices,
  useHome,
  useStore,
  actions,
  go,
  openApp,
  warmApp,
  activateApp,
  arrangeHome,
  words,
  t,
  tail,
}: HomeProps): ReactNode {
  const editingNow = useStore((state) => state.editing) && signed;
  const shownNow = useShown({ useApps, useCity, useLooks, useOffers, useHome }, signed, editingNow);
  const { shown, pages, byName } = shownNow;
  const edit = useHomeEdit({ renderSlot, useStore, useLooks, useChoices, actions, arrangeHome, words, t }, shownNow, signed, PHONE_GRID);
  const arrange = useArrange(pages, edit.editing, PHONE_GRID, edit);
  const screens = useMemo(() => screensOf(arrange.pages, PHONE_GRID, edit.editing), [arrange.pages, edit.editing]);
  const icons = useMemo(
    () => pagesOf([PASSPORT, ...shown.map((app): Place => ({ key: app.id, size: "icon", app })), ADD], PER_PAGE),
    [shown],
  );
  const { page, hold, turned, turn } = usePager({ useStore, actions });
  const turnTo = useTurnToPage(screens, turn);
  const held = useHold(() => {
    if (signed) actions.setEditing(true);
  });
  const count = screens.length + icons.length;
  const numbers = Array.from({ length: count }, (_, at) => at + 1);
  const target = screens[page]?.page ?? "city";
  const still = edit.editing || undefined;
  const label = (n: number): string => {
    const on = screens[n - 1];
    return on ? `${t("Page {n}", { n })}：${pageTitle(on.page, t)}` : t("Page {n}", { n });
  };
  return (
    <>
      <div className="pages" style={GRID} ref={hold} onScroll={turned}>
        {screens.map((screen, at) => (
          <section key={screen.key} className="page" aria-label={label(at + 1)} {...held}>
            {screen.widgets.map((widget) => (
              <HomeCard
                key={widget.id}
                widget={widget}
                page={screen.page}
                appId={byName.get(widget.app)?.id}
                useLooks={useLooks}
                renderSlot={renderSlot}
                edit={edit}
                arrange={arrange}
                t={t}
              />
            ))}
            {screen.widgets.length === 0 ? <p className="page-empty">{t("This page is empty")}</p> : null}
            {edit.editing && screen.key.endsWith(":0") ? (
              <Button className="remove-page" onClick={() => edit.removePage(screen.page)}>
                {t("Remove Page")}
              </Button>
            ) : null}
            {at === 0 ? tail : null}
          </section>
        ))}
        {icons.map((places, n) => (
          <section key={places[0]?.key ?? n} className="page" aria-label={label(screens.length + n + 1)} {...held}>
            {places.map((place) =>
              place === PASSPORT ? (
                <button key={place.key} className="tile" type="button" inert={still} onClick={() => go("/passport")}>
                  <span className="tile-mark p-passport">
                    <Icon name="p-passport" />
                  </span>
                  <span className="tile-name">{words.passport("Passport")}</span>
                </button>
              ) : place.app ? (
                <AppTile
                  key={place.key}
                  app={place.app}
                  useLooks={useLooks}
                  useTile={useTile}
                  openApp={openApp}
                  warmApp={warmApp}
                  activateApp={activateApp}
                  still={edit.editing}
                />
              ) : (
                <AddTile key={place.key} go={go} words={words} t={t} still={edit.editing} />
              ),
            )}
            {screens.length === 0 && n === 0 ? tail : null}
            {edit.editing && n === icons.length - 1 ? (
              <Button className="add-page" onClick={() => turnTo(edit.addPage())}>
                {t("Add Page")}
              </Button>
            ) : null}
          </section>
        ))}
        <Library apps={shown} useLooks={useLooks} useStore={useStore} actions={actions} openApp={openApp} t={t} />
      </div>
      <nav className="dots" aria-label={t("Pages")}>
        {edit.editing ? (
          <button className="dots-edit" type="button" aria-label={t("Edit Pages")} onClick={edit.editPages}>
            {numbers.map((n) => (
              <span key={n} className="dot" data-current={page === n - 1 || undefined} />
            ))}
          </button>
        ) : (
          <>
            {numbers.map((n) => (
              <button
                key={n}
                className="dot"
                type="button"
                aria-label={label(n)}
                aria-current={page === n - 1 ? "page" : undefined}
                onClick={() => turn(n - 1)}
              />
            ))}
            <button
              className="dot"
              type="button"
              aria-label={t("All Apps")}
              aria-current={page === count ? "page" : undefined}
              onClick={() => turn(count)}
            />
          </>
        )}
      </nav>
      {edit.sheet(target, turnTo)}
      {edit.overlays}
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
  readonly still?: boolean;
}

/** The ground and ink an app's mark is drawn in, as the `--c` and `--l` its tile reads; none for a picture. */
export const groundOf = (look: Pick<Look, "icon" | "color">): CSSProperties | undefined => {
  const colors = markColors(look);
  return colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined;
};

/** An app's tile: its mark, its name, and what its model says. While the home is edited (`still`) it opens nothing. */
export function AppTile({ app, useLooks, useTile, openApp, warmApp, activateApp, still }: AppTileProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const said = useTile(app.name, (tile) => tile);
  if (look === undefined) return null;
  const marks = tileMarks(app.title, look.error, said, app.name);
  return (
    <button
      className="tile"
      inert={still || undefined}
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

const BUILT_IN: Readonly<Record<string, Pick<Look, "icon" | "color">>> = {
  passport: { icon: "p-passport", color: "blue" },
  vault: { icon: "p-pithos", color: "ink" },
};

interface CardPlaceProps {
  readonly widget: WidgetOffer;
  readonly page: string;
  readonly appId: string | undefined;
  readonly size: CardSize;
  readonly useLooks: SourceHook<Looks>;
  readonly draw: (owner: DeskWidgetOwner) => ReactNode;
  readonly grip?: Grip;
  readonly remove?: { readonly label: string; readonly go: () => void };
  readonly resize?: { readonly label: string; readonly sizer: Sizer };
  readonly menu?: readonly ContextMenuEntry[];
}

/**
 * A widget's place: its app's ground, and the widget, handed its app's mark and its own name to draw in its head. No
 * words of the home's stand over or under it. Named for the page's view transition, so it moves when others go. While
 * the home is edited it is dragged by `grip`, taken off by its − and, when it may take more than one shape, resized by
 * its corner. Its menu (`menu`) opens from the mouse's other button or a finger held on it.
 */
export function CardPlace({ widget, page, appId, size, useLooks, draw, grip, remove, resize, menu }: CardPlaceProps): ReactNode {
  const own = useLooks((looks): Look | undefined => (appId === undefined ? undefined : looks[appId]));
  const look = own ?? BUILT_IN[widget.app];
  if (look === undefined) return null;
  const mark: DeskMark = { icon: markIcon(look), ground: markClass(look), colors: markColors(look) };
  const place = (
    <div
      className="card-place"
      data-id={widget.id}
      data-page={page}
      data-size={size}
      data-shape={widget.shape}
      {...grip}
      onPointerDown={(event) => {
        grip?.onPointerDown(event);
        event.stopPropagation();
      }}
    >
      <div className={`card-face ${mark.ground}`} style={groundOf(look)} inert={remove ? true : undefined}>
        {draw({ size, mark, name: widget.name, ...(widget.choice !== undefined ? { choice: widget.choice } : {}) })}
      </div>
      {remove ? (
        <button className="card-remove" type="button" title={remove.label} aria-label={remove.label} onClick={remove.go}>
          <span aria-hidden="true" />
        </button>
      ) : null}
      {resize ? (
        <button className="card-size" type="button" title={resize.label} aria-label={resize.label} {...resize.sizer}>
          <span aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
  return (
    <ContextMenu entries={menu ?? []} disabled={menu === undefined}>
      {place}
    </ContextMenu>
  );
}

const PHONE_SPANS: Spans = (shape) => spansOf(drawnSize(shape));
const PHONE_GRID: ScreenGrid = { columns: PAGE_COLUMNS, rows: PAGE_ROWS, spans: PHONE_SPANS, dense: false };

type HomeCardProps = Pick<CardPlaceProps, "widget" | "page" | "appId" | "useLooks"> &
  Pick<DeskProps, "renderSlot"> & {
    readonly edit: HomeEdit;
    readonly arrange: Arranging;
    readonly t: T;
  };

/**
 * What a widget's menu offers: 编辑小组件 when it may be set; the sizes it may take, the one it has checked; 编辑主页;
 * and taking it off. On a phone there is none while the home is edited, where a press moves the widget.
 */
export function widgetMenu(widget: WidgetOffer, edit: HomeEdit, arrange: Arranging, t: T): readonly ContextMenuEntry[] | undefined {
  if (edit.editing && !edit.wide) return undefined;
  const sizes = arrange.sizes(widget);
  const sized: readonly ContextMenuEntry[] =
    sizes.length > 1
      ? [
          {
            kind: "choice",
            label: t("Size"),
            value: widget.shape,
            options: sizes.map((shape) => ({ value: shape, label: shapeWord(shape, t) })),
            onChange: (value) => {
              const shape = sizes.find((one) => one === value);
              if (shape) edit.size(widget.id, shape, true);
            },
          },
          { kind: "separator" },
        ]
      : [];
  const begin: readonly ContextMenuEntry[] = edit.editing ? [] : [{ kind: "action", label: t("Edit Home Screen"), onSelect: edit.begin }];
  const set: readonly ContextMenuEntry[] = widget.choose
    ? [{ kind: "action", label: t("Edit Widget"), onSelect: () => edit.choose(widget) }, { kind: "separator" }]
    : [];
  return [...set, ...sized, ...begin, { kind: "action", label: t("Remove Widget"), danger: true, onSelect: () => edit.takeOff(widget) }];
}

/** A widget on a page of the home, with what editing the home hands it: its menu, its grip, its −, and its corner. */
export function HomeCard({ widget, page, appId, useLooks, renderSlot, edit, arrange, t }: HomeCardProps): ReactNode {
  const editing = edit.editing;
  const menu = widgetMenu(widget, edit, arrange, t);
  return (
    <CardPlace
      widget={widget}
      page={page}
      appId={appId}
      size={drawnSize(widget.shape)}
      useLooks={useLooks}
      draw={(owner) => renderSlot("desk.widget", owner, { only: widget.id })}
      {...(editing
        ? {
            grip: arrange.grip(page, widget.id),
            remove: { label: t("Remove {name}", { name: widget.name }), go: () => edit.takeOff(widget) },
          }
        : {})}
      {...(menu ? { menu } : {})}
      {...(editing && arrange.sizes(widget).length > 1
        ? { resize: { label: t("Resize {name}", { name: widget.name }), sizer: arrange.sizer(widget) } }
        : {})}
    />
  );
}

/** The tile that leads to the workshop, to add apps. */
export function AddTile({ go, words, t, still }: Pick<DeskProps, "go" | "words"> & { readonly t: T; readonly still?: boolean }): ReactNode {
  return (
    <button
      className="tile add"
      title={t("Install apps from Workshop")}
      type="button"
      inert={still || undefined}
      onClick={() => go("/workshop")}
    >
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
