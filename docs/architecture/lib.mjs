// Drawing helpers for the Zu and pol architecture PDF.
// Layout grammar and palette adapted from the 3b1b-deck theme of
// claude-presentation-skills (MIT) and the manim colour constants (MIT).
// See THIRD_PARTY.md.

// One colour, one meaning, on every page.
export const C = {
  person: "#58C4DD", // people, DIDs, keys
  record: "#F4D345", // records
  host: "#5CD0B3", // hosts
  city: "#83C167", // cities
  dir: "#A6A6A6", // the directory
  svc: "#F0AC5F", // services and calls
  plugin: "#B189C6", // plugins and applications
  risk: "#FC6255", // trust boundaries and risks
  hi: "#FFFF00", // emphasis
  white: "#FFFFFF",
  ink: "#DDDDDD",
  dim: "#BBBBBB",
  mute: "#888888",
  faint: "#444444",
};

export const esc = (s) =>
  String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const mid = (c) => `ah-${c.replace("#", "")}`;

/** Arrow heads, one per colour, shared by every inline SVG of the document. */
export function markerDefs() {
  const cols = [...new Set(Object.values(C))];
  const m = cols
    .map(
      (c) =>
        `<marker id="${mid(c)}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`,
    )
    .join("");
  return `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${m}</defs></svg>`;
}

/** Rough text width, for chips and boxes. CMU Serif about 0.5 em, Menlo 0.6 em. */
export const tw = (s, size = 17, mono = false) => String(s).length * size * (mono ? 0.61 : 0.5);

/**
 * Text. `s` is a string, or a list of [text, colour] runs.
 * o: c colour, size, a anchor, w weight, it italic, mono, op opacity, halo (black outline).
 */
export function t(x, y, s, o = {}) {
  const { c = C.white, size = 17, a = "middle", w, it, mono, op, halo, ls } = o;
  const st = [`fill:${c}`, `font-size:${size}px`, "white-space:pre"];
  if (w) st.push(`font-weight:${w}`);
  if (it) st.push("font-style:italic");
  if (mono) st.push("font-family:var(--mono)");
  if (op != null) st.push(`opacity:${op}`);
  if (ls) st.push(`letter-spacing:${ls}`);
  if (halo) st.push("paint-order:stroke;stroke:#000;stroke-width:7px;stroke-linejoin:round");
  const body = Array.isArray(s)
    ? s
        .map(([txt, col, extra = ""]) => `<tspan style="fill:${col || c};${extra}">${esc(txt)}</tspan>`)
        .join("")
    : esc(s);
  return `<text x="${x}" y="${y}" text-anchor="${a}" style="${st.join(";")}">${body}</text>`;
}

/** Several lines of text, `lh` apart. */
export function lines(x, y, arr, o = {}) {
  const lh = o.lh ?? (o.size ?? 17) * 1.45;
  return arr.map((s, i) => t(x, y + i * lh, s, o)).join("");
}

/** A rounded rectangle, filled with a faint tint of its stroke colour. */
export function rect(x, y, w, h, o = {}) {
  const { c = C.white, r = 12, fo = 0.08, sw = 2, dash, fill } = o;
  const d = dash ? ` stroke-dasharray="${dash}"` : "";
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill ?? c}" fill-opacity="${fill ? 1 : fo}" stroke="${c}" stroke-width="${sw}"${d}/>`;
}

/**
 * A box with a title and optional lines under it.
 * o: c, title, sub (list), ts title size, ss sub size, mono (for sub), subc, align ('middle' | 'start').
 */
export function box(x, y, w, h, o = {}) {
  const { c = C.white, title, sub = [], ts = 21, ss = 15, mono, subc = C.ink, align = "middle", dash, fo, r } = o;
  const ax = align === "start" ? x + 18 : x + w / 2;
  let out = rect(x, y, w, h, { c, dash, fo, r });
  const lh = ss * 1.5;
  const block = (title ? ts * 1.25 : 0) + sub.length * lh;
  let cy = y + (h - block) / 2 + (title ? ts * 0.95 : ss);
  if (title) {
    out += t(ax, cy, title, { c, size: ts, a: align });
    cy += ts * 0.35 + lh;
  }
  sub.forEach((s, i) => {
    out += t(ax, cy + i * lh, s, { c: subc, size: ss, a: align, mono });
  });
  return out;
}

/** A straight arrow. o: c, sw, dash, start (head at the start too), head (false: no head). */
export function arrow(x1, y1, x2, y2, o = {}) {
  const { c = C.dim, sw = 2.2, dash, start, head = true } = o;
  const d = dash ? ` stroke-dasharray="${dash}"` : "";
  const me = head ? ` marker-end="url(#${mid(c)})"` : "";
  const ms = start ? ` marker-start="url(#${mid(c)})"` : "";
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${c}" stroke-width="${sw}" fill="none"${d}${me}${ms}/>`;
}

/** A path arrow, for curves. */
export function curve(d, o = {}) {
  const { c = C.dim, sw = 2.2, dash, start, head = true } = o;
  const da = dash ? ` stroke-dasharray="${dash}"` : "";
  const me = head ? ` marker-end="url(#${mid(c)})"` : "";
  const ms = start ? ` marker-start="url(#${mid(c)})"` : "";
  return `<path d="${d}" stroke="${c}" stroke-width="${sw}" fill="none"${da}${me}${ms}/>`;
}

/** A pill-shaped label. Returns the SVG; width from `tw`. o: c, size, mono, fill (solid), dash, anchor. */
export function chip(x, y, s, o = {}) {
  const { c = C.white, size = 15, mono, dash, a = "middle", tc } = o;
  const w = tw(s, size, mono) + 22;
  const h = size * 1.75;
  const x0 = a === "start" ? x : a === "end" ? x - w : x - w / 2;
  return (
    rect(x0, y - h / 2, w, h, { c, r: h / 2, fo: 0.1, sw: 1.6, dash }) +
    t(x0 + w / 2, y + size * 0.35, s, { c: tc ?? c, size, mono })
  );
}
export const chipW = (s, size = 15, mono) => tw(s, size, mono) + 22;

export const dot = (x, y, r, c, filled = true) =>
  `<circle cx="${x}" cy="${y}" r="${r}" fill="${filled ? c : "#000"}" stroke="${c}" stroke-width="2"/>`;

/** A check mark or a cross, drawn, at (x, y). */
export const tick = (x, y, c = C.city, s = 1) =>
  `<path d="M${x - 8 * s},${y} l${6 * s},${7 * s} l${11 * s},${-14 * s}" stroke="${c}" stroke-width="${3 * s}" fill="none" stroke-linecap="round" stroke-linejoin="round"/>`;
export const cross = (x, y, c = C.risk, s = 1) =>
  `<path d="M${x - 7 * s},${y - 7 * s} l${14 * s},${14 * s} M${x + 7 * s},${y - 7 * s} l${-14 * s},${14 * s}" stroke="${c}" stroke-width="${3 * s}" fill="none" stroke-linecap="round"/>`;

/** A small cylinder, for a store on disk. */
export function cyl(x, y, w, h, c) {
  const ry = w * 0.16;
  return (
    `<path d="M${x},${y} v${h} a${w / 2},${ry} 0 0 0 ${w},0 v${-h}" fill="${c}" fill-opacity="0.08" stroke="${c}" stroke-width="2"/>` +
    `<ellipse cx="${x + w / 2}" cy="${y}" rx="${w / 2}" ry="${ry}" fill="#000" stroke="${c}" stroke-width="2"/>`
  );
}

/** A curly brace under a span, with a label. */
export function brace(x1, x2, y, label, c = C.dim, size = 15) {
  const m = (x1 + x2) / 2;
  const d = `M${x1},${y} q0,10 10,10 H${m - 10} q10,0 10,10 q0,-10 10,-10 H${x2 - 10} q10,0 10,-10`;
  return `<path d="${d}" stroke="${c}" stroke-width="1.8" fill="none"/>` + t(m, y + 42, label, { c, size });
}

export const svg = (w, h, body, extra = "") =>
  `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg" ${extra}>${body}</svg>`;

/** The hand-drawn yellow underline under a title. */
export function uline(title, size = 40, left = false) {
  const w = Math.min(Math.round(tw(title, size) * 0.98), 1100);
  const st = left ? ' style="margin:6px 0 0"' : "";
  return `<svg class="uline"${st} width="${w}" height="14" viewBox="0 0 ${w} 14"><path d="M4 8 C ${Math.round(w * 0.27)} 3, ${Math.round(w * 0.69)} 12, ${w - 4} 6" stroke="${C.hi}" stroke-width="3.5" fill="none" stroke-linecap="round"/></svg>`;
}

/** A status tag for the pol pages: built, decided, or open. */
export function status(kind) {
  const m = {
    built: ["built in pol", C.host, ""],
    decided: ["decided, not built", C.dim, "4 4"],
    open: ["not designed yet", C.risk, "4 4"],
  }[kind];
  return `<div class="status" style="--sc:${m[1]};${m[2] ? "border-style:dashed;" : ""}">${m[0]}</div>`;
}
