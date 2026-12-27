import type { Net } from "../lib/health/proto/request.ts";
import { HOUR_MS } from "../lib/health/time.ts";
import { type PackRpc, type SyncReport, syncLibrary } from "./pack-flow.ts";

const BACKOFF = 3_600_000;

export interface LibrarySync {
  sync(force?: boolean): Promise<SyncReport | null>;
  last(): SyncReport | null;
  run(): () => void;
}

export function createLibrarySync(o: {
  rpc: PackRpc;
  net: Pick<Net, "fetch" | "base">;
  now(): number;
  ready(): boolean;
  onReady(fn: () => void): () => void;
  autoOff(): Promise<string[]>;
  online(fn: () => void): () => void;
  lock?<T>(name: string, fn: () => Promise<T>, waitMs?: number): Promise<T>;
}): LibrarySync {
  let busy: Promise<SyncReport | null> | null = null;
  let next: Promise<SyncReport | null> | null = null;
  let nextForce = false;
  let last: SyncReport | null = null;
  const failed = new Map<string, number>();
  const start = (force: boolean): Promise<SyncReport | null> => {
    const at = o.now();
    for (const [id, when] of failed) if (force || at - when >= BACKOFF) failed.delete(id);
    busy = o
      .autoOff()
      .catch((): string[] => [])
      .then((off) => {
        const run = () => syncLibrary(o.rpc, o.net, at, { force, autoOff: new Set(off), hold: new Set(failed.keys()) });
        return o.lock ? o.lock("health:job:library", run, 5 * 60_000) : run();
      })
      .then(
        (r) => {
          for (const f of r.failed) failed.set(f.id, at);
          last = r;
          return r;
        },
        () => null,
      )
      .finally(() => {
        busy = null;
      });
    return busy;
  };
  const sync = (force = false): Promise<SyncReport | null> => {
    if (!o.ready()) return Promise.resolve(null);
    if (next) {
      nextForce ||= force;
      return next;
    }
    if (!busy) return start(force);
    nextForce = force;
    next = busy.then(() => {
      const f = nextForce;
      next = null;
      nextForce = false;
      return o.ready() ? start(f) : null;
    });
    return next;
  };
  return {
    sync,
    last: () => last,
    run() {
      const go = () => void sync();
      const offReady = o.onReady(() => {
        if (o.ready()) go();
      });
      const offOnline = o.online(go);
      const tick = setInterval(go, HOUR_MS);
      go();
      return () => {
        clearInterval(tick);
        offReady();
        offOnline();
      };
    },
  };
}
