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
 * What a model hands the page (ctx.views.show(name, model)): its sources by name, which its interface plugin puts
 * into `inject().hooks`; its actions, async functions beside them; and `tile`, when its desktop tile says something.
 */
export interface Model {
  readonly sources: Readonly<Record<string, Source<unknown>>>;
  readonly tile?: Source<Tile>;
}

/** Whether `value` is a source. */
export function isSource(value: unknown): value is Source<unknown> {
  if (value === null || typeof value !== "object") return false;
  const { getSnapshot, subscribe } = value as Partial<Source<unknown>>;
  return typeof getSnapshot === "function" && typeof subscribe === "function";
}

/** Whether `value` is a model: its `sources` are all sources, and its `tile`, when it has one, is one too. */
export function isModel(value: unknown): value is Model {
  if (value === null || typeof value !== "object") return false;
  const { sources, tile } = value as { sources?: unknown; tile?: unknown };
  if (sources === null || typeof sources !== "object") return false;
  return Object.values(sources).every(isSource) && (tile === undefined || isSource(tile));
}

const SOURCE_LEVEL: unique symbol = Symbol("pol.source.level");
const REACTION_NODE: unique symbol = Symbol("pol.source.reaction");

interface LeveledSource<T> extends Source<T> {
  readonly [SOURCE_LEVEL]?: number;
}

interface ReactionNode {
  readonly level: number;
  staged: boolean;
  step(): void;
}

interface ListenerEntry {
  (): void;
  [REACTION_NODE]?: ReactionNode;
}

interface DirtyCell {
  dirty: boolean;
  commit(): void;
}

let turnDepth = 0;
const dirtyCells: DirtyCell[] = [];
const reactionBuckets: (ReactionNode[] | undefined)[] = [];
const effectQueue: (() => void)[] = [];

function levelOf(source: Source<unknown>): number {
  const n = (source as LeveledSource<unknown>)[SOURCE_LEVEL];
  return typeof n === "number" ? n : 0;
}

function reactionOf(listener: () => void): ReactionNode | undefined {
  return (listener as ListenerEntry)[REACTION_NODE];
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

function dispatchListeners(listeners: ReadonlySet<ListenerEntry>): void {
  for (const listener of [...listeners]) {
    const reaction = listener[REACTION_NODE];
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
  const listeners = new Set<ListenerEntry>();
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
      const own: ListenerEntry = (): void => listener();
      const reaction = reactionOf(listener);
      if (reaction) own[REACTION_NODE] = reaction;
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
  const listeners = new Set<ListenerEntry>();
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

  const onUpstream: ListenerEntry = (): void => {
    if (turnDepth > 0) {
      stageReaction(reaction);
      return;
    }
    batch(() => {
      stageReaction(reaction);
    });
  };
  onUpstream[REACTION_NODE] = reaction;

  const derived: LeveledSource<R> = {
    [SOURCE_LEVEL]: level,
    getSnapshot() {
      recompute();
      return computedValue;
    },
    subscribe(listener) {
      const own: ListenerEntry = (): void => listener();
      const child = reactionOf(listener);
      if (child) own[REACTION_NODE] = child;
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
  return derived;
}
