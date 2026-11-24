/* 海报：档案馆里选几件素材「做成海报」（V0.2 的 lib/poster.js）。以排版为主：用素材里的照片，套花园的主题（颜色、字体），
   字由这里起一稿（活动频道就用这一场的名字、时间、地点），也可以交给城的设计助手再排一次；画面不靠模型画。
   起稿、洗大模型给的结果、断行是纯函数；drawPoster 在浏览器的 canvas 上画（组件经 ref 交来那块画布）。
   主题的名字和一句话按看的人的语言写：t 由调用的人给（V0.2 的 os 域里的句子）。 */
import { fmt } from "@pol/ui/helpers";
import type { Block, Chan } from "../../model.ts";
import { hourOf, wall, zoneOk } from "./ev.ts";

type T = (s: string, v?: Record<string, unknown>) => string;

const W = 1080;
const H = 1350; // 竖版 4:5

/** A poster's theme: its colours and font, and the words that name it. */
interface Theme {
  readonly id: string;
  readonly name: (t: T) => string;
  readonly about: (t: T) => string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly font: "hei" | "song" | "kai" | "mono";
}
const THEME_CTX = { $ctx: "花园的主题" };
const ABOUT = { $note: "主题的一句话：主题卡片的提示，也发给设计助手按它挑主题" };
/* 花园的五套，加上花园下架了（#218）、海报还用的这几套；次序照下架以前 */
const ALL: readonly Theme[] = [
  {
    id: "paper",
    name: (t) => t("纸", THEME_CTX),
    about: (t) => t("白底黑字，单栏。适合各类内容", ABOUT),
    bg: "#ffffff",
    ink: "#37352f",
    accent: "#2383e2",
    font: "hei",
  },
  {
    id: "magazine",
    name: (t) => t("杂志", THEME_CTX),
    about: (t) => t("衬线标题、首字下沉、双栏。适合随笔与长文", ABOUT),
    bg: "#fbf8f1",
    ink: "#1c1917",
    accent: "#b91c1c",
    font: "song",
  },
  {
    id: "poster",
    name: (t) => t("海报", THEME_CTX),
    about: (t) => t("大字、整屏色块、满版封面。适合宣言与作品集", ABOUT),
    bg: "#ffe45c",
    ink: "#111111",
    accent: "#d7261e",
    font: "hei",
  },
  {
    id: "gallery",
    name: (t) => t("画廊", THEME_CTX),
    about: (t) => t("深色底、图片瀑布流。适合摄影与设计作品", ABOUT),
    bg: "#111111",
    ink: "#ececec",
    accent: "#d4af37",
    font: "hei",
  },
  {
    id: "terminal",
    name: (t) => t("终端", THEME_CTX),
    about: (t) => t("黑底绿字、等宽字体、命令行标题。适合开发者", ABOUT),
    bg: "#0a0f0a",
    ink: "#39ff6a",
    accent: "#ffcc00",
    font: "mono",
  },
  {
    id: "brutalist",
    name: (t) => t("野兽派", THEME_CTX),
    about: (t) => t("粗黑边框、荧光黄高亮、硬阴影。适合鲜明的表达", ABOUT),
    bg: "#f4f4f0",
    ink: "#000000",
    accent: "#ffe600",
    font: "mono",
  },
  {
    id: "zine",
    name: (t) => t("拼贴", THEME_CTX),
    about: (t) => t("米色纸、胶带照片、手写字体。适合手帐与游记", ABOUT),
    bg: "#f3ead7",
    ink: "#2b2118",
    accent: "#e4572e",
    font: "kai",
  },
  {
    id: "neon",
    name: (t) => t("霓虹", THEME_CTX),
    about: (t) => t("紫蓝底色、发光标题、渐变线条。适合音乐与游戏", ABOUT),
    bg: "#0d0628",
    ink: "#f2eaff",
    accent: "#ff3cac",
    font: "hei",
  },
  {
    id: "bento",
    name: (t) => t("便当", THEME_CTX),
    about: (t) => t("圆角卡片、网格排列。适合简历与项目清单", ABOUT),
    bg: "#eef0f3",
    ink: "#15171a",
    accent: "#4f46e5",
    font: "hei",
  },
  {
    id: "slides",
    name: (t) => t("幻灯", THEME_CTX),
    about: (t) => t("一个标题一屏，大字居中。适合演讲与故事", ABOUT),
    bg: "#111827",
    ink: "#f9fafb",
    accent: "#38bdf8",
    font: "hei",
  },
  {
    id: "polis",
    name: (t) => t("城", { $ctx: "花园的主题：照城的样子（大理石、陶土、爱琴海蓝）" }),
    about: (t) => t("大理石底、陶土色与爱琴海蓝。适合社区与公共生活", ABOUT),
    bg: "#f2efe8",
    ink: "#14202b",
    accent: "#c8643c",
    font: "song",
  },
];
const THEME: ReadonlyMap<string, Theme> = new Map(ALL.map((x) => [x.id, x]));
const LAYOUT: Readonly<Record<string, "bold" | "photo">> = {
  poster: "bold",
  brutalist: "bold",
  neon: "bold",
  zine: "bold",
  gallery: "photo",
  slides: "photo",
  bento: "photo",
};
export const layoutOf = (theme: string): "bold" | "photo" | "text" => LAYOUT[theme] ?? "text";
/** The themes to pick from, in the person's words. */
export const posterThemes = (t: T): { id: string; name: string; bg: string; ink: string; accent: string }[] =>
  ALL.map(({ id, name, bg, ink, accent }) => ({ id, name: name(t), bg, ink, accent }));
/** The themes as the design assistant is told of them. */
export const posterCatalog = (t: T): { id: string; name: string; about: string }[] =>
  ALL.map(({ id, name, about }) => ({ id, name: name(t), about: about(t) }));
const FONTS: Readonly<Record<Theme["font"], string>> = {
  hei: '"PingFang SC", "Noto Sans SC", "Microsoft YaHei", system-ui, sans-serif',
  song: '"Songti SC", "Noto Serif SC", "STSong", serif',
  kai: '"Kaiti SC", "STKaiti", "KaiTi", serif',
  mono: 'ui-monospace, "SF Mono", Menlo, monospace',
};
const clip = (s: unknown, n: number): string =>
  String(s ?? "")
    .replace(/\s+$/g, "")
    .slice(0, n);

/** A poster: its theme, its words, and the picture (a block's id) it shows; "" for none. */
export interface Poster {
  readonly theme: string;
  readonly kicker: string;
  readonly title: string;
  readonly lines: readonly string[];
  readonly foot: string;
  readonly photo: string;
}

/* 「城邦夜谈：身份怎么带走」→ 小标题「城邦夜谈」、大标题「身份怎么带走」 */
export function splitTitle(s: string): [string, string] {
  const m = /^(.{1,16}?)[：:｜|—]\s*(.+)$/.exec(String(s || "").trim());
  return m ? [(m[1] ?? "").trim(), (m[2] ?? "").trim()] : [String(s || "").trim(), ""];
}

/* 起一稿：活动频道用这一场本身；别的频道用频道名和选中的字 */
export function draftPoster(
  w: { readonly chans: ReadonlyMap<string, Chan>; readonly blocks: ReadonlyMap<string, Block> },
  chanId: string,
  ids: readonly string[],
  { cityName = "", hostName = "" }: { readonly cityName?: string; readonly hostName?: string },
  t: T,
): Poster {
  const c = w.chans.get(chanId);
  const picked = ids.map((id) => w.blocks.get(id)).filter((b): b is Block => !!b);
  const photo = picked.find((b) => b.kind === "image" && b.pic)?.id || "";
  const untitled = t("未命名", { $ctx: "标题没写时" });
  if (c?.kind === "event" && c.ev) {
    const e = c.ev;
    const w0 = wall(e.start, e.tz);
    const wd = fmt.dateTime(e.start, { weekday: "short", ...(zoneOk(e.tz) ? { timeZone: e.tz } : {}) });
    const [head, rest] = splitTitle(e.title);
    return {
      theme: "poster",
      kicker: rest ? head : cityName,
      title: rest || head || untitled,
      lines: [`${w0.mo}.${w0.d} ${wd} ${hourOf(w0)}`, e.place].filter(Boolean),
      foot: cityName || hostName,
      photo,
    };
  }
  const texts = picked
    .filter((b) => b.kind !== "image")
    .map((b) => ((b.kind === "link" ? b.title : b.body || b.title).split("\n")[0] ?? "").trim())
    .filter(Boolean);
  return {
    theme: "poster",
    kicker: "",
    title: clip(c?.title || texts.shift() || untitled, 40),
    lines: texts.slice(0, 2).map((x) => clip(x, 24)),
    foot: "",
    photo,
  };
}

/* 洗一遍大模型排的：主题要认得，字截短，照片只能用素材里的图（编号换回素材的指纹） */
export function cleanPoster(
  raw: unknown,
  { photos, fallback }: { readonly photos: ReadonlyMap<string, string>; readonly fallback: Poster },
): Poster {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const rawLines: readonly unknown[] = Array.isArray(r.lines) ? r.lines : [];
  const lines = rawLines
    .filter((x): x is string => typeof x === "string" && x.trim() !== "")
    .slice(0, 3)
    .map((x) => clip(x.trim(), 30));
  return {
    theme: typeof r.theme === "string" && THEME.has(r.theme) ? r.theme : fallback.theme,
    kicker: typeof r.kicker === "string" ? clip(r.kicker.trim(), 20) : fallback.kicker,
    title: typeof r.title === "string" && r.title.trim() ? clip(r.title.trim(), 40) : fallback.title,
    lines: lines.length ? lines : fallback.lines,
    foot: typeof r.foot === "string" ? clip(r.foot.trim(), 24) : fallback.foot,
    photo: (typeof r.photo === "string" ? photos.get(r.photo) : undefined) || fallback.photo,
  };
}

/* 断行：中文一个字一个字断，西文整词不拆；手写的换行照留。measure(字) 回宽度 */
export function wrap(measure: (s: string) => number, text: string, max: number): string[] {
  const out: string[] = [];
  for (const para of String(text || "").split("\n")) {
    const tokens = para.match(/[A-Za-z0-9’'.,:!?-]+\s*|\s+|./gu) || [];
    let line = "";
    for (const tk of tokens) {
      if (line && measure(line + tk.trimEnd()) > max) {
        out.push(line.trimEnd());
        line = tk.trimStart();
      } else line += tk;
    }
    out.push(line.trimEnd());
  }
  return out;
}

/* ---------- 画：在一块 1080×1350 的画布上 ---------- */
const loadImage = (src: string): Promise<HTMLImageElement | null> =>
  new Promise((ok) => {
    if (!src) {
      ok(null);
      return;
    }
    const i = new Image();
    i.onload = () => ok(i);
    i.onerror = () => ok(null);
    i.src = src;
  });
/* 图铺满一块矩形，多出来的裁掉 */
function cover(g: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, w: number, h: number): void {
  const k = Math.max(w / img.naturalWidth, h / img.naturalHeight);
  const sw = w / k;
  const sh = h / k;
  g.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h);
}
/* 大标题：从 size 往小试，直到最多 rows 行、每行都放得下 */
function fit(g: CanvasRenderingContext2D, text: string, family: string, weight: number, size: number, max: number, rows: number) {
  for (let s = size; s >= 40; s -= 6) {
    g.font = `${weight} ${s}px ${family}`;
    const lines = wrap((x) => g.measureText(x).width, text, max);
    if (lines.length <= rows && lines.every((l) => g.measureText(l).width <= max)) return { size: s, lines };
  }
  g.font = `${weight} 40px ${family}`;
  return { size: 40, lines: wrap((x) => g.measureText(x).width, text, max).slice(0, rows) };
}

export async function drawPoster(canvas: HTMLCanvasElement, p: Poster, photoSrc = ""): Promise<HTMLCanvasElement> {
  const th = THEME.get(p.theme) ?? (THEME.get("poster") as Theme);
  const fam = FONTS[th.font] || FONTS.hei;
  const g = canvas.getContext("2d");
  canvas.width = W;
  canvas.height = H;
  if (!g) return canvas;
  const img = await loadImage(photoSrc);
  const pad = 80;
  const lay = layoutOf(p.theme);
  g.textBaseline = "alphabetic";
  g.fillStyle = th.bg;
  g.fillRect(0, 0, W, H);
  const text = (s: string, x: number, y: number, font: string, color: string, align: CanvasTextAlign = "left"): void => {
    g.font = font;
    g.fillStyle = color;
    g.textAlign = align;
    g.fillText(s, x, y);
  };
  const small = (s: string, x: number, y: number, color: string, align?: CanvasTextAlign): void =>
    text(s, x, y, `800 34px ${fam}`, color, align);
  const title = (y: number, size: number, rows: number, color: string, max = W - pad * 2): number => {
    const f = fit(g, p.title, fam, 900, size, max, rows);
    g.fillStyle = color;
    g.textAlign = "left";
    f.lines.forEach((l, i) => {
      g.fillText(l, pad, y + f.size * (i + 1) * 1.02);
    });
    return y + f.size * f.lines.length * 1.02;
  };
  const lines = (y: number, color: string, size = 40): void => {
    p.lines.forEach((l, i) => {
      text(l, pad, y + i * size * 1.35, `800 ${size}px ${fam}`, color);
    });
  };

  if (lay === "photo") {
    const top = Math.round(H * 0.56);
    if (img) cover(g, img, 0, 0, W, top);
    else {
      g.fillStyle = th.accent;
      g.fillRect(0, 0, W, top);
    }
    if (p.kicker) small(p.kicker, pad, top + 90, th.accent);
    const end = title(top + (p.kicker ? 110 : 60), 132, 2, th.ink);
    lines(Math.min(end + 80, H - 160), th.ink, 36);
    if (p.foot) small(p.foot, W - pad, H - 70, th.ink, "right");
  } else if (lay === "bold") {
    g.fillStyle = th.accent;
    g.beginPath();
    g.arc(W + 40, H * 0.46, W * 0.42, 0, Math.PI * 2);
    g.fill();
    if (p.kicker) small(p.kicker, pad, pad + 30, th.ink);
    const end = title(pad + 70, 200, 3, th.ink);
    if (img) {
      const y = Math.max(end + 60, H * 0.5);
      cover(g, img, pad, y, W - pad * 2, Math.min(H * 0.26, H - y - 230));
    }
    lines(H - 170, th.ink);
    if (p.foot) small(p.foot, W - pad, H - 100, th.ink, "right");
  } else {
    if (p.kicker) small(p.kicker, pad, pad + 30, th.accent);
    g.fillStyle = th.ink;
    g.fillRect(pad, pad + 60, W - pad * 2, 4);
    const end = title(pad + 100, 160, img ? 2 : 3, th.ink);
    g.fillStyle = th.accent;
    g.fillRect(pad, end + 50, 160, 8);
    lines(end + 140, th.ink);
    if (img) cover(g, img, pad, H - 170 - 300, W - pad * 2, 300);
    if (p.foot) small(p.foot, pad, H - 90, th.accent);
  }
  return canvas;
}
