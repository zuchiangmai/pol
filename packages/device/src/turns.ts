const STRETCH_MS = 12;

const breathe = (): Promise<void> =>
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
