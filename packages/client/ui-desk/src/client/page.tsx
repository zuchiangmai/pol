// The desktop at "/": at the top, the city's button in the middle, ui-city's
// Component Factory city.button (nothing while ui-city is away), and at the
// end the person's mark, which opens the sheet about them (ui-identity's), or,
// with no identity on this device, 登录, which takes them to ui-identity's
// 登录 while that row is up (owner 2026-11-21);
// a tile for the passport, one for each app installed and running that has a
// tile for this person, and 添加应用, which opens the workshop; under them
// what apps published by others draw into home.apps, for someone signed in.
//
// A tile says what its app says on it (useTile): 出错 for an app that did not
// come up, the app's own line, a red count of what waits, a dot for
// something not yet seen (tiles.ts). Each tile reads its own app's look and
// word, so one app's count changing draws that tile alone. An app's tile for
// the people who run the city (its listing's `for`) is drawn once the city
// has been read and the person holds the office (useCity), after the other
// apps' tiles, so that it moves none of them when it comes. The apps stand in
// the roster's order, which keeps each app's place and is the person's
// (packages/apps, zumind 0172).
//
// Every component here is given props and nothing else: the standard kit
// (useApps, useCity, useMe, useTile, go), the desktop's two sources (how each
// app looks; what apps draw into home.apps), the action that opens the
// person's sheet, the words of the domains it says sentences from beside its
// own (`words`), and `t` for its own.

import type { AppEntry, MainProps, Source, SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { TreeView } from "@pol/ui-kit/tree";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import type { Look, Looks, Widget } from "../desk.ts";
import { markClass, markColors, markIcon } from "../mark.ts";
import { forSome, hasTile, tileFor, tileMarks } from "../tiles.ts";
import "@pol/ui-kit/kiln.css";
import "./desk.css";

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

export type DeskProps = MainProps<DeskFace, "pol-shell">;
type T = DeskProps["t"];

export function DeskPage({
  renderFactorySlot,
  useMe,
  useApps,
  useCity,
  useTile,
  useLooks,
  useWidgets,
  useCanLogin,
  go,
  openApp,
  warmApp,
  openMe,
  login,
  signup,
  report,
  after,
  words,
  t,
}: DeskProps): ReactNode {
  const me = useMe((value) => value.did);
  const canLogin = useCanLogin((up) => up);
  return (
    <div id="desk">
      <header className="top">
        {renderFactorySlot("city.button", {})}
        <div className="me-slot">
          {me !== undefined ? (
            <button className="me-btn" title={words.hall("身份")} aria-label={words.hall("身份")} type="button" onClick={openMe}>
              <Sigil value={me} size={44} />
            </button>
          ) : canLogin ? (
            <>
              <Button className="login-btn" onClick={login}>
                {words.kernel("登录")}
              </Button>
              <Button variant="primary" className="signup-btn" onClick={signup ?? (() => go("/new"))}>
                {t("注册")}
              </Button>
            </>
          ) : null}
        </div>
      </header>
      <Grid
        useApps={useApps}
        useCity={useCity}
        useTile={useTile}
        useLooks={useLooks}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        words={words}
        t={t}
      />
      {me !== undefined ? <Widgets useWidgets={useWidgets} report={report} after={after} /> : null}
    </div>
  );
}

type GridProps = Pick<DeskProps, "useApps" | "useCity" | "useTile" | "useLooks" | "go" | "openApp" | "warmApp" | "words" | "t">;

/**
 * The tiles: the passport, the apps installed and running, and 添加应用. The apps stand in the roster's order, which
 * is the person's (zumind 0172); the ones for the people who run the city (`for`) come after the others, so that
 * their tiles, which wait until the city has been read, take no place from another when they come.
 */
function Grid({ useApps, useCity, useTile, useLooks, go, openApp, warmApp, words, t }: GridProps): ReactNode {
  const apps = useApps((list) => list);
  // A text and not a set, so that the selector's answer is the same while it says the same.
  const forSomeIds = useLooks((looks) =>
    Object.entries(looks)
      .filter(([, look]) => forSome(look))
      .map(([id]) => id)
      .join(" "),
  );
  const tiles = useMemo(() => {
    const later = new Set(forSomeIds.split(" "));
    const on = apps.filter((app) => app.enabled);
    return [...on.filter((app) => !later.has(app.id)), ...on.filter((app) => later.has(app.id))];
  }, [apps, forSomeIds]);
  // How the person stands in the city, once it has been read: whom an app's tile is for is judged by it.
  const loaded = useCity((city) => city.loaded);
  const resident = useCity((city) => city.resident);
  const roles = useCity((city) => city.roles);
  const here = useMemo(() => (loaded ? { resident, roles: new Set<string>(roles) } : undefined), [loaded, resident, roles]);
  return (
    <div className="grid">
      {/* The shell's own tile is the passport alone: 日志 is in 设置, and 出品 is reached from the workshop. */}
      <button className="tile p-passport" type="button" onClick={() => go("/passport")}>
        <Icon name="p-passport" />
        <span>{words.passport("护照")}</span>
      </button>
      <button className="tile p-seal" type="button" onClick={() => go("/settings/vault")}>
        <Icon name="p-seal" />
        <span>{t("数据舱")}</span>
      </button>
      {tiles.map((app) => (
        <AppTile key={app.id} app={app} here={here} useLooks={useLooks} useTile={useTile} openApp={openApp} warmApp={warmApp} />
      ))}
      <AddTile go={go} words={words} t={t} />
    </div>
  );
}

interface AppTileProps {
  readonly app: AppEntry;
  readonly here: Parameters<typeof tileFor>[1];
  readonly useLooks: SourceHook<Looks>;
  readonly useTile: DeskProps["useTile"];
  readonly openApp: DeskFace["openApp"];
  readonly warmApp?: DeskFace["warmApp"];
}

/** An installed app's tile: its mark on its ground, its name, and what it says on it; none when it has no tile here. */
function AppTile({ app, here, useLooks, useTile, openApp, warmApp }: AppTileProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const said = useTile(app.name, (tile) => tile);
  if (look === undefined || !hasTile(look) || !tileFor(look, here)) return null;
  const marks = tileMarks(app.title, look.error, said);
  const colors = markColors(look);
  return (
    <button
      className={`tile ${markClass(look)}`}
      style={colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined}
      aria-label={marks.label}
      data-state={marks.state}
      type="button"
      onPointerEnter={warmApp ? () => warmApp(app.id) : undefined}
      onFocus={warmApp ? () => warmApp(app.id) : undefined}
      onClick={() => openApp(app.id)}
    >
      <Icon name={markIcon(look)} />
      <span>{app.title}</span>
      {marks.note !== "" ? <small>{marks.note}</small> : null}
      {marks.count !== undefined ? (
        <b className="tile-count" aria-hidden="true">
          {marks.count}
        </b>
      ) : marks.dot ? (
        <b className="tile-dot" aria-hidden="true" />
      ) : null}
    </button>
  );
}

/** The last tile: the workshop, where apps are installed. */
function AddTile({ go, words, t }: Pick<DeskProps, "go" | "words"> & { readonly t: T }): ReactNode {
  return (
    <button className="tile add" title={t("在工坊里装应用")} type="button" onClick={() => go("/workshop")}>
      <Icon name="i-plus" />
      <span>{words.os("添加应用")}</span>
    </button>
  );
}

/** What apps published by others draw into home.apps, each drawn as the kernel draws a data tree. */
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
