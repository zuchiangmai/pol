// The chevron of a page's way back, in its top bar's home button.

import type { ReactNode } from "react";

/** The chevron of a page's way back: `<button type="button" className="home" data-home><Chevron /></button>`. */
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
