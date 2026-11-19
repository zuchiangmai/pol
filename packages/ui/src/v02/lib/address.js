/* 本站的地址：对外的链接、二维码写哪个域名，界面上显示哪个域名，扫到的网址算不算本站。别处不直接读 location.origin、
   location.host（scripts/origin-rules.mjs 守着），换域名时代码就不用改。
   正式地址由服务器的门口告诉（/hub/_door 的 canonical 和 aliases，见 server/address.py）：服务器换了地址、城换了地址，
   都只改服务器上的一处。这台设备上记一份，开机第一屏也能用；门口还没答过、又没记过，就用当前地址。 */

const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
/** @type {{ at: string, canonical: string, aliases: string[] } | null} */
let known = null;

/** 当前这一页的源：同源判断（是不是本页的资源、要不要在应用里打开）用它，对外的链接不用它 */
export const hereOrigin = () => (typeof location === "undefined" ? "" : location.origin);
export const hereHostname = () => (typeof location === "undefined" ? "" : location.hostname);

function load() {
  if (known && known.at === hereOrigin()) return known;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && v.at === hereOrigin() && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) known = v;
  } catch (e) { /* 读不到就用当前地址 */ }
  return known && known.at === hereOrigin() ? known : null;
}

/** 门口答了（lib/polis.js 的 doorInfo）就记下来 */
export function learn(door) {
  if (!door || typeof door !== "object") return;
  if (typeof door.canonical !== "string" || !ORIGIN.test(door.canonical)) {      // 门口不说了（换回旧版服务器）：不再用记下的那份
    known = null;
    try { localStorage.removeItem(KEY); } catch (e) { /* 删不掉下次再说 */ }
    return;
  }
  const aliases = (Array.isArray(door.aliases) ? door.aliases : []).filter((s) => typeof s === "string" && ORIGIN.test(s));
  known = { at: hereOrigin(), canonical: door.canonical, aliases };
  try { localStorage.setItem(KEY, JSON.stringify(known)); } catch (e) { /* 记不下就下次再问 */ }
}

/** 对外写的源（https://城的域名）：邀请链接、活动链接、二维码、订阅地址、分享卡都用它 */
export const publicOrigin = () => load()?.canonical || hereOrigin();

/** 对外写的完整网址：publicUrl("/events/…") */
export const publicUrl = (path = "/") => new URL(path, publicOrigin() + "/").href;

/** 界面上显示的域名（不带 https://） */
export function shownHost() {
  try { return new URL(publicOrigin()).host; } catch (e) { return ""; }
}

/** 这个网址是不是本站的：当前地址、正式地址、还认得的旧地址都算（印着旧地址的码、旧链接照样在应用里打开） */
export function ours(url) {
  let o;
  try { o = new URL(String(url)).origin; } catch (e) { return false; }
  if (o === hereOrigin()) return true;
  const k = load();
  return !!k && (o === k.canonical || k.aliases.includes(o));
}
