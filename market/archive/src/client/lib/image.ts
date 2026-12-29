import { rasterPhotoType } from "@pol/app-kit";
import { drawOrientedImageOnCanvas, prepareCameraImageBlob } from "@pol/ui/helpers";

export async function localPhotoType(url: string) {
  if (!url.startsWith("blob:")) return;
  const response = await fetch(url, { headers: { Range: "bytes=0-63" } });
  const reader = response.body?.getReader();
  if (!reader) return;
  try {
    const { value } = await reader.read();
    return value && rasterPhotoType(value.subarray(0, 64));
  } finally {
    await reader.cancel();
  }
}

interface Small {
  readonly src: string;
  readonly w: number;
  readonly h: number;
}

function pack(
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

export async function shrink(
  file: Blob,
  {
    max = 1200,
    bytes = 400000,
    type = "image/jpeg",
    bad = "Couldn’t read this image.",
  }: { max?: number; bytes?: number; type?: string; bad?: string } = {},
): Promise<Small> {
  const prepared = await prepareCameraImageBlob(file, file instanceof File ? file.name : undefined, {
    neutralizeExif: true,
  }).catch(() => {
    throw new Error(bad);
  });
  const source = prepared.blob;
  const url = URL.createObjectURL(source);
  try {
    const img = await new Promise<HTMLImageElement>((ok, no) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => no(new Error(bad));
      i.src = url;
    });
    const k = Math.min(1, max / Math.max(1, img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    const g = drawOrientedImageOnCanvas(c, img, img.naturalWidth * k, img.naturalHeight * k, prepared.orientation);
    if (!g) throw new Error(bad);
    const src = pack(
      {
        encode: (ty, q) => c.toDataURL(ty, q),
        seeThrough: () => {
          if (source.type === "image/jpeg") return false;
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

export function bytesOf(src: string, bad: string): { readonly bytes: Uint8Array; readonly type: string } {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/.exec(src || "");
  if (!m) throw new Error(bad);
  const raw = m[2] ? atob(m[3] ?? "") : decodeURIComponent(m[3] ?? "");
  return { bytes: Uint8Array.from(raw, (c) => c.charCodeAt(0)), type: m[1] ?? "" };
}
