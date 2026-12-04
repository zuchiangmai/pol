import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { drawnSize, MY_PAGE, screensOf } from "../home.ts";
import {
  AddTile,
  AppTile,
  CardPlace,
  DeskFrame,
  type DeskProps,
  type HomeProps,
  Library,
  pageTitle,
  useHomeEdit,
  usePager,
  useShown,
  useTurnToPage,
} from "./page.tsx";
import { useHold } from "./press.ts";
import { DOCK_APPS, SHELF_COLUMNS, SHELF_ROWS, wideCellsOf } from "./wide-shelves.ts";
import "./wide.css";

export { listTurns } from "./wide-keys.ts";

/** The desktop's home on a computer: the home's pages of widgets, the library last, and the apps in a Dock. */
export function WideDeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Shelves} wide />;
}

type HomeApp = ReturnType<typeof useShown>["shown"][number];

const midnightOf = (at: number): number => {
  const d = new Date(at);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};

const dayName = (at: number, t: HomeProps["t"]): string => {
  const d = new Date(at);
  const weekday = [t("Sun"), t("Mon"), t("Tue"), t("Wed"), t("Thu"), t("Fri"), t("Sat")][d.getDay()];
  return `${t("{m}/{d}", { m: d.getMonth() + 1, d: d.getDate() })} ${weekday}`;
};

function Shelves({
  renderSlot,
  signed,
  useApps,
  useCity,
  useTile,
  useLooks,
  useTurns,
  useOffers,
  useHome,
  useNow,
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
  const edit = useHomeEdit({ renderSlot, useStore, actions, arrangeHome, t }, shownNow, signed);
  const screens = useMemo(() => screensOf(pages, SHELF_COLUMNS * SHELF_ROWS, (widget) => wideCellsOf(widget.shape)), [pages]);
  const { page, hold, turned, turn, box } = usePager({ useStore, actions });
  const turnTo = useTurnToPage(screens, turn);
  const count = screens.length + 1;
  const at = Math.min(page, count - 1);
  const kept = useRef(at);
  kept.current = at;
  useLayoutEffect(() => {
    if (count > 0) box.current?.children[kept.current]?.scrollIntoView?.({ behavior: "instant", inline: "start", block: "nearest" });
  }, [count, box]);
  const named = (n: number, title: string): string => `${t("Page {n}", { n })}：${title}`;
  const press = useTurns((last) => last);
  const handled = useRef(press.n);
  useEffect(() => {
    if (press.n === handled.current) return;
    handled.current = press.n;
    const next = kept.current + press.by;
    if (next >= 0 && next < count) turn(next);
  }, [press, count, turn]);
  const tile = (app: HomeApp): ReactNode => (
    <AppTile key={app.id} app={app} useLooks={useLooks} useTile={useTile} openApp={openApp} warmApp={warmApp} activateApp={activateApp} />
  );
  const target = screens[at]?.page ?? "city";
  const held = useHold(() => {
    if (signed) actions.setEditing(true);
  });
  const today = dayName(
    useNow((feed) => midnightOf(feed.at)),
    t,
  );
  return (
    <div className="shelves-home">
      {edit.editing ? (
        <div className="edit-bar" role="toolbar" aria-label={t("Editing the home")}>
          <span className="edit-hint">{t("Editing the home · click − to take a widget off")}</span>
          <Button onClick={() => actions.setAdding(true)}>{t("Add Widget")}</Button>
          {edit.hasMine ? null : (
            <Button
              onClick={() => {
                turnTo(MY_PAGE);
                edit.addPage();
              }}
            >
              {t("Add Page")}
            </Button>
          )}
          <Button variant="primary" onClick={() => actions.setEditing(false)}>
            {t("Done")}
          </Button>
        </div>
      ) : null}
      <div className="shelves" ref={hold} onScroll={turned}>
        {screens.map((screen, n) => (
          <section key={screen.key} className="shelf" aria-label={named(n + 1, pageTitle(screen.page, t))} {...held}>
            <div className="shelf-head">
              <h2>{pageTitle(screen.page, t)}</h2>
              {screen.page === "events" ? <span className="shelf-day">{today}</span> : null}
              {edit.editing && screen.page === MY_PAGE && screen.key.endsWith(":0") ? (
                <Button className="remove-page" onClick={edit.removePage}>
                  {t("Remove Page")}
                </Button>
              ) : null}
            </div>
            {screen.widgets.length > 0 ? (
              <div className="shelf-grid">
                {screen.widgets.map((widget) => (
                  <CardPlace
                    key={widget.id}
                    widget={widget}
                    appId={byName.get(widget.app)?.id}
                    size={drawnSize(widget.shape)}
                    useLooks={useLooks}
                    draw={(owner) => renderSlot("desk.widget", owner, { only: widget.id })}
                    {...(edit.editing
                      ? { remove: { label: t("Remove {name}", { name: widget.name }), go: () => edit.remove(widget.id) } }
                      : {})}
                  />
                ))}
              </div>
            ) : (
              <div className="shelf-empty">
                <p>{t("This page is empty")}</p>
                <p>{edit.editing ? t("Click “Add Widget” above to put here what you want to see") : t("Press and hold to add widgets")}</p>
              </div>
            )}
            {n === 0 ? tail : null}
          </section>
        ))}
        <Library
          kind="shelf"
          label={named(count, t("All Apps"))}
          apps={shown}
          useLooks={useLooks}
          useStore={useStore}
          actions={actions}
          openApp={openApp}
          t={t}
          after={<AddTile go={go} words={words} t={t} />}
        />
      </div>
      {at > 0 ? (
        <button className="turn back" type="button" aria-label={t("Previous page")} onClick={() => turn(at - 1)}>
          <Icon name="i-left" className="turn-icon" />
        </button>
      ) : null}
      {at < count - 1 ? (
        <button className="turn on" type="button" aria-label={t("Next page")} onClick={() => turn(at + 1)}>
          <Icon name="i-right" className="turn-icon" />
        </button>
      ) : null}
      <nav className="dots" aria-label={t("Pages")}>
        {screens.map((screen, n) => (
          <button
            key={screen.key}
            className="dot"
            type="button"
            aria-label={named(n + 1, pageTitle(screen.page, t))}
            aria-current={at === n ? "page" : undefined}
            onClick={() => turn(n)}
          />
        ))}
        <button
          className="dot"
          type="button"
          aria-label={named(count, t("All Apps"))}
          aria-current={at === count - 1 ? "page" : undefined}
          onClick={() => turn(count - 1)}
        />
      </nav>
      <nav className="dock" aria-label={t("Apps in the Dock")}>
        <button className="tile" type="button" onClick={() => go("/passport")}>
          <span className="tile-mark p-passport">
            <Icon name="p-passport" />
          </span>
          <span className="tile-name">{words.passport("Passport")}</span>
        </button>
        {shown.slice(0, DOCK_APPS).map(tile)}
        <span className="dock-gap" aria-hidden="true" />
        <button className="tile all" type="button" aria-current={at === count - 1 ? "page" : undefined} onClick={() => turn(count - 1)}>
          <span className="tile-mark">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              {[5, 12, 19].flatMap((y) => [5, 12, 19].map((x) => <circle key={`${x}:${y}`} cx={x} cy={y} r="2.2" />))}
            </svg>
          </span>
          <span className="tile-name">{t("All Apps")}</span>
        </button>
      </nav>
      {edit.sheet(target)}
    </div>
  );
}
