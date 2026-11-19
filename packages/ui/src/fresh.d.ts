// The types of V0.2's update prompt (src/v02/lib/fresh.js), as the shell
// imports it: `@pol/ui/fresh` is that one module, so the holds V0.2's views
// take (a recording in 录音) are the ones the prompt waits for.

declare module "@pol/ui/fresh" {
  /** Something under way that a reload would cut short; what it returns ends it. */
  export function hold(): () => void;
  /**
   * Asks the browser for a new release when the page comes back to the front, and reloads
   * into a new release at a calm moment: in the background, or just back and not yet touched.
   */
  export function keepFresh(o: {
    sw: ServiceWorkerContainer;
    doc: Document;
    reload: () => void;
    now?: () => number;
    timers?: { setInterval: (fn: () => void, ms: number) => unknown };
  }): void;
}
