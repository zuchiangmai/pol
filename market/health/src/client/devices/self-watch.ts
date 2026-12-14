import type { Deps } from "../deps.ts";
import { WAIT_MS } from "./seca/seca-self-flow.ts";

const WATCH_MS = 5_000;

type Watched = Pick<Deps, "fd" | "bike" | "dynamo" | "seca" | "visible" | "onVisible" | "now" | "lock">;

export function watchTests(deps: Watched, taken: (n: number) => void): () => void {
  let stopped = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const once = async () => {
    if (stopped || running || !deps.visible()) return;
    running = true;
    let got = 0;
    let following = false;
    const look = async () => {
      for (const ask of [() => deps.fd.catchUp(), () => deps.bike.catchUp(), () => deps.dynamo.catchUp()]) {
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
    };
    try {
      await (deps.lock ? deps.lock("health:job:selfwatch", look) : look());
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
