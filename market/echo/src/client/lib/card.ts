// The share card: one 1080×1350 picture. At the top a band in the event's
// colour with its name; in the middle the big theatre (what waits to be
// confirmed left out); below three numbers: check-ins, mentions online,
// engagement; at the foot the city's mark, name and the site, and, before
// day 30, 截至第 N 天. No ranks. Always the light colours: the picture is sent
// on, it does not follow the page's dark look. Drawn on a canvas, so it runs
// in the interface plugin's apply, never in a component.

import { sigilFigure } from "@pol/contract/view";
import { fmt } from "@pol/ui/helpers";
import type { EchoEvent, EchoTheatre } from "../../model.ts";
import { mdLabel, wall } from "./ev.ts";
import { GEO, geometry } from "./theatre.ts";

type T = (key: string, params?: Record<string, unknown>) => string;

const W = 1080;
const H = 1350;
const C: Readonly<Record<string, string>> = {
  bg: "#EEE9E0",
  ink: "#231F1A",
  muted: "#6B6358",
  ring: "#D3C9B8",
  base: "#CBC0AD",
  floor: "#E2DACB",
  seat: "#D9A441",
  seatOff: "#BDB2A0",
  city: "#C8643C",
  own: "#A7AFB6",
  person: "#2E6FA6",
  org: "#1D3B6A",
  pill: "#CFC5B3",
};
const SANS = '-apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", serif';

/** The event's colour, as its poster on 回声's page. */
const tone = (h: number): string => `hsl(${h} 45% 52%)`;

/** `text` broken by character where a line is full, at most `lines` lines, the last ending in … when cut. */
function wrap(g: CanvasRenderingContext2D, text: string, width: number, lines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of text) {
    if (g.measureText(cur + ch).width > width && cur) {
      out.push(cur);
      cur = ch;
      if (out.length === lines) break;
    } else cur += ch;
  }
  if (out.length < lines && cur) out.push(cur);
  if (out.join("").length < text.length) out[out.length - 1] = `${(out[out.length - 1] ?? "").slice(0, -1)}…`;
  return out;
}

/** The city's mark: its sigil, drawn at (x, y), `size` wide. */
function sigil(g: CanvasRenderingContext2D, city: string, x: number, y: number, size: number): void {
  const { ground, ink, cells } = sigilFigure(city);
  const u = size / 7;
  g.fillStyle = ground;
  g.beginPath();
  g.roundRect(x, y, size, size, 1.2 * u);
  g.fill();
  g.fillStyle = ink;
  for (const [cx, cy] of cells) g.fillRect(x + (cx + 1) * u, y + (cy + 1) * u, u, u);
}

export interface CardOf {
  readonly e: EchoEvent;
  readonly m: EchoTheatre;
  readonly city: { readonly id: string; readonly name: string } | null;
  readonly hue: number;
  /** 截至第 N 天, or "" from day 30. */
  readonly mark: string;
  /** The site, as shown at the foot. */
  readonly domain: string;
  readonly t: T;
}

/** The card, drawn: a PNG as a data URL. */
export function shareCard({ e, m, city, hue, mark, domain: host, t }: CardOf): string {
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d");
  if (!g) throw new Error("no canvas to draw the share card on");
  g.fillStyle = C.bg ?? "";
  g.fillRect(0, 0, W, H);

  // The band at the top: before a colon in small letters, after it big.
  g.fillStyle = tone(hue);
  g.fillRect(0, 0, W, 360);
  g.save();
  g.beginPath();
  g.rect(0, 0, W, 360);
  g.clip();
  g.fillStyle = "rgba(255,255,255,.14)";
  g.beginPath();
  g.arc(W + 40, 280, 230, 0, Math.PI * 2);
  g.fill();
  g.restore();
  const parts = String(e.title || "").split(/[：:]/);
  const small = parts.length > 1 ? (parts[0] ?? "").trim() : "";
  const big = (parts.length > 1 ? parts.slice(1).join("：") : (parts[0] ?? "")).trim();
  g.fillStyle = "#FFFFFF";
  g.textBaseline = "alphabetic";
  g.font = `800 26px ${SANS}`;
  g.fillText([small, mdLabel(wall(e.start, e.tz))].filter(Boolean).join(" · "), 72, 92);
  const size = big.length > 12 ? 84 : 112;
  g.font = `900 ${size}px ${SERIF}`;
  const lines = wrap(g, big, W - 144, 2);
  lines.forEach((ln, i) => {
    g.fillText(ln, 72, 312 - (lines.length - 1 - i) * size * 1.02);
  });

  // The theatre: its stage at (72 + 468, 404 + 440).
  const geo = geometry(
    m.pts.filter((p) => p.who !== "unsure"),
    m.seats,
    GEO.card,
    { unheard: !m.heard },
  );
  const G = geo.g;
  const ox = (W - G.w) / 2;
  const oy = 404;
  const px = (x: number): number => ox + x;
  const py = (y: number): number => oy + y;
  g.save();
  g.beginPath();
  g.rect(ox, oy, G.w, G.cy);
  g.clip();
  g.fillStyle = C.floor ?? "";
  g.beginPath();
  g.arc(px(G.cx), py(G.cy), G.stage, Math.PI, 0);
  g.fill();
  g.strokeStyle = C.ring ?? "";
  g.lineWidth = 1.5;
  for (const r of geo.rows) {
    g.beginPath();
    g.arc(px(G.cx), py(G.cy), r, Math.PI, 0);
    g.stroke();
  }
  g.restore();
  g.strokeStyle = C.ring ?? "";
  g.lineWidth = 1.5;
  for (const deg of geo.seps) {
    const a = (deg * Math.PI) / 180;
    g.beginPath();
    g.moveTo(px(G.cx + G.sepIn * Math.cos(a)), py(G.cy - G.sepIn * Math.sin(a)));
    g.lineTo(px(G.cx + G.sepOut * Math.cos(a)), py(G.cy - G.sepOut * Math.sin(a)));
    g.stroke();
  }
  g.fillStyle = C.base ?? "";
  g.fillRect(ox + 20, py(G.cy), G.w - 40, 2);
  for (const s of geo.seats) {
    g.beginPath();
    g.arc(px(s.x), py(s.y), G.seatD / 2, 0, Math.PI * 2);
    if (s.on) {
      g.fillStyle = C.seat ?? "";
      g.fill();
    } else {
      g.strokeStyle = C.seatOff ?? "";
      g.lineWidth = 1;
      g.stroke();
    }
  }
  for (const d of geo.dots) {
    g.fillStyle = C[d.p.who] ?? C.person ?? "";
    g.beginPath();
    g.arc(px(d.x), py(d.y), d.d / 2, 0, Math.PI * 2);
    g.fill();
  }
  const names: Readonly<Record<string, string>> = {
    city: t("城内"),
    wx: t("公众号"),
    weibo: t("微博"),
    xhs: t("小红书"),
    other: t("其他", { $ctx: "剧场的一格：别的平台" }),
    web: t("网页"),
    out: t("网上"),
  };
  g.fillStyle = "#4A433A";
  g.font = `600 22px ${SANS}`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  for (const l of geo.labels) g.fillText(names[l.k] ?? l.k, px(l.x), py(l.y));
  g.fillStyle = C.muted ?? "";
  g.font = `400 20px ${SANS}`;
  g.textBaseline = "top";
  g.fillText(t("当天 → 一周后"), px(G.cx), py(G.cy) + 12);

  // The three numbers.
  const nums: [number | string, string, string][] = [
    [m.seats.came, t("签到人数"), C.ink ?? ""],
    [m.heard ? m.sum.items : "—", t("条网上提及"), C.person ?? ""],
    [m.heard ? m.sum.eng : "—", t("次互动"), C.org ?? ""],
  ];
  g.textAlign = "left";
  g.textBaseline = "alphabetic";
  nums.forEach(([n, label, color], i) => {
    const x = 72 + i * ((W - 144 + 24) / 3);
    g.fillStyle = color;
    g.font = `600 96px ${SANS}`;
    g.fillText(typeof n === "number" ? fmt.number(n) : n, x, 1040);
    g.fillStyle = C.muted ?? "";
    g.font = `400 27px ${SANS}`;
    g.fillText(label, x, 1084);
  });

  // At the foot: the city's mark, its name, the site; on the right 截至第 N 天.
  if (city) sigil(g, city.id, 72, 1250, 40);
  g.textBaseline = "middle";
  g.fillStyle = C.ink ?? "";
  g.font = `700 26px ${SANS}`;
  g.fillText(city?.name ?? "", 128, 1271);
  const nameW = g.measureText(city?.name ?? "").width;
  g.fillStyle = C.muted ?? "";
  g.font = `400 26px ${SANS}`;
  g.fillText(host, 128 + nameW + 16, 1271);
  if (mark) {
    g.font = `400 22px ${SANS}`;
    const w = g.measureText(mark).width + 32;
    const x = W - 72 - w;
    g.strokeStyle = C.pill ?? "";
    g.lineWidth = 2;
    g.beginPath();
    g.roundRect(x, 1250, w, 42, 21);
    g.stroke();
    g.fillStyle = C.muted ?? "";
    g.fillText(mark, x + 16, 1271);
  }
  return cv.toDataURL("image/png");
}
