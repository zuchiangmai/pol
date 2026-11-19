/* 桌面、应用、园地的访客页都用它，单独放一个文件：访客页引它时不必把 ui.js 连同二维码一起拉进去 */
/* 印纹：由身份号的前几个字节画出一枚 5×5 的对称图案，同一个人在哪里都是同一枚 */
export function sigil(id, size = 36) {
  const b = (i) => parseInt(id.slice(i * 2, i * 2 + 2), 16) || 0;
  const hue = Math.round((b(0) / 256) * 360);
  let cells = "";
  for (let y = 0; y < 5; y++) for (let x = 0; x < 3; x++) {
    if (b(1 + y * 3 + x) & 1) {
      cells += `<rect x="${x}" y="${y}" width="1" height="1"/>`;
      if (x < 2) cells += `<rect x="${4 - x}" y="${y}" width="1" height="1"/>`;
    }
  }
  return `<svg class="sigil" viewBox="-1 -1 7 7" width="${size}" height="${size}" aria-hidden="true"><rect x="-1" y="-1" width="7" height="7" rx="1.2" fill="hsl(${hue} 40% 88%)"/><g fill="hsl(${hue} 50% 30%)" shape-rendering="crispEdges">${cells}</g></svg>`;
}

/* 城的标志：协调者传了图就是那张图（lib/polis.js 收的时候验过是 base64 的小图），没传就是城的印纹 */
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;
export function cityMark(c, size = 36) {
  if (c && typeof c.logo === "string" && LOGO.test(c.logo)) return `<img class="sigil logo" src="${c.logo}" width="${size}" height="${size}" alt="" draggable="false">`;
  return sigil(c.id, size);
}
