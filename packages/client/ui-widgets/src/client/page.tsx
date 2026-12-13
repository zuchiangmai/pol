import type { HomeLayout } from "@pol/apps";
import type { Standing } from "@pol/contract/market";
import { forPerson } from "@pol/contract/market";
import type { AppEntry, EntryProps, Source, SourceHook } from "@pol/ui";
import type { DeskModel, DeskNavigation } from "@pol/ui-desk/model";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { groundOf, type Look, type Looks, markClass, markColors, markIcon } from "@pol/ui-kit/app-look";
import { AddTile, PageTile } from "@pol/ui-kit/app-tile";
import { Button } from "@pol/ui-kit/button";
import { ContextMenu, type ContextMenuEntry } from "@pol/ui-kit/context-menu";
import type { DeskMark } from "@pol/ui-kit/desk-card";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { TreeView } from "@pol/ui-kit/tree";
import {
  type ComponentType,
  type CSSProperties,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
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
import type { DeskEditApp, DeskWidgetOwner, WidgetOffer, WidgetOption, WidgetShape } from "../model.ts";
import type { WidgetChoices } from "../offers.ts";
import { type CardSize, PAGE_COLUMNS, PAGE_ROWS, pagesOf, spansOf, tiledIds, widgetsFrom } from "../tiles.ts";
import { AppTile, Library, usePager } from "./app-tiles.tsx";
import { ChoiceSheet } from "./choice-sheet.tsx";
import { PageSheet } from "./page-sheet.tsx";
import "@pol/ui-kit/kiln.css";
import "./desk.css";
import "./edit.css";
import { type Arranging, type Grip, type Sizer, type Spans, useArrange } from "./drag.ts";
import { useHold } from "./press.ts";
import { useQuickCaptureClick } from "./quick-keys.ts";
import { QuickLookSheet, type QuickOpen } from "./quick-look.tsx";
import { shapeWord } from "./shape-words.ts";
import type { DeskStoreProps } from "./store.ts";
import { useTileArrange } from "./tile-drag.ts";

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface DeskFace extends DeskModel {
  readonly hooks: DeskModel["hooks"] & {
    readonly turns: Source<Turn>;
    readonly offers: Source<readonly WidgetOffer[]>;
    readonly quicks: Source<ReadonlySet<string>>;
    readonly choices: Source<WidgetChoices>;
    readonly home: Source<HomeLayout | undefined>;
    readonly appOrder: Source<readonly string[]>;
  };
  readonly arrangeHome: (home: HomeLayout, animate?: boolean) => void;
  readonly arrangeApps?: (order: readonly string[], animate?: boolean) => void;
  readonly words: { readonly os: Say; readonly passport: Say; readonly hall: Say; readonly kernel: Say };
}

export interface Turn {
  readonly n: number;
  readonly by: -1 | 0 | 1;
}

export type DeskProps = EntryProps<"main", DeskFace, "desk.widget" | "desk.quick" | "desk.edit", "pol-shell"> & DeskStoreProps;
type T = DeskProps["t"];

const EMPTY_QUICKS: ReadonlySet<string> = new Set();
const defaultUseQuicks: SourceHook<ReadonlySet<string>> = (pick) => pick(EMPTY_QUICKS);
const EMPTY_APP_ORDER: readonly string[] = [];
const defaultUseAppOrder: SourceHook<readonly string[]> = (pick) => pick(EMPTY_APP_ORDER);

export function DeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Pages} />;
}

export function DeskFrame({
  Home,
  wide = false,
  renderSlot,
  renderFactorySlot,
  useMe,
  useAvatar,
  useFile,
  useApps,
  useNavigation,
  useCity,
  useTile,
  useLooks,
  useWidgets,
  useCanLogin,
  useTurns,
  useOffers,
  useQuicks = defaultUseQuicks,
  useChoices,
  useHome,
  useAppOrder = defaultUseAppOrder,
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
  arrangeApps,
  report,
  after,
  words,
  t,
}: DeskProps & { readonly Home: ComponentType<HomeProps>; readonly wide?: boolean }): ReactNode {
  const me = useMe((value) => value.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  const apps = useApps((list) => list);
  const editing = useStore((state) => state.editing) && me !== undefined;
  const phoneEditing = editing && !wide;
  const [quickOpen, setQuickOpen] = useState(false);
  useEffect(() => {
    if (me !== undefined || !activateApp) return;
    for (const app of apps) {
      const roles = (app as { readonly for?: readonly string[] }).for ?? [];
      const onDesk = (app as { readonly desk?: boolean }).desk;
      if (app.enabled && widgetsFrom(app) && roles.length === 0 && onDesk !== false) {
        activateApp(app.id);
      }
    }
  }, [me, apps, activateApp]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape and a press on a page's bare ground end editing as 完成 does, which stays the control
    <div
      id="desk"
      data-editing={editing ? "" : undefined}
      data-quick-open={quickOpen ? "" : undefined}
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
        useNavigation={useNavigation}
        useCity={useCity}
        useTile={useTile}
        useLooks={useLooks}
        useTurns={useTurns}
        useOffers={useOffers}
        useQuicks={useQuicks}
        useChoices={useChoices}
        useHome={useHome}
        useAppOrder={useAppOrder}
        useStore={useStore}
        actions={actions}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        {...(activateApp ? { activateApp } : {})}
        arrangeHome={arrangeHome}
        {...(arrangeApps ? { arrangeApps } : {})}
        onQuickScale={setQuickOpen}
        words={words}
        t={t}
        tail={me !== undefined ? <Widgets useWidgets={useWidgets} report={report} after={after} /> : null}
      />
    </div>
  );
}

export type HomeProps = Pick<
  DeskProps,
  | "renderSlot"
  | "useApps"
  | "useNavigation"
  | "useCity"
  | "useTile"
  | "useLooks"
  | "useTurns"
  | "useOffers"
  | "useQuicks"
  | "useChoices"
  | "useHome"
  | "useAppOrder"
  | "useStore"
  | "actions"
  | "go"
  | "openApp"
  | "warmApp"
  | "activateApp"
  | "arrangeHome"
  | "arrangeApps"
  | "words"
  | "t"
> & { readonly signed: boolean; readonly tail: ReactNode; readonly onQuickScale: (open: boolean) => void };

type Place =
  | { readonly key: string; readonly app: AppEntry }
  | { readonly key: string; readonly tile: DeskNavigation["tiles"][number] }
  | { readonly key: string; readonly add: NonNullable<DeskNavigation["add"]> };

const PER_PAGE = PAGE_COLUMNS * PAGE_ROWS;
const BARE = ".page, .shelf, .shelf-grid";
const GRID = { "--cols": PAGE_COLUMNS, "--rows": PAGE_ROWS } as CSSProperties;

export interface Shown {
  readonly shown: readonly AppEntry[];
  readonly links: DeskNavigation;
  readonly builtIn: ReadonlyMap<string, ShellWidget>;
  readonly offers: readonly WidgetOffer[];
  readonly home: HomeLayout;
  readonly pages: readonly ShownPage[];
  readonly rows: readonly PageRow[];
  readonly byName: ReadonlyMap<string, AppEntry>;
}

export function useShown(
  {
    useApps,
    useNavigation,
    useCity,
    useLooks,
    useOffers,
    useHome,
    useAppOrder = defaultUseAppOrder,
  }: Pick<DeskProps, "useApps" | "useNavigation" | "useCity" | "useLooks" | "useOffers" | "useHome" | "useAppOrder">,
  signed: boolean,
  editing: boolean,
): Shown {
  const apps = useApps((list) => list);
  const loaded = useCity((city) => city.loaded);
  const resident = useCity((city) => city.resident);
  const roles = useCity((city) => city.roles);
  const appOrder = useAppOrder((list) => list.join(" "));
  const orderedIds = useMemo(
    (): ReadonlySet<string> | undefined => (signed && appOrder !== "" ? new Set(appOrder.split(" ")) : undefined),
    [signed, appOrder],
  );
  const here = useMemo(
    (): Standing | undefined => (loaded ? { resident, roles: new Set<string>(roles) } : undefined),
    [loaded, resident, roles],
  );
  const tiled = useLooks((looks) => tiledIds(apps, looks, here, orderedIds).join(" "));
  const shown = useMemo(() => tiled.split(" ").flatMap((id) => apps.find((app) => app.id === id) ?? []), [apps, tiled]);
  const failed = useLooks((looks) =>
    Object.keys(looks)
      .filter((id) => looks[id]?.error !== undefined)
      .join(" "),
  );
  const links = useNavigation((items) => items);
  const builtIn = useMemo(() => {
    const items = new Map<string, ShellWidget>([["city", { mark: { icon: "p-acropolis", color: "clay" } }]]);
    for (const page of links.pages) {
      const entry = page.widget;
      if (entry && (signed || !entry.signed)) items.set(entry.name, { mark: entry.mark, path: page.path, title: page.title });
    }
    return items;
  }, [links, signed]);
  const offered = useOffers((list) => list);
  const stored = useHome((home) => home);
  const viewer = signed ? here : undefined;
  const usable = useMemo(() => {
    const down = new Set(failed.split(" "));
    const names = new Set([...builtIn.keys(), ...shown.filter((app) => widgetsFrom(app) && !down.has(app.id)).map((app) => app.name)]);
    return offered.filter((offer) => names.has(offer.app) && (signed || forPerson(offer.for ?? [], undefined)));
  }, [offered, shown, signed, failed, builtIn]);
  const home = useMemo(() => homeOf(signed ? stored : undefined, usable), [signed, stored, usable]);
  const pages = useMemo(() => pagesFor(home, usable, viewer, editing), [home, usable, viewer, editing]);
  const offers = useMemo(() => usable.filter((offer) => forPerson(offer.for ?? [], viewer)), [usable, viewer]);
  const rows = useMemo(() => (signed ? pageRowsFor(home, usable, viewer) : []), [signed, home, usable, viewer]);
  const byName = useMemo(() => new Map(shown.map((app) => [app.name, app])), [shown]);
  return { shown, offers, home, pages, rows, byName, links, builtIn };
}

const PAGE_TITLES: Readonly<Record<string, (t: T) => string>> = {
  events: (t) => t("Events"),
  share: (t) => t("Shared"),
  city: (t) => t("In the city"),
  admin: (t) => t("Manage"),
};

export const pageTitle = (page: string, t: T): string => {
  const n = mineNumber(page);
  if (n !== undefined) return n === 1 ? t("My Page") : t("My Page {n}", { n });
  return PAGE_TITLES[page]?.(t) ?? page;
};

export interface HomeEdit {
  readonly signed: boolean;
  readonly editing: boolean;
  readonly wide: boolean;
  readonly begin: () => void;
  readonly takeOff: (widget: WidgetOffer) => void;
  readonly overlays: ReactNode;
  readonly addPage: () => string;
  readonly editPages: () => void;
  readonly choose: (widget: WidgetOffer) => void;
  readonly removePage: (page: string) => void;
  readonly order: (page: string, ids: readonly string[]) => void;
  readonly size: (id: string, shape: WidgetShape, animate: boolean) => void;
  readonly sheet: (target: string, went: (page: string) => void) => ReactNode;
}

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
  { home, offers, shown, pages, rows, byName, builtIn }: Pick<Shown, "home" | "offers" | "shown" | "pages" | "rows" | "byName" | "builtIn">,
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
      ...[...builtIn].flatMap(([name, { mark: look }]) => {
        const first = offers.find((offer) => offer.app === name);
        return first ? [{ id: name, name, title: first.name, look }] : [];
      }),
      ...shown.filter((app) => offers.some((offer) => offer.app === app.name)),
    ],
    [shown, offers, builtIn],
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
              system={builtIn.get(chosen.app)}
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
    signed,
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
                  system={builtIn.get(offer.app)}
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

export interface QuickDesk {
  readonly activeId: string | undefined;
  readonly has: (id: string) => boolean;
  readonly open: (widget: WidgetOffer, el: HTMLElement, item?: string) => void;
  readonly sheet: ReactNode;
}

export function useQuickLook(
  {
    renderSlot,
    useLooks,
    useQuicks = defaultUseQuicks,
    go,
    openApp,
    onQuickScale,
    words,
    t,
  }: Pick<HomeProps, "renderSlot" | "useLooks" | "useQuicks" | "go" | "openApp" | "onQuickScale" | "words" | "t">,
  { pages, offers, byName, builtIn }: Pick<Shown, "pages" | "offers" | "byName" | "builtIn">,
  editing: boolean,
): QuickDesk {
  const quicks = useQuicks((set) => set);
  const looks = useLooks((all) => all);
  const [picked, setPicked] = useState<
    | {
        readonly id: string;
        readonly item?: string | undefined;
        readonly fromRect: DOMRect | undefined;
        readonly readOriginRect: () => DOMRect | undefined;
      }
    | undefined
  >(undefined);

  useEffect(() => {
    if (editing && picked !== undefined) {
      onQuickScale(false);
      setPicked(undefined);
    }
  }, [editing, picked, onQuickScale]);

  const activeOpen = useMemo((): QuickOpen | undefined => {
    if (!picked || editing || !quicks.has(picked.id)) return undefined;
    const widget = pages.flatMap((page) => page.widgets).find((one) => one.id === picked.id) ?? offers.find((one) => one.id === picked.id);
    if (!widget) return undefined;
    const appEntry = byName.get(widget.app);
    const appId = appEntry?.id;
    const page = builtIn.get(widget.app);
    const look = (appId !== undefined ? looks[appId] : undefined) ?? page?.mark;
    if (!look) return undefined;
    const mark: DeskMark = { icon: markIcon(look), ground: markClass(look), colors: markColors(look) };
    const builtHref = page?.path;
    const openFull = appId !== undefined ? () => openApp(appId) : builtHref !== undefined ? () => go(builtHref) : undefined;
    const appTitle = appEntry?.title ?? page?.title;
    const openFullTitle = appTitle ? `${t("Open {app}", { app: appTitle })} ↗` : undefined;
    return {
      widget,
      mark,
      ...(picked.item !== undefined ? { item: picked.item } : {}),
      ...(openFullTitle ? { openFullTitle } : {}),
      fromRect: picked.fromRect,
      readOriginRect: picked.readOriginRect,
      ...(openFull ? { openFull } : {}),
    };
  }, [picked, editing, quicks, pages, offers, byName, looks, openApp, go, builtIn, t]);

  useEffect(() => {
    if (picked !== undefined && activeOpen === undefined) {
      onQuickScale(false);
      setPicked(undefined);
    }
  }, [picked, activeOpen, onQuickScale]);

  const openById = useCallback(
    (id: string, el: HTMLElement, item?: string) => {
      if (editing || !quicks.has(id)) return;
      const fromRect = el.getBoundingClientRect();
      onQuickScale(true);
      setPicked({
        id,
        ...(item !== undefined ? { item } : {}),
        fromRect,
        readOriginRect: () => (el.isConnected ? el.getBoundingClientRect() : undefined),
      });
    },
    [editing, quicks, onQuickScale],
  );

  useQuickCaptureClick(!editing && quicks.size > 0, (id) => !editing && quicks.has(id), openById);

  const sheet = (
    <QuickLookSheet
      open={activeOpen}
      onClosing={() => onQuickScale(false)}
      onClosed={() => {
        onQuickScale(false);
        setPicked(undefined);
      }}
      go={go}
      renderQuick={(id, owner) => renderSlot("desk.quick", owner, { only: id })}
      openFullLabel={t("Open Full App")}
      closeLabel={words.os("Close")}
    />
  );

  return {
    activeId: activeOpen?.widget.id,
    has: (id: string) => !editing && quicks.has(id),
    open: (widget: WidgetOffer, el: HTMLElement, item?: string) => openById(widget.id, el, item),
    sheet,
  };
}

function Pages({
  renderSlot,
  signed,
  useApps,
  useNavigation,
  useCity,
  useTile,
  useLooks,
  useOffers,
  useQuicks,
  useChoices,
  useHome,
  useAppOrder,
  useStore,
  actions,
  go,
  openApp,
  warmApp,
  activateApp,
  arrangeHome,
  arrangeApps,
  onQuickScale,
  words,
  t,
  tail,
}: HomeProps): ReactNode {
  const editingNow = useStore((state) => state.editing) && signed;
  const shownNow = useShown({ useApps, useNavigation, useCity, useLooks, useOffers, useHome, useAppOrder }, signed, editingNow);
  const { shown, pages, byName, links, builtIn } = shownNow;
  const edit = useHomeEdit({ renderSlot, useStore, useLooks, useChoices, actions, arrangeHome, words, t }, shownNow, signed, PHONE_GRID);
  const quick = useQuickLook({ renderSlot, useLooks, useQuicks, go, openApp, onQuickScale, words, t }, shownNow, edit.editing);
  const arrange = useArrange(pages, edit.editing, PHONE_GRID, edit);
  const tileArrange = useTileArrange({
    apps: shown,
    signed,
    editing: edit.editing,
    holdMs: 500,
    zone: "#desk .pages .tile-place[data-app-id]",
    onHold: () => actions.setEditing(true),
    commit: (order) => arrangeApps?.(order, false),
  });
  const screens = useMemo(() => screensOf(arrange.pages, PHONE_GRID, edit.editing), [arrange.pages, edit.editing]);
  const icons = useMemo(
    () =>
      pagesOf<Place>(
        [
          ...links.tiles.map((tile) => ({ key: tile.key, tile })),
          ...tileArrange.apps.map((app) => ({ key: app.id, app })),
          ...(links.add ? [{ key: "shell.add", add: links.add }] : []),
        ],
        PER_PAGE,
      ),
    [tileArrange.apps, links],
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
                system={builtIn.get(widget.app)}
                useLooks={useLooks}
                renderSlot={renderSlot}
                edit={edit}
                arrange={arrange}
                quick={quick}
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
              "tile" in place ? (
                <PageTile key={place.key} title={place.tile.title} icon={place.tile.icon} open={() => go(place.tile.path)} still={still} />
              ) : "app" in place ? (
                <AppTile
                  key={place.key}
                  app={place.app}
                  useLooks={useLooks}
                  useTile={useTile}
                  openApp={openApp}
                  warmApp={warmApp}
                  activateApp={activateApp}
                  still={edit.editing}
                  grip={signed ? tileArrange.grip(place.app.id) : undefined}
                />
              ) : (
                <AddTile key={place.key} {...place.add} open={() => go(place.add.path)} still={edit.editing} />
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
      {quick.sheet}
    </>
  );
}

interface ShellWidget {
  readonly mark: Pick<Look, "icon" | "color">;
  readonly path?: string;
  readonly title?: string;
}

interface CardPlaceProps {
  readonly widget: WidgetOffer;
  readonly page: string;
  readonly appId: string | undefined;
  readonly system?: ShellWidget | undefined;
  readonly size: CardSize;
  readonly useLooks: SourceHook<Looks>;
  readonly draw: (owner: DeskWidgetOwner) => ReactNode;
  readonly hasQuick?: boolean | undefined;
  readonly quickOrigin?: boolean | undefined;
  readonly grip?: Grip;
  readonly remove?: { readonly label: string; readonly go: () => void };
  readonly resize?: { readonly label: string; readonly sizer: Sizer };
  readonly menu?: readonly ContextMenuEntry[];
}

export function CardPlace({
  widget,
  page,
  appId,
  system,
  size,
  useLooks,
  draw,
  hasQuick,
  quickOrigin,
  grip,
  remove,
  resize,
  menu,
}: CardPlaceProps): ReactNode {
  const own = useLooks((looks): Look | undefined => (appId === undefined ? undefined : looks[appId]));
  const look = own ?? system?.mark;
  if (look === undefined) return null;
  const mark: DeskMark = { icon: markIcon(look), ground: markClass(look), colors: markColors(look) };
  const place = (
    <div
      className="card-place"
      data-id={widget.id}
      data-page={page}
      data-size={size}
      data-shape={widget.shape}
      data-quick={hasQuick ? "" : undefined}
      data-quick-origin={quickOrigin ? "" : undefined}
      {...grip}
      onPointerDown={(event) => {
        grip?.onPointerDown(event);
        if (remove !== undefined || event.pointerType !== "mouse") event.stopPropagation();
      }}
      onPointerMove={(event) => {
        grip?.onPointerMove(event);
        if (remove !== undefined || event.pointerType !== "mouse") return;
        const el = event.currentTarget;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        el.style.setProperty("--mx", `${Math.round(event.clientX - rect.left)}px`);
        el.style.setProperty("--my", `${Math.round(event.clientY - rect.top)}px`);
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

type HomeCardProps = Pick<CardPlaceProps, "widget" | "page" | "appId" | "system" | "useLooks"> &
  Pick<DeskProps, "renderSlot"> & {
    readonly edit: HomeEdit;
    readonly arrange: Arranging;
    readonly quick?: QuickDesk | undefined;
    readonly t: T;
  };

export function widgetMenu(widget: WidgetOffer, edit: HomeEdit, arrange: Arranging, t: T): readonly ContextMenuEntry[] | undefined {
  if (!edit.signed || (edit.editing && !edit.wide)) return undefined;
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

export function HomeCard({ widget, page, appId, system, useLooks, renderSlot, edit, arrange, quick, t }: HomeCardProps): ReactNode {
  const editing = edit.editing;
  const menu = widgetMenu(widget, edit, arrange, t);
  const canQuick = !editing && quick?.has(widget.id) === true;
  return (
    <CardPlace
      widget={widget}
      page={page}
      appId={appId}
      system={system}
      size={drawnSize(widget.shape)}
      useLooks={useLooks}
      draw={(owner) => renderSlot("desk.widget", owner, { only: widget.id })}
      {...(canQuick && quick
        ? {
            hasQuick: true,
            quickOrigin: quick.activeId === widget.id,
          }
        : {})}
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
