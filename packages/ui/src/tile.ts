import { type Cell, cell, isModel, type Source, type Tile } from "@pol/app-kit";
import type { Context } from "cordis";

export interface AppSignal {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

const WAIT_LABEL_MAX = 20;
const MAX_IDLE_TILES = 64;
const MODEL_PREFIX = "model.";
const APP_ID = /^[a-z2-7]{26}$/;

export function signalled(
  was: AppSignal | undefined,
  said: { readonly waiting: number; readonly label?: string } | { readonly unread: boolean },
): AppSignal {
  const base: AppSignal = was ?? { waiting: 0, label: "", unread: false };
  if ("unread" in said) return { ...base, unread: said.unread === true };
  const n = Number.isFinite(said.waiting) && said.waiting > 0 ? Math.floor(said.waiting) : 0;
  return { ...base, waiting: n, label: n > 0 ? [...String(said.label ?? "")].slice(0, WAIT_LABEL_MAX).join("") : "" };
}

export function tileSignalOf(said: Tile): AppSignal {
  const waiting = typeof said.waiting === "number" && Number.isFinite(said.waiting) && said.waiting > 0 ? Math.floor(said.waiting) : 0;
  return {
    waiting,
    label: waiting > 0 ? [...String(said.label ?? "")].slice(0, WAIT_LABEL_MAX).join("") : "",
    unread: said.unread === true,
  };
}

interface TileEntry {
  readonly state: Cell<AppSignal | undefined>;
  readonly source: Source<AppSignal | undefined>;
  watchers: number;
  held: { readonly tile: Source<Tile>; readonly off: () => void } | undefined;
}

/** Keyed `useTile(name)` source factory backed directly by `model.<name>` Cordis provisions. */
export function tilesOf(ctx: Context, maxIdle = MAX_IDLE_TILES): (name: string) => Source<AppSignal | undefined> {
  const limit = Math.max(1, maxIdle);
  const entries = new Map<string, TileEntry>();
  let idle = 0;

  const trimIdle = (): void => {
    if (idle <= limit) return;
    for (const [key, entry] of entries) {
      if (entry.watchers === 0) {
        entries.delete(key);
        idle -= 1;
        if (idle <= limit) break;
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

  const modelTileOf = (plugin: string): Source<Tile> | undefined => {
    const model: unknown = APP_ID.test(plugin)
      ? (ctx.get("apps", false) as { modelOf?(id: string): unknown } | undefined)?.modelOf?.(plugin)
      : ctx.get(`${MODEL_PREFIX}${plugin}`, false);
    return isModel(model) ? model.tile : undefined;
  };

  const refresh = (plugin: string) => {
    const entry = entries.get(plugin);
    if (entry && entry.watchers > 0) syncEntry(entry, modelTileOf(plugin));
  };
  ctx.on("apps/model", refresh);
  ctx.on("internal/service", (svcName) => {
    if (svcName.startsWith(MODEL_PREFIX)) refresh(svcName.slice(MODEL_PREFIX.length));
    if (svcName === "apps") for (const key of entries.keys()) if (APP_ID.test(key)) refresh(key);
  });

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

  return (name) => {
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
          syncEntry(entry, modelTileOf(name));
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
}
