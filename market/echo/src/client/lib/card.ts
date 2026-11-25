// Clean static share-card renderer for `@pol-market/echo` (no polar theatre, no rankings).
// Supports both 9:16 vertical cards (`1080×1620`) and 1200×630 OpenGraph cards (`"og"`).
// Runs strictly inside `client/index.ts` `apply`, never inside a React component.

import { sigilFigure } from "@pol/contract/view";
import { fmt } from "@pol/ui/helpers";
import type { EchoCity, EchoEventReport } from "../../model.ts";
import type { ShareCardRatio } from "../face.ts";
import { mdLabel, PLATFORM_NAMES, wall } from "./ev.ts";

type T = (key: string, params?: Record<string, unknown>) => string;

const SANS = '-apple-system, "PingFang SC", "Noto Sans SC", "Microsoft YaHei", sans-serif';
const SERIF = '"Songti SC", "STSong", "Noto Serif SC", "Noto Serif CJK SC", serif';

const PALETTE = {
  bg: "#F6F4EE",
  card: "#FFFFFF",
  ink: "#16212C",
  muted: "#5F6B75",
  line: "#E2DED4",
  city: "#C8643C",
  accent: "#2E6FA6",
  org: "#1D3B6A",
  own: "#94A0AC",
};

const tone = (h: number): string => `hsl(${h} 42% 46%)`;

function wrap(g: CanvasRenderingContext2D, text: string, width: number, maxLines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of text) {
    if (g.measureText(cur + ch).width > width && cur) {
      out.push(cur);
      cur = ch;
      if (out.length === maxLines) break;
    } else {
      cur += ch;
    }
  }
  if (out.length < maxLines && cur) out.push(cur);
  if (out.join("").length < text.length && out.length > 0) {
    out[out.length - 1] = `${(out.at(-1) ?? "").slice(0, -1)}…`;
  }
  return out;
}

function drawSigil(g: CanvasRenderingContext2D, city: string, x: number, y: number, size: number): void {
  const { ground, ink, cells } = sigilFigure(city);
  const u = size / 7;
  g.fillStyle = ground;
  g.beginPath();
  g.roundRect(x, y, size, size, 1.2 * u);
  g.fill();
  g.fillStyle = ink;
  for (const [cx, cy] of cells) g.fillRect(x + (cx + 1) * u, y + (cy + 1) * u, u, u);
}

export interface ShareCardOptions {
  readonly report: EchoEventReport;
  readonly ratio: ShareCardRatio;
  readonly city: EchoCity | null;
  readonly hue: number;
  readonly domain: string;
  readonly t: T;
}

export function renderShareCard({ report, ratio, city, hue, domain, t }: ShareCardOptions): string {
  const isOg = ratio === "og";
  const W = isOg ? 1200 : 1080;
  const H = isOg ? 630 : 1620;
  const cv = document.createElement("canvas");
  cv.width = W;
  cv.height = H;
  const g = cv.getContext("2d");
  if (!g) throw new Error("no canvas context");

  g.fillStyle = PALETTE.bg;
  g.fillRect(0, 0, W, H);

  const e = report.event;
  const dateText = [mdLabel(wall(e.start, e.tz)), e.place].filter(Boolean).join(" · ");
  const mark = report.ageDays >= 0 && report.ageDays < 30 ? t("截至第 {n} 天", { n: report.ageDays }) : "";

  if (isOg) {
    // 1200×630 horizontal OpenGraph card
    g.fillStyle = tone(hue);
    g.fillRect(0, 0, 18, H);

    g.fillStyle = PALETTE.muted;
    g.font = `600 22px ${SANS}`;
    g.fillText([city?.name, dateText, mark].filter(Boolean).join("  ·  "), 68, 72);

    g.fillStyle = PALETTE.ink;
    g.font = `800 48px ${SERIF}`;
    const titleLines = wrap(g, e.title || t("未命名"), W - 136, 2);
    titleLines.forEach((ln, idx) => {
      g.fillText(ln, 68, 146 + idx * 60);
    });

    const statY = 290;
    const stats = [
      { label: t("到场签到"), val: fmt.number(report.turnout.came) },
      { label: t("城内沉淀"), val: fmt.number(report.city.total) },
      { label: t("城外独立提及"), val: fmt.number(report.outward.mentions) },
      { label: t("公开互动"), val: fmt.number(report.outward.eng) },
    ];
    const boxW = (W - 136 - 36) / 4;
    stats.forEach((st, idx) => {
      const bx = 68 + idx * (boxW + 12);
      g.fillStyle = PALETTE.card;
      g.beginPath();
      g.roundRect(bx, statY, boxW, 132, 16);
      g.fill();
      g.strokeStyle = PALETTE.line;
      g.lineWidth = 2;
      g.stroke();
      g.fillStyle = PALETTE.ink;
      g.font = `800 44px ${SANS}`;
      g.fillText(st.val, bx + 24, statY + 68);
      g.fillStyle = PALETTE.muted;
      g.font = `600 20px ${SANS}`;
      g.fillText(st.label, bx + 24, statY + 106);
    });

    // Mini timeline strip
    drawTimelineStrip(g, report, 68, 456, W - 136, 92);

    if (city) {
      drawSigil(g, city.id, 68, H - 56, 32);
      g.fillStyle = PALETTE.muted;
      g.font = `600 20px ${SANS}`;
      g.fillText([city.name, domain].filter(Boolean).join(" · "), 112, H - 33);
    }
    return cv.toDataURL("image/png");
  }

  // 1080×1620 vertical share card
  g.fillStyle = tone(hue);
  g.fillRect(0, 0, W, 380);
  g.fillStyle = "rgba(255,255,255,0.85)";
  g.font = `600 26px ${SANS}`;
  g.fillText([dateText, report.seed.cat].filter(Boolean).join(" · "), 72, 92);

  g.fillStyle = "#FFFFFF";
  const titleFont = e.title.length > 18 ? 64 : 78;
  g.font = `800 ${titleFont}px ${SERIF}`;
  const titleLines = wrap(g, e.title || t("未命名"), W - 144, 3);
  titleLines.forEach((ln, idx) => {
    g.fillText(ln, 72, 185 + idx * (titleFont + 14));
  });

  // 3 core metrics
  const statY = 432;
  const cols = [
    {
      label: t("到场签到"),
      val: fmt.number(report.turnout.came),
      sub: report.turnout.registered > 0 ? t("报名 {n}", { n: report.turnout.registered }) : "",
    },
    { label: t("城内沉淀"), val: fmt.number(report.city.total), sub: t("提问 / 录音 / 档案 / 花园") },
    { label: t("城外独立提及"), val: fmt.number(report.outward.mentions), sub: t("{n} 位作者", { n: report.outward.authors }) },
  ];
  const colW = (W - 144 - 32) / 3;
  cols.forEach((c, idx) => {
    const bx = 72 + idx * (colW + 16);
    g.fillStyle = PALETTE.card;
    g.beginPath();
    g.roundRect(bx, statY, colW, 186, 20);
    g.fill();
    g.strokeStyle = PALETTE.line;
    g.lineWidth = 2;
    g.stroke();
    g.fillStyle = PALETTE.ink;
    g.font = `800 58px ${SANS}`;
    g.fillText(c.val, bx + 28, statY + 84);
    g.fillStyle = PALETTE.ink;
    g.font = `700 24px ${SANS}`;
    g.fillText(c.label, bx + 28, statY + 128);
    if (c.sub) {
      g.fillStyle = PALETTE.muted;
      g.font = `500 20px ${SANS}`;
      g.fillText(c.sub, bx + 28, statY + 160);
    }
  });

  // Cartesian timeline card
  g.fillStyle = PALETTE.card;
  g.beginPath();
  g.roundRect(72, 656, W - 144, 280, 20);
  g.fill();
  g.strokeStyle = PALETTE.line;
  g.stroke();
  g.fillStyle = PALETTE.ink;
  g.font = `700 26px ${SANS}`;
  g.fillText(t("传播与沉淀时间轴（T-7d 至 T+14d）"), 104, 710);
  drawTimelineStrip(g, report, 104, 738, W - 208, 164);

  // Up to 2 verbatim evidence quotes
  const quotes = report.confirmed.filter((m) => (m.quote || m.title) && m.role !== "own").slice(0, 2);
  let qY = 976;
  for (const q of quotes) {
    g.fillStyle = PALETTE.card;
    g.beginPath();
    g.roundRect(72, qY, W - 144, 210, 20);
    g.fill();
    g.strokeStyle = PALETTE.line;
    g.stroke();
    g.fillStyle = PALETTE.accent;
    g.font = `700 22px ${SANS}`;
    const pfName = PLATFORM_NAMES[q.pf] ?? q.pf;
    g.fillText([pfName, q.author ? `@${q.author}` : ""].filter(Boolean).join(" · "), 104, qY + 48);
    g.fillStyle = PALETTE.ink;
    g.font = `500 26px ${SANS}`;
    const qLines = wrap(g, `“${q.quote || q.title}”`, W - 208, 3);
    qLines.forEach((ln, idx) => {
      g.fillText(ln, 104, qY + 96 + idx * 36);
    });
    qY += 234;
  }

  // Footer
  const footY = H - 92;
  if (city) {
    drawSigil(g, city.id, 72, footY - 12, 48);
    g.fillStyle = PALETTE.ink;
    g.font = `700 26px ${SANS}`;
    g.fillText(city.name, 136, footY + 20);
  }
  g.fillStyle = PALETTE.muted;
  g.font = `500 24px ${SANS}`;
  const rightText = [mark, domain].filter(Boolean).join(" · ");
  const rw = g.measureText(rightText).width;
  g.fillText(rightText, W - 72 - rw, footY + 20);

  return cv.toDataURL("image/png");
}

function drawTimelineStrip(g: CanvasRenderingContext2D, report: EchoEventReport, x: number, y: number, w: number, h: number): void {
  const slice = report.timeline.filter((b) => b.day >= -7 && b.day <= 14);
  const maxVal = Math.max(2, ...slice.map((b) => b.total));
  const barGap = 6;
  const barW = (w - barGap * (slice.length - 1)) / slice.length;
  const chartH = h - 32;

  g.strokeStyle = PALETTE.line;
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x, y + chartH);
  g.lineTo(x + w, y + chartH);
  g.stroke();

  slice.forEach((bin, idx) => {
    const bx = x + idx * (barW + barGap);
    if (bin.day === 0) {
      g.fillStyle = "rgba(200, 100, 60, 0.12)";
      g.fillRect(bx - 2, y, barW + 4, chartH);
    }
    let curY = y + chartH;
    const segs: [number, string][] = [
      [bin.cityCount, PALETTE.city],
      [bin.personCount, PALETTE.accent],
      [bin.orgCount, PALETTE.org],
      [bin.ownCount, PALETTE.own],
    ];
    for (const [cnt, col] of segs) {
      if (cnt <= 0) continue;
      const sh = Math.max(4, (cnt / maxVal) * (chartH - 8));
      curY -= sh;
      g.fillStyle = bin.incomplete ? "rgba(95,107,117,0.35)" : col;
      g.fillRect(bx, curY, barW, sh);
    }
    if (bin.day === -7 || bin.day === 0 || bin.day === 7 || bin.day === 14) {
      g.fillStyle = PALETTE.muted;
      g.font = `600 18px ${SANS}`;
      const lbl = bin.day === 0 ? "D0" : bin.day > 0 ? `+${bin.day}d` : `${bin.day}d`;
      g.fillText(lbl, bx, y + h - 4);
    }
  });
}
