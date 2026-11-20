/* pol: only 健康 reads this now (publicUrl, for the addresses its codes carry); nothing here learns the door's
   answer any more, so the canonical address is the one V0.2 kept on this device, else this page's own.
   本站的地址：对外的链接、二维码写哪个域名，界面上显示哪个域名，扫到的网址算不算本站。别处不直接读 location.origin、
   location.host（scripts/origin-rules.mjs 守着），换域名时代码就不用改。
   正式地址由服务器的门口告诉（/hub/_door 的 canonical 和 aliases，见 server/address.py）：服务器换了地址、城换了地址，
   都只改服务器上的一处。这台设备上记一份，开机第一屏也能用；门口还没答过、又没记过，就用当前地址。 */

const KEY = "sibian:site";
const ORIGIN = /^https?:\/\/[^/?#\s]+$/;
/** @type {{ at: string, canonical: string, aliases: string[] } | null} */
let known = null;

/** 当前这一页的源：同源判断（是不是本页的资源、要不要在应用里打开）用它，对外的链接不用它 */
const hereOrigin = () => (typeof location === "undefined" ? "" : location.origin);

function load() {
  if (known && known.at === hereOrigin()) return known;
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "null");
    if (v && v.at === hereOrigin() && ORIGIN.test(v.canonical) && Array.isArray(v.aliases)) known = v;
  } catch (e) { /* 读不到就用当前地址 */ }
  return known && known.at === hereOrigin() ? known : null;
}

/** 对外写的源（https://城的域名）：邀请链接、活动链接、二维码、订阅地址、分享卡都用它 */
const publicOrigin = () => load()?.canonical || hereOrigin();

/** 对外写的完整网址：publicUrl("/events/…") */
export const publicUrl = (path = "/") => new URL(path, publicOrigin() + "/").href;
