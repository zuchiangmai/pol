export const MAX_PDF = 16 * 1024 * 1024;

export const isPdf = (b: Uint8Array): boolean =>
  b.length <= MAX_PDF && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46 && b[4] === 0x2d;
