/* Carried from V0.2 (sibian-os src/lib/arc.js) for 档案馆's view: how a link is named. Folding the archive's
   records and judging who may do what is the app's logic's (market/archive/src/fold.ts). */

/* 链接素材：网站名（去掉 www.），和一行给人看的标题。没抓到网页标题的时候标题就是网站名，
   这时候换成地址里最后一段（解开百分号、连字符换空格），不把网站名写两遍；地址里什么都没有才用网站名 */
export const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u || ""; } };
export function linkParts(b) {
  const host = hostOf(b.url);
  if (b.title && b.title !== host) return { main: b.title, host };
  let tail = "";
  try { tail = decodeURIComponent(new URL(b.url).pathname).split("/").filter(Boolean).pop() || ""; } catch (e) { tail = ""; }
  return { main: tail.replace(/[-_]+/g, " ").trim() || host, host };
}
