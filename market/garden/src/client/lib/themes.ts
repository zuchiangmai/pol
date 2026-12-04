interface Theme {
  readonly id: string;
  readonly name: readonly [string, string];
  readonly about: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly font: string;
}

export const THEMES: readonly Theme[] = [
  {
    id: "paper",
    name: ["Paper", "Garden theme"],
    about: "Black on white, one column. For any content.",
    bg: "#ffffff",
    ink: "#37352f",
    accent: "#2383e2",
    font: "hei",
  },
  {
    id: "magazine",
    name: ["Magazine", "Garden theme"],
    about: "Serif headlines, drop caps, two columns. For essays and long reads.",
    bg: "#fbf8f1",
    ink: "#1c1917",
    accent: "#b91c1c",
    font: "song",
  },
  {
    id: "gallery",
    name: ["Gallery", "Garden theme"],
    about: "Dark background, images in a masonry grid. For photography and design work.",
    bg: "#111111",
    ink: "#ececec",
    accent: "#d4af37",
    font: "hei",
  },
  {
    id: "bento",
    name: ["Bento", "Garden theme"],
    about: "Rounded cards in a grid. For résumés and project lists.",
    bg: "#eef0f3",
    ink: "#15171a",
    accent: "#4f46e5",
    font: "hei",
  },
  {
    id: "polis",
    name: ["Cities", "Garden theme: follows the city's look (marble, terracotta, Aegean blue)"],
    about: "Marble, terracotta and Aegean blue. For communities and public life.",
    bg: "#f2efe8",
    ink: "#14202b",
    accent: "#c8643c",
    font: "song",
  },
];
export const THEME: Readonly<Record<string, Theme>> = Object.fromEntries(THEMES.map((x) => [x.id, x]));
export const RETIRED: ReadonlySet<unknown> = new Set(["poster", "terminal", "brutalist", "zine", "neon", "slides"]);
/** The heading fonts, each by its name in source words (their context: 标题字体). */
export const FONTS: Readonly<Record<string, string>> = { hei: "Sans", song: "Serif", kai: "Brush", mono: "Mono" };

const isHex = (c: unknown): c is string => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c);
const lum = (hex: string): number => {
  const [r = 0, g = 0, b = 0] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
function contrast(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
const readable = (bg: string): string => (contrast(bg, "#000000") >= contrast(bg, "#ffffff") ? "#111111" : "#ffffff");
const themeOf = (id: unknown): Theme => (typeof id === "string" ? THEME[id] : undefined) ?? (THEME.paper as Theme);

export function colorsOf(
  style: { readonly theme?: string; readonly colors?: { readonly bg?: string; readonly ink?: string; readonly accent?: string } } = {},
): {
  bg: string;
  ink: string;
  accent: string;
} {
  const th = themeOf(style.theme);
  const c = style.colors || {};
  return { bg: c.bg || th.bg, ink: c.ink || th.ink, accent: c.accent || th.accent };
}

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
  return Object.keys(out).length ? out : null;
}
