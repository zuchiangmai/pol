// The device's React layer, `ctx.ui` (zumind 0144), drawn through DeepSeek
// Harness's slot registry and renderer on the root (`ctx.slots`,
// `ctx.uiRenderer`: the ui-renderer row, renderer.ts), with dsh's store for
// what the layer itself keeps. The root is the layout's (packages/client
// ui-layout). This layer gives every component the standard kit (dsh.ts
// GlobalStandardProps: standard.ts, and what each app says on its desktop
// tile). Each page registers its own address with the
// layout, in its own plugin: 设置, 日志, 护照, the upgrade, a resident's page
// (packages/garden) and an installed app's data tree (packages/client
// ui-tree) as much as the shell's.

import "./ui.css";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { isModel, type Source, type Tile } from "@pol/app-kit";
import { type Context, Service } from "cordis";
import { filesOf, namesOf, standardSources } from "./standard.ts";
import { type AppSignal, signalled } from "./tile.ts";
import { VERSION } from "./version.ts";

/** The door surface this layer reads from `ctx.views`. */
interface ViewFace {
  shown(): readonly { readonly plugin: string; readonly api: unknown }[];
  watch(listener: () => void): () => void;
}

declare module "cordis" {
  interface Context {
    ui: UiService;
  }
}

export class UiService extends Service {
  static readonly inject = ["slots", "views", "layout"];
  static readonly about = { title: "界面", summary: "用 React 画随 pol 来的视图，照 DeepSeek Harness 的插槽与渲染器", version: VERSION };

  // What changes is kept in one object: a service reached through another
  // plugin's ctx is an object derived from this one, and a field set there would not be set here.
  private readonly m: {
    /** What each app (by its name) says on its desktop tile: what its model's tile says. */
    readonly signals: ReturnType<typeof createSnapshotStore<ReadonlyMap<string, AppSignal>>>;
    /** One source for each app whose tile is asked for (useTile), the same while the layer lives. */
    readonly tiles: Map<string, Source<AppSignal | undefined>>;
    /** Follows the app's model tile while something watches its tile; returns the way to stop watching. */
    readonly watch: (name: string) => () => void;
  };

  constructor(ctx: Context) {
    super(ctx, "ui");
    const registry = ctx.slots;
    const signals = createSnapshotStore<ReadonlyMap<string, AppSignal>>(new Map(), { flush: "sync" });
    const signal = (plugin: string, said: Parameters<typeof signalled>[1]): void => {
      const now = signals.getSnapshot();
      const next = signalled(now.get(plugin), said);
      const was = now.get(plugin);
      if (was && was.waiting === next.waiting && was.label === next.label && was.unread === next.unread) return;
      signals.set(new Map(now).set(plugin, next));
    };

    // Popovers and dialogs open in a box of their own on the body (@pol/ui-kit host.ts).
    ctx.effect(() => {
      if (typeof document === "undefined") return () => {};
      const portals = document.createElement("div");
      portals.className = "ui-portals";
      document.body.append(portals);
      return () => portals.remove();
    }, "ui.portals");

    // The standard kit every component is given (dsh.ts GlobalStandardProps): the kernel's readings as sources
    // (standard.ts), and what each app says on its tile (useTile). The city is ui-city's; moving to an address (`go`)
    // and saying a line (`toast`) are ui-layout's.
    registry.provideRoot({
      hooks: standardSources(ctx),
      keyedHooks: { name: namesOf(ctx), file: filesOf(ctx), tile: (name) => this.tile(name) },
    });

    const pol = ctx.get("views") as ViewFace;

    // A model's tile (app-kit Model.tile): what it says goes on the app's desktop tile. It is read while something
    // watches that tile (the desktop draws it) and the app hands its model: reading a model's tile starts what it is
    // derived from (the app's projection units), so an app whose tile nobody shows folds nothing for it.
    const watched = new Map<string, number>();
    const tiles = new Map<string, { readonly tile: Source<Tile>; readonly off: () => void }>();
    const onTile = (plugin: string, said: Tile): void => {
      signal(plugin, { waiting: said.waiting ?? 0, ...(said.label === undefined ? {} : { label: said.label }) });
      signal(plugin, { unread: said.unread === true });
    };
    const syncTiles = (): void => {
      const now = new Map<string, Source<Tile>>();
      for (const s of pol.shown()) if (isModel(s.api) && s.api.tile && watched.has(s.plugin)) now.set(s.plugin, s.api.tile);
      for (const [plugin, held] of tiles) {
        if (now.get(plugin) === held.tile) continue;
        held.off();
        tiles.delete(plugin);
        // An app gone, a model handed again, or a tile nobody watches says nothing until it is read again.
        const left = new Map(signals.getSnapshot());
        if (left.delete(plugin)) signals.set(left);
      }
      for (const [plugin, tile] of now) {
        if (tiles.has(plugin)) continue;
        onTile(plugin, tile.getSnapshot());
        tiles.set(plugin, { tile, off: tile.subscribe(() => onTile(plugin, tile.getSnapshot())) });
      }
    };
    pol.watch(syncTiles);
    const watch = (name: string): (() => void) => {
      watched.set(name, (watched.get(name) ?? 0) + 1);
      syncTiles();
      let done = false;
      return () => {
        if (done) return;
        done = true;
        const left = (watched.get(name) ?? 1) - 1;
        if (left > 0) watched.set(name, left);
        else watched.delete(name);
        syncTiles();
      };
    };
    this.m = { signals, tiles: new Map(), watch };

    ctx.effect(
      () => () => {
        for (const held of tiles.values()) held.off();
      },
      "ui.tiles",
    );
  }

  /** Whether this app has a page here: an entry in `main` under its name. */
  has(plugin: string): boolean {
    return this.ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === plugin);
  }

  /**
   * What the app `name` says on its desktop tile (the root's useTile): how many things wait, the tile's line, whether
   * something is unseen; undefined while it says nothing. Its snapshot stays the same object while that app says
   * nothing new, whatever the others say.
   */
  tile(name: string): Source<AppSignal | undefined> {
    const { signals, tiles, watch } = this.m;
    let source = tiles.get(name);
    if (!source) {
      source = {
        getSnapshot: () => signals.getSnapshot().get(name),
        subscribe: (listener) => {
          const off = signals.subscribe(listener);
          const stop = watch(name);
          return () => {
            off();
            stop();
          };
        },
      };
      tiles.set(name, source);
    }
    return source;
  }
}
