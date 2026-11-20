// What an app's interface plugin takes from the React layer, besides the
// widget library (@pol/ui-kit: Sheet, Unsent, zoneSuffix and the rest) and
// its own components (packages/ui/README.md):
//
//   Chevron      the way back in a page's top bar
//   fmt          dates, times, numbers and lists in the person's language
//   withSaid     a model's actions, saying what they throw in the person's words
//   PAGE_VERSION the version of the page (this package's), for what is measured on it

import type { ReactNode } from "react";

export { withSaid } from "./said/index.ts";
export { fmt } from "./v02/lib/i18n.js";
export { VERSION as PAGE_VERSION } from "./version.ts";

/** The chevron of a page's way back (V0.2's frame.js CHEVRON), in the box V0.2 drew it in. */
export function Chevron(): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M14 6l-6 6 6 6" />
      </svg>
    </span>
  );
}
