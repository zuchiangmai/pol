// A source: what a model hands its view (zumind 0160, packages/ui/README.md).
// It is DeepSeek Harness's observable currency (dsh-client-store
// ObservableSnapshot): a snapshot, and word that it changed. dsh's renderer
// binds one given in a registration's `inject().hooks` to a component's
// selector hook `use<Name>(pick)`. Between two changes the snapshot is the
// same reference, so a component whose pick did not change is not drawn again.
//
// `cell` is the plain one: a value that is set. It needs nothing, so it runs
// in an app's compartment (no timer, no DOM), where dsh's store does not.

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

/** A cell holding `initial`. Listeners are told in the order they came; one that throws does not keep the others from hearing. */
export function cell<T>(initial: T): Cell<T> {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => value,
    subscribe(listener) {
      // Each subscription is its own: the same function given twice is told twice and stopped one at a time.
      const own = (): void => listener();
      listeners.add(own);
      return () => void listeners.delete(own);
    },
    set(next) {
      if (Object.is(next, value)) return;
      value = next;
      let failed: { readonly error: unknown } | undefined;
      for (const listener of [...listeners]) {
        try {
          listener();
        } catch (error) {
          failed ??= { error };
        }
      }
      if (failed) throw failed.error;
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
 * A derived source: reads each upstream source and recomputes only when at least one upstream snapshot
 * changes (Object.is). Keeps the previous output reference when `equal` (default Object.is) holds.
 * Subscribes upstream only while downstream has listeners.
 */
export function derive<const T extends readonly Source<unknown>[], R>(
  sources: T,
  compute: (...values: Snapshots<T>) => R,
  equal: (a: R, b: R) => boolean = Object.is,
): Source<R> {
  let has = false;
  let lastInputs: readonly unknown[] = [];
  let lastValue!: R;
  const listeners = new Set<() => void>();
  let stops: (() => void)[] = [];

  const read = (): boolean => {
    const inputs: readonly unknown[] = sources.map((s) => s.getSnapshot());
    if (has && inputs.length === lastInputs.length && inputs.every((v, i) => Object.is(v, lastInputs[i]))) {
      return false;
    }
    if (!isSnapshots(inputs, sources)) return false;
    const next = compute(...inputs);
    lastInputs = inputs;
    if (has && equal(lastValue, next)) return false;
    has = true;
    lastValue = next;
    return true;
  };

  const onUpstream = (): void => {
    if (!read()) return;
    let failed: { readonly error: unknown } | undefined;
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        failed ??= { error };
      }
    }
    if (failed) throw failed.error;
  };

  return {
    getSnapshot() {
      read();
      return lastValue;
    },
    subscribe(listener) {
      const own = (): void => listener();
      const first = listeners.size === 0;
      listeners.add(own);
      if (first) {
        read();
        const unique = [...new Set(sources)];
        stops = unique.map((s) => s.subscribe(onUpstream));
      }
      return () => {
        if (!listeners.delete(own)) return;
        if (listeners.size === 0) {
          for (const stop of stops) stop();
          stops = [];
        }
      };
    },
  };
}
