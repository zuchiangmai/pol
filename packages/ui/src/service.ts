// The device's React layer, `ctx.ui` (zumind 0144), drawn through DeepSeek
// Harness's slot registry and renderer on the root (`ctx.slots`,
// `ctx.uiRenderer`: the ui-renderer row, renderer.ts), with dsh's store for
// what the layer itself keeps. The root is the layout's (packages/client
// ui-layout). This layer gives every component the standard kit (dsh.ts
// GlobalStandardProps: standard.ts, and what each app says on its desktop
// tile), and draws 健康's page, the one view that came with pol and is not
// rewritten (legacy-health). Each page registers its own address with the
// layout, in its own plugin: 设置, 日志, 护照, the upgrade, a resident's page
// (packages/garden) and an installed app's data tree (packages/client
// ui-tree) as much as the shell's.

// V0.2's base styles first, then what pol adds to them: a page's own styles come after both and win where they speak.
// The pages drawn in V0.2's box (.ui-root.v02: 设置, the upgrade's guide, a resident's page, 健康) are drawn with them.
import "./v02/style.css";
import "./v02/v02.css";
import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import { isModel, type Source, type Tile } from "@pol/app-kit";
import type { ViewService } from "@pol/device";
import type {} from "@pol/ui-layout";
import { type Context, Service } from "cordis";
import { showHealth } from "./legacy-health/index.ts";
import { filesOf, namesOf, standardSources } from "./standard.ts";
import { type AppSignal, signalled } from "./tile.ts";
import { VERSION } from "./version.ts";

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
    this.m = { signals, tiles: new Map() };

    // Popovers and dialogs of V0.2's widgets open in a box of their own on the body, which carries V0.2's base
    // styles too (@pol/ui-kit host.ts).
    ctx.effect(() => {
      if (typeof document === "undefined") return () => {};
      const portals = document.createElement("div");
      portals.className = "ui-portals v02";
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

    const pol = ctx.views as ViewService;

    // A model's tile (app-kit Model.tile): what it says goes on the app's desktop tile. It is read for as long as the
    // app hands its model.
    const tiles = new Map<string, { readonly tile: Source<Tile>; readonly off: () => void }>();
    const onTile = (plugin: string, said: Tile): void => {
      signal(plugin, { waiting: said.waiting ?? 0, ...(said.label === undefined ? {} : { label: said.label }) });
      signal(plugin, { unread: said.unread === true });
    };
    const syncTiles = (): void => {
      const now = new Map<string, Source<Tile>>();
      for (const s of pol.shown()) if (isModel(s.api) && s.api.tile) now.set(s.plugin, s.api.tile);
      for (const [plugin, held] of tiles) {
        if (now.get(plugin) === held.tile) continue;
        held.off();
        tiles.delete(plugin);
        const left = new Map(signals.getSnapshot());
        if (left.delete(plugin)) signals.set(left);
      }
      for (const [plugin, tile] of now) {
        if (tiles.has(plugin)) continue;
        onTile(plugin, tile.getSnapshot());
        tiles.set(plugin, { tile, off: tile.subscribe(() => onTile(plugin, tile.getSnapshot())) });
      }
    };
    syncTiles();
    pol.watch(syncTiles);

    ctx.effect(
      () => () => {
        for (const held of tiles.values()) held.off();
      },
      "ui.tiles",
    );

    // 健康's page, the one view that came with pol and is not rewritten.
    showHealth(ctx);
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
    const { signals, tiles } = this.m;
    let source = tiles.get(name);
    if (!source) {
      source = { getSnapshot: () => signals.getSnapshot().get(name), subscribe: (listener) => signals.subscribe(listener) };
      tiles.set(name, source);
    }
    return source;
  }
}
