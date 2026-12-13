import type { AppEntry, MainProps, SourceHook } from "@pol/ui";
import { forSome, hasTile, type Look, type Looks, markClass, markColors, markIcon, tileFor, tileMarks } from "@pol/ui-kit/app-look";
import { Button } from "@pol/ui-kit/button";
import { Icon, PersonAvatar } from "@pol/ui-kit/figures";
import { TreeView } from "@pol/ui-kit/tree";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import "@pol/ui-kit/kiln.css";
import "./classic.css";
import type { DeskFace } from "./face.ts";

type ClassicProps = MainProps<DeskFace, "pol-shell">;

export function ClassicPage({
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
}: ClassicProps): ReactNode {
  const me = useMe((value) => value.did);
  const avatar = useAvatar(me ?? "", (a) => a);
  const canLogin = useCanLogin((up) => up);
  return (
    <div id="desk-classic">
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
        useNavigation={useNavigation}
        useCity={useCity}
        useTile={useTile}
        useLooks={useLooks}
        go={go}
        openApp={openApp}
        {...(warmApp ? { warmApp } : {})}
        {...(activateApp ? { activateApp } : {})}
      />
      {me !== undefined ? <Widgets useWidgets={useWidgets} report={report} after={after} /> : null}
    </div>
  );
}

type GridProps = Pick<
  ClassicProps,
  "useNavigation" | "useApps" | "useCity" | "useTile" | "useLooks" | "go" | "openApp" | "warmApp" | "activateApp"
>;

function Grid({ useNavigation, useApps, useCity, useTile, useLooks, go, openApp, warmApp, activateApp }: GridProps): ReactNode {
  const { tiles: shortcuts, add } = useNavigation((links) => links);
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
      {shortcuts.map(({ key, title, icon, path }) => (
        <button className={`tile ${icon}`} key={key} type="button" onClick={() => go(path)}>
          <Icon name={icon} />
          <span>{title}</span>
        </button>
      ))}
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
      {add ? (
        <button className="tile add" title={add.title} type="button" onClick={() => go(add.path)}>
          <Icon name="i-plus" />
          <span>{add.name}</span>
        </button>
      ) : null}
    </div>
  );
}

interface AppTileProps {
  readonly app: AppEntry;
  readonly here: Parameters<typeof tileFor>[1];
  readonly useLooks: SourceHook<Looks>;
  readonly useTile: ClassicProps["useTile"];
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

function Widgets({ useWidgets, report, after }: Pick<ClassicProps, "useWidgets" | "report" | "after">): ReactNode {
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
