/* 图片先在本机缩小，压成 JPEG：记录要签名、要同步，不能太大。园地的图片放得大一些（长边 2000、八百来 KB）（V0.2 lib/image.js）。
   画好的一张按质量一档档压到限额以内；要 JPEG 以外的先照它压，太大才铺白底压成 JPEG。 */
import type { Shrunk } from "../face.ts";

interface Canvas {
  encode(type: string, quality: number): string;
  seeThrough(): boolean;
  flatten(): void;
}

export function pack(canvas: Canvas, type: string, bytes: number): string {
  const fit = (ty: string, first: string = canvas.encode(ty, 0.82)): string => {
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

/** A picture made small: its long side at most `max`, its data: URL at most about `bytes`. Rejects with `unreadable` when it cannot be drawn. */
export async function shrink(
  file: Blob,
  { max = 1200, bytes = 400000, type = "image/jpeg" }: { max?: number; bytes?: number; type?: string },
  unreadable: string,
): Promise<Shrunk> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error(unreadable));
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k));
    c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d");
    if (!g) throw new Error(unreadable);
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
