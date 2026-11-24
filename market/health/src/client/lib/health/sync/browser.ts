/* pol: LAN sync's browser parts (the health repo's docs/lan-sync.md §4, §5.1): the backend relay's long poll over
   fetch, a peer connection with no ICE servers, and the Web Lock that lets one tab run sync, following the database
   and the page's visibility. Kept out of lan.ts so that stays testable without a browser. */

import type { Net } from "../proto/request.ts";
import type { Lan, Rtc } from "./lan.ts";

export const LOCK = "health-lan-sync";

/** The relay (§5.1): unauthenticated, like the link relay; a rid names nothing the backend can tie to an account */
export function relayOf(net: Pick<Net, "fetch" | "base">) {
  return {
    async post(rid: string, ct: string): Promise<void> {
      const r = await net.fetch(`${net.base}/h/1/lan/${rid}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ct }),
      });
      if (!r.ok) throw new Error(`relay ${r.status}`);
    },
    async poll(rid: string, after: number, wait: number, signal: AbortSignal): Promise<{ seq: number; ct: string }[]> {
      const r = await net.fetch(`${net.base}/h/1/lan/${rid}?after=${after}&wait=${wait}`, { signal });
      if (!r.ok) throw new Error(`relay ${r.status}`);
      const j = (await r.json()) as { items?: unknown };
      return (Array.isArray(j.items) ? j.items : []).filter(
        (i): i is { seq: number; ct: string } => !!i && Number.isSafeInteger(i.seq) && typeof i.ct === "string",
      );
    },
  };
}

/** Host candidates only: no STUN or TURN (§5.4) */
export const browserRtc = (): Rtc => new RTCPeerConnection({ iceServers: [] }) as unknown as Rtc;

/**
 * Runs `lan` while the database is open, the page is visible and this tab holds the `health-lan-sync` Web Lock (a
 * second tab says so and waits). Returns a stop.
 */
export function runLan(d: {
  lan: Lan;
  ready(): boolean;
  onReady(fn: () => void): () => void;
  visible(): boolean;
  onVisibility(fn: () => void): () => void;
  locks: LockManager | undefined;
}): () => void {
  let release: (() => void) | null = null;
  let asking = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  const want = () => d.ready() && d.visible();
  const drop = (why: string) => {
    d.lan.stop(why);
    release?.();
    release = null;
  };
  const decide = () => {
    clearTimeout(retry);
    if (!want()) {
      if (release || asking) drop(d.visible() ? "locked" : "hidden");
      return;
    }
    if (release || asking) return;
    if (!d.locks) {
      d.lan.start();
      release = () => {};
      return;
    }
    asking = true;
    void d.locks
      .request(LOCK, { ifAvailable: true }, async (lock) => {
        asking = false;
        if (!lock) {
          /* another tab runs sync: try again in a while, it may have closed */
          d.lan.stop("other_tab");
          retry = setTimeout(decide, 30_000);
          return;
        }
        if (!want()) return;
        d.lan.start();
        await new Promise<void>((done) => {
          release = done;
        });
      })
      .catch(() => {
        asking = false;
      });
  };
  const offs = [d.onReady(decide), d.onVisibility(decide)];
  decide();
  return () => {
    for (const off of offs) off();
    clearTimeout(retry);
    drop("stopped");
  };
}
