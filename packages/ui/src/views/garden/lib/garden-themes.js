/* 园地的主题：一片园地长什么样。每个主题不只是换颜色，版式也不一样，样子写在 src/garden/themes.css；这里是名字、
   一句话（设计助手按它挑）、默认的三种颜色和字体。主人（或者设计助手）可以改三种颜色：底色、字色、强调色，
   字和底色看不清的，洗的时候换成黑或白（contrast）。不开放任意 CSS：颜色只收 #rrggbb。 */
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("os");

/* 名字、一句话、字体的名字是 getter：用到的时候才取译文（模块刚载入时语言包还没到） */
export const THEMES = [
  { id: "paper", get name() { return t("纸", { $ctx: "园地的主题" }); }, get about() { return t("白底黑字，单栏。适合各类内容", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#ffffff", ink: "#37352f", accent: "#2383e2", font: "hei" },
  { id: "magazine", get name() { return t("杂志", { $ctx: "园地的主题" }); }, get about() { return t("衬线标题、首字下沉、双栏。适合随笔与长文", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#fbf8f1", ink: "#1c1917", accent: "#b91c1c", font: "song" },
  { id: "gallery", get name() { return t("画廊", { $ctx: "园地的主题" }); }, get about() { return t("深色底、图片瀑布流。适合摄影与设计作品", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#111111", ink: "#ececec", accent: "#d4af37", font: "hei" },
  { id: "bento", get name() { return t("便当", { $ctx: "园地的主题" }); }, get about() { return t("圆角卡片、网格排列。适合简历与项目清单", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#eef0f3", ink: "#15171a", accent: "#4f46e5", font: "hei" },
  { id: "polis", get name() { return t("城", { $ctx: "园地的主题：照城的样子（大理石、陶土、爱琴海蓝）" }); }, get about() { return t("大理石底、陶土色与爱琴海蓝。适合社区与公共生活", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#f2efe8", ink: "#14202b", accent: "#c8643c", font: "song" },
];
export const THEME = Object.fromEntries(THEMES.map((x) => [x.id, x]));
/* 下架的主题（#218 只留上面五套）：用过它们的草稿、发布过的版本读出来都换成 polis */
export const RETIRED = new Set(["poster", "terminal", "brutalist", "zine", "neon", "slides"]);
export const FONTS = {
  get hei() { return t("黑体", { $ctx: "标题字体" }); },
  get song() { return t("宋体", { $ctx: "标题字体" }); },
  get kai() { return t("楷体", { $ctx: "标题字体" }); },
  get mono() { return t("等宽", { $ctx: "标题字体" }); },
};

/* ---------- 颜色：只收 #rrggbb；字和底色要看得清（WCAG 的对比度，正文至少 4.5） ---------- */
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || "");
const lum = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export function contrast(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}
/* 在这个底色上看得最清的：黑或白 */
const readable = (bg) => (contrast(bg, "#000000") >= contrast(bg, "#ffffff") ? "#111111" : "#ffffff");

/* 一片园地实际用的三种颜色：主题默认的，被主人挑的盖过 */
export function colorsOf(style = {}) {
  const th = THEME[style.theme] || THEME.paper, c = style.colors || {};
  return { bg: c.bg || th.bg, ink: c.ink || th.ink, accent: c.accent || th.accent };
}

/* 洗主人（或设计助手）挑的颜色：格式不对的去掉；底色换了、字看不清，就把字换成黑或白；强调色和底色几乎一样的去掉 */
export function cleanColors(colors, themeId) {
  if (!colors || typeof colors !== "object") return null;
  const th = THEME[themeId] || THEME.paper, out = {};
  for (const k of ["bg", "ink", "accent"]) if (isHex(colors[k])) out[k] = colors[k].toLowerCase();
  const bg = out.bg || th.bg, ink = out.ink || th.ink;
  if (contrast(bg, ink) < 4.5) out.ink = readable(bg);
  if (out.accent && contrast(out.accent, bg) < 1.6) delete out.accent;
  for (const k of Object.keys(out)) if (out[k] === th[k]) delete out[k];
  return Object.keys(out).length ? out : null;
}
