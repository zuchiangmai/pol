import "./tone.css";

/** A palette an app lays over ui-kit's surfaces and the workshop's variables inside one box, never on the page's root. */
export type Tone = "warm";

/** The class that lays `tone` over a box, or "" for none. */
export const toneClass = (tone: Tone | undefined): string => (tone ? `ui-tone-${tone}` : "");

/** A surface's own class, then its tone's, then the app's. */
export const surfaceClass = (own: string, tone: Tone | undefined, className: string | undefined): string =>
  [own, toneClass(tone), className ?? ""].filter((c) => c !== "").join(" ");
