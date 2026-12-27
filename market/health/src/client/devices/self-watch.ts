import type { Deps } from "../deps.ts";
import { WAIT_MS } from "./seca/seca-self-flow.ts";

const WATCH_MS = 5_000;
const WATCH_MAX_MS = 60_000;
const FAIL_MAX_MS = 5 * 60_000;

type Watched = Pick<Deps, "fd" | "bike" | "dynamo" | "seca" | "visible" | "onVisible" | "now" | "lock">;

export function watchTests(deps: Watched, taken: (n: number) => void): () => void {
  let stopped = false;
  let running = false;
  let fails = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const once = async () => {
    if (stopped || running || !deps.visible()) return;
    running = true;
    let got = 0;
    let following = false;
    let failed = false;
    const look = async () => {
      for (const ask of [() => deps.fd.catchUp(), () => deps.bike.catchUp(), () => deps.dynamo.catchUp()]) {
        const r = await ask().catch(() => ({ taken: 0, following: false, failed: true }));
        got += r.taken;
        following ||= r.following;
        failed ||= r.failed;
      }
      const since = await deps.seca.pending().catch(() => null);
      if (since !== null) {
        const r = await deps.seca.poll().catch((): { state: "error" } => ({ state: "error" }));
        if (r.state === "ready") got++;
        else if (r.state === "unsaved") following = true;
        else if (r.state === "error") failed = true;
        else if (r.state === "waiting" && deps.now() - since < WAIT_MS) following = true;
      }
    };
    try {
      await (deps.lock ? deps.lock("health:job:selfwatch", look, 2 * WATCH_MAX_MS) : look());
    } catch {
      failed = true;
    } finally {
      running = false;
    }
    if (stopped) return;
    if (got > 0) taken(got);
    fails = failed ? fails + 1 : 0;
    if (following || failed) timer = setTimeout(() => void once(), Math.min(FAIL_MAX_MS, WATCH_MS * 2 ** Math.min(fails, 6)));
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
