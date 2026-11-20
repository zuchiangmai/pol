// Pictures made small on the page before they are kept (V0.2's lib/image.js):
// a record is signed and synced, so it may not be large. The archive's
// default is a long side of 1200 and some 400 KB of JPEG; a document's cover
// is WebP. This runs on the page, in the interface plugin (index.ts).

/** A picture made small: its data: address, width and height. */
export interface Small {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

/* 画好的一张按质量一档档压到限额以内。要 JPEG 以外的（WebP）先照它压，太大才铺白底压成 JPEG。
   这个浏览器的画布出不了要的格式时（Safari 出不了 WebP，悄悄给 PNG）：画上没有透明的直接压 JPEG；
   有透明的才留 PNG，放不下也铺白底压成 JPEG */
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
        /* JPEG 本来就没有透明；别的看一遍每个点 */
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

/** A data: address's bytes and type; throws `bad` for anything else. */
export function bytesOf(src: string, bad: string): { readonly bytes: Uint8Array; readonly type: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src || "");
  if (!m) throw new Error(bad);
  const raw = m[2] ? atob(m[3] ?? "") : decodeURIComponent(m[3] ?? "");
  return { bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)), type: m[1] ?? "" };
}
