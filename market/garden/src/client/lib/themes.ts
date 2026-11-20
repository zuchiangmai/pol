/* 园地的主题：一片园地长什么样。每个主题不只是换颜色，版式也不一样，样子写在 themes.css；这里是名字、
   一句话（设计助手按它挑）、默认的三种颜色和字体。主人可以改三种颜色：底色、字色、强调色，
   字和底色看不清的，洗的时候换成黑或白（contrast）。不开放任意 CSS：颜色只收 #rrggbb。
   名字、一句话、字体的名字是原文：画的时候经 t 说成看的人的语言（模块载入时还没有语言包）。 */

export interface Theme {
  readonly id: string;
  /** Its name in source words, and the words' context. */
  readonly name: readonly [string, string];
  /** One sentence on what it suits, in source words. */
  readonly about: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly font: string;
}

/** The note every theme's sentence carries for its translators. */
export const ABOUT_NOTE = "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题";

export const THEMES: readonly Theme[] = [
  {
    id: "paper",
    name: ["纸", "园地的主题"],
    about: "白底黑字，单栏。适合各类内容",
    bg: "#ffffff",
    ink: "#37352f",
    accent: "#2383e2",
    font: "hei",
  },
  {
    id: "magazine",
    name: ["杂志", "园地的主题"],
    about: "衬线标题、首字下沉、双栏。适合随笔与长文",
    bg: "#fbf8f1",
    ink: "#1c1917",
    accent: "#b91c1c",
    font: "song",
  },
  {
    id: "gallery",
    name: ["画廊", "园地的主题"],
    about: "深色底、图片瀑布流。适合摄影与设计作品",
    bg: "#111111",
    ink: "#ececec",
    accent: "#d4af37",
    font: "hei",
  },
  {
    id: "bento",
    name: ["便当", "园地的主题"],
    about: "圆角卡片、网格排列。适合简历与项目清单",
    bg: "#eef0f3",
    ink: "#15171a",
    accent: "#4f46e5",
    font: "hei",
  },
  {
    id: "polis",
    name: ["城", "园地的主题：照城的样子（大理石、陶土、爱琴海蓝）"],
    about: "大理石底、陶土色与爱琴海蓝。适合社区与公共生活",
    bg: "#f2efe8",
    ink: "#14202b",
    accent: "#c8643c",
    font: "song",
  },
];
export const THEME: Readonly<Record<string, Theme>> = Object.fromEntries(THEMES.map((x) => [x.id, x]));
/* 下架的主题（#218 只留上面五套）：用过它们的草稿、发布过的版本读出来都换成 polis */
export const RETIRED: ReadonlySet<unknown> = new Set(["poster", "terminal", "brutalist", "zine", "neon", "slides"]);
/** The heading fonts, each by its name in source words (their context: 标题字体). */
export const FONTS: Readonly<Record<string, string>> = { hei: "黑体", song: "宋体", kai: "楷体", mono: "等宽" };

/* ---------- 颜色：只收 #rrggbb；字和底色要看得清（WCAG 的对比度，正文至少 4.5） ---------- */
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
/* 在这个底色上看得最清的：黑或白 */
const readable = (bg: string): string => (contrast(bg, "#000000") >= contrast(bg, "#ffffff") ? "#111111" : "#ffffff");
const themeOf = (id: unknown): Theme => (typeof id === "string" ? THEME[id] : undefined) ?? (THEME.paper as Theme);

/* 一片园地实际用的三种颜色：主题默认的，被主人挑的盖过 */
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

/* 洗主人挑的颜色：格式不对的去掉；底色换了、字看不清，就把字换成黑或白；强调色和底色几乎一样的去掉 */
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
