import { Icon } from "@pol/ui-kit/figures";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { AddTile, AppTile, CardPlace, DeskFrame, type DeskProps, type HomeProps, Library, type Say, usePager, useShown } from "./page.tsx";
import { DOCK_APPS, type Shelf, shelvesOf } from "./wide-shelves.ts";
import "./wide.css";

export { listTurns } from "./wide-keys.ts";

/** The desktop's home on a computer: pages of cards shelf by shelf, the library last, and the apps in a Dock. */
export function WideDeskPage(props: DeskProps): ReactNode {
  return <DeskFrame {...props} Home={Shelves} />;
}

const SHELF_TITLES: Readonly<Record<Shelf, (t: Say) => string>> = {
  events: (t) => t("Events"),
  share: (t) => t("Shared"),
  city: (t) => t("In the city"),
};

type HomeApp = ReturnType<typeof useShown>["shown"][number];

function Shelves({
  renderSlot,
  signed,
  useApps,
  useCity,
  useTile,
  useLooks,
  useTurns,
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
  const shelves = useMemo(() => shelvesOf(cards), [cards]);
  const { page, hold, turned, turn, box } = usePager({ useStore, actions });
  const count = shelves.length + 1;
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
  return (
    <div className="shelves-home">
      <div className="shelves" ref={hold} onScroll={turned}>
        {shelves.map((on, n) => (
          <section key={`${on.shelf}:${on.cards[0]?.app.id}`} className="shelf" aria-label={named(n + 1, SHELF_TITLES[on.shelf](t))}>
            <h2>{SHELF_TITLES[on.shelf](t)}</h2>
            <div className="shelf-grid">
              {on.cards.map((card) => (
                <CardPlace key={card.app.id} app={card.app} size={card.size} useLooks={useLooks} openApp={openApp}>
                  {renderSlot("desk.card", { size: card.size }, { entryKey: card.app.name })}
                </CardPlace>
              ))}
            </div>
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
        {shelves.map((on, n) => (
          <button
            key={`${on.shelf}:${on.cards[0]?.app.id}`}
            className="dot"
            type="button"
            aria-label={named(n + 1, SHELF_TITLES[on.shelf](t))}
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
    </div>
  );
}
