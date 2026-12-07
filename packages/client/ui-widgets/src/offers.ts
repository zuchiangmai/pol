import { cell, isSource, type Source } from "@pol/app-kit/source";
import { audienceOf } from "@pol/contract/market";
import type { Context } from "cordis";
import { HOME_PAGES } from "./home.ts";
import type { DeskWidget, HomePageId, WidgetChoose, WidgetOffer, WidgetOption, WidgetShape } from "./model.ts";

const SHAPES: ReadonlySet<unknown> = new Set<WidgetShape>(["small", "medium", "large", "wide", "row"]);
const isShape = (v: unknown): v is WidgetShape => SHAPES.has(v);
const isPage = (v: unknown): v is HomePageId => HOME_PAGES.some((page) => page === v);
const WIDGET_ID = /^([a-z0-9][a-z0-9-]*)\/[a-z0-9][a-z0-9-]*$/;

function chooseOf(choose: unknown, warn: (err: unknown) => void): WidgetChoose | undefined {
  if (choose === null || typeof choose !== "object") return undefined;
  const { question, options } = choose as { question?: unknown; options?: unknown };
  if (typeof question !== "function" || !isSource(options)) return undefined;
  const asked = (): string => String(question());
  let read: unknown;
  let kept = NO_OPTIONS;
  let broken = false;
  const fail = (err: unknown): void => {
    if (!broken) warn(err);
    broken = true;
  };
  const given: Source<readonly WidgetOption[]> = {
    getSnapshot: () => {
      if (broken) return NO_OPTIONS;
      try {
        const now = options.getSnapshot();
        if (now !== read) {
          read = now;
          kept = Array.isArray(now) ? now.filter(isOption) : NO_OPTIONS;
        }
        return kept;
      } catch (err) {
        fail(err);
        return NO_OPTIONS;
      }
    },
    subscribe: (listener) => {
      if (broken) return () => {};
      try {
        return options.subscribe(listener);
      } catch (err) {
        fail(err);
        return () => {};
      }
    },
  };
  return { question: asked, options: given };
}

const NO_OPTIONS: readonly WidgetOption[] = [];

function isOption(v: unknown): v is WidgetOption {
  if (v === null || typeof v !== "object") return false;
  const { value, label, note } = v as { value?: unknown; label?: unknown; note?: unknown };
  return typeof value === "string" && typeof label === "string" && (note === undefined || typeof note === "string");
}

function aboutOf(face: unknown, warn: (err: unknown) => void): DeskWidget | undefined {
  if (face === null || typeof face !== "object" || !("widget" in face)) return undefined;
  const widget: unknown = face.widget;
  if (widget === null || typeof widget !== "object") return undefined;
  const { shape, shapes, what, page, choose } = widget as {
    shape?: unknown;
    shapes?: unknown;
    what?: unknown;
    page?: unknown;
    choose?: unknown;
  };
  const audience = "for" in widget ? audienceOf(widget.for) : [];
  if (!isShape(shape) || typeof what !== "function") return undefined;
  if (page !== undefined && !isPage(page)) return undefined;
  if (shapes !== undefined && !(Array.isArray(shapes) && shapes.every(isShape))) return undefined;
  const chosen = chooseOf(choose, warn);
  if (choose !== undefined && chosen === undefined) return undefined;
  const said = (): string => String(what());
  return {
    shape,
    what: said,
    ...(shapes && shapes.length > 0 ? { shapes } : {}),
    ...(page ? { page } : {}),
    ...(audience.length > 0 ? { for: audience } : {}),
    ...(chosen ? { choose: chosen } : {}),
  };
}

export function offersOf(ctx: Context, warn: (err: unknown) => void): Source<readonly WidgetOffer[]> {
  const offers = cell<readonly WidgetOffer[]>([]);
  const read = (): void => {
    const next = ctx.slots.entriesOfSlot("desk.widget").flatMap((entry): WidgetOffer[] => {
      const { id = "", label, order = 0 } = entry.options;
      const app = WIDGET_ID.exec(id)?.[1];
      const about = aboutOf(entry.inject?.(), warn);
      if (app === undefined || about === undefined) {
        warn(
          new Error(`desk.widget: ${id || "an entry"} is not a widget (<app>/<name>, with a face that says its shape and what it shows)`),
        );
        return [];
      }
      return [{ ...about, id, app, name: typeof label === "function" ? label() : (label ?? id), order }];
    });
    offers.set(next);
  };
  ctx.effect(() => ctx.slots.subscribe("desk.widget", read), "ui-widgets.offers");
  ctx.on("locale/change", read);
  ctx.on("ui-city/named" as keyof import("cordis").Events, read);
  read();
  return offers;
}

const NO_QUICKS: ReadonlySet<string> = new Set();

export function quicksOf(ctx: Context): Source<ReadonlySet<string>> {
  const quicks = cell<ReadonlySet<string>>(NO_QUICKS);
  const read = (): void => {
    const ids = ctx.slots
      .entriesOfSlot("desk.quick")
      .map((entry) => entry.options.id ?? "")
      .filter((id) => id !== "");
    const was = quicks.getSnapshot();
    if (ids.length === was.size && ids.every((id) => was.has(id))) return;
    quicks.set(ids.length === 0 ? NO_QUICKS : new Set(ids));
  };
  ctx.effect(() => ctx.slots.subscribe("desk.quick", read), "ui-widgets.quicks");
  read();
  return quicks;
}

export type WidgetChoices = Readonly<Record<string, readonly WidgetOption[]>>;

export function choicesOf(ctx: Context, offers: Source<readonly WidgetOffer[]>): Source<WidgetChoices> {
  const choices = cell<WidgetChoices>({});
  const read = (): void => {
    const was = choices.getSnapshot();
    const next: WidgetChoices = Object.fromEntries(
      offers.getSnapshot().flatMap((offer) => (offer.choose ? [[offer.id, offer.choose.options.getSnapshot()]] : [])),
    );
    const same = Object.keys(next).length === Object.keys(was).length && Object.entries(next).every(([id, list]) => was[id] === list);
    if (!same) choices.set(next);
  };
  ctx.effect(() => {
    let heard: readonly (() => void)[] = [];
    const follow = (): void => {
      for (const stop of heard) stop();
      heard = offers.getSnapshot().flatMap((offer) => (offer.choose ? [offer.choose.options.subscribe(read)] : []));
      read();
    };
    const stop = offers.subscribe(follow);
    follow();
    return () => {
      stop();
      for (const one of heard) one();
    };
  }, "ui-widgets.choices");
  return choices;
}
