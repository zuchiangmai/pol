import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults";

const uiHealth = extract((state) => {
  const root = state.document.querySelector("#app, main, body");
  const fatalOverlay = state.document.querySelector("[data-fatal-error], vite-error-overlay");
  return {
    hasRoot: root !== null,
    hasFatalOverlay: fatalOverlay !== null,
  };
});

/** Linear Temporal Logic invariant: shell and workshop surfaces keep a live root without fatal error overlays across random UI exploration. */
export const rootStaysMountedAndHealthy = always(() => uiHealth.current.hasRoot && !uiHealth.current.hasFatalOverlay);
