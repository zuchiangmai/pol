// Pictures made small on the page before they are kept (V0.2's lib/image.js):
// a record is signed and synced, so it may not be large. The city's logo is
// WebP, at most 256 on its long side and some 120 KB. This runs on the page,
// in the interface plugin (index.ts).

/** A picture made small: its data: address, width and height. */
export interface Small {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

/* A drawn picture packed into its limit, the quality stepped down. WebP is tried first; too big, it is laid on white
   and packed as JPEG. Where the browser's canvas cannot make WebP (Safari quietly gives PNG): a picture with no
   transparency is packed as JPEG; one with transparency stays PNG, and too big, is laid on white as JPEG too. */
export function pack(
  canvas: { encode(type: string, q: number): string; seeThrough(): boolean; flatten(): void },
  type: string,
  bytes: number,
): string {
  const fit = (ty: string, first = canvas.encode(ty, 0.82)): string => {
    let src = first;
    for (let q = 0.82; src.length > bytes && q > 0.4; ) {
      q -= 0.12;
      src = canvas.encode(ty, q);
    }
    return src;
  };
  if (type === "image/jpeg") return fit(type);
  const src = canvas.encode(type, 0.82);
  if (src.startsWith(`data:${type}`)) {
    const out = fit(type, src);
    if (out.length <= bytes) return out;
  } else if (src.length <= bytes && canvas.seeThrough()) return src;
  canvas.flatten();
  return fit("image/jpeg");
}

/** A picture file made small: drawn on a canvas at most `max` on its long side, packed into at most `bytes`. */
export async function shrink(
  file: Blob,
  {
    max = 1200,
    bytes = 400000,
    type = "image/jpeg",
    bad = "无法读取图片",
  }: { max?: number; bytes?: number; type?: string; bad?: string } = {},
): Promise<Small> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error(bad));
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d");
    if (!g) throw new Error(bad);
    g.drawImage(img, 0, 0, c.width, c.height);
    const src = pack(
      {
        encode: (ty, q) => c.toDataURL(ty, q),
        /* JPEG has no transparency; anything else is looked at point by point */
        seeThrough: () => {
          if (file.type === "image/jpeg") return false;
          const d = g.getImageData(0, 0, c.width, c.height).data;
          for (let i = 3; i < d.length; i += 4) if ((d[i] ?? 255) < 255) return true;
          return false;
        },
        flatten: () => {
          g.globalCompositeOperation = "destination-over";
          g.fillStyle = "#FFFFFF";
          g.fillRect(0, 0, c.width, c.height);
        },
      },
      type,
      bytes,
    );
    return { src, w: c.width, h: c.height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
