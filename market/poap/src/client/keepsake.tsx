import type { CSSProperties, ReactNode } from "react";
import type { PoapFrame } from "../model.ts";

interface DateFace {
  readonly place: string;
  readonly title: string;
  readonly date: string;
  readonly h: number;
}

/** Deterministic hue computed from a string identifier. */
export function poapHue(id: string): number {
  if (/^[0-9a-f]{4}/.test(id)) return Number.parseInt(id.slice(0, 4), 16) % 360;
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h % 360;
}

/** Formats a UTC timestamp into `YYYY.MM.DD` and `M.D` stamp labels. */
export function stampDate(ts: number): { readonly full: string; readonly short: string } {
  const d = new Date(ts || Date.now());
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return {
    full: `${y}.${String(m).padStart(2, "0")}.${String(day).padStart(2, "0")}`,
    short: `${m}.${day}`,
  };
}

/** Renders a POAP keepsake in stamp, silhouette badge, or typographic date-stamp style. */
export function Keepsake({
  frame = "stamp",
  src = "",
  date,
  band = "",
  no = "",
  off = false,
  size = "",
}: {
  readonly frame?: PoapFrame;
  readonly src?: string;
  readonly date?: DateFace | undefined;
  readonly band?: string;
  readonly no?: string;
  readonly off?: boolean;
  readonly size?: "" | "sm";
}): ReactNode {
  const at = `${size ? ` ${size}` : ""}${off ? " off" : ""}`;
  const cap = (
    <>
      <span>{band}</span>
      {no ? <b>{no}</b> : null}
    </>
  );
  if (frame === "badge" && src) {
    return (
      <span className={`poap-badge-at${at}`}>
        <span className="poap-badge-pic">
          <img src={src} alt="" loading="lazy" decoding="async" />
        </span>
        <span className="poap-badge-cap">{cap}</span>
      </span>
    );
  }
  const showPic = frame !== "date" && src !== "";
  return (
    <span className={`poap-stamp-at${at}`}>
      <span className="poap-stamp-sh">
        <span className="poap-stamp">
          <span className="poap-stamp-pic">
            {showPic ? <img src={src} alt="" loading="lazy" decoding="async" /> : date ? <DateStamp {...date} /> : null}
          </span>
          <span className="poap-stamp-band">{cap}</span>
        </span>
      </span>
    </span>
  );
}

const LINE = 6.4;
const LINES = 3;
const TOKENS = /[A-Za-z0-9.'’-]+|\s+|./gu;
const segmenter = (granularity: "grapheme" | "word"): Intl.Segmenter | null =>
  typeof Intl !== "undefined" && Intl.Segmenter ? new Intl.Segmenter(undefined, { granularity }) : null;
const BY_CHAR = segmenter("grapheme");
const BY_WORD = segmenter("word");
const graphemes = (s: string): string[] => (BY_CHAR ? [...BY_CHAR.segment(s)].map((x) => x.segment) : [...s]);
const NARROW = /^[À-ɏͰ-ԯ֐-ۿऀ-෿฀-໿က-႟]/u;
// biome-ignore lint/suspicious/noControlCharactersInRegex: full ASCII range occupies half a cell
const ASCII = /^[\x00-\x7F’]+$/;
const gw = (g: string): number => (/^\s+$/.test(g) ? 0.3 : ASCII.test(g) ? 0.56 : NARROW.test(g) ? 0.6 : 1);
const widthOf = (s: string): number => graphemes(s).reduce((a, g) => a + gw(g), 0);
const words = (s: string): string[] => (BY_WORD ? [...BY_WORD.segment(s)].map((x) => x.segment) : (s.match(TOKENS) ?? []));
const TAIL = /^[、，。：；！？）」』》,.:;!?)\]]$/u;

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

function dateLines(title: string): string[] {
  const s = String(title || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return [];
  const m = /^(.+?[：:·])\s*(.+)$/u.exec(s);
  if (m?.[1] && m[2] && widthOf(m[1]) <= LINE) return [m[1], ...balance(m[2], LINES - 1)];
  return balance(s, LINES);
}

function DateStamp({ place, title, date, h }: DateFace): ReactNode {
  const ls = dateLines(title);
  const n = ls.length;
  const fs = n > 2 ? 8.8 : n > 1 ? 10 : 11.2;
  const lh = fs * 1.26;
  const y0 = 51 - ((n - 1) * lh) / 2 + fs * 0.36;
  return (
    <svg className="poap-stamp-date" style={{ "--h": Number(h) || 0 } as CSSProperties} viewBox="0 0 100 100" aria-hidden="true">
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
