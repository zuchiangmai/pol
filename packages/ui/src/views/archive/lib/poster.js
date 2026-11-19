/* 海报：档案馆里选几件素材「做成海报」。以排版为主：用素材里的照片，套园地的主题（颜色、字体），
   字由这里起一稿（活动频道就用这一场的名字、时间、地点），也可以交给服务器上的 DeepSeek 再排一次；画面不靠模型画。
   起稿、洗大模型给的结果、断行是纯函数（test/arc.test.mjs 测）；drawPoster 在浏览器的 canvas 上画。 */
import { THEMES as GARDEN } from "./garden-themes.js";
import { wall, clock, zoneOk } from "./ev.js";
import { domain, fmt } from "../../../v02/lib/i18n.js";

const t = domain("os");

const W = 1080, H = 1350;   // 竖版 4:5
/* 三种版式：大字压色块、照片占上半、只排字 */
/* 主题：园地的五套，加上园地下架了（#218）、海报还用的这几套；次序照下架以前 */
const MORE = [
  { id: "poster", get name() { return t("海报", { $ctx: "园地的主题" }); }, get about() { return t("大字、整屏色块、满版封面。适合宣言与作品集", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#ffe45c", ink: "#111111", accent: "#d7261e", font: "hei" },
  { id: "terminal", get name() { return t("终端", { $ctx: "园地的主题" }); }, get about() { return t("黑底绿字、等宽字体、命令行标题。适合开发者", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#0a0f0a", ink: "#39ff6a", accent: "#ffcc00", font: "mono" },
  { id: "brutalist", get name() { return t("野兽派", { $ctx: "园地的主题" }); }, get about() { return t("粗黑边框、荧光黄高亮、硬阴影。适合鲜明的表达", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#f4f4f0", ink: "#000000", accent: "#ffe600", font: "mono" },
  { id: "zine", get name() { return t("拼贴", { $ctx: "园地的主题" }); }, get about() { return t("米色纸、胶带照片、手写字体。适合手帐与游记", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#f3ead7", ink: "#2b2118", accent: "#e4572e", font: "kai" },
  { id: "neon", get name() { return t("霓虹", { $ctx: "园地的主题" }); }, get about() { return t("紫蓝底色、发光标题、渐变线条。适合音乐与游戏", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#0d0628", ink: "#f2eaff", accent: "#ff3cac", font: "hei" },
  { id: "slides", get name() { return t("幻灯", { $ctx: "园地的主题" }); }, get about() { return t("一个标题一屏，大字居中。适合演讲与故事", { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" }); }, bg: "#111827", ink: "#f9fafb", accent: "#38bdf8", font: "hei" },
];
const ORDER = ["paper", "magazine", "poster", "gallery", "terminal", "brutalist", "zine", "neon", "bento", "slides", "polis"];
const THEMES = ORDER.map((id) => [...GARDEN, ...MORE].find((x) => x.id === id));
const THEME = Object.fromEntries(THEMES.map((x) => [x.id, x]));
const LAYOUT = { poster: "bold", brutalist: "bold", neon: "bold", zine: "bold", gallery: "photo", slides: "photo", bento: "photo" };
export const layoutOf = (theme) => LAYOUT[theme] || "text";
export const posterThemes = () => THEMES.map(({ id, name, bg, ink, accent }) => ({ id, name, bg, ink, accent }));
export const posterCatalog = () => THEMES.map(({ id, name, about }) => ({ id, name, about }));
const FONTS = {
  hei: '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif',
  song: '"Songti SC", "Noto Serif SC", "STSong", serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
};
const clip = (s, n) => String(s ?? "").replace(/\s+$/g, "").slice(0, n);

/* 起一稿：活动频道用这一场本身；别的频道用频道名和选中的字 */
export function draftPoster(w, chanId, ids, { cityName = "", hostName = "" } = {}) {
  const c = w.chans.get(chanId), picked = ids.map((id) => w.blocks.get(id)).filter(Boolean);
  const photo = picked.find((b) => b.kind === "image" && b.pic)?.id || "";
  if (c?.kind === "event") {
    const e = c.ev, w0 = wall(e.start, e.tz), wd = fmt.dateTime(e.start, { weekday: "short", timeZone: zoneOk(e.tz) ? e.tz : undefined });
    const [head, rest] = splitTitle(e.title);
    return { theme: "poster", kicker: rest ? head : cityName, title: rest || head || t("未命名", { $ctx: "标题没写时" }),
      lines: [`${w0.mo}.${w0.d} ${wd} ${clock(w0)}`, e.place].filter(Boolean), foot: cityName || hostName, photo };
  }
  const texts = picked.filter((b) => b.kind !== "image").map((b) => (b.kind === "link" ? b.title : b.body || b.title).split("\n")[0].trim()).filter(Boolean);
  return { theme: "poster", kicker: "", title: clip(c?.title || texts.shift() || t("未命名", { $ctx: "标题没写时" }), 40), lines: texts.slice(0, 2).map((x) => clip(x, 24)), foot: "", photo };
}
/* 「城邦夜谈：身份怎么带走」→ 小标题「城邦夜谈」、大标题「身份怎么带走」 */
export function splitTitle(s) {
  const m = /^(.{1,16}?)[：:｜|—]\s*(.+)$/.exec(String(s || "").trim());
  return m ? [m[1].trim(), m[2].trim()] : [String(s || "").trim(), ""];
}

/* 洗一遍大模型排的：主题要认得，字截短，照片只能用素材里的图（编号换回素材的指纹） */
export function cleanPoster(raw, { photos = new Map(), fallback } = {}) {
  const r = raw && typeof raw === "object" ? raw : {};
  const lines = (Array.isArray(r.lines) ? r.lines : []).filter((x) => typeof x === "string" && x.trim()).slice(0, 3).map((x) => clip(x.trim(), 30));
  return {
    theme: THEME[r.theme] ? r.theme : fallback.theme,
    kicker: typeof r.kicker === "string" ? clip(r.kicker.trim(), 20) : fallback.kicker,
    title: typeof r.title === "string" && r.title.trim() ? clip(r.title.trim(), 40) : fallback.title,
    lines: lines.length ? lines : fallback.lines,
    foot: typeof r.foot === "string" ? clip(r.foot.trim(), 24) : fallback.foot,
    photo: photos.get(r.photo) || fallback.photo,
  };
}

/* 断行：中文一个字一个字断，西文整词不拆；手写的换行照留。measure(字) 回宽度 */
export function wrap(measure, text, max) {
  const out = [];
  for (const para of String(text || "").split("\n")) {
    const tokens = para.match(/[A-Za-z0-9’'.,:!?\-]+\s*|\s+|./gu) || [];
    let line = "";
    for (const tk of tokens) {
      if (line && measure(line + tk.trimEnd()) > max) { out.push(line.trimEnd()); line = tk.trimStart(); }
      else line += tk;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/* ---------- 画：在一块 1080×1350 的画布上 ---------- */
const loadImage = (src) => new Promise((ok) => { if (!src) return ok(null); const i = new Image(); i.onload = () => ok(i); i.onerror = () => ok(null); i.src = src; });
/* 图铺满一块矩形，多出来的裁掉 */
function cover(g, img, x, y, w, h) {
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight), sw = w / k, sh = h / k;
  g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}
/* 大标题：从 size 往小试，直到最多 rows 行、每行都放得下 */
function fit(g, text, family, weight, size, max, rows) {
  for (let s = size; s >= 40; s -= 6) {
    g.font = `${weight} ${s}px ${family}`;
    const lines = wrap((x) => g.measureText(x).width, text, max);
    if (lines.length <= rows && lines.every((l) => g.measureText(l).width <= max)) return { size: s, lines };
  }
  g.font = `${weight} 40px ${family}`;
  return { size: 40, lines: wrap((x) => g.measureText(x).width, text, max).slice(0, rows) };
}

export async function drawPoster(canvas, p, photoSrc = "") {
  const th = THEME[p.theme] || THEME.poster, fam = FONTS[th.font] || FONTS.hei, g = canvas.getContext("2d");
  canvas.width = W; canvas.height = H;
  const img = await loadImage(photoSrc), pad = 80, lay = layoutOf(p.theme);
  g.textBaseline = "alphabetic";
  g.fillStyle = th.bg; g.fillRect(0, 0, W, H);
  const text = (s, x, y, font, color, align = "left") => { g.font = font; g.fillStyle = color; g.textAlign = align; g.fillText(s, x, y); };
  const small = (s, x, y, color, align) => text(s, x, y, `800 34px ${fam}`, color, align);
  const title = (y, size, rows, color, max = W - pad * 2) => {
    const f = fit(g, p.title, fam, 900, size, max, rows);
    g.fillStyle = color; g.textAlign = "left";
    f.lines.forEach((l, i) => g.fillText(l, pad, y + f.size * (i + 1) * 1.02));
    return y + f.size * f.lines.length * 1.02;
  };
  const lines = (y, color, size = 40) => p.lines.forEach((l, i) => text(l, pad, y + i * size * 1.35, `800 ${size}px ${fam}`, color));

  if (lay === "photo") {
    const top = Math.round(H * 0.56);
    if (img) cover(g, img, 0, 0, W, top); else { g.fillStyle = th.accent; g.fillRect(0, 0, W, top); }
    if (p.kicker) small(p.kicker, pad, top + 90, th.accent);
    const end = title(top + (p.kicker ? 110 : 60), 132, 2, th.ink);
    lines(Math.min(end + 80, H - 160), th.ink, 36);
    if (p.foot) small(p.foot, W - pad, H - 70, th.ink, "right");
  } else if (lay === "bold") {
    g.fillStyle = th.accent; g.beginPath(); g.arc(W + 40, H * 0.46, W * 0.42, 0, Math.PI * 2); g.fill();
    if (p.kicker) small(p.kicker, pad, pad + 30, th.ink);
    const end = title(pad + 70, 200, 3, th.ink);
    if (img) { const y = Math.max(end + 60, H * 0.5); cover(g, img, pad, y, W - pad * 2, Math.min(H * 0.26, H - y - 230)); }
    lines(H - 170, th.ink);
    if (p.foot) small(p.foot, W - pad, H - 100, th.ink, "right");
  } else {
    if (p.kicker) small(p.kicker, pad, pad + 30, th.accent);
    g.fillStyle = th.ink; g.fillRect(pad, pad + 60, W - pad * 2, 4);
    const end = title(pad + 100, 160, img ? 2 : 3, th.ink);
    g.fillStyle = th.accent; g.fillRect(pad, end + 50, 160, 8);
    lines(end + 140, th.ink);
    if (img) cover(g, img, pad, H - 170 - 300, W - pad * 2, 300);
    if (p.foot) small(p.foot, pad, H - 90, th.accent);
  }
  return canvas;
}
