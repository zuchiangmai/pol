/* The few pure helpers of V0.2's lib/site.js that 园地's view-side files use (forms.ts, garden-file.ts, garden.js),
   kept as V0.2 wrote them. The rest of V0.2's site.js (relay tags, hosting, folders of files) was the server's and is
   not carried: in pol the app's logic (market/garden) reads and writes the records. */
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const latest = (list) => list.reduce((a, r) => (!a || r.at > a.at || (r.at === a.at && r.id > a.id) ? r : a), null);
/* 没被换掉的那几版：每一版都链着它换掉的上一版 */
export function heads(list) {
  const replaced = new Set(list.flatMap((r) => r.links || []));
  return list.filter((r) => !replaced.has(r.id));
}
/* 现在的那一版：没被换掉的几版里，按时间取后发的 */
export const current = (list) => latest(heads(list));

export const sha256Hex = async (bytes) => hex(await crypto.subtle.digest("SHA-256", bytes));
/* data:…;base64,… 变回字节和类型：园地的图片在草稿里是这样存的 */
export function dataUrlBytes(src) {
  const m = /^data:([^;,]+);base64,(.*)$/.exec(String(src || ""));
  if (!m) return null;
  const bin = atob(m[2]), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { mime: m[1], bytes };
}
