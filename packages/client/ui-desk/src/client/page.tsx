import type { AppEntry, MainProps, Source, SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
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

export type DeskProps = MainProps<DeskFace, "pol-shell">;
type T = DeskProps["t"];

export function DeskPage({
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
}: DeskProps): ReactNode {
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
      <Grid
        useApps={useApps}
        useCity={useCity}
        useTile={useTile}
        useLooks={useLooks}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        {...(activateApp ? { activateApp } : {})}
        words={words}
        t={t}
      />
      {me !== undefined ? <Widgets useWidgets={useWidgets} report={report} after={after} /> : null}
    </div>
  );
}

type GridProps = Pick<
  DeskProps,
  "useApps" | "useCity" | "useTile" | "useLooks" | "go" | "openApp" | "warmApp" | "activateApp" | "words" | "t"
>;

function Grid({ useApps, useCity, useTile, useLooks, go, openApp, warmApp, activateApp, words, t }: GridProps): ReactNode {
  const apps = useApps((list) => list);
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
  const loaded = useCity((city) => city.loaded);
  const resident = useCity((city) => city.resident);
  const roles = useCity((city) => city.roles);
  const here = useMemo(() => (loaded ? { resident, roles: new Set<string>(roles) } : undefined), [loaded, resident, roles]);
  return (
    <div className="grid">
      {}
      <button className="tile p-passport" type="button" onClick={() => go("/passport")}>
        <Icon name="p-passport" />
        <span>{words.passport("Passport")}</span>
      </button>
      {tiles.map((app) => (
        <AppTile
          key={app.id}
          app={app}
          here={here}
          useLooks={useLooks}
          useTile={useTile}
          openApp={openApp}
          warmApp={warmApp}
          activateApp={activateApp}
        />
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
  readonly activateApp?: DeskFace["activateApp"];
}

function AppTile({ app, here, useLooks, useTile, openApp, warmApp, activateApp }: AppTileProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]);
  const said = useTile(app.name, (tile) => tile);
  if (look === undefined || !hasTile(look) || !tileFor(look, here)) return null;
  const marks = tileMarks(app.title, look.error, said, app.name);
  const colors = markColors(look);
  return (
    <button
      className={`tile ${markClass(look)}`}
      style={colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined}
      aria-label={marks.label}
      data-state={marks.state}
      type="button"
      onPointerEnter={warmApp ? () => warmApp(app.id) : undefined}
      onPointerDown={activateApp ? () => activateApp(app.id) : warmApp ? () => warmApp(app.id) : undefined}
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

function AddTile({ go, words, t }: Pick<DeskProps, "go" | "words"> & { readonly t: T }): ReactNode {
  return (
    <button className="tile add" title={t("Install apps from Workshop")} type="button" onClick={() => go("/workshop")}>
      <Icon name="i-plus" />
      <span>{words.os("Add Apps")}</span>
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
