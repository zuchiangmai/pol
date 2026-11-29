/** The media types of a card's logo that a search engine takes as a site's icon. */
export type IconType = "image/png" | "image/jpeg";

/** The smallest side Google takes for a site's icon. */
export const ICON_MIN = 8;

const DATA = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]*)={0,2}$/;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;
const DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const VALUE: ReadonlyMap<string, number> = new Map([...DIGITS].map((c, i) => [c, i]));

/** The bytes base64 text holds (the alphabet of RFC 4648, its padding taken off already). */
export function base64Bytes(text: string): Uint8Array {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4));
  let n = 0;
  let bits = 0;
  let acc = 0;
  for (const c of text) {
    acc = ((acc << 6) | (VALUE.get(c) ?? 0)) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 0xff;
    }
  }
  return out.subarray(0, n);
}

/** The width and height a PNG or JPEG says it has; undefined when its bytes are not one. */
export function pictureSize(type: IconType, bytes: Uint8Array): { readonly w: number; readonly h: number } | undefined {
  const at = (i: number): number => bytes[i] ?? 0;
  const u16 = (i: number): number => (at(i) << 8) | at(i + 1);
  if (type === "image/png") {
    if (bytes.length < 24 || PNG.some((b, i) => at(i) !== b)) return undefined;
    if (String.fromCharCode(at(12), at(13), at(14), at(15)) !== "IHDR") return undefined;
    return { w: u16(16) * 0x10000 + u16(18), h: u16(20) * 0x10000 + u16(22) };
  }
  if (at(0) !== 0xff || at(1) !== 0xd8) return undefined;
  let i = 2;
  while (i + 8 < bytes.length) {
    if (at(i) !== 0xff) return undefined;
    const marker = at(i + 1);
    if (marker === 0xff) {
      i += 1;
      continue;
    }
    if ((marker >= 0xd0 && marker <= 0xd9) || marker === 0x01) {
      i += 2;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { h: u16(i + 5), w: u16(i + 7) };
    }
    i += 2 + u16(i + 2);
  }
  return undefined;
}

/** A picture as the site's icon: its media type when it is a PNG or JPEG, square and at least ICON_MIN on a side. */
export function iconType(type: string, bytes: Uint8Array): IconType | undefined {
  const icon = type === "image/png" ? "image/png" : type === "image/jpeg" ? "image/jpeg" : undefined;
  if (icon === undefined) return undefined;
  const size = pictureSize(icon, bytes);
  return size !== undefined && size.w === size.h && size.w >= ICON_MIN ? icon : undefined;
}

/** A card's logo (a data: URL) as the site's icon: its media type when a search engine takes it as one; else undefined. */
export function iconTypeOf(logo: string): IconType | undefined {
  const match = DATA.exec(logo);
  if (match === null || match[1] === undefined || match[2] === undefined) return undefined;
  return iconType(match[1], base64Bytes(match[2]));
}
