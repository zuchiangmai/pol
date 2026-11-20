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
