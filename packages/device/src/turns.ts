import { wallClockNow } from "./now.ts";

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

export function stretch(now: () => number = wallClockNow, ms: number = STRETCH_MS): { rest(): Promise<void> | undefined } {
  let since = now();
  return {
    rest() {
      if (now() - since < ms) return undefined;
      return breathe().then(() => {
        since = now();
      });
    },
  };
}
