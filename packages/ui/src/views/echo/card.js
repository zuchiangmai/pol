/* 分享卡：1080×1350 的一张图。顶上一块活动的颜色和名字，中间一座大剧场（待确认的不画），下面三个数：签到人数、网上提及、互动；
   最底下是城的名字和域名，没到第 30 天的带「截至第 N 天」。不放名次。颜色固定用浅色那一套（图是发出去的，不跟着深色走） */
import { geometry, GEO } from "./draw.js";
import { cityMark } from "../../v02/lib/ui.js";
import { wall, mdLabel } from "./lib/ev.js";
import { domain, fmt } from "../../v02/lib/i18n.js";

const t = domain("echo");
const W = 1080, H = 1350;
const C = { bg: "#EEE9E0", ink: "#231F1A", muted: "#6B6358", ring: "#D3C9B8", base: "#CBC0AD", floor: "#E2DACB", seat: "#D9A441", seatOff: "#BDB2A0",
  city: "#C8643C", own: "#A7AFB6", person: "#2E6FA6", org: "#1D3B6A", pill: "#CFC5B3" };
const SANS = '-apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", serif';

/* 活动的颜色（和回声页上那块海报一样，hsl(h 45% 52%)） */
const tone = (h) => `hsl(${h} 45% 52%)`;

/* 一行写不下就按字断开，最多 lines 行，超了末尾加「…」 */
function wrap(g, text, width, lines) {
  const out = [];
  let cur = "";
  for (const ch of text) {
    if (g.measureText(cur + ch).width > width && cur) {
      out.push(cur);
      cur = ch;
      if (out.length === lines) break;
    } else cur += ch;
  }
  if (out.length < lines && cur) out.push(cur);
  if (out.join("").length < text.length) out[out.length - 1] = out[out.length - 1].slice(0, -1) + "…";
  return out;
}

const svgImage = (svg) => new Promise((ok) => {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  const img = new Image();
  img.onload = () => { URL.revokeObjectURL(url); ok(img); };
  img.onerror = () => { URL.revokeObjectURL(url); ok(null); };
  img.src = url;
});

/**
 * @param {{ e: any, m: any, city: any, hue: number, mark: string, domain: string }} o
 * @returns {Promise<HTMLCanvasElement>}
 */
export async function shareCard({ e, m, city, hue, mark, domain: host }) {
  const cv = document.createElement("canvas");
  cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);

  /* 顶上一块：活动的颜色，冒号前的是小字，后面的是大字 */
  g.fillStyle = tone(hue); g.fillRect(0, 0, W, 360);
  g.save(); g.beginPath(); g.rect(0, 0, W, 360); g.clip();
  g.fillStyle = "rgba(255,255,255,.14)"; g.beginPath(); g.arc(W + 40, 280, 230, 0, Math.PI * 2); g.fill();
  g.restore();
  const parts = String(e.title || "").split(/[：:]/);
  const small = parts.length > 1 ? parts[0].trim() : "", big = (parts.length > 1 ? parts.slice(1).join("：") : parts[0]).trim();
  g.fillStyle = "#FFFFFF"; g.textBaseline = "alphabetic";
  g.font = `800 26px ${SANS}`;
  g.fillText([small, mdLabel(wall(e.start, e.tz))].filter(Boolean).join(" · "), 72, 92);
  const size = big.length > 12 ? 84 : 112;
  g.font = `900 ${size}px ${SERIF}`;
  const lines = wrap(g, big, W - 144, 2);
  lines.forEach((ln, i) => g.fillText(ln, 72, 312 - (lines.length - 1 - i) * size * 1.02));

  /* 剧场：台心在 (72 + 468, 404 + 440) */
  const geo = geometry(m.pts.filter((p) => p.who !== "unsure"), m.seats, GEO.card, { unheard: !m.heard });
  const G = geo.g, ox = (W - G.w) / 2, oy = 404;
  const X = (x) => ox + x, Y = (y) => oy + y;
  g.save(); g.beginPath(); g.rect(ox, oy, G.w, G.cy); g.clip();
  g.fillStyle = C.floor; g.beginPath(); g.arc(X(G.cx), Y(G.cy), G.stage, Math.PI, 0); g.fill();
  g.strokeStyle = C.ring; g.lineWidth = 1.5;
  geo.rows.forEach((r) => { g.beginPath(); g.arc(X(G.cx), Y(G.cy), r, Math.PI, 0); g.stroke(); });
  g.restore();
  g.strokeStyle = C.ring; g.lineWidth = 1.5;
  for (const deg of geo.seps) {
    const a = (deg * Math.PI) / 180;
    g.beginPath(); g.moveTo(X(G.cx + G.sepIn * Math.cos(a)), Y(G.cy - G.sepIn * Math.sin(a))); g.lineTo(X(G.cx + G.sepOut * Math.cos(a)), Y(G.cy - G.sepOut * Math.sin(a))); g.stroke();
  }
  g.fillStyle = C.base; g.fillRect(ox + 20, Y(G.cy), G.w - 40, 2);
  for (const s of geo.seats) {
    g.beginPath(); g.arc(X(s.x), Y(s.y), G.seatD / 2, 0, Math.PI * 2);
    if (s.on) { g.fillStyle = C.seat; g.fill(); } else { g.strokeStyle = C.seatOff; g.lineWidth = 1; g.stroke(); }
  }
  for (const d of geo.dots) { g.fillStyle = C[d.p.who] || C.person; g.beginPath(); g.arc(X(d.x), Y(d.y), d.d / 2, 0, Math.PI * 2); g.fill(); }
  const names = { city: t("城内"), wx: t("公众号"), weibo: t("微博"), xhs: t("小红书"), other: t("其他", { $ctx: "剧场的一格：别的平台" }), web: t("网页"), out: t("网上") };
  g.fillStyle = "#4A433A"; g.font = `600 22px ${SANS}`; g.textAlign = "center"; g.textBaseline = "middle";
  for (const l of geo.labels) g.fillText(names[l.k] || l.k, X(l.x), Y(l.y));
  g.fillStyle = C.muted; g.font = `400 20px ${SANS}`; g.textBaseline = "top";
  g.fillText(t("当天 → 一周后"), X(G.cx), Y(G.cy) + 12);

  /* 三个数 */
  const nums = [[m.seats.came, t("签到人数"), C.ink], [m.heard ? m.sum.items : "—", t("条网上提及"), C.person], [m.heard ? m.sum.eng : "—", t("次互动"), C.org]];
  g.textAlign = "left"; g.textBaseline = "alphabetic";
  nums.forEach(([n, label, color], i) => {
    const x = 72 + i * ((W - 144 + 24) / 3);
    g.fillStyle = color; g.font = `600 96px ${SANS}`; g.fillText(typeof n === "number" ? fmt.number(n) : n, x, 1040);
    g.fillStyle = C.muted; g.font = `400 27px ${SANS}`; g.fillText(label, x, 1084);
  });

  /* 最底下：城的标志、名字、域名；右边「第 N 天 · 暂定」 */
  const logo = city ? await svgImage(cityMark(city, 40).replace("<svg", '<svg xmlns="http://www.w3.org/2000/svg"')) : null;
  if (logo) g.drawImage(logo, 72, 1250, 40, 40);
  else { g.fillStyle = "#3D6E8F"; g.beginPath(); g.arc(92, 1270, 20, 0, Math.PI * 2); g.fill(); }
  g.textBaseline = "middle";
  g.fillStyle = C.ink; g.font = `700 26px ${SANS}`; g.fillText(city?.name || "", 128, 1271);
  const nameW = g.measureText(city?.name || "").width;
  g.fillStyle = C.muted; g.font = `400 26px ${SANS}`; g.fillText(host || "", 128 + nameW + 16, 1271);
  if (mark) {
    g.font = `400 22px ${SANS}`;
    const w = g.measureText(mark).width + 32, x = W - 72 - w;
    g.strokeStyle = C.pill; g.lineWidth = 2; g.beginPath(); g.roundRect(x, 1250, w, 42, 21); g.stroke();
    g.fillStyle = C.muted; g.fillText(mark, x + 16, 1271);
  }
  return cv;
}
