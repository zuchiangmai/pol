import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Look, Looks } from "../desk.ts";
import { markClass, markColors, markIcon } from "../mark.ts";
import type { DeskEditApp, WidgetOffer, WidgetShape } from "../model.ts";
import type { Say } from "./page.tsx";
import { shapeWord } from "./shape-words.ts";
import "./edit.css";

/** What the desktop's registration hands its sheet of widgets (index.ts): how each app looks, and the shared words. */
export interface EditFace {
  readonly hooks: { readonly looks: Source<Looks> };
  readonly words: { readonly os: Say };
}

type EditProps = EntryProps<"desk.edit", EditFace, never, "pol-shell">;
type Gallery = Pick<EditProps, "target" | "offers" | "apps" | "placedOn" | "add" | "sizes" | "preview" | "useLooks" | "t">;

interface Group {
  readonly app: DeskEditApp;
  readonly own: readonly WidgetOffer[];
}

const byOrder = (a: WidgetOffer, b: WidgetOffer): number => a.order - b.order || a.id.localeCompare(b.id);

const groupsOf = (apps: readonly DeskEditApp[], offers: readonly WidgetOffer[]): readonly Group[] =>
  apps.flatMap((app) => {
    const own = offers.filter((offer) => offer.app === app.name).sort(byOrder);
    return own.length > 0 ? [{ app, own }] : [];
  });

const found = (groups: readonly Group[], query: string): readonly WidgetOffer[] => {
  const q = query.trim().toLowerCase();
  return groups.flatMap(({ app, own }) =>
    own.filter((offer) => [offer.name, offer.what(), app.title].some((text) => text.toLowerCase().includes(q))),
  );
};

/**
 * 添加小组件, the gallery of widgets: every app's widgets, each drawn as it will stand on the home, found by a search of
 * their names, what they show and their apps. On a phone, as iOS's gallery does, the apps are listed and one chosen
 * shows its widgets one size at a time, swiped through; on a computer, as macOS's does, the apps are listed beside
 * the widgets of the one chosen, each with its sizes. One already on the page it adds to says so; one on another page
 * says which, and is moved here if chosen.
 */
export function WidgetSheet({ open, close, wide, words, t, ...gallery }: EditProps): ReactNode {
  return (
    <Sheet
      open={open}
      onOpenChange={(now) => {
        if (!now) close();
      }}
      title={t("Add Widget")}
      description={t("Add to “{page}”.", { page: gallery.target })}
      closeLabel={words.os("Close")}
      className={wide ? "widget-sheet widget-sheet-wide" : "widget-sheet"}
      {...(wide ? {} : { onOpenAutoFocus: stayOnSheet })}
    >
      {groupsOf(gallery.apps, gallery.offers).length === 0 ? (
        <p className="widget-none">{t("No widgets to add")}</p>
      ) : wide ? (
        <WideGallery {...gallery} t={t} />
      ) : (
        <PhoneGallery {...gallery} t={t} />
      )}
    </Sheet>
  );
}

const stayOnSheet = (event: Event): void => {
  event.preventDefault();
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus();
};

function Search({ query, set, t }: { readonly query: string; readonly set: (query: string) => void; readonly t: Say }): ReactNode {
  return (
    <label className="widget-search">
      <Icon name="i-search" className="widget-search-icon" />
      <input
        type="search"
        value={query}
        placeholder={t("Search Widgets")}
        aria-label={t("Search Widgets")}
        onChange={(event) => set(event.target.value)}
      />
    </label>
  );
}

function AppMark({ app, useLooks }: { readonly app: DeskEditApp; readonly useLooks: Gallery["useLooks"] }): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]) ?? app.look;
  if (look === undefined) return null;
  const colors = markColors(look);
  const ground = colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined;
  return (
    <span className={`widget-app-mark ${markClass(look)}`} style={ground}>
      <Icon name={markIcon(look)} className="widget-app-icon" />
    </span>
  );
}

function Preview({
  offer,
  shape,
  preview,
}: {
  readonly offer: WidgetOffer;
  readonly shape: WidgetShape;
  readonly preview: Gallery["preview"];
}): ReactNode {
  return (
    <span className="widget-preview" data-shape={shape} inert>
      {preview(offer.id, shape)}
    </span>
  );
}

function WideGallery({ target, offers, apps, placedOn, add, sizes, preview, useLooks, t }: Gallery): ReactNode {
  const groups = groupsOf(apps, offers);
  const [query, setQuery] = useState("");
  const [chosen, choose] = useState(groups[0]?.app.name);
  const searching = query.trim() !== "";
  const group = groups.find((one) => one.app.name === chosen) ?? groups[0];
  const shown = searching ? found(groups, query) : (group?.own ?? []);
  return (
    <div className="widget-gallery">
      <nav className="widget-gallery-side" aria-label={t("Apps")}>
        <Search query={query} set={setQuery} t={t} />
        <ul className="widget-apps">
          {groups.map(({ app }) => (
            <li key={app.id}>
              <button
                type="button"
                className="widget-app-row"
                aria-current={!searching && app.name === group?.app.name ? "true" : undefined}
                onClick={() => {
                  setQuery("");
                  choose(app.name);
                }}
              >
                <AppMark app={app} useLooks={useLooks} />
                <span className="widget-app-name">{app.title}</span>
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <section className="widget-gallery-main" aria-label={searching ? t("Search Widgets") : group?.app.title}>
        {shown.length === 0 ? (
          <p className="widget-none">{t("No widgets match “{query}”", { query: query.trim() })}</p>
        ) : (
          <ul className="widget-cards">
            {shown.map((offer) => (
              <WidgetCard
                key={offer.id}
                offer={offer}
                app={groups.find((one) => one.app.name === offer.app)?.app.title ?? offer.app}
                target={target}
                on={placedOn(offer.id)}
                add={add}
                sizes={sizes(offer.id)}
                preview={preview}
                t={t}
              />
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

interface CardProps extends Pick<Gallery, "target" | "add" | "preview" | "t"> {
  readonly offer: WidgetOffer;
  readonly app: string;
  readonly on: string | undefined;
  readonly sizes: readonly WidgetShape[];
}

function WidgetCard({ offer, app, target, on, add, sizes, preview, t }: CardProps): ReactNode {
  const [shape, setShape] = useState<WidgetShape>(sizes.includes(offer.shape) ? offer.shape : (sizes[0] ?? offer.shape));
  const here = on === target;
  return (
    <li className="widget-card" data-shape={shape}>
      <button
        type="button"
        className="widget-pick"
        disabled={here}
        aria-label={on === undefined || here ? t("Add “{name}”", { name: offer.name }) : t("Move “{name}” here", { name: offer.name })}
        onClick={() => add(offer.id, shape)}
      >
        <Preview offer={offer} shape={shape} preview={preview} />
        {here ? null : (
          <span className="widget-plus" aria-hidden="true">
            <Icon name="i-plus" />
          </span>
        )}
      </button>
      <span className="widget-about">
        <b>{offer.name}</b>
        <span className="widget-what">
          {app} · {offer.what()}
        </span>
        {here ? (
          <span className="widget-on">{t("Added")}</span>
        ) : on ? (
          <span className="widget-on">{t("On “{page}”", { page: on })}</span>
        ) : null}
      </span>
      {sizes.length > 1 ? (
        <fieldset className="widget-sizes" aria-label={t("Sizes of “{name}”", { name: offer.name })}>
          {sizes.map((one) => (
            <label key={one}>
              <input type="radio" name={`size:${offer.id}`} value={one} checked={one === shape} onChange={() => setShape(one)} />
              <span>{shapeWord(one, t)}</span>
            </label>
          ))}
        </fieldset>
      ) : null}
    </li>
  );
}

interface Variant {
  readonly offer: WidgetOffer;
  readonly shape: WidgetShape;
}

interface Opened {
  readonly app: string;
  readonly at: number;
}

function PhoneGallery(props: Gallery): ReactNode {
  const { offers, apps, sizes, useLooks, t } = props;
  const groups = groupsOf(apps, offers);
  const [query, setQuery] = useState("");
  const [opened, open] = useState<Opened | undefined>(undefined);
  const variantsOf = (group: Group): readonly Variant[] => group.own.flatMap((offer) => sizes(offer.id).map((shape) => ({ offer, shape })));
  const group = opened ? groups.find((one) => one.app.name === opened.app) : undefined;
  if (opened && group) {
    return <Slides {...props} group={group} variants={variantsOf(group)} first={opened.at} back={() => open(undefined)} />;
  }
  const openAt = (offer: WidgetOffer): void => {
    const one = groups.find((g) => g.app.name === offer.app);
    if (one)
      open({
        app: offer.app,
        at: Math.max(
          0,
          variantsOf(one).findIndex((variant) => variant.offer.id === offer.id),
        ),
      });
  };
  const hits = query.trim() === "" ? undefined : found(groups, query);
  return (
    <div className="widget-gallery-phone">
      <Search query={query} set={setQuery} t={t} />
      {hits === undefined ? (
        <ul className="widget-apps">
          {groups.map(({ app, own }) => (
            <li key={app.id}>
              <button type="button" className="widget-app-row" onClick={() => open({ app: app.name, at: 0 })}>
                <AppMark app={app} useLooks={useLooks} />
                <span className="widget-about">
                  <b className="widget-app-name">{app.title}</b>
                  <span className="widget-what">{t("{n} widgets", { n: own.length })}</span>
                </span>
                <Icon name="i-right" className="widget-row-go" />
              </button>
            </li>
          ))}
        </ul>
      ) : hits.length === 0 ? (
        <p className="widget-none">{t("No widgets match “{query}”", { query: query.trim() })}</p>
      ) : (
        <ul className="widget-apps">
          {hits.map((offer) => {
            const app = groups.find((one) => one.app.name === offer.app)?.app;
            return app ? (
              <li key={offer.id}>
                <button type="button" className="widget-app-row" onClick={() => openAt(offer)}>
                  <AppMark app={app} useLooks={useLooks} />
                  <span className="widget-about">
                    <b>{offer.name}</b>
                    <span className="widget-what">
                      {app.title} · {offer.what()}
                    </span>
                  </span>
                  <Icon name="i-right" className="widget-row-go" />
                </button>
              </li>
            ) : null;
          })}
        </ul>
      )}
    </div>
  );
}

interface SlidesProps extends Gallery {
  readonly group: Group;
  readonly variants: readonly Variant[];
  readonly first: number;
  readonly back: () => void;
}

function Slides({ group, variants, first, back, target, placedOn, add, preview, useLooks, t }: SlidesProps): ReactNode {
  const [at, setAt] = useState(Math.min(first, variants.length - 1));
  const track = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = track.current;
    if (el && first > 0) el.scrollLeft = first * el.clientWidth;
  }, [first]);
  const go = (i: number): void => {
    setAt(i);
    const el = track.current;
    el?.scrollTo({ left: i * el.clientWidth, behavior: "smooth" });
  };
  const shown = variants[at];
  const on = shown ? placedOn(shown.offer.id) : undefined;
  return (
    <div className="widget-gallery-phone">
      <div className="widget-slides-head">
        <Button variant="ghost" className="widget-back" onClick={back}>
          <Icon name="i-left" />
          {t("All Widgets")}
        </Button>
        <span className="widget-slides-app">
          <AppMark app={group.app} useLooks={useLooks} />
          {group.app.title}
        </span>
      </div>
      <div
        ref={track}
        className="widget-slides"
        onScroll={(event) => {
          const el = event.currentTarget;
          if (el.clientWidth > 0) setAt(Math.min(variants.length - 1, Math.max(0, Math.round(el.scrollLeft / el.clientWidth))));
        }}
      >
        {variants.map(({ offer, shape }, i) => (
          <div key={`${offer.id}:${shape}`} className="widget-slide" aria-hidden={i === at ? undefined : "true"}>
            <Preview offer={offer} shape={shape} preview={preview} />
          </div>
        ))}
      </div>
      {variants.length > 1 ? (
        <div className="widget-dots">
          {variants.map(({ offer, shape }, i) => (
            <button
              key={`${offer.id}:${shape}`}
              type="button"
              className="widget-dot"
              aria-label={`${offer.name} · ${shapeWord(shape, t)}`}
              aria-current={i === at ? "true" : undefined}
              onClick={() => go(i)}
            />
          ))}
        </div>
      ) : null}
      {shown ? (
        <div className="widget-slide-about">
          <b>{shown.offer.name}</b>
          <span className="widget-what">{shown.offer.what()}</span>
          {on !== undefined && on !== target ? <span className="widget-on">{t("On “{page}”", { page: on })}</span> : null}
          {on === target ? (
            <Button disabled className="widget-add">
              {t("Added")}
            </Button>
          ) : (
            <Button variant="primary" className="widget-add" onClick={() => add(shown.offer.id, shown.shape)}>
              {on === undefined ? t("Add Widget") : t("Move Here")}
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
