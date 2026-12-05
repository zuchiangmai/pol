import { cell, isSource, type Source } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import { audienceOf } from "@pol/contract/market";
import type { View } from "@pol/contract/view";
import { checkView } from "@pol/contract/view";
import type { Audience, ServiceTable } from "@pol/device";
import type { ViewService } from "@pol/views";
import type { Context } from "cordis";
import { HOME_PAGES } from "./home.ts";
import type { DeskWidget, HomePageId, WidgetChoose, WidgetOffer, WidgetOption, WidgetShape } from "./model.ts";

/** How an installed app looks on its tile, besides its name (useApps): its mark, whether it came up, whom it is for. */
export interface Look {
  readonly icon: string;
  readonly color: string;
  /** What went wrong when it last loaded; undefined when it runs. */
  readonly error: string | undefined;
  /** Whom it is for, as its listing says; empty: everyone. */
  readonly for: readonly Audience[];
  /** False when its listing says it has no tile. */
  readonly desk: boolean;
}

/** Each installed app's look, by the app's ID. */
export type Looks = Readonly<Record<string, Look>>;

const sameLook = (a: Look, b: Look): boolean =>
  a.icon === b.icon &&
  a.color === b.color &&
  a.error === b.error &&
  a.desk === b.desk &&
  a.for.length === b.for.length &&
  a.for.every((kind, i) => b.for[i] === kind);

/**
 * How the installed apps look on their tiles, read again when the apps change (installed, removed, renamed, come up
 * or not) and when the roster arrives. An app whose look did not change keeps the same object, so only its own tile
 * reads anything new.
 */
export function looksOf(ctx: Context): Source<Looks> {
  const looks = cell<Looks>({});
  const read = (): void => {
    const was = looks.getSnapshot();
    const apps = (ctx.get("apps", false) as AppsService | undefined)?.list() ?? [];
    const next: Record<string, Look> = {};
    for (const app of apps) {
      const look: Look = { icon: app.icon, color: app.color, error: app.error, for: app.for ?? [], desk: app.desk !== false };
      const old = was[app.id];
      next[app.id] = old !== undefined && sameLook(old, look) ? old : look;
    }
    const ids = Object.keys(next);
    if (ids.length === Object.keys(was).length && ids.every((id) => was[id] === next[id])) return;
    looks.set(next);
  };
  ctx.on("apps/changed", read);
  ctx.on("internal/service", (name) => {
    if (name === "apps") read();
  });
  read();
  return {
    getSnapshot: looks.getSnapshot,
    subscribe(listener) {
      const off = looks.subscribe(listener);
      read();
      return off;
    },
  };
}

/** One part an app published by someone else draws into home.apps: the app's name, and its tree. */
export interface Widget {
  /** Which part it is: the app's name, and how many parts that app drew before it (an app may draw more than one). */
  readonly key: string;
  readonly plugin: string;
  readonly view: View;
}

interface Widgets {
  readonly source: Source<readonly Widget[]>;
  readonly after: () => void;
}

/** The place on the desktop apps published by others draw into (V0.2's), opened by the device's bundle. */
export const HOME_APPS = "home.apps";

/**
 * What apps draw into home.apps, while `shown` says the desktop is on the page with someone signed in: again when an
 * app registers or asks (views.watch), after each of their callbacks, when the words change and when the desktop
 * comes back. Drawn here and not in a component: an app's drawing may say its tree changed, which must not reach a
 * component while React draws another; a change said while drawing draws once more after. A tree the kernel does
 * not draw (checkView, against the page's address `base`) is drawn as what was wrong with it, as a drawing that
 * throws is (ViewService draw): one app's part does not take the desktop down.
 */
export function widgetsOf(ctx: Context, shown: () => boolean, base: () => string): Widgets & { readonly read: () => void } {
  const views = ctx.views as ViewService;
  const drawn = cell<readonly Widget[]>([]);
  const widgetsIn = (parts: readonly { readonly plugin: string; readonly view: View }[]): Widget[] => {
    const seen = new Map<string, number>();
    return parts.map(({ plugin, view }) => {
      const n = seen.get(plugin) ?? 0;
      seen.set(plugin, n + 1);
      return { key: `${plugin}#${n}`, plugin, view: drawable(plugin, view) };
    });
  };
  const drawable = (plugin: string, view: View): View => {
    try {
      checkView(view, base());
      return view;
    } catch (err) {
      ctx.logger(HOME_APPS).warn(err);
      return `${plugin}: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  let drawing = false;
  let again = false;
  const read = (): void => {
    if (drawing) {
      again = true;
      return;
    }
    drawing = true;
    try {
      for (let pass = 0; pass < 2; pass++) {
        again = false;
        if (shown()) drawn.set(widgetsIn(views.draw(HOME_APPS, {})));
        if (!again) break;
      }
    } finally {
      drawing = false;
    }
  };
  views.watch(read);
  ctx.on("locale/change", read);
  const after = (): void => {
    read();
    void (ctx.get("services") as ServiceTable | undefined)?.settled().then(read);
  };
  return { source: drawn, after, read };
}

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

/**
 * The widgets apps register into desk.widget, read again when one is registered or taken back and when the words
 * change: each with its app's name (the part of its ID before the slash), its name and order, and what its face says
 * of it. One whose ID or face is not a widget's is left out, and said to `warn`; one whose options (DeskWidget
 * `choose`) cannot be read stays, with none, and that is said to `warn` once.
 */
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
  ctx.effect(() => ctx.slots.subscribe("desk.widget", read), "ui-desk.offers");
  ctx.on("locale/change", read);
  read();
  return offers;
}

/** What each widget that may be set offers now (DeskWidget `choose`), by its ID. */
export type WidgetChoices = Readonly<Record<string, readonly WidgetOption[]>>;

/**
 * The options of every widget that may be set (编辑小组件), by its ID: read again when the widgets change and when a
 * widget's app has other options, so that 编辑小组件 lists a topic or a Season as soon as its app has it.
 */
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
  }, "ui-desk.choices");
  return choices;
}
