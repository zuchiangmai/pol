import {
  type CommandConfirm,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEffect,
  type CommandEnv,
  type CommandMap,
  type CommandMeta,
  type CommandSpec,
  type CommandToolJsonSchema,
  isCommandMap,
  type MapFieldDescription,
  type Prompt,
} from "./outcome.ts";

export type {
  CommandConfirm,
  CommandDescriptor,
  CommandDescriptorMap,
  CommandEffect,
  CommandEnv,
  CommandMap,
  CommandMeta,
  CommandSpec,
  CommandToolJsonSchema,
  MapFieldDescription,
  Prompt,
};

/** A value that changes: read it now, and hear when it changed. */
export interface Source<T> {
  /** The value now; the same reference until it changes. */
  getSnapshot(): T;
  /** Calls `listener` after each change; what it returns stops it. */
  subscribe(listener: () => void): () => void;
}

/** A source whose value is set. */
export interface Cell<T> extends Source<T> {
  /** Sets the value; a value that is the same (Object.is) tells no one. */
  set(value: T): void;
}

/** What an app's desktop tile says, as its model tells it: how many things wait (a red count), the tile's small line instead of the count, a dot for something unseen. */
export interface Tile {
  readonly waiting?: number;
  readonly label?: string;
  readonly unread?: boolean;
}

/**
 * What a model hands the page (ctx.provide("model.<name>", model)): its sources by name, which its interface plugin
 * puts into `inject().hooks`; its structured `commands` map for CLI, MCP, and UI; and `tile`, when its desktop tile says something.
 */
export interface Model {
  readonly sources: Readonly<Record<string, Source<unknown>>>;
  readonly tile?: Source<Tile>;
  readonly commands?: CommandMap;
}

/** Whether `value` is a source. */
export function isSource(value: unknown): value is Source<unknown> {
  if (value === null || typeof value !== "object") return false;
  const { getSnapshot, subscribe } = value as Partial<Source<unknown>>;
  return typeof getSnapshot === "function" && typeof subscribe === "function";
}

/** Whether `value` is a model: its `sources` are all sources, its `tile` when present is a source, and its `commands` when present are valid command specs. */
export function isModel(value: unknown): value is Model {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const { sources, tile, commands } = value as { sources?: unknown; tile?: unknown; commands?: unknown };
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) return false;
  return (
    Object.values(sources).every(isSource) && (tile === undefined || isSource(tile)) && (commands === undefined || isCommandMap(commands))
  );
}

interface ReactionNode {
  readonly level: number;
  staged: boolean;
  step(): void;
}

interface DirtyCell {
  dirty: boolean;
  commit(): void;
}

const sourceLevels = new WeakMap<Source<unknown>, number>();
const reactionNodes = new WeakMap<() => void, ReactionNode>();

let turnDepth = 0;
const dirtyCells: DirtyCell[] = [];
const reactionBuckets: (ReactionNode[] | undefined)[] = [];
const effectQueue: (() => void)[] = [];

function levelOf(source: Source<unknown>): number {
  return sourceLevels.get(source) ?? 0;
}

function stageReaction(node: ReactionNode): void {
  if (node.staged) return;
  node.staged = true;
  let bucket = reactionBuckets[node.level];
  if (!bucket) {
    bucket = [];
    reactionBuckets[node.level] = bucket;
  }
  bucket.push(node);
}

function dispatchListeners(listeners: ReadonlySet<() => void>): void {
  for (const listener of [...listeners]) {
    const reaction = reactionNodes.get(listener);
    if (reaction) stageReaction(reaction);
    else effectQueue.push(listener);
  }
}

function resetTurnQueues(): void {
  dirtyCells.length = 0;
  for (const bucket of reactionBuckets) {
    if (!bucket) continue;
    for (const node of bucket) node.staged = false;
    bucket.length = 0;
  }
  effectQueue.length = 0;
}

function stabilize(): void {
  while (dirtyCells.length > 0 || reactionBuckets.some((b) => b !== undefined && b.length > 0)) {
    const cells = dirtyCells.splice(0);
    for (const entry of cells) {
      entry.dirty = false;
      entry.commit();
    }
    for (let lv = 1; lv < reactionBuckets.length; lv++) {
      const bucket = reactionBuckets[lv];
      if (!bucket || bucket.length === 0) continue;
      const ready = bucket.splice(0);
      for (const node of ready) {
        node.staged = false;
        node.step();
      }
    }
  }
}

/**
 * Runs `fn` inside a single logical turn: cell writes accumulate without premature propagation,
 * derived reactions evaluate once in topological level order, and external subscribers hear settled state once.
 */
export function batch<T>(fn: () => T): T {
  turnDepth += 1;
  let result!: T;
  let bodyError: { readonly error: unknown } | undefined;
  try {
    result = fn();
  } catch (error) {
    bodyError = { error };
  }
  if (turnDepth > 1) {
    turnDepth -= 1;
    if (bodyError) throw bodyError.error;
    return result;
  }
  try {
    stabilize();
  } catch (error) {
    turnDepth = 0;
    resetTurnQueues();
    throw bodyError ? bodyError.error : error;
  }
  const toNotify = effectQueue.splice(0);
  turnDepth = 0;
  let effectError: { readonly error: unknown } | undefined;
  for (const listener of toNotify) {
    try {
      listener();
    } catch (error) {
      effectError ??= { error };
    }
  }
  if (bodyError) throw bodyError.error;
  if (effectError) throw effectError.error;
  return result;
}

/** A cell holding `initial`. Listeners are told in the order they came; one that throws does not keep the others from hearing. */
export function cell<T>(initial: T): Cell<T> {
  let value = initial;
  let committed = initial;
  const listeners = new Set<() => void>();
  const entry: DirtyCell = {
    dirty: false,
    commit() {
      if (Object.is(value, committed)) return;
      committed = value;
      dispatchListeners(listeners);
    },
  };
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      const own = (): void => listener();
      const reaction = reactionNodes.get(listener);
      if (reaction) reactionNodes.set(own, reaction);
      listeners.add(own);
      return () => void listeners.delete(own);
    },
    set(next) {
      if (Object.is(next, value)) return;
      if (turnDepth > 0) {
        value = next;
        if (!entry.dirty) {
          entry.dirty = true;
          dirtyCells.push(entry);
        }
        return;
      }
      batch(() => {
        value = next;
        if (!entry.dirty) {
          entry.dirty = true;
          dirtyCells.push(entry);
        }
      });
    },
  };
}

type Snapshots<T extends readonly Source<unknown>[]> = {
  readonly [K in keyof T]: T[K] extends Source<infer V> ? V : never;
};

function isSnapshots<T extends readonly Source<unknown>[]>(values: readonly unknown[], sources: T): values is Snapshots<T> {
  return values.length === sources.length;
}

/**
 * A derived source: reads each upstream source in topological level order and recomputes at most once per turn
 * when at least one upstream snapshot changes (Object.is). Keeps the previous output reference when `equal` holds.
 */
export function derive<const T extends readonly Source<unknown>[], R>(
  sources: T,
  compute: (...values: Snapshots<T>) => R,
  equal: (a: R, b: R) => boolean = Object.is,
): Source<R> {
  const level = 1 + sources.reduce((max, s) => Math.max(max, levelOf(s)), 0);
  let hasComputed = false;
  let lastInputs: readonly unknown[] = [];
  let computedValue!: R;
  let hasPublished = false;
  let publishedValue!: R;
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];

  const recompute = (): void => {
    const inputs: readonly unknown[] = sources.map((s) => s.getSnapshot());
    if (hasComputed && inputs.length === lastInputs.length && inputs.every((v, i) => Object.is(v, lastInputs[i]))) {
      return;
    }
    if (!isSnapshots(inputs, sources)) return;
    const next = compute(...inputs);
    lastInputs = inputs;
    if (!hasComputed || !equal(computedValue, next)) {
      hasComputed = true;
      computedValue = next;
    }
  };

  const reaction: ReactionNode = {
    level,
    staged: false,
    step() {
      if (listeners.size === 0) return;
      recompute();
      if (hasPublished && equal(publishedValue, computedValue)) return;
      hasPublished = true;
      publishedValue = computedValue;
      dispatchListeners(listeners);
    },
  };

  const onUpstream = (): void => {
    if (turnDepth > 0) {
      stageReaction(reaction);
      return;
    }
    batch(() => {
      stageReaction(reaction);
    });
  };
  reactionNodes.set(onUpstream, reaction);

  const derived: Source<R> = {
    getSnapshot() {
      recompute();
      return computedValue;
    },
    subscribe(listener) {
      const own = (): void => listener();
      const child = reactionNodes.get(listener);
      if (child) reactionNodes.set(own, child);
      const first = listeners.size === 0;
      listeners.add(own);
      if (first) {
        recompute();
        hasPublished = true;
        publishedValue = computedValue;
        const unique = [...new Set(sources)];
        stops = unique.map((s) => s.subscribe(onUpstream));
      }
      return () => {
        if (!listeners.delete(own)) return;
        if (listeners.size === 0) {
          reaction.staged = false;
          for (const stop of stops) stop();
          stops = [];
        }
      };
    },
  };
  sourceLevels.set(derived, level);
  return derived;
}
