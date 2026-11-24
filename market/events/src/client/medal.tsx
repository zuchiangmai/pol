/* 纪念章在活动页里的两种样子（V0.2 lib/stamp.js 的 keepsake，样子在 V0.2 的 style.css「邮票」），挑图时定下，存在活动的 frame：
   邮票（stamp）——齿孔边、票面、下沿一行字（左边城名，右边编号或日期）。票面是主办挑的那张图；
   没挑图的是一方文字日戳（DateStamp）：上沿城名、中间活动名、下沿日期，墨色随城，场次不同章就不同。
   徽章（badge）——抠掉了底的一个物件，就是它自己的轮廓，底下一行同样的小字。 */
import type { CSSProperties, ReactNode } from "react";

/** What a date stamp says: the city, the event, its day (2026.09.15), and the hue its ink takes. */
export interface DateFace {
  readonly place: string;
  readonly title: string;
  readonly date: string;
  readonly h: number;
}

/**
 * A keepsake as the event's frame draws it: a badge when the frame is a badge and there is a picture, else a stamp
 * whose face is the picture, or the date stamp when there is none.
 */
export function Keepsake({
  frame = "stamp",
  src = "",
  date,
  band = "",
  no = "",
  off = false,
  size = "",
}: {
  readonly frame?: string;
  readonly src?: string;
  readonly date?: DateFace | undefined;
  readonly band?: string;
  readonly no?: string;
  readonly off?: boolean;
  readonly size?: string;
}): ReactNode {
  const at = `${size ? ` ${size}` : ""}${off ? " off" : ""}`;
  const cap = (
    <>
      <span>{band}</span>
      {no ? <b>{no}</b> : null}
    </>
  );
  if (frame === "badge" && src)
    return (
      <span className={`badge-at${at}`}>
        <span className="badge-pic">
          <img src={src} alt="" loading="lazy" decoding="async" />
        </span>
        <span className="badge-cap">{cap}</span>
      </span>
    );
  return (
    <span className={`stamp-at${at}`}>
      <span className="stamp-sh">
        <span className="stamp">
          <span className="stamp-pic">
            {src ? <img src={src} alt="" loading="lazy" decoding="async" /> : date ? <DateStamp {...date} /> : null}
          </span>
          <span className="stamp-band">{cap}</span>
        </span>
      </span>
    </span>
  );
}

/* ---------- 文字日戳 ---------- */
/* 一行最宽几格（汉字一格，拉丁字母、数字约半格，泰文、缅文、天城文这类一个字素约 0.6 格）；最多三行，放不下的末尾写「…」 */
const LINE = 6.4;
const LINES = 3;
/* 没有 Intl.Segmenter 的旧浏览器：汉字一个字一段，拉丁字母一个词一段 */
const TOKENS = /[A-Za-z0-9.'’-]+|\s+|./gu;
const segmenter = (granularity: "grapheme" | "word"): Intl.Segmenter | null =>
  typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity }) : null;
const BY_CHAR = segmenter("grapheme");
const BY_WORD = segmenter("word");
/* 字素：一个看得见的字（带附标的泰文、缅文、天城文，连写的表情）不拆开 */
const graphemes = (s: string): string[] => (BY_CHAR ? [...BY_CHAR.segment(s)].map((x) => x.segment) : [...s]);
const NARROW = /^[À-ɏͰ-ԯ֐-ۿऀ-෿฀-໿က-႟]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the whole ASCII range is half a cell
const ASCII = /^[\x00-\x7F’]+$/;
const gw = (g: string): number => (/^\s+$/.test(g) ? 0.3 : ASCII.test(g) ? 0.56 : NARROW.test(g) ? 0.6 : 1);
const widthOf = (s: string): number => graphemes(s).reduce((a, g) => a + gw(g), 0);
/* 词：有 Intl.Segmenter 就按它分（中文按词典分词，泰文没有空格也分得开） */
const words = (s: string): string[] => (BY_WORD ? [...BY_WORD.segment(s)].map((x) => x.segment) : (s.match(TOKENS) ?? []));

/* 不放在行首的标点：跟着前一个词走 */
const TAIL = /^[、，。：；！？）」』》,.:;!?)\]]$/u;
/* 分成至多 max 行，尽量一样长；词不拆（一个词比一行还长才按字素拆），标点不落在行首 */
function balance(s: string, max: number): string[] {
  const toks = words(s)
    .flatMap((x) => (widthOf(x) > LINE ? graphemes(x) : [x]))
    .reduce<string[]>((out, x) => {
      const last = out[out.length - 1];
      if (TAIL.test(x) && last !== undefined && !/^\s+$/.test(last)) out[out.length - 1] = last + x;
      else out.push(x);
      return out;
    }, []);
  const total = toks.reduce((a, x) => a + widthOf(x), 0);
  const n = Math.min(max, Math.max(1, Math.ceil(total / LINE)));
  const limit = Math.min(LINE, Math.max(total / n + 0.2, ...toks.map(widthOf)));
  const out = [""];
  let cur = 0;
  let cut = false;
  for (const x of toks) {
    /* 前几行按平均的宽度断，最后一行能放满一整行 */
    if (cur + widthOf(x) > (out.length === n ? LINE : limit) && (out[out.length - 1] ?? "").trim()) {
      if (out.length === n) {
        cut = true;
        break;
      }
      out.push("");
      cur = 0;
    }
    if (!out[out.length - 1] && /^\s+$/.test(x)) continue;
    out[out.length - 1] = (out[out.length - 1] ?? "") + x;
    cur += widthOf(x);
  }
  const lines = out.map((l) => l.trim());
  if (cut) {
    let last = lines[lines.length - 1] ?? "";
    while (last && widthOf(last) + 1 > LINE) last = graphemes(last).slice(0, -1).join("").trimEnd();
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

/* 活动名排成日戳中间的一到三行：有冒号的先在冒号后断（「读书会：」一行、书名另起），其余尽量等长 */
export function dateLines(title: string): string[] {
  const s = String(title || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return [];
  const m = /^(.+?[：:·])\s*(.+)$/u.exec(s);
  if (m?.[1] && m[2] && widthOf(m[1]) <= LINE) return [m[1], ...balance(m[2], LINES - 1)];
  return balance(s, LINES);
}

/* 没有图的那一枚：双线方框，上沿城名、中间活动名、下沿日期，墨色取城的色相 h */
function DateStamp({ place, title, date, h }: DateFace): ReactNode {
  const ls = dateLines(title);
  const n = ls.length;
  const fs = n > 2 ? 8.8 : n > 1 ? 10 : 11.2;
  const lh = fs * 1.26;
  const y0 = 51 - ((n - 1) * lh) / 2 + fs * 0.36;
  return (
    <svg className="stamp-date" style={{ "--h": Number(h) || 0 } as CSSProperties} viewBox="0 0 100 100" aria-hidden="true">
      <g fill="none" stroke="currentColor">
        <rect x="9" y="9" width="82" height="82" rx="12" strokeWidth="2.2" />
        <rect x="14" y="14" width="72" height="72" rx="8" strokeWidth=".9" />
        <path d="M24 31H76M24 71H76" strokeWidth=".9" />
      </g>
      <g fill="currentColor" fontWeight="700" textAnchor="middle">
        {place ? (
          <text x="50" y="26.6" fontSize="7.6" letterSpacing="2.4">
            {[...String(place)].slice(0, 8).join("")}
          </text>
        ) : null}
        {ls
          .map((l, row) => ({ text: l, y: (y0 + row * lh).toFixed(1) }))
          .map((line) => (
            <text key={line.y} x="50" y={line.y} fontSize={fs}>
              {line.text}
            </text>
          ))}
        <text x="50" y="81.4" fontSize="7" fontFamily="ui-monospace,Menlo,monospace">
          {date}
        </text>
      </g>
    </svg>
  );
}
