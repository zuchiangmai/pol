// The device's React layer, `ctx.ui` (zumind 0144): DeepSeek Harness's slot
// registry and React renderer, with its store for what the layer itself
// shows. pol's own slots (packages/device slots.ts) stay as they are for the
// pages not moved yet, so dsh's registry lives in a context of its own, where
// `slots` means dsh's.
//
// An app shows a view by name (ctx.slots.show); a view of that name that
// came with pol is put into dsh's keyed slot city.app under the app's name,
// and taken out when the app unloads. The shell asks for the one box all of
// it is drawn in (`surface`) and puts that box on the page.

// V0.2's base styles first: a view's own styles come after them and win where both speak.
import "./v02/v02.css";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { AppsService, CityService, RecordClient, SlotService } from "@pol/device";
import { type Context, Service } from "cordis";
import { type Registry, renderer, type UiRenderer } from "./dsh.ts";
import { Root, type Said, type Shown, Toast } from "./root.tsx";
import { shortName, type ViewOs } from "./v02/os.ts";
import { VERSION } from "./version.ts";
import { VIEWS } from "./views/index.ts";

declare module "cordis" {
  interface Context {
    ui: UiService;
  }
}

/** Where the shell put the view, and how the view moves from there. */
export interface Place {
  /** Where the app is within itself. */
  readonly path: string;
  /** Moves within the app. */
  go(path: string): void;
  /** Moves to another page of the shell. */
  to(path: string): void;
  /** Back to the desktop. */
  home(): void;
}

interface Entry {
  readonly view: string;
  readonly api: object;
  readonly off: () => void;
}

const NOWHERE: Shown = { plugin: "", path: "" };
// dsh's renderer wraps everything in its session scope. A city has no session in dsh's sense, so the scope is
// always unbound, as in V0.2 (sibian-os src/system/scope.js): slots work, and a session-scoped place gets nothing.
const ABSENT = Object.freeze({ key: undefined, hooks: {}, keyedHooks: {}, props: {} });
const UNBOUND = { getSnapshot: () => ABSENT, subscribe: () => () => {} };
const TOAST_MS = 2400;

export class UiService extends Service {
  static readonly inject = ["slots"];
  static readonly about = { title: "界面", summary: "用 React 画随 pol 来的视图，照 DeepSeek Harness 的插槽与渲染器", version: VERSION };

  // What changes is kept in one object: a service reached through another
  // plugin's ctx is an object derived from this one, and a field set there would not be set here.
  private readonly m: {
    readonly inner: Context;
    readonly shown: ReturnType<typeof createSnapshotStore<Shown>>;
    readonly entries: Map<string, Entry>;
    place: Place | undefined;
    root: HTMLElement | undefined;
    unmount: (() => void) | undefined;
  };

  constructor(ctx: Context) {
    super(ctx, "ui");
    // dsh's registry is a service named `slots`, as pol's is: in this context the name means dsh's.
    const inner = ctx.isolate("slots");
    renderer.apply(inner);
    // Not strictly: this service's own fiber is still starting, and a strict get answers only for a fiber that has started.
    const registry = inner.get("slots", false) as unknown as Registry;
    const shown = createSnapshotStore<Shown>(NOWHERE, { flush: "sync" });
    const said = createSnapshotStore<Said>({ text: "", bad: false, show: false }, { flush: "sync" });
    const m: UiService["m"] = { inner, shown, entries: new Map(), place: undefined, root: undefined, unmount: undefined };
    this.m = m;

    registry.installScope("session", { current: UNBOUND, bindingSource: () => UNBOUND });
    registry.register(
      {
        name: "root",
        children: { "city.app": { kind: "keyed", scope: "root" }, "city.overlay": { kind: "list", scope: "root" } },
        inject: () => ({ hooks: { shown } }),
      },
      Root as never,
    );
    registry.inject("city.overlay", () =>
      registry.register({ name: "city.overlay", id: "toast", order: 1000, inject: () => ({ hooks: { said } }) }, Toast as never),
    );

    let timer: ReturnType<typeof setTimeout> | undefined;
    const toast = (text: string, bad = false): void => {
      said.set({ text, bad, show: true });
      if (timer !== undefined) clearTimeout(timer);
      timer = setTimeout(() => said.set({ ...said.getSnapshot(), show: false }), TOAST_MS);
    };

    // What a view asks of the shell. Only what names things, moves and says a line: records are the app's side.
    const osFor = (plugin: string): ViewOs => ({
      title: () => (ctx.get("apps") as AppsService | undefined)?.list().find((app) => app.name === plugin)?.title ?? plugin,
      name: (did, fallback) => fallback ?? shortName(did),
      toast,
      go: (path) => m.place?.go(path),
      onBatch: (_patterns, changed) => (ctx.get("store") as RecordClient | undefined)?.watch({}, changed) ?? (() => {}),
      city: {
        ready: () => (ctx.get("city") as CityService | undefined)?.now().loaded ?? true,
        on: () => () => {},
      },
    });

    // Follows what apps show: a view of that name goes into city.app under the app's name, and comes out with the app.
    const pol = ctx.slots as SlotService;
    const sync = (): void => {
      const now = new Map(pol.shown().map((s) => [s.plugin, s]));
      for (const [plugin, entry] of m.entries) {
        const still = now.get(plugin);
        if (still && still.view === entry.view && still.api === entry.api) continue;
        entry.off();
        m.entries.delete(plugin);
        if (shown.getSnapshot().plugin === plugin) shown.set(NOWHERE);
      }
      for (const [plugin, s] of now) {
        const View = VIEWS[s.view];
        if (m.entries.has(plugin) || !View) continue;
        // The app's side of the view is its inject face, as in dsh: the view gets `os` and `api` as props.
        const face = { os: osFor(plugin), api: s.api };
        const off = registry.inject("city.app", () =>
          registry.register({ name: "city.app", key: plugin, inject: () => face }, View as never),
        );
        m.entries.set(plugin, { view: s.view, api: s.api, off });
      }
    };
    sync();
    pol.watch(sync);

    ctx.effect(
      () => () => {
        if (timer !== undefined) clearTimeout(timer);
        m.unmount?.();
        m.root?.remove();
      },
      "ui.root",
    );
  }

  /** Whether this app's view is one that came with pol. */
  has(plugin: string): boolean {
    return this.m.entries.has(plugin);
  }

  /**
   * The box the React layer is drawn in, showing this app's view at `place`;
   * undefined when the app has no view here. The box is one and the same each
   * time: the shell puts it on the page that shows the app.
   */
  surface(plugin: string, place: Place): HTMLElement | undefined {
    const { m } = this;
    if (!m.entries.has(plugin)) return undefined;
    m.place = place;
    m.shown.set({ plugin, path: place.path });
    if (!m.root) {
      const root = document.createElement("div");
      root.className = "ui-root v02";
      // V0.2's views mark their way back with data-home.
      root.addEventListener("click", (event) => {
        if (event.target instanceof Element && event.target.closest("[data-home]")) {
          event.preventDefault();
          m.place?.home();
        }
      });
      m.unmount = (m.inner.get("uiRenderer", false) as UiRenderer).mount(root);
      m.root = root;
    }
    return m.root;
  }

  /** The shell shows another page: no app's view is on it. */
  leave(): void {
    this.m.shown.set(NOWHERE);
  }

  /**
   * Where a V0.2 address leads on this device. V0.2's views link to each other
   * by its paths (/events/…): such a path is the installed app of that name,
   * or the workshop when it is not installed. Undefined for any other address.
   */
  oldPath(path: string): string | undefined {
    const [, name] = /^\/(events)(?:\/|$)/.exec(path) ?? [];
    if (name === undefined) return undefined;
    const app = (this.ctx.get("apps") as AppsService | undefined)?.list().find((a) => a.name === name);
    return app ? `/app/${app.id}` : "/workshop";
  }
}
