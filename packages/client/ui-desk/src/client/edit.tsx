import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import type { CSSProperties, ReactNode } from "react";
import type { Look, Looks } from "../desk.ts";
import { markClass, markColors, markIcon } from "../mark.ts";
import type { DeskEditApp, WidgetOffer, WidgetShape } from "../model.ts";
import type { Say } from "./page.tsx";
import "./edit.css";

/** What the desktop's registration hands its sheet of widgets (index.ts): how each app looks, and the shared words. */
export interface EditFace {
  readonly hooks: { readonly looks: Source<Looks> };
  readonly words: { readonly os: Say };
}

type EditProps = EntryProps<"desk.edit", EditFace, never, "pol-shell">;
type T = EditProps["t"];

const SHAPE_WORDS: Readonly<Record<WidgetShape, (t: T) => string>> = {
  small: (t) => t("Small"),
  medium: (t) => t("Medium"),
  large: (t) => t("Large"),
  wide: (t) => t("Wide"),
  row: (t) => t("Full Row"),
};

const byOrder = (a: WidgetOffer, b: WidgetOffer): number => a.order - b.order || a.id.localeCompare(b.id);

/**
 * 添加小组件: the widgets of each app on the home, under the app's mark and name, each with its shape, its size and what
 * it shows. One already on the page it adds to says so; one on another page says which, and is moved here if chosen.
 */
export function WidgetSheet({ open, close, target, offers, apps, placedOn, add, useLooks, words, t }: EditProps): ReactNode {
  const groups = apps.flatMap((app) => {
    const own = offers.filter((offer) => offer.app === app.name).sort(byOrder);
    return own.length > 0 ? [{ app, own }] : [];
  });
  return (
    <Sheet
      open={open}
      onOpenChange={(now) => {
        if (!now) close();
      }}
      title={t("Add Widget")}
      description={t("Add to “{page}”.", { page: target })}
      closeLabel={words.os("Close")}
      className="widget-sheet"
    >
      {groups.length > 0 ? (
        <ul className="widget-apps">
          {groups.map(({ app, own }) => (
            <WidgetApp key={app.id} app={app} own={own} target={target} placedOn={placedOn} add={add} useLooks={useLooks} t={t} />
          ))}
        </ul>
      ) : (
        <p className="widget-none">{t("No widgets to add")}</p>
      )}
    </Sheet>
  );
}

interface WidgetAppProps extends Pick<EditProps, "target" | "placedOn" | "add" | "useLooks" | "t"> {
  readonly app: DeskEditApp;
  readonly own: readonly WidgetOffer[];
}

function WidgetApp({ app, own, target, placedOn, add, useLooks, t }: WidgetAppProps): ReactNode {
  const look = useLooks((looks): Look | undefined => looks[app.id]) ?? app.look;
  const colors = look ? markColors(look) : undefined;
  const ground = colors ? ({ "--c": colors.c, "--l": colors.l } as CSSProperties) : undefined;
  return (
    <li>
      <fieldset className="widget-app">
        <legend className="widget-app-name">
          {look ? (
            <span className={`widget-app-mark ${markClass(look)}`} style={ground}>
              <Icon name={markIcon(look)} className="widget-app-icon" />
            </span>
          ) : null}
          {app.title}
        </legend>
        <ul className="widget-list">
          {own.map((offer) => {
            const on = placedOn(offer.id);
            return (
              <li key={offer.id} className="widget-item">
                <span className="widget-shape" data-shape={offer.shape} style={ground} aria-hidden="true" />
                <span className="widget-about">
                  <b>{offer.name}</b>
                  <span className="widget-what">
                    {SHAPE_WORDS[offer.shape](t)} · {offer.what()}
                  </span>
                </span>
                {on === target ? (
                  <Button disabled>{t("Added")}</Button>
                ) : (
                  <Button variant={on === undefined ? "primary" : "secondary"} onClick={() => add(offer.id)}>
                    {on === undefined ? t("Add") : t("On “{page}”", { page: on })}
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      </fieldset>
    </li>
  );
}
