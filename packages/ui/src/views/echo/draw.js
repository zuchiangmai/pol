/* 小剧场：墙上、活动页那一格、同类比的那一排用的缩略图（HTML 字符串，不带交互）。大的那一座在 view.jsx 里用 React 画，点得动。
   尺寸按一个基准画，外面的盒子按宽度缩放：geo 里是基准的台心、五圈的半径、第一排、三档点的直径 */
import { stands } from "./lib/echo.js";
import { esc } from "../../v02/lib/ui.js";
import { domain } from "../../v02/lib/i18n.js";

const t = domain("echo");
/* 扇区和平台的名字（函数：语言包到了才取） */
export const WEDGE_NAME = () => ({ city: t("城内"), posts: t("短帖", { $ctx: "剧场的一格：微博、X、Bluesky、Facebook 这类短帖" }), notes: t("图文", { $ctx: "剧场的一格：小红书、Instagram 这类图文笔记" }),
  video: t("视频"), talk: t("文章与论坛", { $ctx: "剧场的一格：公众号、知乎、Reddit、Hacker News 这类文章和论坛" }), web: t("网页"), out: t("网上") });
export const PF_NAME = () => ({ city: t("城内"), xhs: t("小红书"), weibo: t("微博"), wx: t("公众号"), web: t("网页"), bili: t("哔哩哔哩"), zhihu: t("知乎"), douyin: t("抖音"), toutiao: t("头条"), kuaishou: t("快手"), x: "X", news: t("新闻"),
  bocha: t("网页 · 博查"), cfweb: t("网页 · Cloudflare"), youtube: "YouTube", tiktok: "TikTok", instagram: "Instagram", facebook: "Facebook", reddit: "Reddit",
  hn: "Hacker News", bsky: "Bluesky", masto: "Mastodon" });

export const GEO = {
  /* 宽屏上那一座：820×452 */
  big: { w: 820, h: 452, cx: 410, cy: 415, rows: [150, 200, 250, 300, 350], seatR: 100, seatD: 6, sizes: { s: 8, m: 12, l: 18 }, labelR: 386, sepIn: 124, sepOut: 372, stage: 70 },
  /* 手机上那一座：358×204 */
  phone: { w: 358, h: 204, cx: 179, cy: 186, rows: [70, 92, 114, 136, 158], seatR: 46, seatD: 4, sizes: { s: 5, m: 7, l: 11 }, labelR: 173, sepIn: 56, sepOut: 162, stage: 30 },
  /* 墙上一格：250×132 */
  wall: { w: 250, h: 132, cx: 125, cy: 124, rows: [48, 62, 76, 90, 104], seatR: 32, seatD: 4, sizes: { s: 4, m: 6, l: 9 }, labelR: 0, sepIn: 0, sepOut: 0, stage: 0 },
  /* 分享卡上那一座：936×480 */
  card: { w: 936, h: 480, cx: 468, cy: 440, rows: [165, 220, 275, 330, 385], seatR: 110, seatD: 8, sizes: { s: 10, m: 15, l: 22 }, labelR: 420, sepIn: 138, sepOut: 400, stage: 80 },
  /* 活动页那一格、同类比：150×84 */
  mini: { w: 150, h: 84, cx: 75, cy: 80, rows: [30, 38, 46, 56, 66], seatR: 20, seatD: 3, sizes: { s: 3, m: 4.5, l: 6.5 }, labelR: 0, sepIn: 0, sepOut: 0, stage: 0 },
};

/* 算好一座：pts 是 lib/echo.js 的 points，seats 是 seatsOf；座位多了按这一格能坐下的缩 */
export function geometry(pts, seats, g, { unheard = false, pending = -1 } = {}) {
  const cap = g === GEO.big || g === GEO.card ? 60 : g === GEO.phone ? 30 : g === GEO.wall ? 18 : 12;
  const n = Math.min(seats.n, cap), fill = seats.n ? Math.round((seats.fill / seats.n) * n) : 0;
  return { g, pending, ...stands(pts, { cx: g.cx, cy: g.cy, rows: g.rows, seat: { r: g.seatR, n, fill }, sizes: g.sizes, labelR: g.labelR, sepIn: g.sepIn, sepOut: g.sepOut, unheard }) };
}

const px = (v) => v.toFixed(1) + "px";
/* 缩略图：圈、第一排、点。没有字、不能点 */
export function theaterHtml(geo, { label = "" } = {}) {
  const { g } = geo;
  const rings = geo.rows.map((r, i) => `<i class="ec-ring${i === geo.pending ? " pending" : ""}" style="left:${px(g.cx - r)};top:${px(g.cy - r)};width:${2 * r}px;height:${2 * r}px"></i>`).join("");
  const seats = geo.seats.map((s) => `<i class="ec-seat${s.on ? " on" : ""}" style="left:${px(s.x - g.seatD / 2)};top:${px(s.y - g.seatD / 2)};width:${g.seatD}px;height:${g.seatD}px"></i>`).join("");
  const dots = geo.dots.map((d) => `<i class="ec-dot ${d.p.who}" style="left:${px(d.x - d.d / 2)};top:${px(d.y - d.d / 2)};width:${d.d}px;height:${d.d}px"></i>`).join("");
  return `<span class="ec-th" role="img"${label ? ` aria-label="${esc(label)}"` : ""} style="width:${g.w}px;height:${g.h}px"><span class="ec-rings" style="height:${g.cy}px">${rings}</span><i class="ec-base" style="top:${g.cy}px"></i>${seats}${dots}</span>`;
}
