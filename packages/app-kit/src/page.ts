// An app's own page (the shell's app.page slot, /app/<id>/<path>): its
// state, where in itself it is, and work that reads or writes. The state is
// what the page is showing (a draft, a filter); what lasts is in records.

import { allUnit } from "@pol/contract/projection";
import type { View } from "@pol/contract/view";
import type { AppContext, AppServices } from "./context.ts";
import { note } from "./ui.ts";

export interface Page<S> {
  readonly state: S;
  /** Where the page is within the app, as the segments of its path; empty at the app's first page. */
  readonly path: readonly string[];
  /** True while work started with `run` has not finished. */
  readonly busy: boolean;
  /** Changes the state; the shell draws again after the click that called it. */
  set(patch: Partial<S>): void;
  /** Moves within the app: "" is its first page. */
  go(path: string): void;
  /** Runs work that reads or writes. What it throws is shown on the page; the page is drawn again when it ends. */
  run(work: () => Promise<void>): void;
  /** Reads again what `load` reads. */
  reload(): void;
}

export interface PageOptions<S extends object> {
  readonly state: S;
  /**
   * Reads what the page shows; called when the page is first drawn, on
   * `reload`, and again by itself when records on the device change (one
   * arrives from the city, or is written here), so the page stays current
   * without anyone asking.
   */
  readonly load?: (page: Page<S>) => Promise<void>;
  readonly render: (page: Page<S>) => View;
}

/** Puts the app's page into app.page, for as long as the app stays loaded. */
export function definePage<S extends object>(ctx: AppContext<"views">, options: PageOptions<S>): void {
  const state = { ...options.state };
  let path: readonly string[] = [];
  let go: (path: string) => void = () => {};
  let pending = 0;
  let failed: string | undefined;
  let loaded = false;
  // A reading may end after the app has been unloaded: its services are gone then, and there is nothing to draw again.
  const redraw = (): void => (ctx as Partial<Pick<AppServices, "views">>).views?.refresh();
  const page: Page<S> = {
    state,
    get path() {
      return path;
    },
    get busy() {
      return pending > 0;
    },
    set: (patch) => void Object.assign(state, patch),
    go: (to) => go(to),
    run(work) {
      pending += 1;
      failed = undefined;
      void work()
        .catch((err: unknown) => {
          failed = err instanceof Error ? err.message : String(err);
        })
        .then(() => {
          pending -= 1;
          redraw();
        });
    },
    reload() {
      const { load } = options;
      if (load) page.run(() => load(page));
    },
  };
  // Records change behind the page: read again, quietly (no "busy", and what was said of a failure stays).
  // Records often arrive in a run: while one reading goes on, the changes that come are answered by one more
  // reading after it. No timer does this: an app's compartment has none.
  const projections = (ctx as Partial<Pick<AppServices, "projections">>).projections;
  const { load } = options;
  if (projections && load) {
    let reading = false;
    let stale = false;
    const again = (): void => {
      if (!loaded || pending > 0) return;
      if (reading) {
        stale = true;
        return;
      }
      reading = true;
      void load(page)
        .then(
          () => redraw(),
          () => undefined,
        )
        .then(() => {
          reading = false;
          if (!stale) return;
          stale = false;
          again();
        });
    };
    let ready = false;
    const all = projections.register(allUnit("app.page.watch", [{}], { localOnly: true }));
    const unsub = all.subscribe(() => {
      if (!ready) {
        ready = true;
        return;
      }
      again();
    });
    ctx.effect(
      () => () => {
        unsub();
        all.dispose();
      },
      "page.watch",
    );
  }
  ctx.views.register("app.page", (props) => {
    path = typeof props.path === "string" && props.path !== "" ? props.path.split("/") : [];
    if (typeof props.go === "function") go = props.go as (path: string) => void;
    if (!loaded) {
      loaded = true;
      page.reload();
    }
    return [failed === undefined ? null : note(failed, "bad"), options.render(page)];
  });
}
