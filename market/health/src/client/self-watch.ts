import type { Deps } from "./deps.ts";
import { WAIT_MS } from "./seca-self-flow.ts";

const WATCH_MS = 5_000;

type Watched = Pick<Deps, "fd" | "bike" | "seca" | "visible" | "onVisible" | "now">;

/**
 * While a test at a device is in progress (a ForceDecks lease, a bike session, a seca mBCA Pro ticket), asks about it
 * every WATCH_MS while the page is visible, and at once when it becomes visible again; `taken` hears of each result
 * stored. Asks once even when nothing is in progress. Returns the stop.
 */
export function watchTests(deps: Watched, taken: (n: number) => void): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const once = async () => {
    if (stopped || running || !deps.visible()) return;
    running = true;
    let got = 0;
    let following = false;
    try {
      for (const ask of [() => deps.fd.catchUp(), () => deps.bike.catchUp()]) {
        const r = await ask().catch(() => ({ taken: 0, following: false }));
        got += r.taken;
        following ||= r.following;
      }
      const since = await deps.seca.pending().catch(() => null);
      if (since !== null) {
        const r = await deps.seca.poll().catch((): { state: "error" } => ({ state: "error" }));
        if (r.state === "ready") got++;
        else if (r.state === "unsaved") following = true;
        else if ((r.state === "waiting" || r.state === "error") && deps.now() - since < WAIT_MS) following = true;
      }
    } finally {
      running = false;
    }
    if (stopped) return;
    if (got > 0) taken(got);
    if (following) timer = setTimeout(() => void once(), WATCH_MS);
  };
  const off = deps.onVisible(() => {
    clearTimeout(timer);
    timer = undefined;
    void once();
  });
  void once();
  return () => {
    stopped = true;
    clearTimeout(timer);
    off();
  };
}
