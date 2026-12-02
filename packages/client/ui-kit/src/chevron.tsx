import type { ReactNode } from "react";

/** Left chevron icon used inside back controls. */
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
