/* 纪念章在护照、活动页里的两种样子，挑图时定下（lib/medal-pic.js，存在活动的 frame）：
   邮票（stamp）——齿孔边、票面、下沿一行字（左边城名，右边编号或日期）。票面是主办挑的那张图（一幅小插画）；
   没挑图的是一方文字日戳（dateStamp）：上沿城名、中间活动名、下沿日期，墨色随城，场次不同章就不同。
   徽章（badge）——抠掉了底的一个物件：纪念币、珐琅章、火漆印，就是它自己的轮廓，带一道影子，底下一行同样的小字；不盖邮戳。
   在护照里领到的、有图的那一枚盖一个邮戳：一个圈里写城名和日期，右边三道短波纹，压在票的右下角，伸出票边一点、不伸进旁边一格；
   文字日戳本身就是戳，不再叠一个。
   歪多少由 seed 定：同一个人的同一枚每次一样，不同的人不一样。都是 HTML 字符串，React 里经 Raw 放进去；样子在 style.css 的「邮票」。 */
import { esc } from "./ui.js";

/* src：票面的图（data:image/…）；art：没有图时放进票面的 HTML（文字日戳、城的印纹）；band、no：下沿左右两段字；
   off：还没领到（灰的）；size：""（132×156）或 "sm"（96×108）；mark：盖上去的邮戳（postmark() 给的） */
export function stamp({ src = "", art = "", band = "", no = "", off = false, size = "", mark = "" }) {
  const pic = src ? `<img src="${esc(src)}" alt="" loading="lazy" decoding="async">` : art;
  return `<span class="stamp-at${size ? " " + size : ""}${off ? " off" : ""}"><span class="stamp-sh"><span class="stamp">`
    + `<span class="stamp-pic">${pic}</span><span class="stamp-band"><span>${esc(band)}</span>${no ? `<b>${esc(no)}</b>` : ""}</span>`
    + `</span></span>${mark}</span>`;
}

/* 一枚徽章：src 是抠好的透明底小图，别的和 stamp 一样 */
export function badge({ src = "", band = "", no = "", off = false, size = "" }) {
  return `<span class="badge-at${size ? " " + size : ""}${off ? " off" : ""}"><span class="badge-pic"><img src="${esc(src)}" alt="" loading="lazy" decoding="async"></span>`
    + `<span class="badge-cap"><span>${esc(band)}</span>${no ? `<b>${esc(no)}</b>` : ""}</span></span>`;
}

/* 按活动记下的框画：frame 是 badge 而且有图的画成徽章，别的都是邮票（没写框的旧记录也是）；徽章不收 art 和 mark */
export function keepsake({ frame = "stamp", ...o }) {
  return frame === "badge" && o.src ? badge(o) : stamp(o);
}

/* 邮戳。place 是城名，date 写成 2026.09.15 */
export function postmark({ place = "", date = "", seed = "" }) {
  const n = parseInt(String(seed).replace(/[^0-9a-f]/gi, "").slice(0, 6) || "0", 16);
  const turn = (n % 29) - 14, dx = (n >> 5) % 10, dy = (n >> 9) % 12;
  const wave = (y) => `<path d="M72 ${y}c7-5 14 5 21 0s10 3 14 1"/>`;
  return `<svg class="postmark" style="--pm:${turn}deg;--pmx:${dx}px;--pmy:${dy}px" viewBox="0 0 112 76" aria-hidden="true">`
    + `<g fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="38" cy="38" r="31" stroke-width="2.4"/><circle cx="38" cy="38" r="25" stroke-width="1"/>${wave(24)}${wave(38)}${wave(52)}</g>`
    + `<g fill="currentColor" text-anchor="middle" font-family="ui-monospace,Menlo,monospace"><text x="38" y="34" font-size="9" font-weight="700">${esc(String(place).slice(0, 8))}</text>`
    + `<text x="38" y="47" font-size="7.5">${esc(date)}</text></g></svg>`;
}

/* ---------- 文字日戳 ---------- */
/* 一行最宽几格（汉字一格，拉丁字母、数字约半格，泰文、缅文、天城文这类一个字素约 0.6 格）；最多三行，放不下的末尾写「…」 */
const LINE = 6.4, LINES = 3;
/* 没有 Intl.Segmenter 的旧浏览器：汉字一个字一段，拉丁字母一个词一段 */
const TOKENS = /[A-Za-z0-9.'’-]+|\s+|./gu;
const segmenter = (granularity) => (typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity }) : null);
const BY_CHAR = segmenter("grapheme"), BY_WORD = segmenter("word");
/* 字素：一个看得见的字（带附标的泰文、缅文、天城文，连写的表情）不拆开 */
const graphemes = (s) => (BY_CHAR ? [...BY_CHAR.segment(s)].map((x) => x.segment) : [...s]);
const NARROW = /^[\u00C0-\u024F\u0370-\u052F\u0590-\u06FF\u0900-\u0DFF\u0E00-\u0EFF\u1000-\u109F]/u;
const gw = (g) => (/^\s+$/.test(g) ? 0.3 : /^[\x00-\x7F’]+$/.test(g) ? 0.56 : NARROW.test(g) ? 0.6 : 1);
const widthOf = (s) => graphemes(s).reduce((a, g) => a + gw(g), 0);
/* 词：有 Intl.Segmenter 就按它分（中文按词典分词，泰文没有空格也分得开） */
const words = (s) => (BY_WORD ? [...BY_WORD.segment(s)].map((x) => x.segment) : s.match(TOKENS) || []);

/* 不放在行首的标点：跟着前一个词走 */
const TAIL = /^[、，。：；！？）」』》,.:;!?)\]]$/u;
/* 分成至多 max 行，尽量一样长；词不拆（一个词比一行还长才按字素拆），标点不落在行首 */
function balance(s, max) {
  const toks = words(s).flatMap((x) => (widthOf(x) > LINE ? graphemes(x) : [x]))
    .reduce((out, x) => { if (TAIL.test(x) && out.length && !/^\s+$/.test(out[out.length - 1])) out[out.length - 1] += x; else out.push(x); return out; }, []);
  const total = toks.reduce((a, x) => a + widthOf(x), 0);
  const n = Math.min(max, Math.max(1, Math.ceil(total / LINE)));
  const limit = Math.min(LINE, Math.max(total / n + 0.2, ...toks.map(widthOf)));
  const out = [""];
  let cur = 0, cut = false;
  for (const x of toks) {
    /* 前几行按平均的宽度断，最后一行能放满一整行（「本地优先」「软件工作坊」，不拆「软件」） */
    if (cur + widthOf(x) > (out.length === n ? LINE : limit) && out[out.length - 1].trim()) {
      if (out.length === n) { cut = true; break; }
      out.push(""); cur = 0;
    }
    if (!out[out.length - 1] && /^\s+$/.test(x)) continue;
    out[out.length - 1] += x; cur += widthOf(x);
  }
  const lines = out.map((l) => l.trim());
  if (cut) {
    let last = lines[lines.length - 1];
    while (last && widthOf(last) + 1 > LINE) last = graphemes(last).slice(0, -1).join("").trimEnd();
    lines[lines.length - 1] = last + "…";
  }
  return lines;
}

/* 活动名排成日戳中间的一到三行：有冒号的先在冒号后断（「读书会：」一行、书名另起），其余尽量等长 */
export function dateLines(title) {
  const s = String(title || "").replace(/\s+/g, " ").trim();
  if (!s) return [];
  const m = /^(.+?[：:·])\s*(.+)$/u.exec(s);
  if (m && widthOf(m[1]) <= LINE) return [m[1], ...balance(m[2], LINES - 1)];
  return balance(s, LINES);
}

/* 没有图的那一枚：双线方框，上沿城名、中间活动名、下沿日期，墨色取城的色相 h（lib/ev.js 的 hue）。
   和圆形的邮戳分得开；放进 stamp() 的 art */
export function dateStamp({ place = "", title = "", date = "", h = 220 }) {
  const ls = dateLines(title), n = ls.length;
  const fs = n > 2 ? 8.8 : n > 1 ? 10 : 11.2, lh = fs * 1.26, y0 = 51 - ((n - 1) * lh) / 2 + fs * 0.36;
  return `<svg class="stamp-date" style="--h:${Number(h) || 0}" viewBox="0 0 100 100" aria-hidden="true">`
    + `<g fill="none" stroke="currentColor"><rect x="9" y="9" width="82" height="82" rx="12" stroke-width="2.2"/><rect x="14" y="14" width="72" height="72" rx="8" stroke-width=".9"/><path d="M24 31H76M24 71H76" stroke-width=".9"/></g>`
    + `<g fill="currentColor" font-weight="700" text-anchor="middle">`
    + (place ? `<text x="50" y="26.6" font-size="7.6" letter-spacing="2.4">${esc([...String(place)].slice(0, 8).join(""))}</text>` : "")
    + ls.map((l, i) => `<text x="50" y="${(y0 + i * lh).toFixed(1)}" font-size="${fs}">${esc(l)}</text>`).join("")
    + `<text x="50" y="81.4" font-size="7" font-family="ui-monospace,Menlo,monospace">${esc(date)}</text></g></svg>`;
}
