// Pol's landing sky palettes (local time + dark mode) and app route splash ground colors.

export const CLAY = "#C8643C";
export const SEA = "#2E6FA6";
export const SEA_LIGHT = "#9CC3E6";
export const BRONZE = "#C9A45C";
export const BRONZE_DARK = "#8C6A2E";
export const OLIVE_LIGHT = "#B8C98A";

/** Paper ground for resident personal pages (/@name). */
export const PERSON_GROUND = "#F7F6F2";

export interface Palette {
  readonly night: boolean;
  readonly sky: readonly [string, string, string];
  readonly sun: string;
  readonly cloud: string;
  readonly cloudA: number;
  readonly hills: readonly [string, string];
  readonly sea: string;
  readonly land: string;
  readonly rim: string;
  readonly ring: string;
  readonly marble: string;
  readonly shade: string;
  readonly win: string;
  readonly lit: string;
  readonly mark: string;
  readonly line: string;
}

export const DAY: Palette = {
  night: false,
  sky: ["#BCD6EA", "#E3EDF2", "#F6F3EC"],
  sun: "#FFF6DC",
  cloud: "#FFFFFF",
  cloudA: 0.8,
  hills: ["#C9D7DF", "#B3C6D1"],
  sea: "#A9CBE0",
  land: "#EDE7DA",
  rim: "#D6CFC2",
  ring: "rgba(46,111,166,.16)",
  marble: "#F2EFE8",
  shade: "#D6CFC2",
  win: "#C9CFD3",
  lit: "#F2C45A",
  mark: "#14202B",
  line: "#14202B",
};

export const DAWN: Palette = {
  ...DAY,
  sky: ["#8EA7CA", "#EAC6B6", "#F8E4D3"],
  sun: "#FFD7A3",
  cloud: "#FCE6DA",
  cloudA: 0.75,
  hills: ["#CDB9B7", "#B9A3A6"],
  sea: "#B3BCCF",
  land: "#EEE0CF",
  rim: "#D8C8B8",
  marble: "#F3ECE3",
  shade: "#D8C8B8",
  win: "#CBBFB5",
  lit: "#F5B860",
};

export const DUSK: Palette = {
  ...DAY,
  sky: ["#26345C", "#A86A68", "#EDB684"],
  sun: "#FFC47E",
  cloud: "#F1C0A8",
  cloudA: 0.6,
  hills: ["#8E6F7C", "#6F5A6B"],
  sea: "#6D6E8E",
  land: "#D9C1AC",
  rim: "#B99A87",
  ring: "rgba(46,111,166,.22)",
  marble: "#EADCCD",
  shade: "#B99A87",
  win: "#A88F84",
  lit: "#FFD27A",
  mark: "#F6E7DA",
  line: "#2B1F24",
};

export const NIGHT: Palette = {
  night: true,
  sky: ["#04070D", "#0A1523", "#16263A"],
  sun: "#E8EEF7",
  cloud: "#1C2A3E",
  cloudA: 0.55,
  hills: ["#101C2B", "#0C1622"],
  sea: "#0E1E31",
  land: "#0F1924",
  rim: "#0A121B",
  ring: "rgba(143,193,234,.14)",
  marble: "#1E2B3A",
  shade: "#152130",
  win: "#1A2634",
  lit: "#F2C45A",
  mark: "#E6EDF3",
  line: "#C9D5E2",
};

/** Selects the sky palette for the current dark-mode preference and local time of day. */
export function paletteFor(options?: { readonly dark?: boolean; readonly now?: Date }): Palette {
  const dark =
    options?.dark ?? (typeof globalThis.matchMedia === "function" && globalThis.matchMedia("(prefers-color-scheme: dark)").matches);
  if (dark) return NIGHT;
  const now = options?.now ?? new Date();
  const hour = now.getHours() + now.getMinutes() / 60;
  return hour < 5 || hour >= 19.5 ? NIGHT : hour < 8 ? DAWN : hour >= 17 ? DUSK : DAY;
}

/**
 * Splash ground colors for pol's shell routes and bundled market apps.
 * Opening an app route directly fills its ground color instead of replaying the city descent.
 */
export const APP_COLORS: ReadonlyMap<string, string> = new Map([
  // Shell & core routes
  ["passport", "#1D3B6A"],
  ["workshop", "#C8643C"],
  ["push", "#C8643C"],
  ["settings", "#2A3B33"],
  ["notes", "#DCE3E8"],
  ["me", "#12263A"],
  // Bundled market apps
  ["archive", "#E8DCC2"],
  ["bulletin", "#2E4A3A"],
  ["clock", "#1E4E5C"],
  ["curate", "#4A3A7A"],
  ["echo", "#3B4A6B"],
  ["embassy", "#4B5A2A"],
  ["events", "#4E1F2B"],
  ["garden", "#D8A444"],
  ["health", "#EE6656"],
  ["health-desk", "#5B4A1F"],
  ["live", "#23201C"],
  ["local", "#23445E"],
  ["plaza", "#2E6FA6"],
  ["podcast", "#C8643C"],
  ["post", "#2E5A88"],
  ["sola", "#14202B"],
  ["spaces", "#2C5B4C"],
  ["tape", "#2B1416"],
  ["zutalk", "#1F5C44"],
]);

/** Extracts the leading route segment from pathname (or legacy #/... hash), stripping any leading city prefix. */
export function routeSegment(pathname: string, hash = ""): string {
  const path = hash.startsWith("#/") ? hash.slice(2) : pathname.slice(1);
  const parts = path.split("/");
  const first = parts[0] ?? "";
  if (first.startsWith("did:") || (first.includes(".") && !first.startsWith("@"))) {
    return parts[1] ?? "";
  }
  return first;
}

/** Returns a solid splash ground color for /@name or direct app routes, or undefined for full descent. */
export function splashGroundFor(pathname: string, hash = ""): string | undefined {
  const seg = routeSegment(pathname, hash);
  if (seg.startsWith("@")) return PERSON_GROUND;
  return APP_COLORS.get(seg);
}

/** Whether a #RRGGBB ground color is bright enough to require dark ink on top. */
export function isBrightColor(hex: string): boolean {
  const n = Number.parseInt(hex.slice(1), 16);
  return 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255) > 150;
}
