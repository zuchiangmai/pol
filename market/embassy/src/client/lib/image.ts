// The city's logo made on the page before it is kept (zumind 0180). A record is signed and synced, so it may not be
// large; and the logo is also the site's icon, which a search engine takes square, as PNG or JPEG, larger than 48 on
// a side (Google Search Central, "Define a favicon to show in search results"; @pol/contract/logo). So the whole
// picture is scaled into a square, centred, transparent around it and nothing cut off, and kept as PNG: 192 on a side,
// or 144 when that is too big. Even a picture PNG cannot pack at all is under 120 000 characters at 144, so nothing
// falls back to JPEG. This runs on the page, in the interface plugin (index.ts).

/** The sides a logo is tried at, each a multiple of 48, largest first. */
export const LOGO_SIDES = [192, 144] as const;

/** The most a logo's data: URL may take: a record is signed and synced (the card itself takes 200 000). */
export const LOGO_BYTES = 120_000;

/** Where a picture `w` by `h` goes in a square of `side`: scaled to fit whole, centred on both axes. */
export function fitSquare(
  w: number,
  h: number,
  side: number,
): { readonly x: number; readonly y: number; readonly w: number; readonly h: number } {
  const k = side / Math.max(w, h);
  const fw = Math.max(1, Math.round(w * k));
  const fh = Math.max(1, Math.round(h * k));
  return { x: Math.floor((side - fw) / 2), y: Math.floor((side - fh) / 2), w: fw, h: fh };
}

/** The logo at the first side whose data: URL keeps within `bytes`, largest first; at the smallest side when none does. */
export function packSquare(encode: (side: number) => string, bytes: number): string {
  let src = "";
  for (const side of LOGO_SIDES) {
    src = encode(side);
    if (src.length <= bytes) return src;
  }
  return src;
}

/** A picture file made the city's logo: a square PNG, as a data: URL. */
export async function squareLogo(
  file: Blob,
  { bytes = LOGO_BYTES, bad = "无法读取图片" }: { bytes?: number; bad?: string } = {},
): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error(bad));
      i.src = url;
    });
    return packSquare((side) => {
      const c = document.createElement("canvas");
      c.width = side;
      c.height = side;
      const g = c.getContext("2d");
      if (!g) throw new Error(bad);
      // A picture that says no size of its own (an SVG without one) fills the square.
      const at = fitSquare(img.naturalWidth || side, img.naturalHeight || side, side);
      g.imageSmoothingEnabled = true;
      g.imageSmoothingQuality = "high";
      g.drawImage(img, at.x, at.y, at.w, at.h);
      return c.toDataURL("image/png");
    }, bytes);
  } finally {
    URL.revokeObjectURL(url);
  }
}
