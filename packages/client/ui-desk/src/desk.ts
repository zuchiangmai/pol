// What the desktop reads beside the standard kit (useApps, useCity, useMe,
// useTile), as sources its interface plugin hands the page (client/index.ts):
// how each installed app looks on its tile, and what apps published by others
// draw into home.apps. Both are read from this device alone: the apps it has
// installed, and the trees those apps draw from what it holds. No DOM and no
// React here.

import { cell, type Source } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { View } from "@pol/contract/view";
import { checkView } from "@pol/contract/view";
import type { Audience, ServiceTable } from "@pol/device";
import type { ViewService } from "@pol/views";
import type { Context } from "cordis";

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
    // Read again as the page starts listening: the roster may have come up since.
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

export interface Widgets {
  readonly source: Source<readonly Widget[]>;
  /** Once a callback of a tree has finished: the trees are drawn again, and again once the city's services settle. */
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
      // Once more at most: a drawing that says it changed each time it is drawn is drawn twice, not forever.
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
