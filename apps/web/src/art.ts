// The pictures of V0.2's built-in apps (sibian-os src/lib/art.js), as they were: 96×96, drawn
// in the city's own colours. The desktop's tiles use them; each tile's ground and ink are the
// app's own (ART_COLORS), the same values the loading page knows by route (landing.ts).

const MARBLE = "#F2EFE8",
  MARBLE_SHADE = "#D6CFC2";
const BRONZE = "#C9A45C",
  BRONZE_DARK = "#8C6A2E";
const CLAY = "#C8643C",
  CLAY_DARK = "#9E4526",
  CLAY_LIGHT = "#E39A6B";
const SEA = "#2E6FA6",
  SEA_LIGHT = "#9CC3E6";
const OLIVE = "#6B7F3A",
  OLIVE_LIGHT = "#B8C98A";
const PAPYRUS = "#EFE3C4",
  PAPYRUS_SHADE = "#CDB88A",
  WOOD = "#6E5230";
const svg = (inner: string): string => `<svg viewBox="0 0 96 96" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${inner}</svg>`;

/* 一排柱子：x 从 x0 起，每根宽 w、间距 gap */
const columns = (x0: number, y: number, h: number, n: number, w: number, gap: number, fill: string, flute: string): string =>
  Array.from({ length: n }, (_, i) => {
    const x = x0 + i * (w + gap);
    return (
      `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>` +
      (flute ? `<rect x="${x + w / 2 - 0.6}" y="${y + 2}" width="1.2" height="${h - 4}" fill="${flute}" opacity=".7"/>` : "")
    );
  }).join("");

export const ART = {
  passport: svg(
    `<rect x="22" y="12" width="48" height="68" rx="6" fill="#152C50"/>` +
      `<rect x="26" y="12" width="3" height="68" fill="#10223F"/>` +
      `<circle cx="48" cy="38" r="11" fill="none" stroke="${BRONZE}" stroke-width="2"/>` +
      `<path d="M42 44V33M46 44V33M50 44V33M54 44V33M40.5 32h15l-7.5-4.5z" stroke="${BRONZE}" stroke-width="1.8" fill="none" stroke-linejoin="round"/>` +
      `<rect x="36" y="56" width="24" height="2.4" rx="1.2" fill="${BRONZE}" opacity=".85"/>` +
      `<g opacity=".92"><circle cx="66" cy="68" r="12" fill="none" stroke="${CLAY_LIGHT}" stroke-width="3"/><circle cx="66" cy="68" r="6.5" fill="${CLAY_LIGHT}" opacity=".55"/></g>` +
      `<g opacity=".85" transform="rotate(-14 74 50)"><rect x="64" y="44" width="20" height="12" rx="2.5" fill="none" stroke="${OLIVE_LIGHT}" stroke-width="2.6"/><rect x="68" y="48.5" width="12" height="3" rx="1.5" fill="${OLIVE_LIGHT}"/></g>`,
  ),
  stoa: svg(
    `<rect x="10" y="22" width="76" height="8" rx="1.5" fill="${MARBLE}"/>` +
      `<rect x="12" y="30" width="72" height="3" fill="${MARBLE_SHADE}"/>` +
      columns(15, 33, 32, 7, 5, 5.2, MARBLE, MARBLE_SHADE) +
      `<rect x="10" y="65" width="76" height="4" fill="${MARBLE}"/><rect x="7" y="69" width="82" height="4" fill="${MARBLE_SHADE}"/>` +
      `<path d="M20 78h18l-3 6H23z" fill="${OLIVE}"/><path d="M20 78h18" stroke="${OLIVE_LIGHT}" stroke-width="2"/>` +
      `<path d="M58 78h18l-3 6H61z" fill="${SEA}"/><path d="M58 78h18" stroke="${SEA_LIGHT}" stroke-width="2"/>` +
      `<circle cx="29" cy="75" r="2.6" fill="${BRONZE}"/><circle cx="67" cy="75" r="2.6" fill="${PAPYRUS}"/>`,
  ),
  stele: svg(
    `<ellipse cx="48" cy="84" rx="28" ry="4" fill="#9AA5AE" opacity=".5"/>` +
      `<path d="M26 82V26c0-8 10-14 22-14s22 6 22 14v56z" fill="${MARBLE}"/>` +
      `<path d="M62 82V26c0-6-4-10-10-12 10 1 18 6 18 12v56z" fill="${MARBLE_SHADE}"/>` +
      [30, 37, 44, 51, 58]
        .map((y, i) => `<rect x="33" y="${y}" width="${i % 2 ? 22 : 28}" height="2.6" rx="1.3" fill="#8E99A3"/>`)
        .join("") +
      `<circle cx="48" cy="70" r="6.5" fill="${CLAY}"/><circle cx="48" cy="70" r="3.4" fill="none" stroke="${CLAY_LIGHT}" stroke-width="1.4"/>` +
      `<rect x="20" y="80" width="56" height="5" rx="1.5" fill="#B9C1C7"/>`,
  ),
  tholos: svg(
    `<path d="M48 14L80 38H16z" fill="${CLAY}"/>` +
      `<path d="M48 14L80 38H56z" fill="${CLAY_DARK}" opacity=".55"/>` +
      `<rect x="16" y="38" width="64" height="5" fill="${MARBLE}"/>` +
      columns(20, 43, 28, 6, 5, 6, MARBLE, MARBLE_SHADE) +
      `<rect x="14" y="71" width="68" height="4" fill="${MARBLE}"/><rect x="10" y="75" width="76" height="5" fill="${MARBLE_SHADE}"/>` +
      `<circle cx="48" cy="28" r="3" fill="${BRONZE}"/>`,
  ),
  seal: svg(
    `<path d="M48 36c7 0 9-5 15-3s5 8 9 12 1 9 1 13-4 8-7 11-8 3-12 6-10 2-15 0-8-6-12-9-5-8-5-13 2-9 4-13 5-8 10-9 7 2 12 2z" fill="${CLAY}"/>` +
      `<circle cx="48" cy="60" r="16" fill="${CLAY_DARK}"/>` +
      `<circle cx="48" cy="60" r="11.5" fill="none" stroke="${CLAY_LIGHT}" stroke-width="1.6" opacity=".8"/>` +
      `<path d="M48 52a4.5 4.5 0 0 1 2.2 8.4l1.6 7.1h-7.6l1.6-7.1A4.5 4.5 0 0 1 48 52z" fill="${CLAY_LIGHT}"/>` +
      `<ellipse cx="66" cy="22" rx="13" ry="8" fill="none" stroke="${BRONZE}" stroke-width="5"/>` +
      `<ellipse cx="58.5" cy="29.5" rx="7" ry="5" transform="rotate(-24 58.5 29.5)" fill="${BRONZE_DARK}"/>` +
      `<ellipse cx="58" cy="29" rx="4.2" ry="2.8" transform="rotate(-24 58 29)" fill="${BRONZE}"/>`,
  ),
  // 出品: a clay amphora, with the arrow of something sent out. Drawn for pol; V0.2 had no such app.
  push: svg(
    `<ellipse cx="48" cy="84" rx="22" ry="3.5" fill="${CLAY_DARK}" opacity=".35"/>` +
      `<path d="M40 22h16v6c0 3 9 7 11 17 2 12-5 26-11 32H40c-6-6-13-20-11-32 2-10 11-14 11-17z" fill="${CLAY}"/>` +
      `<path d="M56 28c0 3 9 7 11 17 2 12-5 26-11 32h-6c5-7 10-20 9-31-1-9-6-14-6-18z" fill="${CLAY_DARK}" opacity=".5"/>` +
      `<rect x="37" y="18" width="22" height="5" rx="2" fill="${CLAY_LIGHT}"/>` +
      `<path d="M30 46h36" stroke="${PAPYRUS}" stroke-width="2.4"/><path d="M33 64h30" stroke="${PAPYRUS}" stroke-width="2.4"/>` +
      `<path d="M48 60V44M41.5 50.5L48 44l6.5 6.5" fill="none" stroke="${PAPYRUS}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`,
  ),
} as const;

export type ArtName = keyof typeof ART;

/** A tile's ground and ink, from V0.2's app manifests. */
export const ART_COLORS: Readonly<Record<ArtName, { readonly c: string; readonly l: string }>> = {
  passport: { c: "#1D3B6A", l: "#D6E2F2" },
  stoa: { c: "#C8643C", l: "#FBE3D2" },
  stele: { c: "#DCE3E8", l: "#2E3E4E" },
  tholos: { c: "#2A3B33", l: "#CFE0D2" },
  seal: { c: "#12263A", l: "#C9D8E6" },
  push: { c: "#F3E3D3", l: "#9E4526" },
};
