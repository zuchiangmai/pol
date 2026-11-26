// Resident-app data-tree page builder (`@pol/app-kit/tree`).
//
// Domain state comes from pure `Unit` projections registered on `ctx.projections`,
// and `render` is a synchronous function of `(page.slices, page.city, page.state)`.
// There is no imperative `load` loop or store-wide watcher.

import type { CityView } from "@pol/contract/city";
import type { ProjectionSource, Unit } from "@pol/contract/projection";
import type { View } from "@pol/contract/view";
import type { AppContext } from "./context.ts";
import { note } from "./ui.ts";

export type RegisterUnit = <S, V = S>(unit: Unit<S, V>) => ProjectionSource<V>;

export type RegisteredMap<Slices extends Readonly<Record<string, unknown>>> = {
  readonly [K in keyof Slices]: ProjectionSource<Slices[K]>;
};

export interface Page<S, Slices = Record<string, never>> {
  readonly state: S;
  /** Latest folded snapshot of each declared projection unit. */
  readonly slices: Slices;
  /** Current city governance view on this device. */
  readonly city: CityView;
  /** True once every declared projection unit has completed its initial local fold. */
  readonly ready: boolean;
  /** Segments of the route within the app; empty at the app's root page. */
  readonly path: readonly string[];
  /** True while an action started with `run` has not finished. */
  readonly busy: boolean;
  /** Updates transient UI state (drafts, filters); redraws after the current click. */
  set(patch: Partial<S>): void;
  /** Navigates within the app (`""` is its root page). */
  go(path: string): void;
  /** Runs a write action; errors surface at the top of the page and `store/batch` drives units. */
  run(work: () => Promise<void>): void;
}

export interface PageOptions<S extends object, Slices extends Readonly<Record<string, unknown>> = Record<string, never>> {
  readonly state: S;
  readonly units?: (register: RegisterUnit, cityDid: string) => RegisteredMap<Slices>;
  readonly render: (page: Page<S, Slices>) => View;
}

const EMPTY_CITY: CityView = {
  did: "",
  label: "",
  me: undefined,
  residents: [],
  holders: { coordinator: [], curator: [], inviter: [] },
  roles: [],
  resident: false,
  terms: [],
  loaded: false,
};

function readSlices<Slices extends Readonly<Record<string, unknown>>>(registered: RegisteredMap<Slices>): Slices {
  const out: Partial<Slices> = {};
  for (const key of Object.keys(registered) as (keyof Slices & string)[]) {
    out[key] = registered[key].getSnapshot();
  }
  return out as Slices;
}

/** Registers a projection-driven data-tree page into `app.page` for as long as the app stays loaded. */
export function definePage<S extends object, Slices extends Readonly<Record<string, unknown>> = Record<string, never>>(
  ctx: AppContext<"views"> & Partial<AppContext<"projections" | "city">>,
  options: PageOptions<S, Slices>,
): void {
  const state = { ...options.state };
  let path: readonly string[] = [];
  let go: (path: string) => void = () => {};
  let pending = 0;
  let failed: string | undefined;
  let active = true;

  const redraw = (): void => {
    if (active) ctx.views?.refresh();
  };

  const cityDid = ctx.city?.now().did ?? "";
  if (ctx.city) void ctx.city.refresh().catch(() => undefined);

  const emptyReg = {} as RegisteredMap<Slices>;
  const projections = ctx.projections;
  const registered: RegisteredMap<Slices> =
    options.units && projections ? options.units(<St, V>(u: Unit<St, V>) => projections.register(u), cityDid) : emptyReg;
  const unitEntries = Object.values(registered) as ProjectionSource<unknown>[];

  const stops: (() => void)[] = [];
  for (const unit of unitEntries) {
    let seen = false;
    stops.push(
      unit.subscribe(() => {
        if (!seen) {
          seen = true;
          redraw();
          return;
        }
        redraw();
      }),
    );
    stops.push(unit.status.subscribe(redraw));
  }
  if (ctx.city?.source) {
    stops.push(ctx.city.source.subscribe(redraw));
  }

  ctx.effect(
    () => () => {
      active = false;
      for (const stop of stops) stop();
      for (const unit of unitEntries) unit.dispose();
    },
    "page.units",
  );

  const page: Page<S, Slices> = {
    state,
    get slices() {
      return readSlices(registered);
    },
    get city() {
      return ctx.city?.source?.getSnapshot() ?? ctx.city?.now() ?? EMPTY_CITY;
    },
    get ready() {
      return unitEntries.every((u) => u.status.getSnapshot().ready);
    },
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
  };

  ctx.views.register("app.page", (props) => {
    path = typeof props.path === "string" && props.path !== "" ? props.path.split("/") : [];
    if (typeof props.go === "function") go = props.go as (path: string) => void;
    return [failed === undefined ? null : note(failed, "bad"), options.render(page)];
  });
}
