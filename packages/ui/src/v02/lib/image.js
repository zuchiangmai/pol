/* 图片先在本机缩小，压成 JPEG：记录要签名、要同步，不能太大。档案馆用默认的（长边 1200、四百来 KB），
   园地的图片放得大一些（长边 2000、八百来 KB，服务器一次收 1 MB）。
   城的标志、链接卡片的图要 WebP（留得住透明、比 JPEG 小），压法见 pack */
import { domain } from "./i18n.js";
const t = domain("os");

export async function shrink(file, { max = 1200, bytes = 400000, type = "image/jpeg" } = {}) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(t("无法读取图片"))); i.src = url; });
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const g = c.getContext("2d");
    g.drawImage(img, 0, 0, c.width, c.height);
    const src = pack({
      encode: (ty, q) => c.toDataURL(ty, q),
      /* JPEG 本来就没有透明；别的看一遍每个点 */
      seeThrough: () => {
        if (file.type === "image/jpeg") return false;
        const d = g.getImageData(0, 0, c.width, c.height).data;
        for (let i = 3; i < d.length; i += 4) if (d[i] < 255) return true;
        return false;
      },
      flatten: () => { g.globalCompositeOperation = "destination-over"; g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, c.width, c.height); },
    }, type, bytes);
    return { src, w: c.width, h: c.height };
  } finally { URL.revokeObjectURL(url); }
}

/* 名片的头像（设计稿 2.3）：取中间那一块正方形，缩到 256×256，压成 WebP（这个浏览器出不了 WebP 就是 JPEG）。
   重新画一遍再编码，拍摄地点、相机这些元数据一样也带不过去。名片收 ≤ 256 KB，data: 地址比字节多三成，按 200 KB 的地址压 */
export async function squareAvatar(file, side = 256) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error(t("无法读取图片"))); i.src = url; });
    const w = img.naturalWidth, h = img.naturalHeight, s = Math.min(w, h);
    if (!s) throw new Error(t("无法读取图片"));
    const c = document.createElement("canvas");
    c.width = c.height = side;
    const g = c.getContext("2d");
    g.drawImage(img, (w - s) / 2, (h - s) / 2, s, s, 0, 0, side, side);
    return pack({
      encode: (ty, q) => c.toDataURL(ty, q),
      seeThrough: () => false,
      flatten: () => { g.globalCompositeOperation = "destination-over"; g.fillStyle = "#FFFFFF"; g.fillRect(0, 0, side, side); },
    }, "image/webp", 200000);
  } finally { URL.revokeObjectURL(url); }
}

/* 画好的一张按质量一档档压到限额以内。要 JPEG 以外的（WebP）先照它压，太大才铺白底压成 JPEG。
   这个浏览器的画布出不了要的格式时（Safari 出不了 WebP，悄悄给 PNG，MDN 的兼容表）：画上没有透明的直接压 JPEG——
   照片存成 PNG 要大好几倍；有透明的（城的标志）才留 PNG，放不下也铺白底压成 JPEG。
   canvas 是 { encode(格式, 质量) → data: 地址, seeThrough() → 有没有透明的点, flatten() 铺白底 }，纯函数，Node 里测得了 */
export function pack(canvas, type, bytes) {
  const fit = (ty, src = canvas.encode(ty, 0.82)) => {
    for (let q = 0.82; src.length > bytes && q > 0.4;) { q -= 0.12; src = canvas.encode(ty, q); }
    return src;
  };
  if (type === "image/jpeg") return fit(type);
  const src = canvas.encode(type, 0.82);
  if (src.startsWith(`data:${type}`)) { const out = fit(type, src); if (out.length <= bytes) return out; }
  else if (src.length <= bytes && canvas.seeThrough()) return src;
  canvas.flatten();
  return fit("image/jpeg");
}
