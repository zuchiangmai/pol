// Giving the page a turn. Work on the device that grows with what it holds (checking the records of a page,
// reading their bodies, folding them into a view) runs on the thread that draws the page: it runs in stretches
// and lets the page draw and take input between them (records.ts, projections.ts).

/** How long such work runs in one stretch before the page gets to draw and to take input. */
export const STRETCH_MS = 12;

/**
 * Gives the page a turn. A message, not a timer: a browser slows the timers of a page nobody looks at to one a
 * second, and the work of a page in the background goes on as fast as any.
 */
export const breathe = (): Promise<void> =>
  new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });

/**
 * A stretch of work: `rest()` gives the page a turn when the stretch has run its time, and starts the next one.
 * It is called between two steps of the work, where the work may wait.
 */
export function stretch(ms: number = STRETCH_MS): { rest(): Promise<void> | undefined } {
  let since = Date.now();
  return {
    rest() {
      if (Date.now() - since < ms) return undefined;
      return breathe().then(() => {
        since = Date.now();
      });
    },
  };
}
