import { Button } from "@pol/ui-kit/button";
import { ContextMenu, type ContextMenuEntry } from "@pol/ui-kit/context-menu";
import { Icon } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { screensOf } from "../home.ts";
import { AddTile, AppTile, Library, usePager } from "./app-tiles.tsx";
import { useArrange } from "./drag.ts";
import { DeskFrame, type DeskProps, HomeCard, type HomeProps, pageTitle, useHomeEdit, useShown, useTurnToPage } from "./page.tsx";
import { useMouseHold } from "./press.ts";
import { DOCK_APPS, SHELF_GRID } from "./wide-shelves.ts";
import "./wide.css";

export { listTurns } from "./wide-keys.ts";

/** The desktop's home on a computer: the home's pages of widgets, the library last, and the apps in a Dock. */
export function WideDeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Shelves} wide />;
}

type HomeApp = ReturnType<typeof useShown>["shown"][number];

function Shelves({
  renderSlot,
  signed,
  useApps,
  useCity,
  useTile,
  useLooks,
  useTurns,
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
  const edit = useHomeEdit(
    { renderSlot, useStore, useLooks, useChoices, actions, arrangeHome, words, t },
    shownNow,
    signed,
    SHELF_GRID,
    true,
  );
  const arrange = useArrange(pages, edit.editing, SHELF_GRID, edit);
  const screens = useMemo(() => screensOf(arrange.pages, SHELF_GRID, edit.editing), [arrange.pages, edit.editing]);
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
  const held = useMouseHold(edit.begin, () => signed && !edit.editing);
  const target = screens[at]?.page ?? "city";
  const pageMenu: readonly ContextMenuEntry[] = [
    {
      kind: "action",
      label: t("Add Widget"),
      onSelect: () => {
        actions.setEditing(true);
        actions.setAdding(true);
      },
    },
    ...(edit.editing ? [] : [{ kind: "action", label: t("Edit Home Screen"), onSelect: edit.begin } satisfies ContextMenuEntry]),
    { kind: "separator" },
    { kind: "action", label: t("Add Page"), onSelect: () => turnTo(edit.addPage()) },
  ];
  return (
    <div className="shelves-home">
      {edit.editing ? (
        <div className="edit-bar" role="toolbar" aria-label={t("Editing the home")}>
          <span className="edit-hint">{t("Drag to move · drag the corner to resize · click − to take off")}</span>
          <Button onClick={() => actions.setAdding(true)}>{t("Add Widget")}</Button>
          <Button onClick={() => turnTo(edit.addPage())}>{t("Add Page")}</Button>
          <Button onClick={edit.editPages}>{t("Edit Pages")}</Button>
          {screens[at] ? (
            <Button className="remove-page" onClick={() => edit.removePage(target)}>
              {t("Remove Page")}
            </Button>
          ) : null}
          <Button variant="primary" onClick={() => actions.setEditing(false)}>
            {t("Done")}
          </Button>
        </div>
      ) : null}
      <div className="shelves" ref={hold} onScroll={turned}>
        {screens.map((screen, n) => (
          <ContextMenu key={screen.key} entries={pageMenu} disabled={!signed}>
            <section className="shelf" aria-label={named(n + 1, pageTitle(screen.page, t))} {...held}>
              {screen.widgets.length > 0 ? (
                <div className="shelf-grid">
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
                </div>
              ) : (
                <div className="shelf-empty">
                  <p>{t("This page is empty")}</p>
                  <p>
                    {edit.editing ? t("Click “Add Widget” above to put here what you want to see") : t("Right-click here to add widgets")}
                  </p>
                </div>
              )}
              {n === 0 ? tail : null}
            </section>
          </ContextMenu>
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
      {edit.sheet(target, turnTo)}
      {edit.overlays}
    </div>
  );
}
