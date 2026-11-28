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
import { type Cell, cell, isModel, type Source, type Tile } from "@pol/app-kit";
import { type Context, Service } from "cordis";
import { filesOf, namesOf, standardSources } from "./standard.ts";
import { type AppSignal, tileSignalOf } from "./tile.ts";
import { VERSION } from "./version.ts";

/** The door surface this layer reads from `ctx.views`. */
interface ViewFace {
  shown(): readonly { readonly plugin: string; readonly api: unknown }[];
  watch(listener: () => void): () => void;
}

const MAX_IDLE_TILES = 64;

interface TileEntry {
  readonly state: Cell<AppSignal | undefined>;
  readonly source: Source<AppSignal | undefined>;
  watchers: number;
  held: { readonly tile: Source<Tile>; readonly off: () => void } | undefined;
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
    readonly tile: (name: string) => Source<AppSignal | undefined>;
  };

  constructor(ctx: Context) {
    super(ctx, "ui");
    const registry = ctx.slots;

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
    const entries = new Map<string, TileEntry>();
    let idle = 0;

    const trimIdle = (): void => {
      if (idle <= MAX_IDLE_TILES) return;
      for (const [key, entry] of entries) {
        if (entry.watchers === 0) {
          entries.delete(key);
          idle -= 1;
          if (idle <= MAX_IDLE_TILES) break;
        }
      }
    };

    const onTile = (entry: TileEntry, said: Tile): void => {
      const next = tileSignalOf(said);
      const was = entry.state.getSnapshot();
      if (was && was.waiting === next.waiting && was.label === next.label && was.unread === next.unread) return;
      entry.state.set(next);
    };

    const syncEntry = (entry: TileEntry, nextTile: Source<Tile> | undefined): void => {
      const target = entry.watchers > 0 ? nextTile : undefined;
      if (entry.held?.tile === target) return;
      if (entry.held) {
        entry.held.off();
        entry.held = undefined;
      }
      if (!target) {
        entry.state.set(undefined);
        return;
      }
      entry.held = { tile: target, off: target.subscribe(() => onTile(entry, target.getSnapshot())) };
      onTile(entry, target.getSnapshot());
    };

    const shownTileOf = (plugin: string): Source<Tile> | undefined => {
      let found: Source<Tile> | undefined;
      for (const s of pol.shown()) {
        if (s.plugin === plugin && isModel(s.api) && s.api.tile) found = s.api.tile;
      }
      return found;
    };

    const syncTiles = (): void => {
      if (entries.size === 0) return;
      const now = new Map<string, Source<Tile>>();
      for (const s of pol.shown()) {
        if (isModel(s.api) && s.api.tile && entries.has(s.plugin)) now.set(s.plugin, s.api.tile);
      }
      for (const [plugin, entry] of entries) {
        if (entry.watchers > 0) syncEntry(entry, now.get(plugin));
      }
    };

    pol.watch(syncTiles);

    const tileOf = (name: string): Source<AppSignal | undefined> => {
      const existing = entries.get(name);
      if (existing) return existing.source;
      const state = cell<AppSignal | undefined>(undefined);
      const entry: TileEntry = {
        state,
        watchers: 0,
        held: undefined,
        source: {
          getSnapshot: () => (entries.get(name) ?? entry).state.getSnapshot(),
          subscribe: (listener) => {
            const active = entries.get(name);
            if (active && active !== entry) return active.source.subscribe(listener);
            if (entry.watchers === 0) {
              if (active === entry) idle -= 1;
              else entries.set(name, entry);
            }
            entry.watchers += 1;
            const off = state.subscribe(listener);
            syncEntry(entry, shownTileOf(name));
            let done = false;
            return () => {
              if (done) return;
              done = true;
              off();
              entry.watchers -= 1;
              if (entry.watchers === 0) {
                syncEntry(entry, undefined);
                if (entries.get(name) === entry) entries.delete(name);
              }
            };
          },
        },
      };
      entries.set(name, entry);
      idle += 1;
      trimIdle();
      return entry.source;
    };

    this.m = { tile: tileOf };

    ctx.effect(
      () => () => {
        for (const entry of entries.values()) {
          entry.held?.off();
          entry.held = undefined;
        }
        entries.clear();
        idle = 0;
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
    return this.m.tile(name);
  }
}
