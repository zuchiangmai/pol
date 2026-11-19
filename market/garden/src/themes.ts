// A site's themes (V0.2 lib/garden-themes.js): five, each with its own
// colours and heading font; the names and descriptions are the view's
// (packages/ui/src/views/garden/lib/garden-themes.js), this is what the logic
// needs to clean a style before it is signed. Colours are #rrggbb only, and
// text stays readable on its background (WCAG contrast 4.5 for body text).

export interface Theme {
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly font: string;
}

export const THEME: Readonly<Record<string, Theme>> = {
  paper: { bg: "#ffffff", ink: "#37352f", accent: "#2383e2", font: "hei" },
  magazine: { bg: "#fbf8f1", ink: "#1c1917", accent: "#b91c1c", font: "song" },
  gallery: { bg: "#111111", ink: "#ececec", accent: "#d4af37", font: "hei" },
  bento: { bg: "#eef0f3", ink: "#15171a", accent: "#4f46e5", font: "hei" },
  polis: { bg: "#f2efe8", ink: "#14202b", accent: "#c8643c", font: "song" },
};

/** Themes taken out (V0.2 #218): a draft or version that used one reads as polis. */
export const RETIRED: ReadonlySet<string> = new Set(["poster", "terminal", "brutalist", "zine", "neon", "slides"]);
export const FONTS: ReadonlySet<string> = new Set(["hei", "song", "kai", "mono"]);

const isHex = (c: unknown): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const lum = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const readable = (bg: string): string => (contrast(bg, "#000000") >= contrast(bg, "#ffffff") ? "#111111" : "#ffffff");

const themeOf = (id: string): Theme => THEME[id] ?? (THEME.paper as Theme);

/** The person's colours, cleaned: bad ones dropped, unreadable text made black or white, those equal to the theme's left out. */
export function cleanColors(colors: unknown, themeId: string): Record<string, string> | null {
  if (!colors || typeof colors !== "object") return null;
  const given = colors as Record<string, unknown>;
  const th = themeOf(themeId);
  const out: Record<string, string> = {};
  for (const k of ["bg", "ink", "accent"] as const) {
    const c = given[k];
    if (isHex(c)) out[k] = c.toLowerCase();
  }
  const bg = out.bg ?? th.bg;
  const ink = out.ink ?? th.ink;
  if (contrast(bg, ink) < 4.5) out.ink = readable(bg);
  if (out.accent !== undefined && contrast(out.accent, bg) < 1.6) delete out.accent;
  for (const k of ["bg", "ink", "accent"] as const) if (out[k] === th[k]) delete out[k];
  return Object.keys(out).length > 0 ? out : null;
}
